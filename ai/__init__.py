# -*- coding: utf-8 -*-
"""
ai/__init__.py — AI 战斗引擎
ai/__init__.py — AI 战斗引擎（仅保留 GreedyAI）

GreedyAI — 纯贪心 AI（枚举所有移动+攻击，选最大伤害/击杀）
AIDeploymentOptimizer — 部署阶段优化。

部署阶段共用 AIDeploymentOptimizer。
"""
from typing import Dict, List, Optional, Set, Tuple
import math
import random

from sim.game_state import GameState
from sim.actions import Action, ActionType, enumerate_actions, apply_action
from sim.unit import Unit



class AIDeploymentOptimizer:
    """准备阶段 AI：简化版阵型部署。"""

    FILLER_POOL = [
        ('shield_bearer', 12, 5, 'front'),
        ('axe_warrior', 10, 6, 'mid'),
        ('strongman', 8, 4, 'mid'),
        ('spearman', 7, 8, 'front'),
        ('sword_warrior', 6, 8, 'mid'),
        ('archer', 6, 7, 'back'),
        ('crossbowman', 6, 5, 'back'),
    ]

    def __init__(self, state: GameState):
        self.state = state

    def deploy(self, acts: List[Action], pid: int) -> Optional[Action]:
        deploy_acts = [a for a in acts if a.type == ActionType.DEPLOY]
        player = self.state.players[pid]
        if not deploy_acts or player.gold < 4:
            end = [a for a in acts if a.type == ActionType.END_TURN]
            return end[0] if end else None

        enemies = self.state.players[3 - pid].alive_units
        if len(enemies) >= 3:
            ballista = [a for a in deploy_acts if a.deploy_type == 'ballista']
            if ballista and player.gold >= 32:
                return self._best_deploy_spot(ballista, enemies)

        weighted = []
        for unit_id, cost, weight, line in self.FILLER_POOL:
            if player.gold >= cost:
                matches = [a for a in deploy_acts if a.deploy_type == unit_id]
                if matches:
                    weighted.extend([(unit_id, matches, weight)] * weight)
        if weighted:
            _, matches, _ = random.choice(weighted)
            return self._best_deploy_spot(matches, enemies)

        end = [a for a in acts if a.type == ActionType.END_TURN]
        return end[0] if end else None

    def _best_deploy_spot(self, deploy_acts: List[Action],
                          enemies: List[Unit]) -> Optional[Action]:
        scored = []
        for a in deploy_acts:
            score = 0
            if enemies:
                min_dist = min(abs(a.target_row - e.row) + abs(a.target_col - e.col)
                               for e in enemies)
                score += min_dist
            mid_col = 25
            score -= abs(a.target_col - (12 if a.target_col < mid_col else 38))
            score += random.random() * 10
            scored.append((score, a))
        scored.sort(key=lambda x: -x[0])
        return scored[0][1]


# ═══════════════════════════════════════════════════════════════════
#  纯贪心 AI — 枚举所有移动+攻击，选最大伤害/击杀
# ═══════════════════════════════════════════════════════════════════

class GreedyAI:
    """纯贪心 AI。

    决策逻辑（每一步选一个动作）：
      1. 枚举当前所有 ATTACK 动作 → 选造成最大伤害/击杀的
      2. 若无 ATTACK，枚举所有 MOVE/ROTATE → 模拟后检查新攻击目标 →
         选能开启最大伤害的移动/转向
      3. 若仍无法造成伤害 → 向最近敌人移动
      4. 否则结束回合

    攻击范围严格遵循 rules.get_attack_targets() 返回的具体格子，
    覆盖所有兵种（弓箭手射线、矛兵3-4格、骑兵扇形、魔法师全图等）。

    ─── 长矛兵 (spearman) 规则 ───
    攻击范围：
      - 正交楔形阵型：每件长矛兵沿攻击方向第 3、4 格
      - 对角楔形阵型：从中心空位沿攻击方向第 2、3 格
      - 单个长矛兵：不能攻击（必须阵型才能攻击）
    楔形阵型构成：3 长矛兵 + 1 空位，同高度、不在水中
    伤害公式（阶梯伤害）：
      base = 6
      x = 阵型所有成员 moves_this_turn 之和 + 目标 moves_this_turn
      bonus = x * (x // 4 + 1)
      damage = base + bonus
      示例: x=0→6, x=1→7, x=4→10, x=8→18, x=12→30
    盾兵阻挡：路径上架起状态盾兵时，攻击被阻挡
    """

    # 长矛兵规则常量
    SPEARMAN_BASE_DAMAGE = 6
    SPEARMAN_ORTHOGONAL_RANGE = [3, 4]   # 正交攻击距离
    SPEARMAN_DIAGONAL_RANGE = [2, 3]     # 对角攻击距离
    NEED_FORMATION_TYPES = ('sword_warrior', 'civilian', 'strong_civilian',
                            'swift_civilian', 'spearman')

    def __init__(self, state: GameState):
        self.state = state

    def pick_action(self, acts: List[Action], pid: int) -> Optional[Action]:
        from sim.actions import ActionType as AT

        # ─── 1. 当前可攻击 → 选最大伤害 ───
        attack_acts = [a for a in acts if a.type == AT.ATTACK]
        if attack_acts:
            best = self._pick_max_damage_attack(attack_acts, pid)
            if best:
                return best

        # ─── 2. 枚举移动/转向 → 模拟后检查攻击机会 ───
        move_acts = [a for a in acts if a.type == AT.MOVE]
        rotate_acts = [a for a in acts if a.type == AT.ROTATE]

        best_setup = self._find_best_setup(move_acts, rotate_acts, pid)
        if best_setup:
            return best_setup

        # ─── 3. 无法造成伤害 → 向最近敌人移动 ───
        if move_acts:
            nearest = self._move_toward_nearest(move_acts, pid)
            if nearest:
                return nearest

        # ─── 4. 其他动作 / 结束回合 ───
        for t in [AT.HEAL, AT.MODE, AT.SHIELD, AT.UPGRADE, AT.END_TURN]:
            other = [a for a in acts if a.type == t]
            if other:
                return other[0]

        return acts[0] if acts else None

    # ─── 攻击选择 ───

    def _pick_max_damage_attack(self, attack_acts: List[Action],
                                 pid: int) -> Optional[Action]:
        """选最大收益攻击（击杀优先 + 动态威胁值）。"""
        scored = []
        for a in attack_acts:
            attacker = self.state.players[pid].get_unit_by_id(a.unit_id)
            target = self.state.get_unit_at(a.target_row, a.target_col)
            if not attacker or not target:
                continue

            dmg = self._estimate_damage(attacker, target)
            would_kill = dmg >= target.hp
            threat = self._estimate_threat_value(target, pid)
            # 击杀权重 + 威胁值 + 伤害
            score = (100000 if would_kill else 0) + threat * 100 + dmg * 50
            scored.append((score, a))

        if not scored:
            return None
        scored.sort(key=lambda x: -x[0])
        return scored[0][1]

    # ─── 移动/转向后攻击机会评估 ───

    def _find_best_setup(self, move_acts: List[Action],
                          rotate_acts: List[Action],
                          pid: int) -> Optional[Action]:
        """枚举所有移动和转向，模拟后检查能否攻击敌人。

        返回能造成最大伤害的 MOVE 或 ROTATE 动作。

        性能优化：
        - 只评估离敌人足够近的单位（移动后可能进入攻击范围）
        - 每单位最多评估 8 个移动候选（离敌人最近的）
        - 找到击杀动作立即返回
        """
        from sim.rules import get_attack_targets

        enemies = self.state.players[3 - pid].alive_units
        if not enemies:
            return None

        best_score = 0
        best_action = None

        # 按单位分组 MOVE 动作，每单位只保留离敌人最近的几个
        move_by_unit = {}
        for a in move_acts:
            move_by_unit.setdefault(a.unit_id, []).append(a)

        for uid, acts in move_by_unit.items():
            unit = self.state.players[pid].get_unit_by_id(uid)
            if not unit:
                continue

            cur_dist = min(abs(e.row - unit.row) + abs(e.col - unit.col)
                           for e in enemies)
            max_reach = unit.speed + max(unit.attack_range, 4) + 2
            if cur_dist > max_reach:
                continue

            acts.sort(key=lambda a: min(
                abs(e.row - a.target_row) + abs(e.col - a.target_col)
                for e in enemies))
            for a in acts[:8]:
                old_r, old_c = unit.row, unit.col
                unit.row, unit.col = a.target_row, a.target_col
                self.state._state_version = getattr(self.state, '_state_version', 0) + 1
                targets = get_attack_targets(self.state, unit)
                max_dmg = 0
                can_kill = False
                best_threat = 0
                for tr, tc, target in targets:
                    dmg = self._estimate_damage(unit, target)
                    if dmg >= target.hp:
                        can_kill = True
                    if dmg > max_dmg:
                        max_dmg = dmg
                    threat = self._estimate_threat_value(target, pid)
                    best_threat = max(best_threat, threat)
                unit.row, unit.col = old_r, old_c
                self.state._state_version = getattr(self.state, '_state_version', 0) + 1

                if max_dmg > 0:
                    score = (100000 if can_kill else 0) + best_threat * 100 + max_dmg * 50
                    if score > best_score:
                        best_score = score
                        best_action = a
                        if can_kill and best_threat >= 30:
                            return best_action

        # ── 评估 ROTATE（只评估有远程攻击能力的单位）──
        for a in rotate_acts:
            unit = self.state.players[pid].get_unit_by_id(a.unit_id)
            if not unit:
                continue
            # 只评估远程单位或需要方向的单位
            if unit.type_id not in ('archer', 'crossbowman', 'cavalry',
                                     'ballista', 'elephant_warrior',
                                     'spearman', 'mage'):
                continue
            # 预过滤：距离太远则跳过
            cur_dist = min(abs(e.row - unit.row) + abs(e.col - unit.col)
                           for e in enemies)
            if cur_dist > max(unit.attack_range, 16) + 2:
                continue

            from sim.rules import dir_from_delta
            old_dir = unit.direction
            dr = a.target_row - unit.row
            dc = a.target_col - unit.col
            new_dir = dir_from_delta(dr, dc)
            if new_dir == old_dir:
                continue
            unit.direction = new_dir
            self.state._state_version = getattr(self.state, '_state_version', 0) + 1
            targets = get_attack_targets(self.state, unit)
            max_dmg = 0
            can_kill = False
            for tr, tc, target in targets:
                dmg = self._estimate_damage(unit, target)
                if dmg >= target.hp:
                    can_kill = True
                max_dmg = max(max_dmg, dmg)
            unit.direction = old_dir
            self.state._state_version = getattr(self.state, '_state_version', 0) + 1

            if max_dmg > 0:
                score = (100000 if can_kill else 0) + max_dmg * 100
                if score > best_score:
                    best_score = score
                    best_action = a
                    if can_kill:
                        return best_action

        return best_action

    # ─── 动态威胁值评估 ───

    def _estimate_threat_value(self, target: Unit, our_pid: int) -> int:
        """动态威胁值 = 基础价值 + 对我方伤害累计 + 近身 + 残血。"""
        # 兵种基础价值（与 ComprehensiveGreedyAI 一致）
        type_val = {
            'mage': 100, 'healer': 90, 'ballista': 85,
            'knight': 80, 'elephant_warrior': 75, 'cavalry': 70,
            'knight_apprentice': 60, 'shield_bearer': 55,
            'spearman': 50, 'strong_civilian': 45, 'sword_warrior': 40,
            'axe_warrior': 35, 'archer': 30, 'crossbowman': 30,
            'thrower_civilian': 25, 'armor_destroyer': 20,
            'civilian': 10, 'swift_civilian': 10,
        }
        base = type_val.get(target.type_id, 50)
        dmg_threat = target.damage_dealt * 2
        our_units = self.state.players[our_pid].alive_units
        min_dist = min(abs(u.row - target.row) + abs(u.col - target.col)
                       for u in our_units) if our_units else 99
        proximity_bonus = max(0, 60 - min_dist * 3)
        low_hp_bonus = 50 if target.hp <= 3 else 0
        return base + dmg_threat + proximity_bonus + low_hp_bonus

    # ─── 阵型形成检测 ───

    def _would_form_formation(self, unit: Unit, row: int, col: int,
                               my_units: List[Unit]) -> bool:
        """检测移动到 (row, col) 后能否形成阵型（仅同种单位）。"""
        same_type = [u for u in my_units
                     if u.uid != unit.uid and u.type_id == unit.type_id]

        # ★ 长矛兵/战斧兵/健壮民夫→只检测 3 人楔形阵型，2 人阵无效
        if unit.type_id in ('spearman', 'axe_warrior', 'strong_civilian'):
            if len(same_type) >= 2:
                for r_off in range(-1, 2):
                    for c_off in range(-1, 2):
                        if r_off == 0 and c_off == 0:
                            continue
                        center_r, center_c = row + r_off, col + c_off
                        count = 0
                        for dr, dc in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
                            nr, nc = center_r + dr, center_c + dc
                            if nr == row and nc == col:
                                count += 1
                            else:
                                for u2 in same_type:
                                    if u2.row == nr and u2.col == nc:
                                        count += 1
                                        break
                        if count >= 3:
                            return True
            return False  # 少于 3 个同种单位 → 无法形成楔形阵

        # 其他单位：检测 2 人对角阵型
        for other in same_type:
            if abs(other.row - row) == 1 and abs(other.col - col) == 1:
                return True
        return False

    # ═══════════════════════════════════════════════════════════
    #  快速决策 — 不依赖 enumerate_actions，直接选择最佳动作
    # ═══════════════════════════════════════════════════════════

    def pick_action_fast(self, pid: int) -> Optional[Action]:
        """快速决策：跳过 enumerate_actions，直接检查攻击和移动。

        比 pick_action 快 10-50 倍，因为：
        1. 不生成全部动作列表（省去 200+ Action 对象）
        2. 攻击检查：每单位只调一次 get_attack_targets
        3. 移动检查：只检查 8 邻格，按距离选最佳 + 阵型形成奖励
        4. "移动后攻击"仅对离敌人近的单位评估
        5. 支持治疗/模式切换辅助动作
        """
        from sim.actions import Action, ActionType as AT
        from sim.rules import (get_attack_targets, get_reachable_cells,
                               get_unit_ap_cost, dir_from_delta, dir_to_delta,
                               get_healer_targets)

        DIR_TYPES = ('archer', 'crossbowman', 'cavalry', 'ballista',
                     'elephant_warrior', 'spearman', 'mage')
        player = self.state.players[pid]
        enemies = self.state.players[3 - pid].alive_units
        if not enemies:
            return Action(AT.END_TURN)

        ap = player.action_points
        done = getattr(self, '_done_units', None)

        # ── 1. 检查所有单位能否攻击 → 选最大伤害/击杀 ──
        best_atk_score = 0
        best_atk = None
        units_without_targets = []
        for unit in player.alive_units:
            if done and unit.uid in done:
                continue
            if unit.has_attacked and unit.moves_this_turn >= unit.speed:
                if done is not None:
                    done.add(unit.uid)
                continue
            if unit.has_attacked:
                continue
            targets = get_attack_targets(self.state, unit)
            if not targets and unit.type_id in DIR_TYPES:
                units_without_targets.append(unit)
            for tr, tc, target in targets:
                dmg = self._estimate_damage(unit, target)
                would_kill = dmg >= target.hp
                score = (100000 if would_kill else 0) + dmg * 100
                if score > best_atk_score:
                    best_atk_score = score
                    best_atk = Action(AT.ATTACK, unit.uid, tr, tc)
                    if would_kill:
                        return best_atk
        if best_atk:
            return best_atk

        # ── 1b. 转向检查：远程单位转向后能否攻击 ──
        for unit in units_without_targets:
            cur_dist = min(abs(e.row - unit.row) + abs(e.col - unit.col) for e in enemies)
            if cur_dist > max(unit.attack_range, 8) + 2:
                continue
            nearest = min(enemies, key=lambda e: abs(e.row - unit.row) + abs(e.col - unit.col))
            dr = nearest.row - unit.row
            dc = nearest.col - unit.col
            if dr == 0 and dc == 0:
                continue
            new_dir = dir_from_delta(dr, dc)
            if new_dir == unit.direction:
                continue
            old_dir = unit.direction
            unit.direction = new_dir
            self.state._state_version = getattr(self.state, '_state_version', 0) + 1
            targets = get_attack_targets(self.state, unit)
            unit.direction = old_dir
            self.state._state_version = getattr(self.state, '_state_version', 0) + 1
            if targets:
                nr = unit.row + (1 if dr > 0 else (-1 if dr < 0 else 0))
                nc = unit.col + (1 if dc > 0 else (-1 if dc < 0 else 0))
                return Action(AT.ROTATE, unit.uid, nr, nc)

        # ── 1c. 治疗检查：healer 治疗伤血友方 ──
        for unit in player.alive_units:
            if done and unit.uid in done:
                continue
            if unit.type_id == 'healer' and not unit.has_attacked:
                heals = get_healer_targets(self.state, unit)
                if heals:
                    # 选血量最低的友方治疗
                    best_target = min(heals, key=lambda x: x[2].hp / x[2].max_hp)
                    return Action(AT.HEAL, unit.uid,
                                  best_target[0], best_target[1],
                                  target_unit_id=best_target[2].uid)

        # ── 2. 检查移动 → 选最佳（靠近敌人+阵型形成+移动后攻击）──
        my_units = player.alive_units
        best_move_score = -1
        best_move = None
        for unit in my_units:
            if done and unit.uid in done:
                continue
            if unit.moves_this_turn >= unit.speed or unit.has_attacked:
                if unit.has_attacked and unit.moves_this_turn >= unit.speed and done is not None:
                    done.add(unit.uid)
                continue
            if getattr(unit, 'attacked_shield_this_turn', False):
                continue
            cost = get_unit_ap_cost(unit, self.state)
            if ap < cost:
                continue
            reachable = get_reachable_cells(self.state, unit)
            if not reachable:
                continue
            cur_dist = min(abs(e.row - unit.row) + abs(e.col - unit.col) for e in enemies)
            # 阵型攻击可能的范围：需阵型的单位用 speed+formation_range，其他用 attack_range
            if unit.type_id in self.NEED_FORMATION_TYPES:
                check_atk = cur_dist <= unit.speed + 8  # 比原来+2格，鼓励尽早形成阵型
            else:
                check_atk = cur_dist <= max(unit.attack_range, 4) + 2
            knight_dir_delta = None
            if unit.type_id == 'knight' and unit.direction:
                knight_dir_delta = dir_to_delta(unit.direction)

            for r, c in reachable:
                if knight_dir_delta is not None:
                    if (r - unit.row, c - unit.col) != knight_dir_delta:
                        continue
                new_dist = min(abs(e.row - r) + abs(e.col - c) for e in enemies)
                # 靠近奖励：需阵型的单位更需要抱团接近
                approach_weight = 200 if unit.type_id in self.NEED_FORMATION_TYPES else 100
                score = (cur_dist - new_dist) * approach_weight

                # ★ 阵型引力加分：同种单位越近越容易形成阵型
                if unit.type_id in self.NEED_FORMATION_TYPES:
                    same_type = [u for u in my_units
                                 if u.uid != unit.uid and u.type_id == unit.type_id]
                    same_nearby = sum(1 for u2 in same_type
                                      if abs(u2.row - r) + abs(u2.col - c) <= 2)
                    if same_nearby >= 1:
                        score += same_nearby * 1500

                # ★ 阵型形成奖励（形成完整阵型则更高）
                if self._would_form_formation(unit, r, c, my_units):
                    score += 3000

                # ★ 反击死亡检测：曼哈顿距离估算（快速，考虑阵型单位 4 格范围）
                danger_penalty = 0
                for e in enemies:
                    d = abs(e.row - r) + abs(e.col - c)
                    effective_range = (max(e.attack_range, 4)
                                       if e.type_id in self.NEED_FORMATION_TYPES
                                       else e.attack_range)
                    if d <= effective_range:
                        est = self._estimate_damage(e, unit)
                        if est >= unit.hp:
                            danger_penalty += 50000
                        else:
                            danger_penalty += est * 15
                if danger_penalty > unit.hp * 8:
                    danger_penalty *= 2
                score -= danger_penalty

                if check_atk:
                    old_r, old_c = unit.row, unit.col
                    unit.row, unit.col = r, c
                    self.state._state_version = getattr(self.state, '_state_version', 0) + 1
                    targets = get_attack_targets(self.state, unit)
                    max_dmg = 0
                    can_kill = False
                    for tr, tc, target in targets:
                        dmg = self._estimate_damage(unit, target)
                        if dmg >= target.hp:
                            can_kill = True
                        max_dmg = max(max_dmg, dmg)
                    unit.row, unit.col = old_r, old_c
                    self.state._state_version = getattr(self.state, '_state_version', 0) + 1
                    if max_dmg > 0:
                        atk_score = (100000 if can_kill else 0) + max_dmg * 100
                        if atk_score > score:
                            score = atk_score

                if score > best_move_score:
                    best_move_score = score
                    best_move = Action(AT.MOVE, unit.uid, r, c)
                    if score >= 100000:
                        return best_move

        if best_move and best_move_score > 0:
            return best_move

        # ── 3. 模式切换：骑兵/盾兵（最后手段）──
        for unit in player.alive_units:
            if done and unit.uid in done:
                continue
            if unit.has_attacked:
                continue
            if unit.type_id == 'cavalry':
                return Action(AT.MODE, unit.uid)
            if unit.type_id == 'shield_bearer' and unit.shield_mode != 'broken':
                return Action(AT.SHIELD, unit.uid)

        # ── 4. 无有用动作 → 结束回合 ──
        return Action(AT.END_TURN)

    # ─── 向最近敌人移动 ───

    def _move_toward_nearest(self, move_acts: List[Action],
                              pid: int) -> Optional[Action]:
        """选择使单位最接近最近敌人的移动（阵型单位额外考虑抱团）。"""
        enemies = self.state.players[3 - pid].alive_units
        if not enemies:
            return None

        player = self.state.players[pid]
        my_units = player.alive_units

        scored = []
        for a in move_acts:
            unit = self.state.players[pid].get_unit_by_id(a.unit_id)
            if not unit:
                continue
            cur_min = min(abs(e.row - unit.row) + abs(e.col - unit.col)
                          for e in enemies)
            new_min = min(abs(e.row - a.target_row) + abs(e.col - a.target_col)
                          for e in enemies)
            score = (cur_min - new_min) * 100

            # ★ 阵型单位：退路时也考虑接近同种单位
            if unit.type_id in ('spearman', 'axe_warrior', 'strong_civilian'):
                same_type = [u for u in my_units
                             if u.uid != unit.uid and u.type_id == unit.type_id]
                same_nearby = sum(1 for u2 in same_type
                                  if abs(u2.row - a.target_row) + abs(u2.col - a.target_col) <= 2)
                score += same_nearby * 2000

            score += random.random()
            scored.append((score, a))

        if not scored:
            return None
        scored.sort(key=lambda x: -x[0])
        if scored[0][0] > 0:
            return scored[0][1]
        return None

    # ─── 伤害估算（不修改状态） ───

    def _estimate_damage(self, attacker: Unit, target: Unit) -> int:
        """估算攻击伤害（与 resolve_attack 一致但不修改状态）。

        覆盖所有伤害规则：
        - 护甲穿透 / 无视护甲
        - 盾兵保护减伤
        - 骑士首次受击免疫
        - 战斧兵阵型/单兵伤害差异
        - 矛兵楔形阵型阶梯伤害公式: 6 + x*(x//4+1)
        """
        # 骑士首次受击免疫
        if target.first_attack_immunity:
            return 0

        # 基础伤害（与 resolve_attack 一致）
        base_damage = attacker.damage
        if attacker.type_id == 'axe_warrior':
            from sim.formations import has_formation
            if has_formation(self.state, attacker):
                base_damage = 12
            else:
                base_damage = 8
        elif attacker.type_id == 'spearman':
            # 长矛兵阶梯伤害：必须在楔形阵型中才能攻击
            from sim.formations import get_unit_formation
            fm = get_unit_formation(self.state, attacker)
            if fm and 'wedge' in fm.get('id', ''):
                # x = 阵型所有成员移动距离之和 + 目标移动距离
                fm_moves = sum(p.moves_this_turn for p in fm['pieces'])
                target_moves = target.moves_this_turn
                x = fm_moves + target_moves
                # 阶梯伤害公式: base + x * (x//4 + 1)
                base_damage = self.SPEARMAN_BASE_DAMAGE + x * (x // 4 + 1)
            else:
                # 无阵型的长矛兵无法攻击
                return 0

        pen = attacker.armor_penetration
        ignore_armor = (attacker.magic_attack or
                        target.type_id == 'mage' or
                        attacker.type_id == 'axe_warrior')

        # 盾兵保护减伤
        shield_reduction = self._check_shield_protection(target)
        base_damage = max(0, base_damage - shield_reduction)

        # 护甲计算（与 Unit.take_damage 一致）
        if ignore_armor:
            effective_armor = 0
        else:
            effective_armor = max(0, target.effective_armor - pen)

        actual_damage = max(0, base_damage - effective_armor)
        return actual_damage

    def _check_shield_protection(self, target: Unit) -> int:
        """盾兵保护减伤（与 rules._check_shield_protection 一致）。"""
        for friend in self.state.players[target.player].alive_units:
            if (friend.type_id == 'shield_bearer'
                    and friend.shield_mode != 'broken'):
                dr = abs(friend.row - target.row)
                dc = abs(friend.col - target.col)
                if dr + dc <= 1:
                    return 4 if friend.shield_mode == 'erected' else 2
        return 0


# ═══════════════════════════════════════════════════════════════════
#  综合贪心 AI v2 — 战损比最大化
# ═══════════════════════════════════════════════════════════════════


# ═══════════════════════════════════════════════════════════════════
#  AI 注册表（2026-12-21）：原始贪心 / 修复版贪心 / 战术 AI（默认）
# ═══════════════════════════════════════════════════════════════════
_ORIGINAL_GREEDY_ALIASES = ('greedy', 'original', 'original_greedy', 'greedy_original')
_FIXED_GREEDY_ALIASES = ('greedy_fixed', 'fixed_greedy', 'improved_greedy', 'improved', 'fixed')
_TACTICAL_ALIASES = ('tactical', 'advanced', 'tactical_v3', 'default')


def create_ai(name, state, **kwargs):
    """按名称创建 AI 实例。

    - greedy / original：原始 GreedyAI（保留为对照组，代码逻辑不改；仅共享已修复的合法动作枚举/状态隔离）；
    - greedy_fixed / improved_greedy：ImprovedGreedyAI（修复后的贪心对照）；
    - tactical（默认）：TacticalAI（效用 + 束搜索 + 反击预测）。
    """
    key = str(name or 'tactical').strip().lower()
    if key in _ORIGINAL_GREEDY_ALIASES:
        return GreedyAI(state)
    # 支持按先手/后手分别指定权重档案：{'P1': {...}, 'P2': {...}}（键也可为 1/2）
    w = kwargs.get('weights')
    if isinstance(w, dict) and any(str(k).upper() in ('P1', 'P2', '1', '2') and isinstance(v, dict) for k, v in w.items()):
        wb = {}
        for k, v in w.items():
            kk = str(k).upper().replace('P', '')
            if kk in ('1', '2') and isinstance(v, dict):
                wb[int(kk)] = dict(v)
        kwargs = dict(kwargs)
        kwargs.pop('weights', None)
        kwargs['weights_by_player'] = wb
    from .search import ImprovedGreedyAI, TacticalAI
    if key in _FIXED_GREEDY_ALIASES:
        return ImprovedGreedyAI(state, **kwargs)
    return TacticalAI(state, **kwargs)

# 顶层导出（供 from ai import TacticalAI / ImprovedGreedyAI 使用；search 内对 GreedyAI 采用延迟导入）
from .search import TacticalAI, ImprovedGreedyAI  # noqa: E402
