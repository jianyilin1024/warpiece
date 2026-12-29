"""
clone.py — 快速克隆 GameState（供 AI 搜索分支使用，2026-12-21）

设计：
- 地形 Grid 在模拟中只读（不修改 terrain/height），克隆可安全共享同一 Grid 引用，省去 1500 格深拷贝；
- Player/Unit/基地字典/阵型攻击计数逐项复制；Unit 状态/占据格等可变字段复制，避免分支互相污染；
- 克隆状态 log_to_global=False：战斗日志/阵型日志只写入 state 自己的列表，不污染模块级全局日志；
- 不用于正式执行状态，仅用于搜索/预测；搜索完成后只把选中的第一个动作应用到真实状态。
"""
from copy import copy

from .game_state import GameState
from .player import Player
from .unit import Unit


def clone_unit(unit: Unit) -> Unit:
    u = copy(unit)
    # 可变字段独立
    u.occupied_cells = list(getattr(unit, 'occupied_cells', []) or [])
    u.statuses = dict(getattr(unit, 'statuses', {}) or {})
    return u


def clone_state(state: GameState) -> GameState:
    new = GameState.__new__(GameState)
    # 标量/共享只读对象
    new.config = state.config
    new.unit_defs = state.unit_defs
    new.formation_defs = state.formation_defs
    new.deployment_mode = state.deployment_mode
    new.grid = state.grid  # 只读共享
    new.round = state.round
    new.phase = state.phase
    new.current_player = state.current_player
    new.preparation_player = state.preparation_player
    new.player1_ready = state.player1_ready
    new.player2_ready = state.player2_ready
    new.full_round_counter = state.full_round_counter
    new.is_daytime = state.is_daytime
    new._unit_counter = state._unit_counter
    new.allow_base_upgrade = getattr(state, 'allow_base_upgrade', True)
    new.fog_limited = bool(getattr(state, 'fog_limited', False))
    new.bridge_mode = bool(getattr(state, 'bridge_mode', False))
    new.blocked_cells = set(getattr(state, 'blocked_cells', set()))

    new.players = {}
    for pid, p in state.players.items():
        np = Player.__new__(Player)
        for k, v in p.__dict__.items():
            if k == 'units':
                continue
            setattr(np, k, v)
        np.units = [clone_unit(u) for u in p.units]
        new.players[pid] = np

    new.bases = {pid: dict(base) for pid, base in state.bases.items()}
    new.formation_attack_counts = dict(getattr(state, 'formation_attack_counts', {}) or {})
    new.combat_log = []
    new.formation_attack_log = []
    new.log_to_global = False
    return new
