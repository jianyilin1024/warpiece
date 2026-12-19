"""
replay.py — 战局录像录制与回放
"""
import json
import os
import time
from typing import Any, Dict, List, Optional
from dataclasses import dataclass, field, asdict


@dataclass
class ReplayAction:
    """单步动作记录"""
    step: int
    player: int
    phase: str
    action_type: str      # MOVE / ATTACK / END_TURN / DEPLOY / …
    unit_id: str = ''
    deploy_type: str = ''
    target_row: int = -1
    target_col: int = -1


@dataclass
class ReplayData:
    """完整战局录像"""
    version: int = 1
    timestamp: str = ''
    seed: int = 0
    config_snapshot: Dict = field(default_factory=dict)
    actions: List[Dict] = field(default_factory=list)
    result: Dict = field(default_factory=dict)
    total_steps: int = 0


class ReplayRecorder:
    """录像录制器，hook 到 WarPieceEnv 的 step 方法。"""

    def __init__(self):
        self.data = ReplayData()
        self.data.timestamp = time.strftime('%Y-%m-%dT%H:%M:%S')
        self.data.seed = int(time.time())
        self._step_count = 0
        self._started = False

    def start(self, env):
        """开始录制，保存网格、初始单位和配置快照。"""
        self._started = True
        self._step_count = 0
        # 记录网格地形
        self.data.grid_data = None
        if env.state and hasattr(env.state, 'grid'):
            g = env.state.grid
            rows = []
            for r in range(g.height):
                cells = []
                for c in range(g.width):
                    cell = g.get(r, c)
                    if cell:
                        cells.append(f'{cell.terrain[0]}{cell.height}')
                    else:
                        cells.append('p0')
                rows.append(','.join(cells))
            self.data.grid_data = rows
        # 记录初始单位
        self.data.initial_units = []
        if env.state:
            for pid in [1, 2]:
                for u in env.state.players[pid].alive_units:
                    self.data.initial_units.append({
                        'uid': u.uid,
                        'type': u.type_id,
                        'player': u.player,
                        'row': u.row,
                        'col': u.col,
                    })

    def record(self, action, state, player: int):
        """记录一步动作。"""
        if not self._started:
            return
        from .actions import ActionType
        act_type = ActionType(action.type).name if isinstance(action.type, int) else action.type

        unit_id = action.unit_id or ''
        # DEPLOY 动作：从 state 中查找刚部署的单位 uid
        if action.type == getattr(ActionType, 'DEPLOY', None) and action.target_row >= 0:
            u = state.get_unit_at(action.target_row, action.target_col)
            if u:
                unit_id = u.uid

        # 对 ATTACK 动作记录实际伤害（从 COMBAT_LOG 拉取最新一条记录）
        damage_dealt = 0
        victim_uid = ''
        if act_type == 'ATTACK' and action.target_row >= 0:
            try:
                from .rules import COMBAT_LOG
                if COMBAT_LOG:
                    latest = COMBAT_LOG[-1]
                    if latest.get('attacker_id') == unit_id:
                        damage_dealt = latest.get('damage', 0)
                        victim_uid = latest.get('target_id', '')
            except Exception:
                pass

        record = {
            'step': self._step_count,
            'player': player,
            'phase': state.phase,
            'action_type': act_type,
            'deploy_type': action.deploy_type or '',
            'unit_id': unit_id,
            'target_row': action.target_row,
            'target_col': action.target_col,
            'damage_dealt': damage_dealt,
            'victim_uid': victim_uid,
        }
        self.data.actions.append(record)
        self._step_count += 1

    def finish(self, winner, rounds: int):
        """结束录制。"""
        self.data.total_steps = self._step_count
        self.data.result = {
            'winner': winner,
            'rounds': rounds,
            'total_steps': self._step_count,
        }
        self._started = False

    def save(self, filepath: str):
        """保存为 JSON 文件。"""
        data = {
            'version': self.data.version,
            'timestamp': self.data.timestamp,
            'seed': self.data.seed,
            'actions': self.data.actions,
            'grid_data': getattr(self.data, 'grid_data', None),
            'initial_units': getattr(self.data, 'initial_units', []),
            'result': self.data.result,
            'total_steps': self.data.total_steps,
        }
        os.makedirs(os.path.dirname(filepath) or '.', exist_ok=True)
        with open(filepath, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        return filepath

    def load(self, filepath: str) -> 'ReplayRecorder':
        """从 JSON 文件加载录像。"""
        with open(filepath, encoding='utf-8') as f:
            raw = json.load(f)
        self.data = ReplayData(
            version=raw.get('version', 1),
            timestamp=raw.get('timestamp', ''),
            seed=raw.get('seed', 0),
            actions=raw.get('actions', []),
            result=raw.get('result', {}),
            total_steps=raw.get('total_steps', 0),
        )
        self._step_count = len(self.data.actions)
        return self


class ReplayPlayer:
    """录像回放器，逐帧推进 GameState。"""

    def __init__(self, config, unit_defs, formation_defs):
        self.config = config
        self.unit_defs = unit_defs
        self.formation_defs = formation_defs
        self.state = None
        self.actions = []
        self._index = 0

    def load_replay(self, filepath: str):
        """加载录像并初始化状态。"""
        recorder = ReplayRecorder()
        recorder.load(filepath)
        self.actions = recorder.data.actions
        self._reset_state()
        return self

    def load_actions(self, actions: List[Dict]):
        """直接加载动作列表。"""
        self.actions = actions
        self._reset_state()
        return self

    def _reset_state(self):
        from .game_state import GameState
        self.state = GameState(self.config, self.unit_defs, self.formation_defs)
        self._index = 0

    def step(self) -> Optional[Dict]:
        """回放一步。返回当前帧的动作信息，或 None（结束）。"""
        if self._index >= len(self.actions):
            return None

        act = self.actions[self._index]
        from .actions import Action, ActionType
        atype = ActionType[act['action_type']]
        action = Action(
            type=atype,
            unit_id=act.get('unit_id', '') or None,
            target_row=act.get('target_row', -1),
            target_col=act.get('target_col', -1),
            deploy_type=act.get('deploy_type', '') or None,
        )
        from .actions import apply_action
        apply_action(self.state, action)
        self._index += 1
        return act

    @property
    def progress(self) -> float:
        return self._index / max(len(self.actions), 1)

    @property
    def done(self) -> bool:
        return self._index >= len(self.actions)
