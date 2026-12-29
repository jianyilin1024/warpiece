"""
actions.py — 完整 RL 动作空间

动作类型：
  MOVE    (unit_id → target_r, target_c)
  ATTACK  (unit_id → target_r, target_c)
  END_TURN
  DEPLOY  (unit_type_id → row, col) — 准备阶段
  UPGRADE (升级大营)
  HEAL    (治疗师 → 目标)
  MODE    (切换骑兵形态)
  SHIELD  (切换盾牌模式)
  TRAINING_CAMP (六芒星创建训练营)
"""
from dataclasses import dataclass
from enum import IntEnum
from typing import Dict, List, Optional, Tuple
import numpy as np

from .game_state import GameState
from .rules import (
    get_reachable_cells, get_attack_targets,
    get_healer_targets, resolve_attack, can_attack, move_unit,
    dir_from_delta, get_unit_ap_cost,
)


class ActionType(IntEnum):
    MOVE = 0
    ATTACK = 1
    END_TURN = 2
    DEPLOY = 3
    NOOP = 4
    HEAL = 5
    UPGRADE = 6
    MODE = 7
    SHIELD = 8
    TRAINING_CAMP = 9
    ROTATE = 10


@dataclass
class Action:
    type: ActionType
    unit_id: Optional[str] = None
    target_row: int = -1
    target_col: int = -1
    deploy_type: Optional[str] = None
    target_unit_id: Optional[str] = None   # 治疗目标


ACTION_NAMES = ['MOVE', 'ATTACK', 'END_TURN', 'DEPLOY', 'NOOP',
                'HEAL', 'UPGRADE', 'MODE', 'SHIELD', 'TRAINING_CAMP', 'ROTATE']


def enumerate_actions(state: GameState) -> List[Action]:
    """枚举当前玩家所有合法动作。"""
    actions: List[Action] = []

    if state.phase == 'preparation':
        return _prep_actions(state)

    # 战斗阶段
    player = state.get_current_player_obj()
    ap = player.action_points

    for unit in player.alive_units:
        if getattr(unit, 'is_structure', False):
            continue
        cost = _unit_ap_cost(unit, state)
        if ap < cost:
            continue

        # 移动（每回合可移动多步，受 speed 限制）
        # 2026-12-21 修复：已攻击 / 攻击过盾牌的单位不能再移动；这些非法动作不再枚举。
        can_move_after_attack = not unit.has_attacked and not getattr(unit, 'attacked_shield_this_turn', False)
        if can_move_after_attack and unit.moves_this_turn < unit.speed:
            reachable = get_reachable_cells(state, unit)
            for r, c in reachable:
                actions.append(Action(ActionType.MOVE, unit.uid, r, c))

        # 转向（不移动地改变方向）
        if can_move_after_attack and unit.moves_this_turn < unit.speed:
            for dr, dc in [(-1,-1),(-1,0),(-1,1),(0,-1),(0,1),(1,-1),(1,0),(1,1)]:
                nr, nc = unit.row + dr, unit.col + dc
                if not state.is_in_bounds(nr, nc):
                    continue
                old_dir = unit.direction or 'right'
                new_dir = dir_from_delta(dr, dc)
                if new_dir != old_dir:
                    actions.append(Action(ActionType.ROTATE, unit.uid, nr, nc))

        # 攻击 / 治疗
        if not unit.has_attacked:
            # 治疗师特殊处理
            if unit.type_id == 'healer':
                heals = get_healer_targets(state, unit)
                for r, c, target in heals:
                    actions.append(Action(ActionType.HEAL, unit.uid, r, c,
                                         target_unit_id=target.uid))
            else:
                targets = get_attack_targets(state, unit)
                for r, c, _ in targets:
                    actions.append(Action(ActionType.ATTACK, unit.uid, r, c))

        # 骑兵切换形态
        if unit.type_id == 'cavalry' and not unit.has_attacked and unit.moves_this_turn < unit.speed:
            actions.append(Action(ActionType.MODE, unit.uid))

        # 盾兵切换模式
        if unit.type_id == 'shield_bearer' and not unit.has_attacked and not getattr(unit, 'used_shield_this_turn', False):
            actions.append(Action(ActionType.SHIELD, unit.uid))

    # 升级大营（仅在基地时可用）
    base = state.bases.get(state.current_player)
    if getattr(state, 'allow_base_upgrade', True) and base and base['level'] < base['max_level']:
        cost = state.config.upgrade_cost_day1 if state.round <= 1 else state.config.upgrade_cost_after_day1
        if player.can_afford(cost):
            actions.append(Action(ActionType.UPGRADE))

    actions.append(Action(ActionType.END_TURN))
    if not actions:
        actions.append(Action(ActionType.NOOP))
    return actions


def _prep_actions(state: GameState) -> List[Action]:
    """准备阶段的动作（部署 + 跳过）。"""
    actions = []
    pp = state.preparation_player
    player = state.players[pp]
    for row in range(state.config.grid_height):
        for col in range(state.config.grid_width):
            if not state.can_deploy(pp, row, col):
                continue
            for uid, udef in state.unit_defs.items():
                if player.can_afford(udef.base_price):
                    # 象兵上限
                    if uid == 'elephant_warrior':
                        cnt = sum(1 for u in state.players[pp].alive_units
                                  if u.type_id == 'elephant_warrior')
                        if cnt >= state.config.elephant_limit:
                            continue
                    actions.append(Action(ActionType.DEPLOY, deploy_type=uid,
                                          target_row=row, target_col=col))
    actions.append(Action(ActionType.END_TURN))
    if not actions:
        actions.append(Action(ActionType.NOOP))
    return actions


def apply_action(state: GameState, action: Action) -> bool:
    """执行动作，修改 state。"""
    # 任何动作前递增状态版本：攻击目标/阵型检测缓存随版本隔离失效
    state._state_version = getattr(state, '_state_version', 0) + 1
    if action is None:
        return False
    if action.type == ActionType.END_TURN:
        state.end_turn()
        return True
    if action.type == ActionType.NOOP:
        return False

    if action.type == ActionType.DEPLOY:
        return state.place_unit(action.deploy_type, state.preparation_player,
                                action.target_row, action.target_col) is not None

    if action.type == ActionType.UPGRADE:
        return state.upgrade_base(state.current_player)

    unit = state.get_current_player_obj().get_unit_by_id(action.unit_id)
    if unit is None:
        return False

    if action.type == ActionType.MOVE:
        return move_unit(state, unit, action.target_row, action.target_col)

    if action.type == ActionType.MODE:
        # 切换骑兵形态：按 JS cavalry_manager.toggleCavalryMode 语义——
        # 未移动过按首次移动扣 AP 并计 1 步；不直接封锁本回合攻击（可切远程/近战）。
        if unit.type_id != 'cavalry' or unit.has_attacked:
            return False
        max_moves = unit.speed + getattr(unit, 'extra_moves', 0)
        if unit.moves_this_turn >= max_moves:
            return False
        cost = get_unit_ap_cost(unit, state)
        pobj = state.players[unit.player]
        if pobj.action_points < cost - 1e-9:
            return False
        pobj.action_points = max(0.0, pobj.action_points - cost)
        unit.cavalry_mode = 'archer' if unit.cavalry_mode == 'melee' else 'melee'
        unit.moves_this_turn += 1
        unit.has_moved = True
        return True

    if action.type == ActionType.SHIELD:
        if unit.type_id == 'shield_bearer' and unit.shield_mode != 'broken':
            unit.shield_mode = 'erected' if unit.shield_mode == 'raised' else 'raised'
            unit.has_attacked = True
            unit.used_shield_this_turn = True
            return True
        return False

    if action.type == ActionType.HEAL:
        if unit.type_id != 'healer' or unit.has_attacked:
            return False
        target = state.get_current_player_obj().get_unit_by_id(action.target_unit_id)
        if target is None or target.hp >= target.max_hp:
            return False
        # 与 JS healer_manager.executeAttack 对齐：1 AP、治疗 6
        pobj = state.players[unit.player]
        if pobj.action_points < 1.0 - 1e-9:
            return False
        pobj.action_points = max(0.0, pobj.action_points - 1.0)
        heal_amt = 6
        target.hp = min(target.max_hp, target.hp + heal_amt)
        unit.has_attacked = True
        return True

    if action.type == ActionType.ROTATE:
        # 转向不移动：设置单位面向目标方位；与 JS movementManager.changeDirection 对齐——
        # 占用一次移动次数（受 speed 限制），首次转向按首次移动扣 AP（不是免费无限转向）。
        if unit.has_attacked or getattr(unit, 'attacked_shield_this_turn', False) or unit.moves_this_turn >= unit.speed:
            return False
        dr = action.target_row - unit.row
        dc = action.target_col - unit.col
        if dr == 0 and dc == 0:
            return False
        from .rules import dir_from_delta
        new_dir = dir_from_delta(dr, dc)
        if new_dir == unit.direction:
            return False
        cost = get_unit_ap_cost(unit, state)
        pobj = state.players[unit.player]
        if cost > 0 and pobj.action_points < cost - 1e-9:
            return False
        if unit.type_id == 'elephant_warrior':
            nr, nc = unit.row + dr, unit.col + dc
            if not state.is_in_bounds(nr, nc):
                return False
            occ = state.get_unit_at(nr, nc)
            if occ and occ.uid != unit.uid and occ.alive:
                return False
        if cost > 0:
            pobj.action_points = max(0.0, pobj.action_points - cost)
        unit.direction = new_dir
        if unit.type_id == 'elephant_warrior':
            # 身躯随朝向重算（JS updateOccupiedCells / calculateOccupiedCells）
            unit.occupied_cells = [(unit.row, unit.col), (unit.row + dr, unit.col + dc)]
        unit.moves_this_turn += 1
        unit.has_moved = True
        return True

    if action.type == ActionType.ATTACK:
        if unit.has_attacked or unit.current_cooldown > 0:
            return False
        # 床弩每次攻击消耗 6 金币
        if unit.type_id == 'ballista':
            player_obj = state.players[unit.player]
            if not player_obj.spend_gold(6):
                return False
        enemy = state.get_unit_at(action.target_row, action.target_col)
        if enemy is None or not can_attack(state, unit, action.target_row,
                                            action.target_col):
            return False
        resolve_attack(state, unit, enemy)
        unit.has_attacked = True
        # 记录阵型攻击
        if unit.type_id in ('sword_warrior', 'spearman', 'axe_warrior'):
            from .formations import get_unit_formation, record_formation_attack
            fm = get_unit_formation(state, unit)
            if fm:
                record_formation_attack(unit.player, state.round, fm['id'], state)
        # 冷却
        if unit.attack_cooldown > 0:
            unit.current_cooldown = unit.attack_cooldown
        # 移除死亡
        for p in [1, 2]:
            state.players[p].remove_dead()
        return True

    return False


def _unit_ap_cost(unit, state=None) -> float:
    """行动点消耗：阵型共享折扣，骑兵/骑士半价。"""
    from .rules import get_unit_ap_cost
    return get_unit_ap_cost(unit, state)


def action_to_index(action: Action, action_list: List[Action]) -> int:
    for i, a in enumerate(action_list):
        if (a.type == action.type and a.unit_id == action.unit_id
                and a.target_row == action.target_row
                and a.target_col == action.target_col
                and a.deploy_type == action.deploy_type
                and a.target_unit_id == action.target_unit_id):
            return i
    return 0


def index_to_action(idx: int, action_list: List[Action]) -> Action:
    if 0 <= idx < len(action_list):
        return action_list[idx]
    return Action(type=ActionType.NOOP)
