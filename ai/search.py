"""
ai/search.py — 改良贪心 + 多步束搜索 + 敌方反击预测（2026-12-21）

类：
- ImprovedGreedyAI：修复后的贪心对照组（只用合法动作、实际伤害估算、目标价值、阵型/反击风险）；
- TacticalAI：方案主算法——效用评估 + 束搜索（默认深度 3 / 束宽 6 / 每层候选 10）+ 敌方反击预测；
  时间上限到达时立即返回当前最佳合法动作；异常时回退 ImprovedGreedyAI。

约束：
- 搜索只在 clone_state 上进行，不修改真实状态；每个克隆分支的阵型攻击次数/日志独立；
- 返回的永远是原始合法动作列表中的动作（或 END_TURN）；执行第一个动作后由调用方重新读取真实状态再规划；
- 不使用战争迷雾外信息：桥接层只传 AI 可见敌军，搜索只基于传入状态。
"""
import time
from collections import deque
from typing import Dict, List, Optional, Tuple

from sim.actions import Action, ActionType as AT, enumerate_actions, apply_action
from sim.clone import clone_state
from sim.rules import (get_attack_targets, get_reachable_cells, get_unit_ap_cost,
                       dir_from_delta, dir_to_delta)

from .evaluation import (DEFAULT_WEIGHTS, DEFAULT_PLAYER_WEIGHTS, estimate_attack_damage, evaluate_state,
                         formation_signals, unit_value, get_weights, winner_for_search)

DIRS8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
WEDGE_TYPES = ('spearman', 'axe_warrior', 'strong_civilian')
TRADITIONAL_TYPES = ('sword_warrior', 'civilian', 'strong_civilian', 'swift_civilian')


def action_signature(a: Action):
    return (int(a.type), a.unit_id, int(a.target_row), int(a.target_col), a.deploy_type, a.target_unit_id)


def _find_action(acts, sig):
    for a in acts or []:
        if action_signature(a) == sig:
            return a
    return None


def _quick_damage(state, attacker, target) -> int:
    """候选排序用轻量伤害粗估（不做盾/阵型全检测；精确值由束评估与真实结算负责）。"""
    if attacker is None or target is None or getattr(target, 'first_attack_immunity', False):
        return 0
    base = int(getattr(attacker, 'damage', 0) or 0)
    if attacker.type_id == 'axe_warrior':
        base = 8
    if getattr(attacker, 'magic_attack', False) or target.type_id == 'mage' or attacker.type_id == 'axe_warrior':
        armor = 0
    else:
        armor = max(0, int(getattr(target, 'effective_armor', 0) or 0) - int(getattr(attacker, 'armor_penetration', 0) or 0))
    return max(0, base - armor)


class ImprovedGreedyAI:
    """修复后的贪心 AI（强于原版但仍是单步贪心，作为 Tactical 的对照）。

    与原版 GreedyAI 的区别：
    - 只用合法动作（已修复的 enumerate_actions；不会选已攻击后非法移动/转向）；
    - 伤害用与实际结算一致的 estimate_attack_damage；目标按 unit_value 价值而非硬编码类型表；
    - 移动评估包含地形/高度、阵型潜能、真实可达攻击（含 AP 预算）；不随机、不使用非法动作；
    - 有治疗/骑兵切形态/盾兵立盾的有限合理辅助；不为了刷动作切换。
    """

    def __init__(self, state, weights=None, **kwargs):
        self.state = state
        self.weights = get_weights(weights)

    def _valid_action(self, action) -> bool:
        """以克隆实打实应用一次验证合法性（过滤阵型批量移动/朝向等枚举后仍可能失败的动作）。"""
        if action is None:
            return False
        try:
            c = clone_state(self.state)
            return bool(apply_action(c, action))
        except Exception:
            return False

    def pick_action(self, acts: Optional[List[Action]], pid: int) -> Optional[Action]:
        acts = acts if acts is not None else enumerate_actions(self.state)
        if not acts:
            return None
        state = self.state
        player = state.players[pid]

        # 1) 攻击：击杀 + 实际伤害 + 目标价值；按 AP 效率/反击风险略调
        attack_scored = []
        for a in acts:
            if a.type != AT.ATTACK:
                continue
            attacker = player.get_unit_by_id(a.unit_id)
            target = state.get_unit_at(a.target_row, a.target_col)
            if not attacker or not target or not target.alive:
                continue
            dmg = estimate_attack_damage(state, attacker, target)
            if dmg <= 0:
                continue
            val = unit_value(target, state)
            kill = dmg >= target.hp
            score = (9000.0 if kill else 0.0) + val * (1.2 if kill else 0.55) + dmg * 1.0
            # 攻击正在威胁我方高价值单位的敌人略有加成
            if target.type_id in ('healer', 'mage', 'ballista', 'archer', 'crossbowman'):
                score += 2.0
            attack_scored.append((score, a))
        if attack_scored:
            attack_scored.sort(key=lambda x: -x[0])
            for _sc, a in attack_scored:
                if self._valid_action(a):
                    return a

        # 2) 治疗：优先把高价值/残血友方拉回安全线（治疗 6）
        heal_scored = []
        for a in acts:
            if a.type != AT.HEAL:
                continue
            healer = player.get_unit_by_id(a.unit_id)
            target = player.get_unit_by_id(a.target_unit_id)
            if not healer or not target:
                continue
            missing = max(0, target.max_hp - target.hp)
            if missing <= 0:
                continue
            score = min(6, missing) * 1.2 + unit_value(target, state) * 0.12
            if target.hp <= target.max_hp * 0.5:
                score += 3.0
            heal_scored.append((score, a))
        if heal_scored:
            heal_scored.sort(key=lambda x: -x[0])
            # 治疗师满血/低收益时，如果还有更好攻击动作会已在上面返回；否则治疗仍值得
            for _sc, a in heal_scored:
                if self._valid_action(a):
                    return a

        # 3) 移动：优先“移动后能攻击”，否则靠近/结阵/避险
        dist = _distance_map(state, pid)
        enemies = state.players[3 - pid].alive_units
        move_scored = []
        per_unit = {}
        for a in acts:
            if a.type != AT.MOVE:
                continue
            unit = player.get_unit_by_id(a.unit_id)
            if not unit:
                continue
            score = self._move_quick_score(state, pid, unit, a.target_row, a.target_col, dist, enemies)
            # 移动后实际可攻击收益（临时移动，安全还原）
            old_r, old_c = unit.row, unit.col
            unit.row, unit.col = a.target_row, a.target_col
            state._state_version = getattr(state, '_state_version', 0) + 1
            try:
                targets = get_attack_targets(state, unit)
                best_atk = 0.0
                for r, c, t in targets:
                    dmg = estimate_attack_damage(state, unit, t)
                    if dmg <= 0:
                        continue
                    val = unit_value(t, state)
                    kill = dmg >= t.hp
                    best_atk = max(best_atk, (5000.0 if kill else 0.0) + val * (1.0 if kill else 0.4) + dmg)
                if best_atk > 0:
                    score += best_atk + 8.0
            finally:
                unit.row, unit.col = old_r, old_c
                state._state_version = getattr(state, '_state_version', 0) + 1
            entry = (score, a)
            move_scored.append(entry)
            cur = per_unit.get(a.unit_id)
            if cur is None or score > cur:
                per_unit[a.unit_id] = score
        if move_scored:
            move_scored.sort(key=lambda x: -x[0])
            # 只选正收益/至少不送死的移动；如果全部为负，退回结束
            for sc, a in move_scored:
                if sc <= 0.05:
                    break
                if self._valid_action(a):
                    return a

        # 4) 转向：仅当转向后能立即攻击且收益明显
        rotate_scored = []
        for a in acts:
            if a.type != AT.ROTATE:
                continue
            unit = player.get_unit_by_id(a.unit_id)
            if not unit:
                continue
            old_dir = unit.direction
            dr, dc = a.target_row - unit.row, a.target_col - unit.col
            new_dir = dir_from_delta(dr, dc)
            if new_dir == old_dir:
                continue
            old_occ = list(getattr(unit, 'occupied_cells', []) or []) if unit.type_id == 'elephant_warrior' else None
            unit.direction = new_dir
            if old_occ is not None:
                # 象兵朝向与身躯绑定：临时转体必须同时换方向格（否则会按旧身躯格误判射程）
                unit.occupied_cells = [(unit.row, unit.col), (unit.row + dr, unit.col + dc)]
            state._state_version = getattr(state, '_state_version', 0) + 1
            try:
                targets = get_attack_targets(state, unit)
                score = 0.0
                for r, c, t in targets:
                    dmg = estimate_attack_damage(state, unit, t)
                    if dmg <= 0:
                        continue
                    val = unit_value(t, state)
                    kill = dmg >= t.hp
                    score = max(score, (3000.0 if kill else 0.0) + val * (0.8 if kill else 0.3) + dmg)
            finally:
                unit.direction = old_dir
                if old_occ is not None:
                    unit.occupied_cells = old_occ
                state._state_version = getattr(state, '_state_version', 0) + 1
            if score > 0:
                rotate_scored.append((score, a))
        if rotate_scored:
            rotate_scored.sort(key=lambda x: -x[0])
            for _sc, a in rotate_scored:
                if self._valid_action(a):
                    return a

        # 5) 有限的辅助：骑兵切远程（有目标时）、盾兵立盾保后排（周围有友军时）
        for a in acts:
            if a.type == AT.MODE:
                unit = player.get_unit_by_id(a.unit_id)
                if unit and unit.type_id == 'cavalry' and unit.cavalry_mode == 'melee':
                    # 仅当远程形态能立即攻击到目标时切换
                    old_mode = unit.cavalry_mode
                    unit.cavalry_mode = 'archer'
                    state._state_version = getattr(state, '_state_version', 0) + 1
                    try:
                        if get_attack_targets(state, unit):
                            if self._valid_action(a):
                                return a
                    finally:
                        unit.cavalry_mode = old_mode
                        state._state_version = getattr(state, '_state_version', 0) + 1
        for a in acts:
            if a.type == AT.SHIELD:
                unit = player.get_unit_by_id(a.unit_id)
                if unit and unit.type_id == 'shield_bearer' and getattr(unit, 'shield_mode', 'raised') == 'raised':
                    mates = [u for u in player.alive_units if u is not unit and abs(u.row - unit.row) + abs(u.col - unit.col) <= 1]
                    if mates and self._valid_action(a):
                        return a

        # 6) 否则结束回合
        for a in acts:
            if a.type == AT.END_TURN:
                return a
        return acts[0] if acts else None

    def _move_quick_score(self, state, pid, unit, nr, nc, dist, enemies) -> float:
        """移动候选基础分：靠近敌人（含绕障距离）、高度、阵型/保护、不过度送死。"""
        player = state.players[pid]
        cur_cell = state.grid.get(unit.row, unit.col)
        new_cell = state.grid.get(nr, nc)
        cur_d = dist[unit.row][unit.col] if dist else abs(unit.row - nr)
        new_d = dist[nr][nc] if dist else cur_d
        score = 0.0
        if not enemies:
            # 视野内没有敌人（雾战/残局最后单位躲出视野）：不能因为“到敌人距离”全是 INF 就原地
            # END_TURN 罚站（公共 BUG av68：AI 仅剩一个看不到敌人的 archer，永远待机，玩家误以为
            # AI 已全灭却未获胜）。无可见敌人时向敌方半场/中路搜索推进，保持侦察与接战。
            try:
                mid_col = (state.config.grid_width - 1) / 2.0
                mid_row = (state.config.grid_height - 1) / 2.0
                adv_cur = (unit.col - mid_col) if pid == 1 else (mid_col - unit.col)
                adv_new = (nc - mid_col) if pid == 1 else (mid_col - nc)
                score += (adv_new - adv_cur) * 2.2
                score += (abs(unit.row - mid_row) - abs(nr - mid_row)) * 0.35
            except Exception:
                pass
            return score
        if new_d < cur_d:
            score += (cur_d - new_d) * 2.6
        elif new_d > cur_d:
            score -= (new_d - cur_d) * 0.9
        # 地形/高度
        if cur_cell and new_cell:
            score += (new_cell.height - cur_cell.height) * 0.35
            if new_cell.terrain == 'water' and new_cell.height <= -2:
                score -= 0.8
        # 阵型/同类凝聚力/保护
        score += _local_formation_bonus(state, pid, unit, nr, nc)
        # 被敌人立即攻击的粗估风险
        risk = 0.0
        for e in enemies:
            d = abs(e.row - nr) + abs(e.col - nc)
            eff_range = max(1, int(getattr(e, 'attack_range', 1) or 1))
            if e.type_id in WEDGE_TYPES or e.type_id in ('sword_warrior', 'civilian', 'swift_civilian'):
                eff_range = max(eff_range, 4)
            if d <= eff_range:
                dmg = _quick_damage(state, e, unit)
                risk += dmg * 0.22 + (unit_value(unit, state) * 0.04 if dmg >= unit.hp else 0.0)
            elif d <= eff_range + 2:
                risk += 0.15
        score -= risk
        return score


class TacticalAI:
    """效用 + 束搜索 + 敌方反击预测。

    pick_action(acts, pid) 每次返回**第一个**要执行的动作；后续动作由调用方应用后重新规划。
    """

    def __init__(self, state, time_budget_ms: float = 800.0, max_depth: int = 3,
                 beam_width: int = 6, branch_limit: int = 10,
                 enemy_response_actions: int = 2, weights=None, weights_by_player=None,
                 node_budget: int = 30, **kwargs):
        self.state = state
        self.time_budget_ms = float(time_budget_ms)
        self.max_depth = max(1, int(max_depth))
        self.beam_width = max(1, int(beam_width))
        self.branch_limit = max(2, int(branch_limit))
        self.enemy_response_actions = max(0, int(enemy_response_actions))
        self.node_budget = max(6, int(node_budget))
        # 权重档案：显式单套 weights（对照/搜索）或按先手 P1 / 后手 P2 的 weights_by_player；
        # 都未提供时使用 evaluation.DEFAULT_PLAYER_WEIGHTS（空则回落 DEFAULT_WEIGHTS）。
        if isinstance(weights, dict) and any(str(k).upper() in ('P1', 'P2', '1', '2') and isinstance(v, dict) for k, v in weights.items()):
            wb = {}
            for k, v in weights.items():
                kk = str(k).upper().replace('P', '')
                if kk in ('1', '2') and isinstance(v, dict):
                    wb[int(kk)] = dict(v)
            weights_by_player = wb
            weights = None
        self._explicit_single = dict(weights) if isinstance(weights, dict) else None
        self._weights_by_player = None
        if isinstance(weights_by_player, dict):
            self._weights_by_player = {int(k): dict(v) for k, v in weights_by_player.items() if isinstance(v, dict)}
        self.weights = get_weights(weights)
        # 默认让搜索统一比较所有方案；prefer_kills=True 时直接确定性补刀（可配置，自对弈默认关闭）
        self.prefer_kills = bool(kwargs.get('prefer_kills', False))
        self.last_stats = {}
        self._step_dist = None  # 单次决策内共享的地形距离场（敌方位置在我方回合不变）

    # ── 主入口 ──
    def pick_action(self, acts: Optional[List[Action]], pid: int) -> Optional[Action]:
        start = time.perf_counter()
        self.last_stats = {'nodes': 0, 'expansions': 0, 'finalists': 0, 'fallback': False, 'reason': '',
                           'elapsed_ms': 0.0, 'timed_out': False, 'node_cap_reached': False}
        acts = acts if acts is not None else enumerate_actions(self.state)
        if not acts:
            return None
        self._select_weights(pid)
        end_action = next((a for a in acts if a.type == AT.END_TURN), None)
        try:
            budget_s = self.time_budget_ms / 1000.0
            # 确定性优先：以固定节点配额（按深度分配）限制束搜索规模，使同等局面下决策可复现；
            # 时间预算只作为异常慢机/极端局面的紧急护栏（约 2.5×预算），正常不会触发。
            emergency_deadline = start + max(0.03, budget_s * 2.5)
            root = self.state
            if root.current_player != pid:
                root = clone_state(root)
                root.current_player = pid
            root_acts = acts
            try:
                self._step_dist = _distance_map(root, pid)
            except Exception:
                self._step_dist = None
            root_cands = self._candidates(root, pid, self.branch_limit, root_acts)
            if not root_cands:
                return end_action or acts[0]
            # 确认击杀优先：若存在合法击杀攻击，直接选择价值最高/最危险目标的击杀（与修复版贪心一致的
            # 确定性战术纪律，避免搜索在“可补刀”时因威胁/站位微差犹豫；价值/目标按统一 eval 权重）。
            kill_act = self._best_killing_attack(root, pid, root_acts) if self.prefer_kills else None
            if kill_act is not None:
                self.last_stats.update({'nodes': 0, 'expansions': 0, 'finalists': 0, 'forced': 'killing_blow',
                                        'elapsed_ms': round((time.perf_counter() - start) * 1000, 2)})
                self._step_dist = None
                return kill_act

            visited = {self._state_key(root, pid)}
            finalists = [(self._heuristic(root, pid), [], root, None)]  # (h, plan, state_after_plan, first_sig)
            # 根节点每个首动作的“单步实际执行”计划（下一步真实会结算到的局面）。
            # 深层计划启发式可能更高，但连续执行后可能过度前压/被反击；终评同时比较单步与深层方案，
            # 避免“深层计划终评更差 → 干脆 END_TURN 不行动”的僵局（优势/残局不追击）。
            depth0_single: Dict[object, tuple] = {}
            beam = [(root, [])]
            nodes = 0
            emergency = False
            # 按深度分配节点配额：根 10 + 二层 12 + 三层 8（总 ≤ node_budget；可由参数覆盖）
            if self.node_budget >= 40:
                depth_alloc = [10, 16, 12, 8]
            elif self.node_budget >= 30:
                depth_alloc = [10, 12, 8]
            else:
                depth_alloc = [10, max(4, self.node_budget - 10)]

            for depth in range(self.max_depth):
                if not beam or nodes >= self.node_budget:
                    break
                if time.perf_counter() >= emergency_deadline:
                    emergency = True
                    break
                next_level = []
                depth_cap = depth_alloc[depth] if depth < len(depth_alloc) else 4
                depth_cap = min(depth_cap, self.node_budget - nodes)
                if depth == 0:
                    candidates_for = root_cands
                    branch = len(root_cands)
                else:
                    branch = min(self.branch_limit, 4 if depth == 1 else (3 if depth == 2 else 2))
                    candidates_for = None
                added = 0
                for (node_state, plan) in beam:
                    if added >= depth_cap or nodes >= self.node_budget:
                        break
                    cands = candidates_for if candidates_for is not None else self._candidates(node_state, pid, branch)
                    for action in cands:
                        if added >= depth_cap or nodes >= self.node_budget:
                            break
                        if time.perf_counter() >= emergency_deadline:
                            emergency = True
                            break
                        child = clone_state(node_state)
                        try:
                            ok = apply_action(child, action)
                        except Exception:
                            ok = False
                        if not ok:
                            continue
                        nodes += 1
                        added += 1
                        child_plan = plan + [action]
                        h = self._heuristic(child, pid)
                        sig_first = action_signature(child_plan[0])
                        finalists.append((h, child_plan, child, sig_first))
                        next_level.append((h, child, child_plan))
                        if depth == 0:
                            sig0 = action_signature(action)
                            old0 = depth0_single.get(sig0)
                            if old0 is None or h > old0[0] + 1e-12:
                                depth0_single[sig0] = (h, child_plan, child, sig0)
                    if emergency:
                        break
                if emergency or not next_level:
                    break
                # 确定性排序：只按 (-h)，Python 稳定排序保持候选生成顺序
                next_level.sort(key=lambda x: -x[0])
                selected = []
                seen_here = set()
                for h, child, plan in next_level:
                    key = self._state_key(child, pid)
                    if key in seen_here:
                        continue
                    seen_here.add(key)
                    selected.append((child, plan))
                    if len(selected) >= self.beam_width:
                        break
                beam = selected

            # ── 终选：对根节点的每个合法候选首动作取 heuristic 最高的计划，统一做反击预测后重评 ──
            best_by_first: Dict[object, Tuple[float, list, object, Optional[tuple]]] = {}
            for h, plan, st, sig_first in finalists:
                if not plan or sig_first is None:
                    continue
                old = best_by_first.get(sig_first)
                if old is None or h > old[0] + 1e-12:
                    best_by_first[sig_first] = (h, plan, st, sig_first)
            # ── 终评池 = 停止 + 每个根首动作的单步真实计划 + 少量启发式最优的深层计划 ──
            # 单步计划先评估（任何软超时下都完整比较每个首动作的真实一步收益），深层计划随后评估；
            # 深层计划若在终评胜出，说明连续动作（两步连杀、先组阵再打等）确实优于立即结算。
            single_entries = []
            for a in root_cands:
                sig = action_signature(a)
                s_ent = depth0_single.get(sig)
                if s_ent is not None:
                    single_entries.append(s_ent)
                else:
                    try:
                        c = clone_state(root)
                        if apply_action(c, a):
                            single_entries.append((self._heuristic(c, pid), [a], c, sig))
                    except Exception:
                        pass
            deep_entries = []
            for sig, ent in sorted(best_by_first.items(), key=lambda kv: -kv[1][0]):
                if ent[1] and len(ent[1]) > 1:
                    deep_entries.append(ent)
            deeps_keep = max(0, self.beam_width - 2)
            chosen = []
            seen_chosen = set()
            stop_h, stop_plan, stop_state, _ = finalists[0]
            chosen.append((stop_h, stop_plan, stop_state, None))
            for ent in single_entries:
                key = (ent[3], tuple(action_signature(x) for x in ent[1]))
                if key not in seen_chosen:
                    chosen.append(ent); seen_chosen.add(key)
            for ent in deep_entries[:deeps_keep]:
                key = (ent[3], tuple(action_signature(x) for x in ent[1]))
                if key not in seen_chosen:
                    chosen.append(ent); seen_chosen.add(key)

            best_final = None  # (score, plan)
            self.last_stats['finalists'] = len(chosen)
            for h, plan, st, sig_first in chosen:
                # 仅极端慢机（>2.5×预算且已有基线）才截断；正常路径全部根候选计划均被终评 → 决策可复现
                if best_final is not None and time.perf_counter() >= emergency_deadline * 2.0:
                    emergency = True
                    break
                score = self._evaluate_plan_with_response(root, plan, pid, st)
                # 终局方案不加“更长计划”奖励：所有胜利都是 ±10000，必须优先选择最短斩杀路径
                # （否则会出现先绕一步再攻击也能赢 → 首步选 MOVE，真实执行时白耗移动/AP）。
                terminal = abs(score) >= 9000.0
                if plan and not terminal:
                    # 非终局主动性/破僵加成：优先攻击，并小幅鼓励在均势时推进而非原地结束。
                    score += 0.008 * sum(1 for a in plan if a.type == AT.ATTACK) + 0.002 * len(plan)
                # 同分：非终局分数高者；终局同分取更短计划（立即斩杀）
                if (best_final is None or score > best_final[0] + 1e-12
                        or (abs(score - best_final[0]) <= 1e-12 and len(plan) < len(best_final[1]))):
                    best_final = (score, plan)

            self.last_stats['nodes'] = nodes
            self.last_stats['expansions'] = len(finalists)
            self.last_stats['timed_out'] = bool(emergency)
            self.last_stats['node_cap_reached'] = bool(nodes >= self.node_budget)
            error = None
            try:
                if best_final is None:
                    raise RuntimeError('search produced no finalist')
                plan = best_final[1]
                if plan:
                    chosen_action = plan[0]
                    orig = _find_action(root_acts, action_signature(chosen_action))
                    if orig is not None:
                        self.last_stats['elapsed_ms'] = round((time.perf_counter() - start) * 1000, 2)
                        self._step_dist = None
                        return orig
                self.last_stats['elapsed_ms'] = round((time.perf_counter() - start) * 1000, 2)
                self._step_dist = None
                return end_action or acts[0]
            finally:
                self._step_dist = None
        except Exception as exc:
            self.last_stats['fallback'] = True
            self.last_stats['reason'] = f'{type(exc).__name__}: {exc}'
            self.last_stats['elapsed_ms'] = round((time.perf_counter() - start) * 1000, 2)
            self._step_dist = None
            try:
                fb = ImprovedGreedyAI(self.state, weights=self.weights).pick_action(acts, pid)
                return fb if fb is not None else (end_action or acts[0])
            except Exception:
                return end_action or acts[0]

    # ── 启发式 ──
    def _select_weights(self, pid: int) -> None:
        """按当前执子方选择权重档案：显式按方 > 显式单套 > 默认按方 > 默认。"""
        try:
            ipid = int(pid)
        except Exception:
            ipid = 1
        if self._weights_by_player and ipid in self._weights_by_player:
            w = dict(DEFAULT_WEIGHTS); w.update(self._weights_by_player[ipid])
            self.weights = get_weights(w)
        elif self._explicit_single is not None:
            self.weights = get_weights(self._explicit_single)
        else:
            # 默认：按己方阵容/先后手选择权重档案（profiles.py；显式参数优先）
            try:
                from .profiles import weights_for_state
                w = weights_for_state(self.state, ipid)
            except Exception:
                w = dict(DEFAULT_WEIGHTS)
                if isinstance(DEFAULT_PLAYER_WEIGHTS, dict):
                    w.update(DEFAULT_PLAYER_WEIGHTS.get(ipid, {}) or {})
            self.weights = get_weights(w)

    def _best_killing_attack(self, state, pid: int, acts):
        """在合法动作中寻找可立即击杀的攻击；按目标价值/关键角色/伤害排序。"""
        try:
            player = state.players[pid]
            best = None
            best_score = -1.0
            for a in acts:
                if a.type != AT.ATTACK:
                    continue
                attacker = player.get_unit_by_id(a.unit_id)
                target = state.get_unit_at(a.target_row, a.target_col)
                if attacker is None or target is None or not target.alive:
                    continue
                dmg = estimate_attack_damage(state, attacker, target)
                if dmg <= 0 or dmg < target.hp:
                    continue
                score = unit_value(target, state) * 1.6 + dmg * 0.25
                if target.type_id in ('healer', 'mage', 'ballista', 'knight', 'cavalry'):
                    score += 12.0
                # 优先让价值高/受威胁的敌人被击杀；同分按动作签名稳定排序
                if score > best_score + 1e-12:
                    best_score = score
                    best = a
            return best
        except Exception:
            return None

    def _heuristic(self, state, pid: int) -> float:
        return evaluate_state(state, pid, self.weights)

    def _evaluate_plan_with_response(self, root_state, plan, pid: int, end_state=None) -> float:
        """模拟我方计划 → 结算我方回合 → 让贪心 AI 预测敌方 1~K 个反击动作 → 重新评估。"""
        try:
            if end_state is None:
                work = clone_state(root_state)
                for a in plan:
                    if not apply_action(work, a):
                        return -1e9
            else:
                work = clone_state(end_state)
            # 阵型攻击等单位可能在 apply_action 中被移除；检查终局
            w = winner_for_search(work, pid)
            if w is not None:
                return 10000.0 if w == pid else (-10000.0 if w != 0 else 0.0)
            # 结算我方回合（把对手放进下一回合 AP/阵型重置状态）
            if work.current_player == pid:
                end_a = Action(AT.END_TURN)
                if not apply_action(work, end_a):
                    return self._heuristic(work, pid)
                w = winner_for_search(work, pid)
                if w is not None:
                    return 10000.0 if w == pid else (-10000.0 if w != 0 else 0.0)
            # 敌方反击预测：在不超时的前提下模拟对手最有威胁的即时反击。
            # 旧实现每次对每个终选计划都重新运行完整 GreedyAI.pick_action_fast（10+ 单位时可达数百 ms，
            # 会远超预算并导致搜索降级）；改为贪心式反击提取：按“击杀/目标价值/预计伤害”排序的实际合法
            # ATTACK 动作（仍走真实攻击范围/冷却/已攻击状态），逐个应用最多 enemy_response_actions 个。
            # 敌方尚未进入射程的推进/布阵威胁由 evaluation.threat 的潜在威胁项继续计入。
            if self.enemy_response_actions > 0 and work.current_player == (3 - pid):
                enemy_pid = 3 - pid
                try:
                    from .threat import best_counter_actions
                    preds = best_counter_actions(work, enemy_pid, max_actions=self.enemy_response_actions * 2)
                except Exception:
                    preds = []
                applied = 0
                for pred in preds:
                    if applied >= self.enemy_response_actions:
                        break
                    if winner_for_search(work, pid) is not None:
                        break
                    try:
                        ok = apply_action(work, pred)
                    except Exception:
                        ok = False
                    if ok:
                        applied += 1
            w = winner_for_search(work, pid)
            if w is not None:
                return 10000.0 if w == pid else (-10000.0 if w != 0 else 0.0)
            return evaluate_state(work, pid, self.weights)
        except Exception:
            return self._heuristic(end_state if end_state is not None else root_state, pid)

    # ── 候选生成（快速评分/筛选） ──
    def _candidates(self, state, pid: int, limit: Optional[int] = None,
                    acts: Optional[List[Action]] = None) -> List[Action]:
        limit = limit or self.branch_limit
        acts = acts if acts is not None else enumerate_actions(state)
        if not acts:
            return []
        player = state.players[pid]
        enemies = state.players[3 - pid].alive_units
        dist = self._step_dist
        if dist is None:
            dist = _distance_map(state, pid)
        # 一次候选生成内共享占位表，避免每个候选移动反复 O(N) 查询 get_unit_at
        occ = {}
        for p in (1, 2):
            for u in state.players[p].alive_units:
                occ[(u.row, u.col)] = u

        attacks = []
        heals = []
        moves_by_unit: Dict[str, list] = {}
        rotates = []
        aux = []
        for a in acts:
            t = a.type
            if t == AT.ATTACK:
                attacker = player.get_unit_by_id(a.unit_id)
                target = state.get_unit_at(a.target_row, a.target_col)
                if not attacker or not target or not target.alive:
                    continue
                dmg = estimate_attack_damage(state, attacker, target)
                if dmg <= 0:
                    continue
                val = unit_value(target, state)
                kill = dmg >= target.hp
                score = (60.0 if kill else 0.0) + dmg * 1.2 + val * (0.75 if kill else 0.25)
                if target.type_id in ('healer', 'mage', 'ballista'):
                    score += 1.5
                attacks.append((score, a))
            elif t == AT.HEAL:
                healer = player.get_unit_by_id(a.unit_id)
                target = player.get_unit_by_id(a.target_unit_id)
                if not healer or not target:
                    continue
                missing = max(0, target.max_hp - target.hp)
                if missing < 2:
                    continue
                score = min(6, missing) * 1.1 + unit_value(target, state) * 0.10 + (3.0 if target.hp <= target.max_hp * 0.5 else 0.0)
                heals.append((score, a))
            elif t == AT.MOVE:
                unit = player.get_unit_by_id(a.unit_id)
                if not unit:
                    continue
                score = self._move_candidate_score(state, pid, unit, a.target_row, a.target_col, dist, enemies, occ)
                moves_by_unit.setdefault(a.unit_id, []).append((score, a))
            elif t == AT.ROTATE:
                unit = player.get_unit_by_id(a.unit_id)
                if not unit:
                    continue
                # 只有攻击方向受朝向影响的兵种才值得单独转向；阵型/通用近战/法师/治疗转向不改变目标集合
                # 仅纳入“转向可立即开启攻击”且收益高的远程/方向兵种；斧兵等近战加入会挤占移动/阵型候选，
                # 训练集对照显示会降低步战强度（vanguard 12→9 胜），故保持原集合（由移动与阵型/包抄处理近战）。
                if unit.type_id not in ('archer', 'crossbowman', 'elephant_warrior', 'cavalry', 'thrower_civilian'):
                    continue
                dr, dc = a.target_row - unit.row, a.target_col - unit.col
                new_dir = dir_from_delta(dr, dc)
                if new_dir == unit.direction:
                    continue
                old_dir = unit.direction
                old_occ = list(getattr(unit, 'occupied_cells', []) or []) if unit.type_id == 'elephant_warrior' else None
                unit.direction = new_dir
                if old_occ is not None:
                    unit.occupied_cells = [(unit.row, unit.col), (unit.row + dr, unit.col + dc)]
                state._state_version = getattr(state, '_state_version', 0) + 1
                try:
                    targets = get_attack_targets(state, unit)
                    score = 0.0
                    for r, c, tgt in targets:
                        dmg = estimate_attack_damage(state, unit, tgt)
                        if dmg <= 0:
                            continue
                        val = unit_value(tgt, state)
                        kill = dmg >= tgt.hp
                        score = max(score, (40.0 if kill else 0.0) + dmg + val * (0.5 if kill else 0.15))
                finally:
                    unit.direction = old_dir
                    if old_occ is not None:
                        unit.occupied_cells = old_occ
                    state._state_version = getattr(state, '_state_version', 0) + 1
                if score > 0:
                    rotates.append((score, a))
            elif t == AT.MODE:
                unit = player.get_unit_by_id(a.unit_id)
                if unit and unit.type_id == 'cavalry':
                    # 仅在能提升即时攻击/接近时纳入
                    aux.append((0.4, a))
            elif t == AT.SHIELD:
                unit = player.get_unit_by_id(a.unit_id)
                if unit and unit.type_id == 'shield_bearer':
                    mates = [u for u in player.alive_units if u is not unit and abs(u.row - unit.row) + abs(u.col - unit.col) <= 1 and u.type_id in ('archer', 'crossbowman', 'mage', 'healer')]
                    if mates:
                        aux.append((1.2 + 0.4 * len(mates), a))
            # UPGRADE/TRAINING_CAMP 不进入战术候选（对当前战斗无直接价值，避免浪费金币/节奏）

        # 每单位保留最佳 2 个移动；先保证每个可移动单位都有 1 个候选（避免部分单位永远被挤掉），
        # 再用各单位第二候选补位；都按分数排序。
        first_moves = []
        second_moves = []
        for uid, arr in moves_by_unit.items():
            arr.sort(key=lambda x: -x[0])
            first_moves.append(arr[0])
            second_moves.extend(arr[1:2])
        first_moves.sort(key=lambda x: -x[0])
        second_moves.sort(key=lambda x: -x[0])
        move_pool = first_moves + second_moves

        attacks.sort(key=lambda x: -x[0])
        heals.sort(key=lambda x: -x[0])
        rotates.sort(key=lambda x: -x[0])

        out = []
        seen = set()

        def add(a):
            sig = action_signature(a)
            if sig not in seen:
                seen.add(sig)
                out.append(a)

        # 候选配额：攻击最多 3~4 个；治疗最多 1；移动主体；转向/辅助少量
        max_atk = min(len(attacks), max(2, limit // 3))
        for _, a in attacks[:max_atk]:
            add(a)
        for _, a in heals[:1]:
            add(a)
        # 能立即开启攻击的转向优先于普通移动（远程/象兵/骑兵转向后本回合仍可攻击）
        for _, a in rotates[:2]:
            if len(out) >= limit:
                break
            add(a)
        # 移动：至少覆盖各类型/高收益移动；按分数取
        for _, a in move_pool:
            if len(out) >= limit:
                break
            add(a)
        for _, a in aux[:1]:
            if len(out) >= limit:
                break
            add(a)
        # 保证有足够候选：如果移动少（如只剩攻击目标被地形阻挡），用全部攻击/治疗补齐
        for _, a in attacks[max_atk:]:
            if len(out) >= limit:
                break
            add(a)
        return out

    def _move_candidate_score(self, state, pid, unit, nr, nc, dist, enemies, occ=None) -> float:
        cur_cell = state.grid.get(unit.row, unit.col)
        new_cell = state.grid.get(nr, nc)
        cur_d = dist[unit.row][unit.col] if dist else 99
        new_d = dist[nr][nc] if dist else 99
        score = 0.0
        if new_d < cur_d:
            score += (cur_d - new_d) * 2.4
        elif new_d > cur_d:
            score -= (new_d - cur_d) * 1.0
        if cur_cell and new_cell:
            score += (new_cell.height - cur_cell.height) * 0.35
            if new_cell.terrain == 'water' and new_cell.height <= -2:
                score -= 0.7
        # 阵型/同类/保护潜能
        score += _local_formation_bonus(state, pid, unit, nr, nc, occ)
        # 进入敌方射程的粗估（轻量；完整威胁由束评估处理）
        risk = 0.0
        for e in enemies:
            d = abs(e.row - nr) + abs(e.col - nc)
            eff_range = max(1, int(getattr(e, 'attack_range', 1) or 1))
            if e.type_id in WEDGE_TYPES or e.type_id in ('sword_warrior', 'civilian', 'swift_civilian'):
                eff_range = max(eff_range, 4)
            if d <= eff_range:
                dmg = _quick_damage(state, e, unit)
                risk += dmg * 0.20
                if dmg >= unit.hp:
                    risk += unit_value(unit, state) * 0.045
            elif d <= eff_range + 2:
                risk += 0.12
        score -= risk
        # 鼓励高价值/残血单位优先撤离（当危险时向远离最近敌人方向）
        if unit.hp <= unit.max_hp * 0.45:
            cur_min = min((abs(e.row - unit.row) + abs(e.col - unit.col) for e in enemies), default=99)
            new_min = min((abs(e.row - nr) + abs(e.col - nc) for e in enemies), default=99)
            if new_min > cur_min:
                score += (new_min - cur_min) * 0.5
        return score

    def _state_key(self, state, pid: int) -> tuple:
        units = []
        for p in (1, 2):
            for u in state.players[p].alive_units:
                units.append((u.uid, u.type_id, p, u.row, u.col, u.hp, u.has_attacked,
                              u.moves_this_turn, u.direction, getattr(u, 'shield_mode', ''),
                              getattr(u, 'cavalry_mode', ''), getattr(u, 'current_cooldown', 0),
                              getattr(u, 'attacked_shield_this_turn', False)))
        units.sort()
        fac = tuple(sorted(getattr(state, 'formation_attack_counts', {}).items()))
        return (state.current_player, state.round, round(float(state.players[1].action_points), 2),
                round(float(state.players[2].action_points), 2), tuple(units), fac)


# ── 公共辅助：到最近敌人的 BFS 距离（考虑高度差/可通行，用于绕障）──
def _distance_map(state, pid: int):
    """从敌方所有单位出发做 BFS（忽略单位占位、尊重高度差≤1），得到每格到最近敌人的步数。"""
    try:
        h = state.config.grid_height
        w = state.config.grid_width
        enemies = state.players[3 - pid].alive_units
        INF = 999
        dist = [[INF] * w for _ in range(h)]
        if not enemies:
            return dist
        dq = deque()
        for e in enemies:
            if 0 <= e.row < h and 0 <= e.col < w and dist[e.row][e.col] != 0:
                dist[e.row][e.col] = 0
                dq.append((e.row, e.col))
        while dq:
            r, c = dq.popleft()
            d0 = dist[r][c]
            base_h = state.grid.get(r, c).height if state.grid.get(r, c) else 0
            for dr, dc in DIRS8:
                nr, nc = r + dr, c + dc
                if nr < 0 or nr >= h or nc < 0 or nc >= w:
                    continue
                if dist[nr][nc] != INF:
                    continue
                cell = state.grid.get(nr, nc)
                nh = cell.height if cell else 0
                if abs(nh - base_h) > 1:
                    continue
                dist[nr][nc] = d0 + 1
                dq.append((nr, nc))
        return dist
    except Exception:
        return None


def _local_formation_bonus(state, pid: int, unit, nr: int, nc: int, occ=None) -> float:
    """局部阵型潜能（不调用重型检测）：楔形完整/差一步、传统对角、同种凝聚力、盾兵保护。"""
    score = 0.0
    try:
        player = state.players[pid]
        ut = unit.type_id
        if occ is None:
            occ = {}
            for p in (1, 2):
                for u in state.players[p].alive_units:
                    occ[(u.row, u.col)] = u
        mates = [u for u in player.alive_units if u.uid != unit.uid and u.type_id == ut]
        if ut in WEDGE_TYPES:
            for dr, dc in DIRS8:
                cr, cc = nr + dr, nc + dc
                if not state.is_in_bounds(cr, cc):
                    continue
                if (cr, cc) in occ:
                    continue
                cnt = 0
                for dr2, dc2 in DIRS8:
                    rr, cc2 = cr + dr2, cc + dc2
                    if rr == nr and cc2 == nc:
                        cnt += 1
                        continue
                    o = occ.get((rr, cc2))
                    if o is not None and o.alive and o.player == pid and o.type_id == ut and o.uid != unit.uid:
                        cnt += 1
                if cnt >= 3:
                    score = max(score, 3.4)
                elif cnt == 2:
                    score = max(score, 0.72)
            if mates:
                old_min = min(max(abs(unit.row - m.row), abs(unit.col - m.col)) for m in mates)
                new_min = min(max(abs(nr - m.row), abs(nc - m.col)) for m in mates)
                score += (old_min - new_min) * 0.36
        elif ut in TRADITIONAL_TYPES:
            old_adj = any(abs(unit.row - m.row) == 1 and abs(unit.col - m.col) == 1 for m in mates)
            new_adj = any(abs(nr - m.row) == 1 and abs(nc - m.col) == 1 for m in mates)
            if new_adj and not old_adj:
                score += 1.5
            elif old_adj and not new_adj:
                score -= 0.9
            if mates:
                old_min = min(max(abs(unit.row - m.row), abs(unit.col - m.col)) for m in mates)
                new_min = min(max(abs(nr - m.row), abs(nc - m.col)) for m in mates)
                score += (old_min - new_min) * 0.22
        # 盾兵靠近脆弱友军 / 远程靠近盾兵
        if ut == 'shield_bearer':
            near_fragile = sum(1 for u in player.alive_units if u.uid != unit.uid and u.type_id in ('archer', 'crossbowman', 'mage', 'healer', 'ballista') and max(abs(u.row - nr), abs(u.col - nc)) <= 2)
            score += min(2, near_fragile) * 0.30
        if ut in ('archer', 'crossbowman', 'mage', 'healer', 'ballista'):
            near_shield = sum(1 for u in player.alive_units if u.type_id == 'shield_bearer' and max(abs(u.row - nr), abs(u.col - nc)) <= 2)
            score += min(2, near_shield) * 0.20
        # 远程/治疗不要顶到最前线：若移动后比最近敌人还近且无近战掩护，略减分
        if ut in ('archer', 'crossbowman', 'mage', 'healer'):
            enemies = state.players[3 - pid].alive_units
            if enemies:
                ed_near = min(abs(e.row - nr) + abs(e.col - nc) for e in enemies)
                if ed_near <= 2:
                    score -= 0.55
    except Exception:
        pass
    return score
