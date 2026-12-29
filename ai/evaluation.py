"""
ai/evaluation.py — 统一战场效用函数（2026-12-21）

V(S) = w_material*M + w_formation*F + w_threat*T + w_position*P + w_ap*A + w_objective*O

设计目标（见《列王征阵》AI 算法升级方案）：
- 兵力价值：兵种价格 + 剩余生命 + 特殊能力/护甲/冷却；
- 阵型价值：完整阵型、攻击覆盖、差一步成阵（near）、同种单位凝聚力、盾兵保护；避免重叠重复计分；
- 威胁：结合 ai/threat.py（当前攻击 + 潜在移动后攻击，受敌方 AP 预算约束）；
- 行动点：剩余行动力/效率；位置：高差/地形与目标压力；
- 目标：基地血量（经营模式）；排兵布阵以消灭单位为主（由兵力项表达）。
所有分项归一化后由权重合成，权重可被自对弈优化覆盖。
"""
from typing import Dict, List, Optional, Tuple

from sim.unit import Unit

# 初始权重（与方案第七节示例兼容，可被自对弈/参数文件覆盖）
DEFAULT_WEIGHTS = {
    'material': 1.0,
    'formation': 0.25,
    'threat': 0.30,
    'position': 0.35,
    'initiative': 0.30,
    'unit_count': 0.60,
    'action_points': 0.04,
    'objective': 0.50,
}

# 先手（P1）/后手（P2）权重档案（2026-12-22 权重搜索轮）：不同阵营在“先动/后动”下的
# 攻防节奏不同，可分别覆盖 DEFAULT_WEIGHTS 中的项；空字典表示沿用 DEFAULT_WEIGHTS。
# 显式传入的 weights / weights_by_player 优先于这里，便于对照实验与回归。
DEFAULT_PLAYER_WEIGHTS = {
    1: {},
    2: {},
}

_ROLE_BONUS = {
    'healer': 9.0,
    'mage': 9.0,
    'shield_bearer': 5.0,
    'ballista': 5.0,
    'elephant_warrior': 8.0,
    'knight': 3.0,
    'cavalry': 2.0,
    'axe_warrior': 2.0,
    'archer': 1.5,
    'crossbowman': 1.5,
    # 桥接模拟器把军旗/箭塔/城墙投影成不可移动伪单位；高价值促使 AI 保护并主动猎杀它们。
    'banner': 60.0,
    'arrow_tower': 10.0,
    'wall': 5.0,
}


def get_weights(weights: Optional[Dict[str, float]] = None) -> Dict[str, float]:
    w = dict(DEFAULT_WEIGHTS)
    if weights:
        for k, v in weights.items():
            if k in w and v is not None:
                try:
                    w[k] = float(v)
                except (TypeError, ValueError):
                    pass
    return w


def _clamp(v, lo, hi):
    return max(lo, min(hi, v))


def unit_value(unit: Unit, state=None) -> float:
    """单位战力价值（非负）：价格 * 血量系数 + 实战贡献/剩余生命 + 角色能力/护甲加成。"""
    if unit is None or not unit.alive:
        return 0.0
    max_hp = max(1, int(getattr(unit, 'max_hp', unit.hp) or unit.hp or 1))
    hp = max(0, int(getattr(unit, 'hp', 0) or 0))
    hp_ratio = _clamp(hp / max_hp, 0.0, 1.0)
    price = 8.0
    if state is not None:
        try:
            udef = state.unit_defs.get(unit.type_id)
            if udef is not None:
                price = float(udef.base_price or 0.0)
        except Exception:
            pass
    if price <= 0:
        price = 8.0
    value = price * (0.40 + 0.60 * hp_ratio) + hp * 0.55
    value += _ROLE_BONUS.get(unit.type_id, 0.0) * (0.5 + 0.5 * hp_ratio)
    # 护甲（只对仍有耐久的护甲计）
    eff_armor = getattr(unit, 'effective_armor', 0) or 0
    if eff_armor > 0:
        value += min(8.0, eff_armor * 0.55)
    # 冷却中的主力（法师/治疗/床弩）价值略降
    if getattr(unit, 'current_cooldown', 0) > 0:
        value *= 0.92
    # 已损失生命容量（用于残血高价值目标）
    return max(1.0, value)


def estimate_attack_damage(state, attacker: Unit, target: Unit) -> int:
    """估算一次攻击对 target 的伤害（不修改状态；与 sim.rules.resolve_attack 对齐）。"""
    if attacker is None or target is None or not attacker.alive or not target.alive:
        return 0
    if getattr(target, 'first_attack_immunity', False):
        return 0
    base_damage = attacker.damage
    if attacker.type_id == 'axe_warrior':
        try:
            from sim.formations import has_formation
            base_damage = 12 if has_formation(state, attacker) else 8
        except Exception:
            base_damage = 8
    elif attacker.type_id == 'spearman':
        try:
            from sim.formations import get_unit_formation
            fm = get_unit_formation(state, attacker)
            if fm and 'wedge' in (fm.get('id') or ''):
                fm_moves = sum(p.moves_this_turn for p in fm.get('pieces', []))
                x = fm_moves + target.moves_this_turn
                base_damage = 6 + x * (x // 4 + 1)
            else:
                base_damage = attacker.damage
        except Exception:
            base_damage = attacker.damage
    # 盾兵保护（与 rules._check_shield_protection 一致）
    shield_reduction = 0
    try:
        for friend in state.players[target.player].alive_units:
            if friend.type_id == 'shield_bearer' and friend.shield_mode != 'broken':
                if abs(friend.row - target.row) + abs(friend.col - target.col) <= 1:
                    shield_reduction = 4 if friend.shield_mode == 'erected' else 2
                    break
    except Exception:
        shield_reduction = 0
    base_damage = max(0, base_damage - shield_reduction)
    ignore_armor = bool(getattr(attacker, 'magic_attack', False)) or target.type_id == 'mage' or attacker.type_id == 'axe_warrior'
    eff_armor = 0 if ignore_armor else max(0, (getattr(target, 'effective_armor', 0) or 0) - (getattr(attacker, 'armor_penetration', 0) or 0))
    return max(0, base_damage - eff_armor)


def formation_signals(state, pid: int) -> Dict[str, float]:
    """单个玩家的阵型质量（不含敌方），返回分项与 points。

    避免把重叠阵型/同一批单位反复计分：按 (type, sorted piece uids) 去重；每个类型上限 4 个。
    """
    sig = {'wedges': 0, 'pairs': 0, 'near': 0, 'attack_targets': 0, 'attack_value': 0.0, 'cohesion': 0.0, 'shield_support': 0.0, 'points': 0.0}
    if state is None:
        return sig
    player = state.players[pid]
    units = player.alive_units
    if not units:
        return sig
    enemy_pid = 3 - pid
    # 与敌接触越近，阵型潜能/保护结构越值钱；远距离行军阶段不应为了“抱团小分”停在原地。
    try:
        enemies_all = state.players[enemy_pid].alive_units
        nearest_enemy = min((abs(a.row - b.row) + abs(a.col - b.col) for a in units for b in enemies_all), default=40)
    except Exception:
        nearest_enemy = 40
    prox = max(0.22, min(1.0, 1.0 - (nearest_enemy - 4.0) / 26.0))
    try:
        from sim.formations import find_wedge_formations, find_diagonal_formations, get_formation_attack_positions
    except Exception:
        return sig

    def target_quality(fm):
        cells = set()
        try:
            for rc in get_formation_attack_positions(fm, state):
                if state.is_in_bounds(rc[0], rc[1]):
                    cells.add(rc)
        except Exception:
            pass
        val = 0.0
        cnt = 0
        for (r, c) in cells:
            t = state.get_unit_at(r, c)
            if t and t.alive and t.player == enemy_pid:
                cnt += 1
                val += unit_value(t, state)
        return cnt, val

    seen = set()
    partial_points = 0.0
    # ── 楔形阵（长矛 / 战斧 / 强民夫）──
    try:
        wedges = find_wedge_formations(state, pid)
    except Exception:
        wedges = []
    per_type = {}
    for fm in wedges:
        ut = fm.get('unit_type') or (fm.get('pieces') and fm['pieces'][0].type_id) or ''
        key = (ut, tuple(sorted(p.uid for p in fm.get('pieces', []))))
        if key in seen:
            continue
        seen.add(key)
        if per_type.get(ut, 0) >= 4:
            continue
        per_type[ut] = per_type.get(ut, 0) + 1
        tc, tv = target_quality(fm)
        sig['wedges'] += 1
        sig['attack_targets'] += tc
        sig['attack_value'] += tv
        base = 4.2 if ut in ('spearman', 'axe_warrior') else 3.0
        sig['points'] += base + min(40.0, tv) * 0.12 + (1.2 if tc > 0 else 0.0)

    # ── 传统对角阵（剑士/民夫等）──
    for ut, base in [('sword_warrior', 2.6), ('strong_civilian', 1.4), ('civilian', 0.7), ('swift_civilian', 0.7)]:
        try:
            pairs = find_diagonal_formations(state, pid, ut)
        except Exception:
            pairs = []
        count = 0
        for fm in pairs:
            key = ('pair', ut, tuple(sorted(p.uid for p in fm.get('pieces', []))))
            if key in seen:
                continue
            seen.add(key)
            if count >= 4:
                break
            count += 1
            tc, tv = target_quality(fm)
            sig['pairs'] += 1
            sig['attack_targets'] += tc
            sig['attack_value'] += tv
            sig['points'] += base + min(30.0, tv) * 0.10 + (0.9 if tc > 0 else 0.0)

    # ── 差一步成阵（near）与同种凝聚力：三个分散长矛兵也能被逐步引导 ──
    dirs8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
    for ut, weight in [('spearman', 0.62), ('axe_warrior', 0.55), ('strong_civilian', 0.42)]:
        same = [u for u in units if u.type_id == ut]
        if len(same) < 2:
            continue
        # 候选空阵眼（同一中心只算一次；完整阵型已计过）
        centers = {}
        for u in same:
            for dr, dc in dirs8:
                cr, cc = u.row + dr, u.col + dc
                if not state.is_in_bounds(cr, cc) or state.get_unit_at(cr, cc) is not None:
                    continue
                key = (cr, cc)
                if key not in centers:
                    cnt = 0
                    for dr2, dc2 in dirs8:
                        occ = state.get_unit_at(cr + dr2, cc + dc2)
                        if occ and occ.alive and occ.player == pid and occ.type_id == ut:
                            cnt += 1
                    centers[key] = cnt
        near = sum(1 for cnt in centers.values() if cnt == 2)
        sig['near'] += near
        partial_points += min(near, 6) * weight
        # 同种单位两两距离（引导分散的同类靠近；距离 > 3 时递减）
        if len(same) >= 2:
            for u in same:
                mind = min(max(abs(u.row - o.row), abs(u.col - o.col)) for o in same if o is not u)
                if mind <= 3:
                    sig['cohesion'] += (3.2 - mind) * 0.24
        # 三个同种单位若已具备两两靠近但还没形成有效阵型，给少量阶段性奖励
        if len(same) >= 3:
            close_pairs = 0
            for i in range(len(same)):
                for j in range(i + 1, len(same)):
                    if max(abs(same[i].row - same[j].row), abs(same[i].col - same[j].col)) <= 2:
                        close_pairs += 1
            if close_pairs >= 1:
                partial_points += close_pairs * 0.12

    # ── 盾兵保护：与脆弱/远程/高价值友军相邻时小幅加分（避免 AI 把盾兵乱送）──
    shields = [u for u in units if u.type_id == 'shield_bearer' and u.shield_mode != 'broken']
    protected = [u for u in units if u.type_id in ('archer', 'crossbowman', 'mage', 'healer', 'ballista') or u.type_id in ('spearman', 'axe_warrior', 'sword_warrior')]
    if shields and protected:
        support = 0.0
        for s in shields:
            near = 0
            for p in protected:
                if p is s:
                    continue
                if abs(s.row - p.row) + abs(s.col - p.col) <= 1:
                    near += 1
            support += min(2.0, near * 0.55)
        sig['shield_support'] = support
        partial_points += support

    sig['points'] += partial_points * prox

    return sig


def formation_score(state, pid: int) -> float:
    return formation_signals(state, pid)['points']


def position_score(state, pid: int) -> float:
    """位置/地形与保护结构（每个玩家自身，非对称推进）：高差优势、己方推进、盾兵贴身、远程掩护。"""
    score = 0.0
    if state is None:
        return score
    units = state.players[pid].alive_units
    try:
        mid = (state.config.grid_width - 1) / 2.0
    except Exception:
        mid = 24.5
    for u in units:
        cell = state.grid.get(u.row, u.col) if state.grid else None
        h = cell.height if cell else 0
        score += h * 0.20
        if cell and cell.terrain == 'water':
            score -= 0.25 if h <= -2 else 0.05
        # 战线推进（只按己方越过中线的程度，不因对方靠近而抵消）：
        # 近战/阵型/骑兵压上收益高；远程/治疗走到中线附近即可，过度前压扣分。
        adv = (u.col - mid) if pid == 1 else (mid - u.col)
        role = u.type_id
        if role in ('archer', 'crossbowman', 'mage', 'healer', 'ballista'):
            score += max(-2.5, adv * 0.15)
            if adv > 3.0:
                score -= (adv - 3.0) * 0.22
        else:
            score += adv * 0.22
        # 同类阵型单位互相靠拢（与 formation near/cohesion 配合，引导多步集结）
        if role in ('spearman', 'axe_warrior', 'strong_civilian', 'sword_warrior', 'civilian', 'swift_civilian'):
            mates = [o for o in units if o is not u and o.type_id == role]
            if mates:
                md = min(abs(u.row - o.row) + abs(u.col - o.col) for o in mates)
                score += max(0.0, 4.0 - md * 0.40)

    enemies = state.players[3 - pid].alive_units
    # 高差压制：接敌附近占据比最近敌人更高的格
    if enemies:
        for u in units:
            cu = state.grid.get(u.row, u.col)
            if not cu:
                continue
            e, ed = min(((x, abs(x.row - u.row) + abs(x.col - u.col)) for x in enemies), key=lambda t: t[1])
            if ed <= 5:
                ce = state.grid.get(e.row, e.col)
                if ce and cu.height > ce.height:
                    score += 0.16
    # 目标推进：优先接近敌方军旗（其次其他工事）。只对真实作战单位计分，
    # 伪工事自身不移动；用封顶的接近奖励避免压过正常战斗判断。
    enemy_structs = [e for e in enemies if getattr(e, 'is_structure', False)]
    if enemy_structs:
        banners = [e for e in enemy_structs if e.type_id == 'banner']
        targets = banners or enemy_structs
        for u in units:
            if getattr(u, 'is_structure', False):
                continue
            nearest_obj = min(abs(u.row - e.row) + abs(u.col - e.col) for e in targets)
            score += max(0.0, 30.0 - nearest_obj) * 0.06
    # 保护后排：己方远程/治疗/法师前方（推进更深）是否有己方近战掩护（纯己方相对站位，避免互相抵消）
    support_types = ('archer', 'crossbowman', 'mage', 'healer', 'ballista')
    if enemies:
        for u in units:
            if u.type_id not in support_types:
                continue
            adv_u = (u.col - mid) if pid == 1 else (mid - u.col)
            screen = 0
            for a in units:
                if a is u or a.type_id in support_types:
                    continue
                adv_a = (a.col - mid) if pid == 1 else (mid - a.col)
                ad_u = abs(a.row - u.row) + abs(a.col - u.col)
                if adv_a > adv_u + 0.5 and ad_u <= 4:
                    screen += 1
            score += min(screen, 2) * 0.18
    return score


def action_point_score(state, pid: int) -> float:
    """行动点相对优势：己方剩余 AP 与敌方剩余 AP（归一 -1..1）。"""
    if state is None:
        return 0.0
    try:
        own = float(state.players[pid].action_points or 0.0)
        enemy = float(state.players[3 - pid].action_points or 0.0)
    except Exception:
        return 0.0
    # 除以 32：单步消耗 1 AP 只带来约 0.03 的差值，避免搜索因“省 AP”而不敢行动；
    # 候选筛选仍用 预计收益/(AP 消耗+ε) 做效率排序（TacticalAI._candidates）。
    return _clamp((own - enemy) / 32.0, -1.0, 1.0)


def initiative_score(state, pid: int) -> float:
    """残局主动性/压迫：己方兵力明显领先时，奖励主动贴近残敌扩大战果（残敌躲到后方也去追）。

    注意：贴近奖励在击杀最近敌人后可能下降；因此评估同时有 unit_count（击杀数量进度）与
    material（兵力价值）项，且 initiative 权重适中，确保补刀/击杀的净收益为正。
    双方均势/落后时均为 0，避免均势时鲁莽。
    """
    if state is None:
        return 0.0
    own_val, enemy_val = material_balance(state, pid)
    if own_val <= enemy_val * 1.12 + 3.0:
        return 0.0
    enemies = state.players[3 - pid].alive_units
    if not enemies:
        return 0.0
    score = 0.0
    for u in state.players[pid].alive_units:
        d = min(abs(u.row - e.row) + abs(u.col - e.col) for e in enemies)
        w = 0.15 if u.type_id in ('archer', 'crossbowman', 'mage', 'healer', 'ballista') else 0.22
        score += max(0.0, 20.0 - d) * w
    return score


def unit_count_score(state, pid: int) -> float:
    """击杀进度（残局价值）：单位数量差；让补刀/消灭残敌有独立于残血价值的收益。"""
    if state is None:
        return 0.0
    return float(len(state.players[pid].alive_units) - len(state.players[3 - pid].alive_units))


def objective_score(state, pid: int) -> float:
    """目标推进：经营模式基地血量优势；排兵布阵/无基地时按兵力消灭（由 material 表达）。"""
    if state is None:
        return 0.0
    # 排兵布阵桥接：用真实军旗伪单位血量表达目标（军旗被毁/差距是直接胜负收益）。
    try:
        own_b = next((u for u in state.players[pid].alive_units if u.type_id == 'banner'), None)
        enemy_b = next((u for u in state.players[3 - pid].alive_units if u.type_id == 'banner'), None)
        if own_b is not None or enemy_b is not None:
            own_ratio = (float(own_b.hp) / max(1.0, float(own_b.max_hp))) if own_b is not None else 0.0
            enemy_ratio = (float(enemy_b.hp) / max(1.0, float(enemy_b.max_hp))) if enemy_b is not None else 0.0
            return _clamp(own_ratio - enemy_ratio, -1.0, 1.0)
    except Exception:
        pass
    if getattr(state, 'deployment_mode', False):
        return 0.0
    bases = getattr(state, 'bases', {}) or {}
    own = bases.get(pid)
    enemy = bases.get(3 - pid)
    if not own or not enemy:
        return 0.0
    own_ratio = float(own.get('health', 0)) / max(1.0, float(own.get('max_health', 128)))
    enemy_ratio = float(enemy.get('health', 0)) / max(1.0, float(enemy.get('max_health', 128)))
    return _clamp((own_ratio - enemy_ratio), -1.0, 1.0)


def material_balance(state, pid: int) -> Tuple[float, float]:
    own = sum(unit_value(u, state) for u in state.players[pid].alive_units)
    enemy = sum(unit_value(u, state) for u in state.players[3 - pid].alive_units)
    return own, enemy


def winner_for_search(state, pid: int):
    """搜索用终局判断：迷雾对局中「视野内无敌军」不等于敌方已全灭，不能据此判胜/判和。

    公共 BUG av68：AI 只剩一个 archer，视野内看不到任何 P1 → 桥接状态只有己方单位 →
    get_winner() 误判 P2 获胜 → 决策直接 END_TURN 罚站。只有非迷雾对局、或己方已确认全灭
    （必败）时才返回终局结果。
    """
    try:
        winner = state.get_winner()
    except Exception:
        winner = None
    if winner is not None and getattr(state, 'fog_limited', False):
        try:
            own_alive = len(state.players[pid].alive_units) > 0
            enemy_alive = len(state.players[3 - pid].alive_units) > 0
        except Exception:
            own_alive, enemy_alive = True, True
        if own_alive and not enemy_alive and winner in (pid, 0):
            return None
    return winner


def evaluate_state(state, pid: int, weights: Optional[Dict[str, float]] = None) -> float:
    """评估状态（从 pid 视角，越大越好）。终局给 ±10000。"""
    if state is None:
        return 0.0
    w = get_weights(weights)
    winner = winner_for_search(state, pid)
    if winner is not None:
        if winner == pid:
            return 10000.0
        if winner == 0:
            return 0.0
        return -10000.0

    own_val, enemy_val = material_balance(state, pid)
    # 兵力：以 30 价值为 1 单位归一（高价值 AI 单位死亡权重明显）
    material = _clamp((own_val - enemy_val) / 30.0, -20.0, 20.0)

    try:
        from .threat import threat_balance
        threat = threat_balance(state, pid)
    except Exception:
        threat = 0.0
    formation = (formation_score(state, pid) - formation_score(state, 3 - pid)) / 22.0
    position = (position_score(state, pid) - position_score(state, 3 - pid)) / 10.0
    initiative = (initiative_score(state, pid) - initiative_score(state, 3 - pid)) / 10.0
    counts = unit_count_score(state, pid)
    ap = action_point_score(state, pid)
    objective = objective_score(state, pid)

    score = (w['material'] * material + w['formation'] * formation + w['threat'] * threat
             + w['position'] * position + w.get('initiative', 0.0) * initiative
             + w.get('unit_count', 0.0) * counts
             + w['action_points'] * ap + w['objective'] * objective)
    return score


def explain_state(state, pid: int, weights: Optional[Dict[str, float]] = None) -> Dict[str, float]:
    """调试/测试：返回各分项，便于核对评分方向。"""
    w = get_weights(weights)
    own_val, enemy_val = material_balance(state, pid)
    try:
        from .threat import threat_balance
        threat = threat_balance(state, pid)
    except Exception:
        threat = 0.0
    return {
        'own_value': own_val,
        'enemy_value': enemy_val,
        'material': _clamp((own_val - enemy_val) / 30.0, -20.0, 20.0),
        'formation': (formation_score(state, pid) - formation_score(state, 3 - pid)) / 22.0,
        'formation_own': formation_signals(state, pid),
        'formation_enemy': formation_signals(state, 3 - pid),
        'threat': threat,
        'position': (position_score(state, pid) - position_score(state, 3 - pid)) / 10.0,
        'initiative': (initiative_score(state, pid) - initiative_score(state, 3 - pid)) / 10.0,
        'unit_count': unit_count_score(state, pid),
        'action_points': action_point_score(state, pid),
        'objective': objective_score(state, pid),
        'weights': w,
    }
