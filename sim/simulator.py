"""
simulator.py — Gym 风格环境

接口:
  env = WarPieceEnv()
  obs = env.reset()
  obs, reward, done, info = env.step(action_index)
  env.close()

动作: 离散动作空间 (N,) 其中 N 是当前合法动作数量（变长）。
观察: (H, W, C) 多通道网格编码。
"""
from typing import Any, Dict, List, Optional, Tuple
import numpy as np

from .config import GameConfig, UnitDef, FormationDef
from .game_state import GameState
from .actions import (
    ActionType, Action, enumerate_actions, index_to_action,
    apply_action, action_to_index
)


class WarPieceEnv:
    """War Piece 强化学习环境 (单玩家视角)。"""

    def __init__(self, render: bool = False, recorder: Optional['ReplayRecorder'] = None,
                 deployment_mode: bool = False, use_advanced_ai: bool = True,
                 map_file: Optional[str] = None,
                 ai_players: Optional[Dict[int, str]] = None,
                 ai_time_budget_ms: float = 120.0, ai_kwargs: Optional[Dict] = None):
        self.config = GameConfig.load()
        self.unit_defs = UnitDef.load_all()
        self.formation_defs = FormationDef.load_all()
        self._render = render
        self.state: Optional[GameState] = None
        self._action_list: List[Action] = []
        self._player_id = 1
        self._recorder = recorder
        self._deployment_mode = deployment_mode
        self._use_advanced_ai = use_advanced_ai
        self._combat_ai = None
        self._deploy_ai = None
        self._battle_move_limit = {}
        self._map_file = map_file
        self._ai_players = ai_players or {}  # {1: 'greedy', 2: 'advanced'}
        self._ai_time_budget_ms = float(ai_time_budget_ms)
        self._ai_kwargs = dict(ai_kwargs or {})

    def reset(self) -> np.ndarray:
        """重置游戏，返回初始观察。"""
        self.state = GameState(self.config, self.unit_defs, self.formation_defs,
                               deployment_mode=self._deployment_mode)
        if self._map_file:
            from .map_loader import load_map, apply_map_to_state
            map_data = load_map(self._map_file)
            apply_map_to_state(self.state, map_data, self.unit_defs)
        self._action_list = enumerate_actions(self.state)
        if self._recorder:
            self._recorder.start(self)
        return self._encode()

    def step(self, action_idx: int) -> Tuple[np.ndarray, float, bool, Dict]:
        """
        执行一步动作。
        自动处理对手的回合（对手使用简单策略）。
        返回: (observation, reward, done, info)
        """
        if self.state is None:
            raise RuntimeError('环境需要 reset()')

        reward = 0.0
        info = {}
        action = index_to_action(action_idx, self._action_list)

        # 执行前保存状态
        prev_hp = self._total_hp(self._player_id)
        prev_enemy_hp = self._total_hp(3 - self._player_id)

        # 执行动作
        success = apply_action(self.state, action)
        info['success'] = success
        if self._recorder and success:
            self._recorder.record(action, self.state, self._player_id)

        # 自动处理对手回合直到轮到玩家
        self._auto_opponent()

        # 奖励计算
        curr_hp = self._total_hp(self._player_id)
        curr_enemy_hp = self._total_hp(3 - self._player_id)
        hp_gain = curr_hp - prev_hp
        enemy_hp_loss = prev_enemy_hp - curr_enemy_hp
        if hp_gain > 0:   reward += hp_gain * 0.1
        if enemy_hp_loss > 0: reward += enemy_hp_loss * 0.3

        if action.type == ActionType.ATTACK:
            target = self.state.get_unit_at(action.target_row, action.target_col)
            if target is None:
                reward += 2.0
        if action.type == ActionType.END_TURN:
            reward -= 0.1

        self._action_list = enumerate_actions(self.state)
        winner = self.state.get_winner()
        done = winner is not None
        if done:
            if winner == self._player_id:
                reward += 50.0
            elif winner == 0:
                reward += 0.0  # 平局
            else:
                reward -= 50.0

        if done and self._recorder:
            self._recorder.finish(winner, self.state.round)

        info['winner'] = winner
        info['action_count'] = len(self._action_list)
        return self._encode(), reward, done, info

    def _finish_recorder(self, winner, rounds):
        """安全结束录制。"""
        rec = getattr(self, '_recorder', None)
        if rec:
            rec.finish(winner, rounds)

    def auto_play_full(self, max_steps: int = 0, fast_mode: bool = False) -> Tuple[int, int]:
        """全自动 AI 自对弈（双方都用 AI 策略），直到游戏结束。
        Returns: (steps, winner)
        fast_mode=True 时跳过 enumerate_actions，AI 直接决策（快 10-50x）。
        """
        self._fast_mode = fast_mode
        steps = 0
        while True:
            winner = self.state.get_winner()
            if winner is not None:
                self._finish_recorder(winner, self.state.round)
                return steps, winner
            if max_steps and steps >= max_steps:
                self._finish_recorder(0, self.state.round)
                return steps, 0

            if fast_mode and self.state.phase != 'preparation':
                # 快速模式：战斗阶段不调 enumerate_actions
                pid = self.state.current_player
                self._ai_battle(None, pid)
            else:
                acts = enumerate_actions(self.state)
                if not acts:
                    break
                pid = (self.state.preparation_player if self.state.phase == 'preparation'
                       else self.state.current_player)
                if self.state.phase == 'preparation':
                    self._ai_preparation(acts, pid)
                else:
                    self._ai_battle(acts, pid)
            steps += 1
        winner = self.state.get_winner() or 0
        self._finish_recorder(winner, self.state.round if self.state else 0)
        return steps, winner

    def _auto_opponent(self):
        """AI 对手策略，自动处理对手回合，直到轮到玩家。"""
        from .actions import ActionType as AT
        while True:
            winner = self.state.get_winner()
            if winner is not None:
                return
            if (self.state.phase == 'preparation'
                    and self.state.preparation_player == self._player_id):
                return
            if (self.state.phase == 'battle'
                    and self.state.current_player == self._player_id):
                return

            acts = enumerate_actions(self.state)
            if not acts:
                break

            pid = (self.state.preparation_player if self.state.phase == 'preparation'
                   else self.state.current_player)

            if self.state.phase == 'preparation':
                self._ai_preparation(acts, pid)
            else:
                self._ai_battle(acts, pid)

    def _ai_apply(self, action):
        """AI 执行动作并记录到 replay（仅记录成功动作）。"""
        from .actions import apply_action
        success = apply_action(self.state, action)
        if self._recorder and success:
            pid = (self.state.preparation_player if self.state.phase == 'preparation'
                   else self.state.current_player)
            self._recorder.record(action, self.state, pid)
        return success

    def _ai_preparation(self, acts, pid):
        """准备阶段 AI 部署（共享 AIDeploymentOptimizer）。"""
        from ai import AIDeploymentOptimizer
        action = AIDeploymentOptimizer(self.state).deploy(acts, pid)
        if action:
            self._ai_apply(action)

    def _ai_battle(self, acts, pid):
        """战斗阶段 AI：按 ai_players[pid] 分派（默认原始 GreedyAI fast path）。

        策略名：greedy/original（原始贪心）；greedy_fixed/improved（修复版贪心）；
        tactical/advanced（TacticalAI：效用+束搜索+反击预测）。
        """
        from ai import GreedyAI, create_ai
        name = None
        if isinstance(self._ai_players, dict):
            name = self._ai_players.get(pid, self._ai_players.get(str(pid)))
        name = str(name or 'greedy').strip().lower()
        if name in ('greedy', 'original', 'original_greedy'):
            if not hasattr(self, '_greedy_ai') or self._greedy_ai is None:
                self._greedy_ai = GreedyAI(self.state)
            else:
                self._greedy_ai.state = self.state
            self._ai_battle_full_turn_fast(self._greedy_ai, pid)
            return
        # 新算法：逐动作调用 pick_action（与真实 JS 桥接每步请求一次一致）
        kwargs = dict(self._ai_kwargs)
        if name in ('greedy_fixed', 'fixed_greedy', 'improved', 'improved_greedy', 'fixed'):
            ai = create_ai('greedy_fixed', self.state, **kwargs)
        else:
            kwargs.setdefault('time_budget_ms', self._ai_time_budget_ms)
            ai = create_ai('tactical', self.state, **kwargs)
        self._ai_battle_generic(ai, pid)

    def _ai_battle_generic(self, ai, pid: int, max_actions: int = 80):
        """通用 AI 回合执行：每次只让 AI 返回第一个动作，执行后重新枚举/重新规划，直到 END_TURN。"""
        from .actions import Action, ActionType as AT
        from .rules import COMBAT_LOG  # noqa: F401
        ended = False
        for _ in range(max_actions):
            if self.state.get_winner() is not None:
                return
            if self.state.phase != 'battle' or self.state.current_player != pid:
                return
            acts = enumerate_actions(self.state)
            if not acts:
                break
            end_action = next((a for a in acts if a.type == AT.END_TURN), None)
            try:
                action = ai.pick_action(acts, pid)
            except Exception:
                action = end_action
            if action is None or action.type == AT.END_TURN:
                if end_action is not None:
                    self._ai_apply(end_action)
                ended = True
                return
            ok = self._ai_apply(action)
            if not ok:
                break
            # 某些动作（治疗/回合结束）后胜者可能已确定
            if self.state.get_winner() is not None:
                return
        if not ended:
            end_action = None
            for a in enumerate_actions(self.state):
                if a.type == AT.END_TURN:
                    end_action = a
                    break
            if end_action is not None and self.state.phase == 'battle' and self.state.current_player == pid:
                self._ai_apply(end_action)

    def _ai_battle_full_turn_fast(self, ai, pid):
        """快速模式：一次处理整个回合，逐单位决策。

        逐单位处理而非全局搜索：每个单位依次执行攻击→转向→移动，
        每次 pick_action_fast 只评估当前单位（其余标记为 done），
        比全局搜索快 10-50 倍。
        """
        from .actions import Action, ActionType as AT
        player = self.state.players[pid]
        all_uids = {u.uid for u in player.alive_units}

        for unit in list(player.alive_units):
            if self.state.get_winner() is not None:
                return
            if not unit.alive:
                continue
            # 只让 AI 考虑当前单位
            ai._done_units = all_uids - {unit.uid}
            max_moves = min(unit.speed + 3, 8)
            for _ in range(max_moves):
                if self.state.get_winner() is not None:
                    return
                if not unit.alive:
                    break
                if unit.has_attacked and unit.moves_this_turn >= unit.speed:
                    break
                # 🛡️ 防御性检查：如果单位已经攻击过，跳过避免任何路径的二次攻击
                if unit.has_attacked:
                    break
                action = ai.pick_action_fast(pid)
                if action is None or action.type == AT.END_TURN:
                    break
                success = self._ai_apply(action)
                # 防御性标记：攻击成功后标记，防止 apply_action 路径外的二次攻击
                if success and action.type == AT.ATTACK:
                    unit.has_attacked = True
                if not success:
                    break
        # 结束回合
        self._ai_apply(Action(AT.END_TURN))

    def get_valid_actions(self) -> np.ndarray:
        """
        返回当前合法动作的 mask / one-hot 指示。
        由于动作空间是变长的，返回一个全 1 数组（所有列出的动作都合法）。
        """
        return np.ones(len(self._action_list), dtype=np.float32)

    def action_masks(self) -> Optional[List[bool]]:
        """SB3 兼容的 action mask。"""
        return [True] * len(self._action_list)

    def _encode(self) -> np.ndarray:
        return self.state.encode_observation()

    def _total_hp(self, player: int) -> float:
        return sum(u.hp for u in self.state.players[player].alive_units)

    def close(self):
        self.state = None
