"""
ai/threat.py — 威胁地图（2026-12-21）

为指定玩家计算敌方可能对其造成的伤害：
- current[row][col]  ：敌军当前位置、按真实攻击范围/射线/盾兵/地形阻挡可立即造成的预计伤害；
- potential[row][col]：敌军经过合法移动（步数 + AP 预算 + 高度差 + 多格阻挡）及转向后，下一击可造成的预计伤害；
- 潜在威胁会按敌方 AP 预算筛选/扣减，不会把所有敌人“都能到达”简单叠加导致过度畏战；
- 输出以格子为键的伤害表（也提供列表供测试），供 evaluation / TacticalAI 的选点与撤退使用。

注意：本模块只读传入状态并在计算潜在威胁时临时移动单个敌方单位，随即还原；不会修改真实状态。
"""
from typing import Dict, List, Optional, Tuple

from .evaluation import estimate_attack_damage, unit_value

DIRS8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def _enemy_ap_budget(enemy_player) -> float:
    try:
        ap = float(enemy_player.action_points or 0.0)
    except Exception:
        ap = 0.0
    # 对手下一回合至少获得一次增量（通常 8）；用 max 避免我方回合内 enemy AP=0 低估威胁
    inc = float(getattr(enemy_player, 'action_point_increment', 8) or 8)
    return max(ap, inc)


def _reachable_within(state, unit, max_steps: int) -> List[Tuple[int, int]]:
    """BFS 返回单位在 max_steps 步内可停留的格子（高度差≤1、不能穿过其他单位；骑士沿朝向）。"""
    if max_steps <= 0 or unit is None or not unit.alive:
        return []
    start = (unit.row, unit.col)
    if unit.type_id == 'knight' and unit.direction:
        from sim.rules import dir_to_delta
        dr, dc = dir_to_delta(unit.direction)
        steps_allowed = [DIRS8.index((dr, dc))] if (dr, dc) in DIRS8 else []
    else:
        steps_allowed = list(range(len(DIRS8)))
    from sim.rules import get_reachable_cells  # 复用高度差/边界
    seen = {start}
    frontier = [(start[0], start[1], 0)]
    out = []
    while frontier:
        r, c, d = frontier.pop(0)
        if d >= max_steps:
            continue
        for idx in steps_allowed:
            dr, dc = DIRS8[idx]
            nr, nc = r + dr, c + dc
            if not state.is_in_bounds(nr, nc) or (nr, nc) in seen:
                continue
            a = state.grid.get(r, c)
            b = state.grid.get(nr, nc)
            if a and b and abs(b.height - a.height) > 1:
                continue
            occ = state.get_unit_at(nr, nc)
            if occ and occ.alive and occ.uid != unit.uid:
                continue
            seen.add((nr, nc))
            out.append((nr, nc))
            frontier.append((nr, nc, d + 1))
    return out


def _attack_map_from_current(state, attacker, targets) -> Dict[Tuple[int, int], int]:
    m = {}
    for r, c, target in targets:
        dmg = estimate_attack_damage(state, attacker, target)
        if dmg > 0:
            m[(r, c)] = max(m.get((r, c), 0), dmg)
    return m


def build_threat_map(state, player_id: int, include_potential: bool = True) -> Dict[str, object]:
    """构建敌军对 player_id 的威胁地图。

    返回 {current: {(r,c): dmg}, potential: {(r,c): dmg}, current_units: [(uid,row,col,dmg,current)], potential_units: [...]}。
    每个敌方单位每回合最多一击；潜在威胁按敌方可支配 AP 预算纳入。
    """
    current: Dict[Tuple[int, int], int] = {}
    potential: Dict[Tuple[int, int], int] = {}
    current_by_unit = {}
    potential_by_unit = {}

    enemy = state.players[3 - player_id]
    own_units = state.players[player_id].alive_units
    if not own_units:
        return {'current': current, 'potential': potential, 'current_by_unit': current_by_unit, 'potential_by_unit': potential_by_unit}

    from sim.rules import get_attack_targets, get_unit_ap_cost

    # ── 当前威胁 ──
    for eu in enemy.alive_units:
        try:
            targets = get_attack_targets(state, eu)
        except Exception:
            targets = []
        m = _attack_map_from_current(state, eu, targets)
        if m:
            current_by_unit[eu.uid] = m
            for k, v in m.items():
                current[k] = current.get(k, 0) + v

    if not include_potential:
        return {'current': current, 'potential': potential, 'current_by_unit': current_by_unit, 'potential_by_unit': potential_by_unit}

    # ── 潜在威胁：移动后攻击（每个敌人取最佳移动格；AP 预算按首移成本扣减）──
    enemy_ap = _enemy_ap_budget(enemy)
    contributions = []  # (priority, cost, uid, map)
    for eu in enemy.alive_units:
        if eu.has_attacked or getattr(eu, 'attacked_shield_this_turn', False):
            continue
        remaining_steps = max(0, int(eu.speed) - int(eu.moves_this_turn))
        if remaining_steps <= 0:
            continue
        if eu.type_id == 'shield_bearer' and getattr(eu, 'shield_mode', 'raised') == 'erected':
            continue
        try:
            cost = float(get_unit_ap_cost(eu, state))
        except Exception:
            cost = 1.0
        if cost > enemy_ap + 1e-9:
            continue
        # 距离剪枝：太远则本回合无法进入攻击距离
        reach_guess = max(int(getattr(eu, 'attack_range', 1) or 1), 4) + remaining_steps + 2
        if not any(abs(o.row - eu.row) + abs(o.col - eu.col) <= reach_guess for o in own_units):
            continue
        cells = _reachable_within(state, eu, remaining_steps)
        if not cells:
            continue
        best_map = {}
        old_r, old_c = eu.row, eu.col
        old_occ = getattr(eu, 'occupied_cells', None)
        try:
            for (nr, nc) in cells:
                eu.row, eu.col = nr, nc
                # 临时移动：使该状态的攻击目标/阵型缓存失效（完整威胁地图专用；快速评估版不临时移动）
                state._state_version = getattr(state, '_state_version', 0) + 1
                if isinstance(old_occ, list) and old_occ:
                    try:
                        eu.occupied_cells = [(nr, nc)]
                    except Exception:
                        pass
                try:
                    targets = get_attack_targets(state, eu)
                except Exception:
                    targets = []
                m = _attack_map_from_current(state, eu, targets)
                for k, v in m.items():
                    if v > best_map.get(k, 0):
                        best_map[k] = v
        finally:
            eu.row, eu.col = old_r, old_c
            state._state_version = getattr(state, '_state_version', 0) + 1
            if old_occ is not None:
                try:
                    eu.occupied_cells = old_occ
                except Exception:
                    pass
        if best_map:
            priority = max(best_map.values()) * 4 + sum(best_map.values())
            contributions.append((priority, cost, eu.uid, best_map))

    # 高威胁反击优先占用敌方 AP 预算；不足的敌人不纳入潜在威胁
    contributions.sort(key=lambda x: -x[0])
    budget = enemy_ap
    for priority, cost, uid, m in contributions:
        if cost > budget + 1e-9:
            continue
        budget -= max(0.0, cost)
        potential_by_unit[uid] = m
        for k, v in m.items():
            potential[k] = potential.get(k, 0) + v

    return {'current': current, 'potential': potential, 'current_by_unit': current_by_unit, 'potential_by_unit': potential_by_unit}


def _threat_damage_value(state, threat_maps: Dict[str, object], victim_pid: int) -> float:
    """把“对 victim_pid 单位的伤害威胁”折算成价值损失（含击杀概率/残血高价值目标）。"""
    total = 0.0
    current = threat_maps.get('current', {})
    potential = threat_maps.get('potential', {})
    for u in state.players[victim_pid].alive_units:
        key = (u.row, u.col)
        cur = float(current.get(key, 0) or 0)
        pot = float(potential.get(key, 0) or 0)
        if cur <= 0 and pot <= 0:
            continue
        dmg = cur + 0.45 * pot
        val = unit_value(u, state)
        hp = max(1, int(u.hp))
        # 实际可能损失的生命比例（按当前伤害 + 折半潜在伤害）
        loss_ratio = min(1.0, dmg / float(hp))
        total += loss_ratio * hp * 0.95
        # 被击杀风险：当前攻击足以击杀 → 高概率；潜在攻击足够击杀 → 折半
        if cur >= hp:
            total += val * 0.72
        elif pot >= hp:
            total += val * 0.26
        # 高价值/残血单位额外保护动机
        if val >= 28 and dmg >= 2:
            total += val * 0.06 * min(1.0, dmg / max(4.0, hp * 0.5))
    return total


def build_threat_map_fast(state, player_id: int) -> Dict[str, object]:
    """评估专用快速威胁表（current 精确；potential 用射程/剩余移动/Ap 预算近似，不做逐格 BFS）。

    与 build_threat_map 的输出结构兼容；用于搜索内层每节点评估，速度比逐格潜在模拟快 ~8-10 倍。
    """
    current: Dict[Tuple[int, int], int] = {}
    potential: Dict[Tuple[int, int], int] = {}
    enemy = state.players[3 - player_id]
    own_units = state.players[player_id].alive_units
    if not own_units:
        return {'current': current, 'potential': potential}
    from sim.rules import get_attack_targets, get_unit_ap_cost
    enemy_ap = _enemy_ap_budget(enemy)
    contribs = []
    for eu in enemy.alive_units:
        try:
            targets = get_attack_targets(state, eu)
        except Exception:
            targets = []
        # 当前攻击（每个目标仅取本敌人最大伤害；多敌人累加）
        for r, c, t in targets:
            dmg = estimate_attack_damage(state, eu, t)
            if dmg > 0:
                current[(r, c)] = current.get((r, c), 0) + dmg
        # 潜在：移动后攻击的粗估
        if eu.has_attacked or getattr(eu, 'attacked_shield_this_turn', False):
            continue
        remaining = max(0, int(eu.speed) - int(eu.moves_this_turn))
        if remaining <= 0:
            continue
        if eu.type_id == 'shield_bearer' and getattr(eu, 'shield_mode', 'raised') == 'erected':
            continue
        try:
            cost = float(get_unit_ap_cost(eu, state))
        except Exception:
            cost = 1.0
        if cost > enemy_ap + 1e-9:
            continue
        try:
            ar = int(getattr(eu, 'attack_range', 1) or 1)
        except Exception:
            ar = 1
        if eu.type_id in ('spearman', 'axe_warrior', 'strong_civilian', 'sword_warrior',
                          'civilian', 'swift_civilian', 'knight', 'cavalry'):
            ar = max(ar, 4)
        reach = ar + remaining
        pmap: Dict[Tuple[int, int], int] = {}
        for ou in own_units:
            d = abs(ou.row - eu.row) + abs(ou.col - eu.col)
            if d > reach:
                continue
            # 已在当前可攻击目标中：potential 折减（仍可能有更优位置/其它目标，但避免重复夸大）
            already = any(tr == ou.row and tc == ou.col for tr, tc, _ in targets)
            base_dmg = estimate_attack_damage(state, eu, ou)
            if base_dmg <= 0:
                continue
            if d <= ar:
                pv = int(round(base_dmg * (0.30 if already else 0.55)))
            elif d <= reach:
                pv = int(round(base_dmg * (0.35 if already else 0.50)))
            else:
                continue
            if pv > 0:
                pmap[(ou.row, ou.col)] = max(pmap.get((ou.row, ou.col), 0), pv)
        if pmap:
            priority = max(pmap.values()) * 4 + sum(pmap.values())
            contribs.append((priority, cost, pmap))
    contribs.sort(key=lambda x: -x[0])
    budget = enemy_ap
    for priority, cost, pmap in contribs:
        if cost > budget + 1e-9:
            continue
        budget -= max(0.0, cost)
        for k, v in pmap.items():
            potential[k] = potential.get(k, 0) + v
    return {'current': current, 'potential': potential}


def threat_balance(state, player_id: int, fast: bool = True) -> float:
    """威胁净值（归一）：我方对敌威胁 - 敌方对我威胁；正值越大越好。"""
    try:
        builder = build_threat_map_fast if fast else build_threat_map
        incoming_maps = builder(state, player_id)
        outgoing_maps = builder(state, 3 - player_id)
        incoming = _threat_damage_value(state, incoming_maps, player_id)
        outgoing = _threat_damage_value(state, outgoing_maps, 3 - player_id)
        return max(-8.0, min(8.0, (outgoing - incoming) / 32.0))
    except Exception:
        return 0.0


def best_counter_actions(state, enemy_pid: int, max_actions: int = 2) -> List[object]:
    """给反击预测使用：返回敌方当前最值得执行的少量攻击动作（按预计伤害/击杀价值排序）。"""
    from sim.actions import Action, ActionType
    from sim.rules import get_attack_targets
    scored = []
    for eu in state.players[enemy_pid].alive_units:
        if eu.has_attacked or getattr(eu, 'current_cooldown', 0) > 0:
            continue
        try:
            targets = get_attack_targets(state, eu)
        except Exception:
            targets = []
        for r, c, t in targets:
            dmg = estimate_attack_damage(state, eu, t)
            if dmg <= 0:
                continue
            val = unit_value(t, state)
            kill = dmg >= t.hp
            score = (1000 if kill else 0) + dmg * 12 + val * (1.2 if kill else 0.35)
            scored.append((score, Action(ActionType.ATTACK, eu.uid, r, c)))
    scored.sort(key=lambda x: -x[0])
    return [a for _, a in scored[:max_actions]]
