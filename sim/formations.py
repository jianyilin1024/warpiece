"""
sim/formations.py — 阵型系统（与 JS 端 formations/formation.js 对应）

覆盖的阵型类型：
  传统 2×2 阵型: civilian, sword_warrior, spearman
  楔形阵型: spearman_wedge (正交/对角)
  长蛇阵: archer_snake, crossbow_snake
  盾墙: shield_wall
"""
from typing import Dict, List, Optional, Set, Tuple
from .game_state import GameState
from .unit import Unit

# 阵型攻击日志：用于统计
FORMATION_ATTACK_LOG = []  # [{unit_type, formation_id, round, pid, killed_unit_type, killed_pid}]


def _formation_cache_store(state):
    """随 GameState 版本隔离的阵型检测缓存（搜索/评估同局面反复检测去重）。"""
    ver = getattr(state, '_state_version', 0)
    cache = getattr(state, '_formation_cache', None)
    if cache is None or getattr(state, '_formation_cache_ver', None) != ver:
        cache = {}
        try:
            state._formation_cache = cache
            state._formation_cache_ver = ver
        except Exception:
            return None
    return cache


# ─── 阵型检测 ───

def _find_diagonal_formations_uncached(state: GameState, pid: int, unit_type: str) -> List[dict]:
    """
    传统 2×2 对角线阵型检测。
    返回 [{id, pieces: [u1,u2], start_row, start_col, row_dir, col_dir}, ...]
    
    构成条件（与 JS canAttackAtWithType 一致）：
    - 2×2 区域中恰好 2 个同类型己方单位
    - 两者在对角线位置
    - 同高度
    - 不在水中
    """
    formations = []
    units_of_type = [u for u in state.players[pid].alive_units
                     if u.type_id == unit_type]
    if len(units_of_type) < 2:
        return formations

    checked = set()
    for u1 in units_of_type:
        for u2 in units_of_type:
            if u1.uid >= u2.uid:
                continue
            key = f'{u1.uid}-{u2.uid}'
            if key in checked:
                continue
            checked.add(key)

            # 对角线：行不同且列不同，但必须在 2×2 范围内
            dr = u2.row - u1.row
            dc = u2.col - u1.col
            if abs(dr) != 1 or abs(dc) != 1:
                continue

            # 确定 2×2 区域的起始格（左上角）
            sr = min(u1.row, u2.row)
            sc = min(u1.col, u2.col)

            # 检查这块 2×2 区域内没有其他己方单位
            other_count = 0
            valid = True
            for r in range(sr, sr + 2):
                for c in range(sc, sc + 2):
                    occ = state.get_unit_at(r, c)
                    if occ and occ.alive and occ.player == pid:
                        if occ.uid != u1.uid and occ.uid != u2.uid:
                            valid = False
                            break
            if not valid:
                continue

            # 同高度检查
            c1 = state.grid.get(u1.row, u1.col)
            c2 = state.grid.get(u2.row, u2.col)
            cell1 = c1.height if c1 else 0
            cell2 = c2.height if c2 else 0
            if cell1 != cell2:
                continue

            # 唯一 id（每个阵型不同，防止攻击目标张冠李戴）
            uid = f'{unit_type}_traditional_{u1.uid}_{u2.uid}'
            formations.append({
                'id': uid,
                'pieces': [u1, u2],
                'start_row': sr,
                'start_col': sc,
                'row_dir': dr,
                'col_dir': dc,
            })
    return formations


def find_diagonal_formations(state: GameState, pid: int, unit_type: str) -> List[dict]:
    cache = _formation_cache_store(state)
    key = ('diag', pid, unit_type)
    if cache is not None and key in cache:
        return cache[key]
    res = _find_diagonal_formations_uncached(state, pid, unit_type)
    if cache is not None:
        cache[key] = res
    return res


def _find_wedge_formations_uncached(state: GameState, pid: int, unit_type: str = None) -> List[dict]:
    """
    楔形阵型检测（8 方向，含对角）。
    对每个空格检查周围 8 格中 ≥3 个同类型己方单位。
    缺口方向 = 从中心出发第一个没有同类型单位的方向。

    返回 [{id, unit_type, pieces, center_row, center_col,
            missing_side, dir_dr, dir_dc}, ...]
    """
    ALL_DIRS = [(-1,-1), (-1,0), (-1,1),
                (0,-1),          (0,1),
                (1,-1),  (1,0),  (1,1)]
    DIR_NAMES = {(-1,-1):'up-left',(-1,0):'up',(-1,1):'up-right',
                 (0,-1):'left',               (0,1):'right',
                 (1,-1):'down-left',(1,0):'down',(1,1):'down-right'}

    formations = []
    unit_types = [unit_type] if unit_type else ['spearman', 'axe_warrior', 'strong_civilian']
    for ut in unit_types:
        units = [u for u in state.players[pid].alive_units if u.type_id == ut]
        if len(units) < 3:
            continue
        checked_centers = set()
        for u1 in units:
            for dr1, dc1 in ALL_DIRS:
                cr, cc = u1.row + dr1, u1.col + dc1
                if not state.is_in_bounds(cr, cc):
                    continue
                if state.get_unit_at(cr, cc):
                    continue
                ckey = f'{cr}_{cc}'
                if ckey in checked_centers:
                    continue
                checked_centers.add(ckey)

                # 统计周围 8 格内同类型单位
                nearby = []
                for dr2, dc2 in ALL_DIRS:
                    nr, nc = cr + dr2, cc + dc2
                    occ2 = state.get_unit_at(nr, nc)
                    if occ2 and occ2.alive and occ2.player == pid and occ2.type_id == ut:
                        nearby.append(occ2)

                if len(nearby) >= 3:
                    # 找最佳缺口：缺口对面"扇区"内 nearby 单位最多的方向。
                    # 攻击方向 = 密集面方向 = 缺口的反向。
                    OPP_SECTORS = {
                        (0,1) : {(0,-1),(-1,-1),(1,-1)},      # gap RIGHT → 对面 LEFT 扇区
                        (0,-1): {(0,1),(-1,1),(1,1)},         # gap LEFT → 对面 RIGHT
                        (-1,0): {(1,0),(1,1),(1,-1)},         # gap UP → 对面 DOWN
                        (1,0) : {(-1,0),(-1,1),(-1,-1)},      # gap DOWN → 对面 UP
                        (-1,-1):{(1,1),(1,0),(0,1)},          # gap UP-LEFT → 对面 DOWN-RIGHT
                        (-1,1):{(1,-1),(1,0),(0,-1)},         # gap UP-RIGHT → 对面 DOWN-LEFT
                        (1,-1):{(-1,1),(-1,0),(0,1)},         # gap DOWN-LEFT → 对面 UP-RIGHT
                        (1,1):{(-1,-1),(-1,0),(0,-1)},        # gap DOWN-RIGHT → 对面 UP-LEFT
                    }
                    gap_candidates = []
                    for dr, dc in ALL_DIRS:
                        nr, nc = cr + dr, cc + dc
                        occ3 = state.get_unit_at(nr, nc)
                        if occ3 and occ3.alive and occ3.player == pid and occ3.type_id == ut:
                            continue
                        opp_sector = OPP_SECTORS[(dr, dc)]
                        count = sum(1 for u in nearby
                                    if (u.row - cr, u.col - cc) in opp_sector)
                        gap_candidates.append((count, dr, dc))
                    gap_candidates.sort(key=lambda x: -x[0])
                    best_count, best_dr, best_dc = gap_candidates[0]
                    if best_count > 0:
                        ddr, ddc = -best_dr, -best_dc
                        DIR_TO_NAME = {(-1,-1):'up-left',(-1,0):'up',(-1,1):'up-right',
                                       (0,-1):'left',               (0,1):'right',
                                       (1,-1):'down-left',(1,0):'down',(1,1):'down-right'}
                        missing_side = DIR_TO_NAME[(best_dr, best_dc)]
                        formations.append({
                            'id': f'{ut}_wedge_{cr}_{cc}',
                            'unit_type': ut,
                            'pieces': nearby[:3],
                            'center_row': cr,
                            'center_col': cc,
                            'missing_side': missing_side,
                            'dir_dr': ddr,
                            'dir_dc': ddc,
                        })
    return formations


def find_wedge_formations(state: GameState, pid: int, unit_type: str = None) -> List[dict]:
    cache = _formation_cache_store(state)
    key = ('wedge', pid, unit_type or '')
    if cache is not None and key in cache:
        return cache[key]
    res = _find_wedge_formations_uncached(state, pid, unit_type)
    if cache is not None:
        cache[key] = res
    return res


def _find_snake_formations_uncached(state: GameState, pid: int, unit_type: str) -> List[dict]:
    """
    一字长蛇阵检测：3~5 个同类型单位在同一行或列连续相邻。
    返回 [{id: 'archer_snake', pieces: [...], direction: 'horizontal'|'vertical',
            start_row, start_col, count}, ...]
    """
    formations = []
    units = [u for u in state.players[pid].alive_units if u.type_id == unit_type]
    if len(units) < 3:
        return formations

    occupied = {(u.row, u.col): u for u in units}
    checked = set()

    # 水平方向
    for u in units:
        if (u.row, u.col) in checked:
            continue
        # 检查连续同一行
        line = []
        for dc in range(-5, 6):
            nc = u.col + dc
            if (u.row, nc) in occupied:
                if (u.row, nc) not in checked:
                    line.append(occupied[(u.row, nc)])
                    checked.add((u.row, nc))
            else:
                if dc >= 0:  # 找到空位就停（行扫描）
                    break
        if len(line) >= 3:
            formations.append({
                'id': f'{unit_type}_snake',
                'pieces': line,
                'direction': 'horizontal',
                'start_row': u.row,
                'start_col': min(p.col for p in line),
                'count': len(line),
            })

    # 垂直方向
    for u in units:
        if (u.row, u.col) in checked:
            continue
        line = []
        for dr in range(-5, 6):
            nr = u.row + dr
            if (nr, u.col) in occupied:
                if (nr, u.col) not in checked:
                    line.append(occupied[(nr, u.col)])
                    checked.add((nr, u.col))
            else:
                if dr >= 0:
                    break
        if len(line) >= 3:
            formations.append({
                'id': f'{unit_type}_snake',
                'pieces': line,
                'direction': 'vertical',
                'start_row': min(p.row for p in line),
                'start_col': u.col,
                'count': len(line),
            })

    return formations


def find_snake_formations(state: GameState, pid: int, unit_type: str) -> List[dict]:
    cache = _formation_cache_store(state)
    key = ('snake', pid, unit_type)
    if cache is not None and key in cache:
        return cache[key]
    res = _find_snake_formations_uncached(state, pid, unit_type)
    if cache is not None:
        cache[key] = res
    return res


# ─── 攻击范围计算 ───

def get_formation_attack_positions(formation: dict, state: GameState) -> List[Tuple[int, int]]:
    """
    根据阵型类型返回可攻击的格子列表。
    """
    fid = formation['id']
    pieces = formation['pieces']

    if 'traditional' in fid:
        return _traditional_attack_positions(formation, state)
    elif 'wedge' in fid:
        return _wedge_attack_positions(formation)
    elif 'snake' in fid:
        # 蛇阵本身不直接攻击，由个体单位攻击
        return []
    elif 'shield_wall' in fid:
        return []
    return []


def _traditional_attack_positions(formation: dict, state: GameState) -> List[Tuple[int, int]]:
    """
    传统 2×2 阵型攻击范围。
    
    - 民夫/长矛：被动防御，仅攻击 2×2 区域内 2 个空位的敌人
    - 剑士：主动攻击，L 形延伸共 8 格范围
    """
    pieces = formation['pieces']
    pid = pieces[0].player
    sr, sc = formation['start_row'], formation['start_col']
    fid = formation['id']
    positions = set()

    if 'sword_warrior' in fid:
        # 剑士：L 形攻击（共 8 格）
        # 每个剑士沿指向对方的两个方向延伸 2 步，
        # 从尖端向另一方向的反向转 1 步形成 L 形弯折。
        u1, u2 = pieces[0], pieces[1]
        # 从 u1 指向 u2 的向量分解
        d_row = 1 if u2.row >= u1.row else -1
        d_col = 1 if u2.col >= u1.col else -1
        dirs_u1 = [(d_row, 0), (0, d_col)]
        dirs_u2 = [(-d_row, 0), (0, -d_col)]
        for u, dirs in [(u1, dirs_u1), (u2, dirs_u2)]:
            for d1 in dirs:
                for dist in [1, 2]:
                    nr = u.row + d1[0] * dist
                    nc = u.col + d1[1] * dist
                    if state.is_in_bounds(nr, nc):
                        positions.add((nr, nc))
                # L 弯折：从尖端沿另一方向的反向走 1 步
                tip_r = u.row + d1[0] * 2
                tip_c = u.col + d1[1] * 2
                other_dir = dirs[1] if d1 == dirs[0] else dirs[0]
                # 反向
                turn = (-other_dir[0], -other_dir[1])
                nr = tip_r + turn[0]
                nc = tip_c + turn[1]
                if state.is_in_bounds(nr, nc):
                    positions.add((nr, nc))
        # ★ 补丁：剑士也可以攻击 2×2 块内的 2 个空格（有敌人时）
        occupied = {(p.row, p.col) for p in pieces}
        for r in range(sr, sr + 2):
            for c in range(sc, sc + 2):
                if (r, c) not in occupied and state.is_in_bounds(r, c):
                    positions.add((r, c))
        own_cells = {(p.row, p.col) for p in pieces}
        positions -= own_cells
        return list(positions)

    # 民夫/长矛：被动防御，仅攻击 2×2 区域内 2 个空位的敌人
    # 2×2 块中除去阵型单位占的 2 格，剩下 2 格是攻击目标
    occupied = {(p.row, p.col) for p in pieces}
    for r in range(sr, sr + 2):
        for c in range(sc, sc + 2):
            if (r, c) not in occupied and state.is_in_bounds(r, c):
                positions.add((r, c))

    return list(positions)


def _wedge_attack_positions(formation: dict, state: GameState = None) -> List[Tuple[int, int]]:
    """
    楔形阵型攻击范围。
    dir_dr/dir_dc 指向缺口（攻击方向指向缺口，缺口=敌方方向）。
    
    长矛兵（正交）：缺口方向第 3 和 4 格
    长矛兵（对角）：从中心沿缺口方向第 2 和 3 格
    战斧兵（正交）：缺口方向第 1 和 2 格
    """
    ut = formation.get('unit_type', formation['id'].split('_')[0])
    dr = formation['dir_dr']  # 攻击方向 = 缺口方向
    dc = formation['dir_dc']
    is_diag = formation.get('is_diagonal', False)
    positions = []

    if ut in ('axe_warrior', 'strong_civilian'):
        for piece in formation['pieces']:
            for dist in [1, 2]:
                r = piece.row + dr * dist
                c = piece.col + dc * dist
                positions.append((r, c))
    elif is_diag:
        center_r = formation.get('center_row', formation['pieces'][0].row)
        center_c = formation.get('center_col', formation['pieces'][0].col)
        for dist in [2, 3]:
            r = center_r + dr * dist
            c = center_c + dc * dist
            positions.append((r, c))
    else:
        for piece in formation['pieces']:
            for dist in [3, 4]:
                r = piece.row + dr * dist
                c = piece.col + dc * dist
                positions.append((r, c))

    return list(set(positions))


# ─── 阵型攻击伤害 ───

def get_formation_damage(formation: dict, unit_type: str) -> int:
    """
    计算阵型攻击的基础伤害。
    
    规则（与 JS executeAttack 一致）：
    - 传统阵型 + 有 strong_civilian → 10
    - 纯 civilian（无 swift_civilian）→ 6
    - 其他 → 8（或 type 对应的 formationAttackPower）
    """
    fid = formation['id']

    if 'traditional' in fid:
        types_here = {p.type_id for p in formation['pieces']}
        if 'strong_civilian' in types_here:
            return 10
        elif types_here == {'civilian'}:
            return 6
        elif 'sword_warrior' in types_here:
            return 8
        return 8

    if 'wedge' in fid:
        return 8

    return 8


# 剑士阵型攻击次数跟踪（每回合最多 2 次）。
# 2026-12-21：搜索/分支模拟必须各自隔离 → 计数挂在 GameState.formation_attack_counts；
# 模块级字典仅作为未传 state 的旧 API 兜底（不再被模拟器主流程使用）。
_formation_attack_counts = {}  # legacy fallback {(pid, round, fid): count}

def _get_attack_key(pid: int, round_num: int, fid: str) -> str:
    return f'{pid}_{round_num}_{fid}'

def _count_store(state=None):
    if state is not None and hasattr(state, 'formation_attack_counts'):
        return state.formation_attack_counts
    return _formation_attack_counts


def can_formation_attack(pid: int, round_num: int, fid: str, max_attacks: int = 2,
                         state=None) -> bool:
    """检查阵型本回合是否还能攻击。"""
    key = _get_attack_key(pid, round_num, fid)
    return _count_store(state).get(key, 0) < max_attacks


def record_formation_attack(pid: int, round_num: int, fid: str, state=None):
    """记录一次阵型攻击。"""
    key = _get_attack_key(pid, round_num, fid)
    store = _count_store(state)
    store[key] = store.get(key, 0) + 1
    # 日志：推断兵种类型（fid 格式 "sword_warrior_traditional_u_u" 或 "axe_warrior_wedge_..."）
    if '_traditional_' in fid:
        unit_type = fid.split('_traditional_')[0]
    elif '_wedge_' in fid:
        unit_type = fid.split('_wedge_')[0]
    else:
        unit_type = fid.split('_')[0] if '_' in fid else 'unknown'
    entry = {
        'pid': pid,
        'round': round_num,
        'formation_id': fid,
        'unit_type': unit_type,
    }
    if state is not None and hasattr(state, 'formation_attack_log'):
        state.formation_attack_log.append(dict(entry))
    if state is None or getattr(state, 'log_to_global', True):
        FORMATION_ATTACK_LOG.append(entry)


def reset_formation_attack_counts(state=None):
    """回合结束时清空（由 game_state 调用）。"""
    if state is not None and hasattr(state, 'formation_attack_counts'):
        state.formation_attack_counts.clear()
    if state is None:
        _formation_attack_counts.clear()


def get_formation_attack_targets(state: GameState, pid: int) -> List[Tuple[int, int, str]]:
    """
    扫描所有阵型并返回可攻击的目标格列表。
    每个阵型找到自己攻击范围内的敌人位置。
    剑士每回合最多攻击 2 次。
    
    返回 [(r, c, formation_id), ...]
    """
    targets = []
    enemy_pid = 3 - pid
    rnd = state.round

    # 传统 2×2 阵型（长矛兵无对角阵型）
    for unit_type in ['civilian', 'sword_warrior',
                       'strong_civilian', 'swift_civilian']:
        formations = find_diagonal_formations(state, pid, unit_type)
        for fm in formations:
            # 剑士有攻击次数限制
            if 'sword_warrior' in fm['id'] and not can_formation_attack(pid, rnd, fm['id'], 2, state):
                continue
            positions = get_formation_attack_positions(fm, state)
            for r, c in positions:
                occ = state.get_unit_at(r, c)
                if occ and occ.alive and occ.player == enemy_pid:
                    targets.append((r, c, fm['id']))

    # 楔形阵型
    wedges = find_wedge_formations(state, pid)
    for fm in wedges:
        positions = get_formation_attack_positions(fm, state)
        for r, c in positions:
            if state.is_in_bounds(r, c):
                occ = state.get_unit_at(r, c)
                if occ and occ.alive and occ.player == enemy_pid:
                    targets.append((r, c, fm['id']))

    return targets


def get_unit_formation(state: GameState, unit: Unit) -> Optional[dict]:
    """返回单位所属的阵型信息，若没有则返回 None。"""
    pid = unit.player
    ut = unit.type_id

    # 传统阵型（长矛兵无对角阵型）
    for unit_type in ['civilian', 'sword_warrior',
                       'strong_civilian', 'swift_civilian']:
        formations = find_diagonal_formations(state, pid, unit_type)
        for fm in formations:
            if any(p.uid == unit.uid for p in fm['pieces']):
                return fm

    # 楔形阵型（包含长矛兵楔形）
    wedges = find_wedge_formations(state, pid)
    for fm in wedges:
        if any(p.uid == unit.uid for p in fm['pieces']):
            return fm

    return None


def has_formation(state: GameState, unit: Unit) -> bool:
    """单位是否在有效阵型中。"""
    return get_unit_formation(state, unit) is not None


def is_formation_required(unit_type: str) -> bool:
    """该兵种是否需要阵型才能攻击。"""
    return unit_type in ('sword_warrior',
                         'civilian', 'strong_civilian', 'swift_civilian',
                         'spearman')
