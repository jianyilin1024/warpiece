"""
rules.py — 完整战斗、移动、阵型规则
"""
from typing import Dict, List, Optional, Set, Tuple
import math
from .game_state import GameState
from .unit import Unit, STATUS_IMPACT, STATUS_MAGIC_ATTACK

# ─── 战斗日志（供 run_ai_match.py 读取） ───
COMBAT_LOG = []  # [{round, step, pid, attacker_id, attacker_type, target_id, target_type, damage, kill, formation_id}]

# ─── 方向 ───

DIRS_4 = [(-1, 0), (1, 0), (0, -1), (0, 1)]
DIRS_8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1),
          (0, 1), (1, -1), (1, 0), (1, 1)]

DIR_OFFSETS = {
    'up': (-1, 0), 'down': (1, 0), 'left': (0, -1), 'right': (0, 1),
    'up-left': (-1, -1), 'up-right': (-1, 1),
    'down-left': (1, -1), 'down-right': (1, 1),
}

OPPOSITE_DIR = {
    'up': 'down', 'down': 'up', 'left': 'right', 'right': 'left',
    'up-left': 'down-right', 'up-right': 'down-left',
    'down-left': 'up-right', 'down-right': 'up-left',
}


def opposite_dir(d: str) -> str:
    return OPPOSITE_DIR.get(d, 'right')


def dir_to_delta(d: str) -> Tuple[int, int]:
    return DIR_OFFSETS.get(d, (0, 1))


def dir_from_delta(dr: int, dc: int) -> str:
    """从 (dr, dc) 偏移量推断方向字符串。"""
    if dc > 0 and dr == 0:
        return 'right'
    if dc < 0 and dr == 0:
        return 'left'
    if dr > 0 and dc == 0:
        return 'down'
    if dr < 0 and dc == 0:
        return 'up'
    if dc > 0 and dr > 0:
        return 'down-right'
    if dc < 0 and dr > 0:
        return 'down-left'
    if dc > 0 and dr < 0:
        return 'up-right'
    if dc < 0 and dr < 0:
        return 'up-left'
    return 'right'


# ─── 移动 ───

def _cavalry_blocked_by_terrain(unit: Unit, cell) -> bool:
    """轻骑兵（cavalry）不能进入山脉格（terrain == 'mountain'）。

    与 JS `MovementManager.isCavalryMountainBlocked` 同一规则：
      - 只限制“进入”：已在山脉格（旧存档/桥接状态）的轻骑兵仍可离开；原地转向不移动，不受限；
      - 只针对 type_id == 'cavalry'：骑士 knight / 骑士学徒 knight_apprentice 不受此限；
      - 只看地形类型（低山/中山/高山都归一为 mountain），高度差另由 |Δh| ≤ 1 判定。
    真实对局（bridge_mode=True）与纯 Python 基准都适用，避免 AI 枚举/执行 JS 或权威端会拒绝的 MOVE。
    """
    return bool(unit is not None and getattr(unit, 'type_id', None) == 'cavalry'
                and cell is not None and getattr(cell, 'terrain', None) == 'mountain')


def get_reachable_cells(state: GameState, unit: Unit) -> List[Tuple[int, int]]:
    """逐格移动：返回相邻 8 格（含斜向）中可到达的格子。
    已移动过的步数（moves_this_turn）计入 speed 限制。"""
    # 2026-12-21 修复：已攻击/攻击过盾牌（非弓弩）后不能再移动（与 move_unit/JS 规则一致）；
    # 眩晕、立盾也不可移动；这些非法动作不再进入合法动作列表，避免 AI 选择执行必败的动作。
    if not unit.alive or unit.moves_this_turn >= unit.speed:
        return []
    if unit.has_attacked or getattr(unit, 'attacked_shield_this_turn', False):
        return []
    if unit.type_id == 'shield_bearer' and getattr(unit, 'shield_mode', 'raised') == 'erected':
        return []
    if 'stunned' in (getattr(unit, 'statuses', {}) or {}):
        return []
    # 象兵（2026-12-22）：JS moveElephantWarrior 只接受 4 个正方向目标；斜向/反向目标会被判为
    # 「转向」而不是移动（锚点不动），且朝向为斜向时不能直接前进。AI 模拟器若按普通 8 向枚举，
    # 会给出 (3,17)->(4,16) 这类对角 MOVE，JS 直接拒绝；连续两次失败后 AI 就整回合停手
    # （公共 BUG d12r「AI 只会用远程单位攻击，完全不行动」）。这里只枚举朝向前方的正方向一步。
    if unit.type_id == 'elephant_warrior':
        ed = dir_to_delta(unit.direction) if unit.direction else (0, 1)
        if ed not in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            return []
        nr, nc = unit.row + ed[0], unit.col + ed[1]
        if not state.is_in_bounds(nr, nc) or not state.grid.is_passable(nr, nc):
            return []
        from_cell = state.grid.get(unit.row, unit.col)
        to_cell = state.grid.get(nr, nc)
        if from_cell and to_cell and abs(to_cell.height - from_cell.height) > 1:
            return []
        old_cells = list(getattr(unit, 'occupied_cells', []) or [(unit.row, unit.col)])
        new_cells = [(r + ed[0], c + ed[1]) for (r, c) in old_cells]
        # 前进后整个 2 格身躯都必须合法、且不压住其他单位（JS 可推动普通单位，但保守地不推）。
        for (r, c) in new_cells:
            if not state.is_in_bounds(r, c) or not state.grid.is_passable(r, c):
                return []
            tc = state.grid.get(r, c)
            if from_cell and tc and abs(tc.height - from_cell.height) > 1:
                return []
            for p in (1, 2):
                for other in state.players[p].alive_units:
                    if other.uid == unit.uid:
                        continue
                    if other.type_id == 'elephant_warrior' and isinstance(other.occupied_cells, list):
                        o_cells = other.occupied_cells
                    else:
                        o_cells = [(other.row, other.col)]
                    if (r, c) in o_cells:
                        return []
        return [(nr, nc)]
    result = []
    for dr, dc in DIRS_8:
        if unit.type_id == 'knight' and unit.direction:
            if (dr, dc) != dir_to_delta(unit.direction):
                continue
        nr, nc = unit.row + dr, unit.col + dc
        if not state.is_in_bounds(nr, nc):
            continue
        if not state.grid.is_passable(nr, nc):
            continue
        to_cell = state.grid.get(nr, nc)
        # 轻骑兵不能进入山脉格（与 JS 单步/批量/权威端一致）
        if _cavalry_blocked_by_terrain(unit, to_cell):
            continue
        # 高度差规则：只能进入比自身（所在格）高或低 1 个高度的格子
        from_cell = state.grid.get(unit.row, unit.col)
        if from_cell and to_cell and abs(to_cell.height - from_cell.height) > 1:
            continue
        occ = state.get_unit_at(nr, nc)
        if occ and occ.alive:
            continue
        result.append((nr, nc))
    return result


def get_formation_pieces(state: GameState, unit: Unit) -> List[Unit]:
    """返回与 unit 组成阵型的其他同类型单位（仅 2×2 传统阵型，楔形阵型不批量移动）。"""
    from .formations import find_diagonal_formations
    pid = unit.player
    for ut in ['civilian', 'sword_warrior', 'strong_civilian', 'swift_civilian']:
        for fm in find_diagonal_formations(state, pid, ut):
            if any(p.uid == unit.uid for p in fm['pieces']):
                return [p for p in fm['pieces'] if p.uid != unit.uid]
    return []


def move_unit(state: GameState, unit: Unit, tr: int, tc: int) -> bool:
    # 阵型批量移动：先获取伙伴名单供 can_move_to 使用
    mates = get_formation_pieces(state, unit)
    if not can_move_to(state, unit, tr, tc, mates):
        return False
    # 本回合攻击过的单位不能再移动（游戏规则：先动后攻，非先攻后动）
    if unit.has_attacked or unit.attacked_shield_this_turn:
        return False
    # 步数上限检查
    if unit.moves_this_turn >= unit.speed:
        return False
    if unit.type_id == 'elephant_warrior':
        ed = dir_to_delta(unit.direction) if unit.direction else (0, 1)
        if ed not in ((1, 0), (-1, 0), (0, 1), (0, -1)) or (tr - unit.row, tc - unit.col) != ed:
            return False

    dr = tr - unit.row
    dc = tc - unit.col
    all_can_move = True
    mate_moves = []
    if mates:
        for mate in mates:
            mr = mate.row + dr
            mc = mate.col + dc
            if not state.is_in_bounds(mr, mc) or not state.grid.is_passable(mr, mc):
                all_can_move = False
                break
            mate_to = state.grid.get(mr, mc)
            if _cavalry_blocked_by_terrain(mate, mate_to):
                all_can_move = False
                break
            # 高度差规则同样约束阵型伙伴（相对各自所在格）
            mate_from = state.grid.get(mate.row, mate.col)
            if mate_from and mate_to and abs(mate_to.height - mate_from.height) > 1:
                all_can_move = False
                break
            occ = state.get_unit_at(mr, mc)
            if occ and occ.alive:
                if occ.player != unit.player:
                    all_can_move = False
                    break
                if occ.uid not in [m.uid for m in mates] and occ.uid != unit.uid:
                    all_can_move = False
                    break
            mate_moves.append((mate, mr, mc))

    # 阵型伙伴不能全部到达 → 提前取消（防止 AP 消耗）
    if mates and not all_can_move:
        return False

    # 骑士只能沿朝向方向移动
    if unit.type_id in ('knight',) and unit.direction:
        if (dr, dc) != dir_to_delta(unit.direction):
            return False
    # 首次移动扣 AP（其余移动免费；2026-12-21 与 GAME_RULES 1.1 一致：所有兵种统一，不再对象兵/骑兵/床弩特例）
    ap_cost = get_unit_ap_cost(unit, state)
    if ap_cost > 0:
        player_obj = state.players[unit.player]
        if player_obj.action_points < ap_cost - 1e-9:
            return False
        player_obj.action_points = max(0.0, player_obj.action_points - ap_cost)

    # 移动主单位
    unit.row, unit.col = tr, tc
    unit.has_moved = True
    unit.moves_this_turn += state.grid.get(tr, tc).move_cost()
    if len(unit.occupied_cells) == 1:
        unit.occupied_cells = [(tr, tc)]
    elif unit.type_id == 'elephant_warrior':
        # 身躯随锚点整体平移（JS moveElephantWarrior 的 newOccupiedCells）
        unit.occupied_cells = [(r + dr, c + dc) for (r, c) in unit.occupied_cells]

    # 批量移动阵型伙伴
    if mates:
        for mate, mr, mc in mate_moves:
            mate.row, mate.col = mr, mc
            mate.has_moved = True
            mate.moves_this_turn += state.grid.get(mr, mc).move_cost()
            if len(mate.occupied_cells) == 1:
                mate.occupied_cells = [(mr, mc)]

    return True


def can_move_to(state: GameState, unit: Unit, tr: int, tc: int,
                mates: List[Unit] = None) -> bool:
    """检查目标格是否可移动。mates 为阵型伙伴列表（允许进入伙伴原位，但伙伴也必须在同一 move_unit 中移走）。"""
    if not state.is_in_bounds(tr, tc):
        return False
    if not state.grid.is_passable(tr, tc):
        return False
    to_cell = state.grid.get(tr, tc)
    # 轻骑兵不能进入山脉格（与 JS 单步/批量/权威端一致；只限进入，不限制离开/转向）
    if _cavalry_blocked_by_terrain(unit, to_cell):
        return False
    # 高度差规则（与客户端一致）：单位只能进入"比自身（所在格）高或低 1 个高度（含相等）"的格子，
    # 用原始绝对高度比较，上下双向一致；深水 -2 与平原 0 差 2 → 自然不可直达
    from_cell = state.grid.get(unit.row, unit.col)
    if from_cell and to_cell and abs(to_cell.height - from_cell.height) > 1:
        return False
    # 单位不能重叠（阵型伙伴原位除外）
    occ = state.get_unit_at(tr, tc)
    if occ and occ.alive and occ.uid != unit.uid:
        if mates and any(m.uid == occ.uid for m in mates):
            return True  # 伙伴原位允许（由调用方确保伙伴同时移走）
        return False
    return True


# ─── 攻击目标枚举 ───

def get_line_cells(state: GameState, unit: Unit) -> List[Tuple[int, int]]:
    """方向直线上的所有格子（弓箭手射程12、弩手16、床弩15）。"""
    dr, dc = dir_to_delta(unit.direction)
    rng = unit.attack_range
    cells = []
    r, c = unit.row + dr, unit.col + dc
    for _ in range(rng):
        if not state.is_in_bounds(r, c):
            break
        occ = state.get_unit_at(r, c)
        if occ and occ.alive:
            cells.append((r, c))
            break
        # 遇到基地也停
        for pid, base in state.bases.items():
            if base['start_row'] <= r <= base['end_row'] and \
               base['start_col'] <= c <= base['end_col']:
                cells.append((r, c))
                return cells
        cells.append((r, c))
        r += dr
        c += dc
    return cells


def get_line_ray_cells(state: GameState, unit: Unit, max_dist: int, skip_allies: bool = True) -> List[Tuple[int, int]]:
    """方向射线：从 unit 朝向方向逐格扫描，返回所有格子直到遇到第一个敌人/基地。
    友军不阻挡（skip_allies=True时跳过友军继续）。"""
    dr, dc = dir_to_delta(unit.direction)
    cells = []
    for d in range(1, max_dist + 1):
        nr = unit.row + dr * d
        nc = unit.col + dc * d
        if not state.is_in_bounds(nr, nc):
            break
        occ = state.get_unit_at(nr, nc)
        if occ and occ.alive:
            if occ.player != unit.player:
                cells.append((nr, nc))
                break  # 遇到敌人停
            elif not skip_allies:
                break  # 友军挡路（不跳过时停）
            # skip_allies=True: 跳过友军继续
        # 检查基地
        for pid, base in state.bases.items():
            if base['start_row'] <= nr <= base['end_row'] and \
               base['start_col'] <= nc <= base['end_col']:
                cells.append((nr, nc))
                return cells
        cells.append((nr, nc))
    return cells

def get_spearman_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """长矛兵：方向前方第 3 和第 4 格。"""
    targets = []
    dr, dc = dir_to_delta(unit.direction)
    for dist in [3, 4]:
        nr = unit.row + dr * dist
        nc = unit.col + dc * dist
        if not state.is_in_bounds(nr, nc):
            continue
        occ = state.get_unit_at(nr, nc)
        if occ and occ.alive and occ.player != unit.player:
            targets.append((nr, nc, occ))
            break
    return targets

def get_archer_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """弓箭手：方向直线抛射12格，友军不挡路。"""
    targets = []
    for r, c in get_line_ray_cells(state, unit, 12, skip_allies=True):
        occ = state.get_unit_at(r, c)
        if occ and occ.alive and occ.player != unit.player:
            targets.append((r, c, occ))
            break
    return targets

def get_crossbow_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """弩手：方向直线16格，受高地阻挡。"""
    targets = []
    dr, dc = dir_to_delta(unit.direction)
    for d in range(1, 17):
        nr = unit.row + dr * d
        nc = unit.col + dc * d
        if not state.is_in_bounds(nr, nc):
            break
        # 高地阻挡：途经格或目标格高度 > 攻击者所在格高度则停（规则文档 10.2）
        cell = state.grid.get(nr, nc)
        atk_cell = state.grid.get(unit.row, unit.col)
        if cell and atk_cell and cell.height > atk_cell.height:
            break
        occ = state.get_unit_at(nr, nc)
        if occ and occ.alive:
            if occ.player != unit.player:
                targets.append((nr, nc, occ))
                break
            # 友军不挡路，继续
        cells = None  # 暂不返回中间格
    return targets


def get_axe_warrior_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """战斧兵：方向前方 1 格（单兵）。阵型中攻击由 get_formation_attack_targets 处理。"""
    targets = []
    dr, dc = dir_to_delta(unit.direction)
    nr, nc = unit.row + dr, unit.col + dc
    if state.is_in_bounds(nr, nc):
        occ = state.get_unit_at(nr, nc)
        if occ and occ.alive and occ.player != unit.player:
            targets.append((nr, nc, occ))
    return targets


def get_axe_warrior_formation_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """战斧兵楔形阵型：缺口方向 1~2 格（dir_dr 指向缺口，攻击方向指向缺口）。"""
    from .formations import find_wedge_formations
    pid = unit.player
    wedges = find_wedge_formations(state, pid, unit_type='axe_warrior')
    for fm in wedges:
        if any(p.uid == unit.uid for p in fm['pieces']):
            # 攻击方向 = 缺口方向
            dr = fm['dir_dr']
            dc = fm['dir_dc']
            targets = []
            for dist in [1, 2]:
                nr = unit.row + dr * dist
                nc = unit.col + dc * dist
                if state.is_in_bounds(nr, nc):
                    occ = state.get_unit_at(nr, nc)
                    if occ and occ.alive and occ.player != unit.player:
                        targets.append((nr, nc, occ))
            return targets
    return []


def get_cavalry_melee_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """骑兵近战：方向前方 1 格 + 左右两侧。"""
    dr, dc = dir_to_delta(unit.direction)
    targets = []
    # 前方格
    nr, nc = unit.row + dr, unit.col + dc
    if state.is_in_bounds(nr, nc):
        occ = state.get_unit_at(nr, nc)
        if occ and occ.alive and occ.player != unit.player:
            targets.append((nr, nc, occ))
    # 左右侧
    perp_dirs = [(dc, -dr), (-dc, dr)]  # 垂直方向
    for pdr, pdc in perp_dirs:
        nr, nc = unit.row + dr + pdr, unit.col + dc + pdc
        if state.is_in_bounds(nr, nc):
            occ = state.get_unit_at(nr, nc)
            if occ and occ.alive and occ.player != unit.player:
                targets.append((nr, nc, occ))
    return targets


def get_mage_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """魔法师：射程20内最近敌人（无视护甲）"""
    return _get_nearest_enemies(state, unit, 20, limited=True)


def get_healer_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """治疗师：射程12内伤血友方"""
    targets = []
    for friend in state.players[unit.player].alive_units:
        if friend.uid == unit.uid:
            continue
        dr = abs(friend.row - unit.row)
        dc = abs(friend.col - unit.col)
        if max(dr, dc) <= 12 and friend.hp < friend.max_hp:
            targets.append((friend.row, friend.col, friend))
    return targets


def get_ballista_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """
    床弩：方向直线射线，射程 15（最大 20）。
    沿单位朝向方向逐格前进，命中路径上所有敌方单位。
    （基地不被当作攻击目标 — 仅返回敌方单位）
    """
    targets = []
    dr, dc = dir_to_delta(unit.direction)
    rng = 20  # 实际射程 20（游戏代码 maxRange=20）
    r, c = unit.row + dr, unit.col + dc
    for _ in range(rng):
        if not state.is_in_bounds(r, c):
            break
        # 高地阻挡：途经格或目标格高度 > 攻击者所在格高度则停（规则文档 10.2）
        cell = state.grid.get(r, c)
        atk_cell = state.grid.get(unit.row, unit.col)
        if cell and atk_cell and cell.height > atk_cell.height:
            break
        occ = state.get_unit_at(r, c)
        if occ and occ.alive and occ.player != unit.player:
            # 检查盾兵阻挡
            if _is_blocked_by_shield(state, unit, occ, r, c):
                break
            targets.append((r, c, occ))
        # 遇到基地则停止（不把基地作为攻击目标）
        hit_base = False
        for pid, base in state.bases.items():
            if base['start_row'] <= r <= base['end_row'] and \
               base['start_col'] <= c <= base['end_col']:
                hit_base = True
                break
        if hit_base:
            break
        r += dr
        c += dc
    return targets


def get_elephant_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """象兵目标（与 JS ElephantWarriorManager.getAttackRange 对齐，2026-12-22）：
    - 远程：从“方向格”（身躯第二格）沿朝向前方直线 16 格；首个单位阻挡（友军也挡），
      高地（格高 > 象兵高度）阻挡；命中第一个敌方单位；
    - 近战践踏：方向格前方一格的 3×3 内所有敌方单位；
    旧实现按“最近敌人”全向找目标，AI 会对象兵射程/方向外的敌人下 ATTACK，JS handleSpaceKey
    找不到对应目标返回 false → 连续失败后 AI 整回合停手（公共 BUG d12r）。
    """
    targets = []
    seen = set()
    d = dir_to_delta(unit.direction) if unit.direction else (0, 1)
    occ_cells = list(getattr(unit, 'occupied_cells', []) or [])
    if len(occ_cells) >= 2:
        dir_cell = occ_cells[1]
    else:
        dir_cell = (unit.row + d[0], unit.col + d[1])
    if not isinstance(dir_cell, tuple):
        dir_cell = (dir_cell[0], dir_cell[1])
    # 远程直线
    for i in range(1, 17):
        r = dir_cell[0] + d[0] * i
        c = dir_cell[1] + d[1] * i
        if not state.is_in_bounds(r, c):
            break
        cell = state.grid.get(r, c)
        if cell and cell.height > unit.height:
            break
        occ = state.get_unit_at(r, c)
        if occ and occ.alive:
            if occ.player != unit.player and (r, c) not in seen:
                seen.add((r, c)); targets.append((r, c, occ))
            break
    # 近战 3x3（方向格前方一格为中心）
    center_r = dir_cell[0] + d[0]
    center_c = dir_cell[1] + d[1]
    for rr in range(center_r - 1, center_r + 2):
        for cc in range(center_c - 1, center_c + 2):
            if not state.is_in_bounds(rr, cc):
                continue
            occ = state.get_unit_at(rr, cc)
            if occ and occ.alive and occ.player != unit.player and (rr, cc) not in seen:
                seen.add((rr, cc)); targets.append((rr, cc, occ))
    return targets


def _blocked_by_height(state: GameState, unit: Unit, tr: int, tc: int) -> bool:
    """射线途经格或目标格高度 > 攻击者所在格高度 → 被高地阻挡（规则文档 10.2）。"""
    atk_cell = state.grid.get(unit.row, unit.col)
    if not atk_cell:
        return False
    dr = tr - unit.row
    dc = tc - unit.col
    steps = max(abs(dr), abs(dc))
    for i in range(1, steps + 1):
        r = unit.row + round(dr * i / steps)
        c = unit.col + round(dc * i / steps)
        cell = state.grid.get(r, c)
        if cell and cell.height > atk_cell.height:
            return True
    return False


def _get_nearest_enemies(state: GameState, unit: Unit, max_range: int,
                         limited: bool = True, height_blocked: bool = False) -> List[Tuple[int, int, Unit]]:
    enemies = state.players[3 - unit.player].alive_units
    results = []
    min_dist = float('inf')
    for e in enemies:
        dist = max(abs(e.row - unit.row), abs(e.col - unit.col))
        if dist <= max_range:
            if height_blocked and _blocked_by_height(state, unit, e.row, e.col):
                continue
            results.append((e.row, e.col, e))
            if limited and dist < min_dist:
                min_dist = dist
    if limited and results:
        # 只返回最近
        min_dist = min(max(abs(r - unit.row), abs(c - unit.col)) for r, c, _ in results)
        results = [(r, c, e) for r, c, e in results
                   if max(abs(r - unit.row), abs(c - unit.col)) == min_dist]
    return results


def _get_unit_formations(state: GameState, pid: int, unit_type: str) -> list:
    """获取指定类型单位的所有阵型（避免在循环中重复导入）。"""
    from .formations import find_diagonal_formations, find_wedge_formations
    result = find_diagonal_formations(state, pid, unit_type)
    if unit_type in ('spearman', 'axe_warrior', 'strong_civilian'):
        result.extend(find_wedge_formations(state, pid, unit_type))
    return result


def _compute_attack_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """返回该单位当前所有可攻击目标（通用分发）。
    
    各兵种攻击规则（对应 JS 端）：
    弓箭手:     方向射线 12 格，遇敌停，友军不挡
    弩手:       方向射线 16 格，高地阻挡
    长矛兵:     方向前方第 3、4 格
    剑士:       不能单独攻击（仅阵型）
    民夫类:     不能单独攻击（仅阵型）
    魔法师:     全图半径 20 格
    床弩:       全图半径 15 格
    治疗师:     全图半径 12 格
    骑兵近战:   方向前方 1 格 + 左右侧
    骑兵远程:   方向射线 12 格
    象兵:       方向射线 16 格
    """
    if unit.has_attacked or not unit.alive:
        return []
    if unit.current_cooldown > 0:
        return []

    tid = unit.type_id
    from .formations import (has_formation, get_unit_formation,
                              get_formation_attack_targets,
                              find_diagonal_formations, find_wedge_formations)

    # 需要阵型才能攻击的单位（剑士/民夫/长矛兵）
    need_formation = ('sword_warrior', 'civilian', 'strong_civilian',
                      'swift_civilian', 'spearman')
    if tid in need_formation:
        # 1) 检查是否在有效阵型中
        fm = get_unit_formation(state, unit)
        if fm is None:
            return []
        # 2) 在阵型中 → 用阵型攻击范围
        if 'wedge' in fm['id'] or 'traditional' in fm['id']:
            pid = unit.player
            result = []
            all_targets = get_formation_attack_targets(state, pid)
            for r, c, fid in all_targets:
                if fid == fm['id']:
                    occ = state.get_unit_at(r, c)
                    if occ:
                        result.append((r, c, occ))
            # 如果是长矛兵且阵型攻击无目标，用楔形方向攻击
            if not result and tid == 'spearman' and 'wedge' in fm['id']:
                # 从楔形阵型获取缺口方向
                dr = fm.get('dir_dr', 0)
                dc = fm.get('dir_dc', 0)
                if dr or dc:
                    for dist in [3, 4]:
                        nr = unit.row + dr * dist
                        nc = unit.col + dc * dist
                        if state.is_in_bounds(nr, nc):
                            occ = state.get_unit_at(nr, nc)
                            if occ and occ.alive and occ.player != unit.player:
                                result.append((nr, nc, occ))
                                break
            return result
        return []

    # 战斧兵（阵型单位路径，与 need_formation 共享）
    # 骑士（2026-12-22 方向锁定联动）：JS 骑士攻击是朝向锥形（直线 3 格 + 首格两翼，首格敌人阻挡直线）。
    # 本模拟器保守地只枚举“沿当前朝向直线 1~3 格的首个敌人”：AI 执行端攻击前会按目标方向更新朝向，
    # 直线目标方向与当前朝向一致，因此不会出现“已锁向骑士被转向后再攻击”的非法动作；
    # 两翼目标需要保持主朝向（按目标 delta 转向会变成斜向而 JS 拒绝），故不在此枚举。
    if tid == 'knight' and getattr(state, 'bridge_mode', False):
        d = dir_to_delta(unit.direction) if unit.direction else (0, 0)
        if d not in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            return []
        result = []
        for dist in (1, 2, 3):
            r = unit.row + d[0] * dist
            c = unit.col + d[1] * dist
            if not state.is_in_bounds(r, c):
                break
            occ = state.get_unit_at(r, c)
            if occ and occ.alive:
                if occ.player != unit.player:
                    result.append((r, c, occ))
                    break
                # 友军不阻挡直线（与 JS getAttackRange 的 continue 对齐）
        return result

    # 战斧兵（阵型单位路径，与 need_formation 共享）
    if tid == 'axe_warrior':
        # 楔形阵型攻击（由 get_formation_attack_targets 从全体 piece 计算，覆盖所有 3 人方向）
        fm = get_unit_formation(state, unit)
        if fm:
            all_targets = get_formation_attack_targets(state, unit.player)
            result = []
            for r, c, fid in all_targets:
                if fid == fm['id']:
                    occ = state.get_unit_at(r, c)
                    if occ:
                        result.append((r, c, occ))
            if result:
                return result
        return get_axe_warrior_targets(state, unit)

    # 远程/特殊攻击
    if tid == 'archer':
        return get_archer_targets(state, unit)
    elif tid == 'crossbowman':
        return get_crossbow_targets(state, unit)
    elif tid == 'spearman':
        # 已在上面处理过了（不会走到这里）
        return []
    elif tid == 'mage':
        return get_mage_targets(state, unit)
    elif tid == 'healer':
        return get_healer_targets(state, unit)
    elif tid == 'ballista':
        return get_ballista_targets(state, unit)
    elif tid == 'elephant_warrior':
        return get_elephant_targets(state, unit)
    elif tid == 'thrower_civilian':
        return _get_nearest_enemies(state, unit, 3, limited=False)
    elif tid == 'cavalry' and unit.cavalry_mode == 'archer':
        return _get_nearest_enemies(state, unit, 12, limited=True)
    elif tid == 'cavalry':
        return get_cavalry_melee_targets(state, unit)

    # 通用近战
    enemy_player = 3 - unit.player
    targets = []
    for e in state.players[enemy_player].alive_units:
        dr = abs(e.row - unit.row)
        dc = abs(e.col - unit.col)
        if dr + dc == 1:
            targets.append((e.row, e.col, e))
        if unit.flexible_attack and dr <= 1 and dc <= 1 and not (dr == 0 and dc == 0):
            if (e.row, e.col, e) not in targets:
                targets.append((e.row, e.col, e))
    return targets


def get_attack_targets(state: GameState, unit: Unit) -> List[Tuple[int, int, Unit]]:
    """攻击目标（带状态版本缓存）。

    2026-12-21：搜索/威胁评估/反击预测会在同一局面上反复查询同一单位的攻击目标；
    阵型检测与射线/范围扫描较重（基准中占决策耗时大头），故按 GameState 版本缓存。
    apply_action 开始时会递增 _state_version；任何真实状态修改后缓存自动失效。
    """
    if state is None or unit is None:
        return []
    ver = getattr(state, '_state_version', 0)
    cache = getattr(state, '_attack_cache', None)
    if cache is None or getattr(state, '_attack_cache_ver', None) != ver:
        cache = {}
        try:
            state._attack_cache = cache
            state._attack_cache_ver = ver
        except Exception:
            return _compute_attack_targets(state, unit)
    key = (unit.uid, unit.row, unit.col, unit.direction, unit.current_cooldown,
           bool(unit.has_attacked), unit.cavalry_mode, getattr(unit, 'shield_mode', ''),
           unit.moves_this_turn)
    try:
        if key in cache:
            return cache[key]
    except Exception:
        return _compute_attack_targets(state, unit)
    res = _compute_attack_targets(state, unit)
    cache[key] = res
    return res


def can_attack(state: GameState, unit: Unit, tr: int, tc: int) -> bool:
    for r, c, _ in get_attack_targets(state, unit):
        if r == tr and c == tc:
            return True
    return False


# ─── 伤害计算 ───

def resolve_attack(state: GameState, attacker: Unit, target: Unit,
                   attack_power: int = None) -> Dict:
    """
    执行完整攻击流程。
    返回伤害报告，会修改 target 的血量。
    """
    if target.is_dead:
        return {'damage': 0, 'killed': False, 'penetration': 0}

    # 战斧兵单兵伤害=8（JS hardcoded），阵型伤害=unit.damage=12
    if attacker.type_id == 'axe_warrior' and attack_power is None:
        from .formations import has_formation
        if has_formation(state, attacker):
            base_damage = 12  # 阵型伤害
        else:
            base_damage = 8   # 单兵伤害
    # 长矛兵楔形阵型：伤害 = 6 + x * (floor(x/4) + 1), x = 移动距离和
    elif attacker.type_id == 'spearman':
        from .formations import get_unit_formation
        fm = get_unit_formation(state, attacker)
        if fm and 'wedge' in fm.get('id', ''):
            # 阵型总移动步数 = 所有阵型成员的 moves_this_turn 之和
            fm_moves = sum(p.moves_this_turn for p in fm['pieces'])
            target_moves = target.moves_this_turn
            x = fm_moves + target_moves
            base_damage = 6 + x * (x // 4 + 1)
        else:
            base_damage = attacker.damage  # 单兵 = 8
    else:
        base_damage = attack_power if attack_power is not None else attacker.damage

    pen = attacker.armor_penetration
    # 战斧兵所有攻击破甲（skipArmor=true）
    ignore_armor = attacker.magic_attack or target.type_id == 'mage' or attacker.type_id == 'axe_warrior'

    # 骑士首次受击免疫
    if target.first_attack_immunity:
        target.first_attack_immunity = False
        return {'damage': 0, 'killed': False, 'blocked_by_immunity': True,
                'penetration': pen}

    # 碎甲效果（战斧）
    if attacker.armor_break > 0:
        target.apply_armor_break(attacker.armor_break)

    # 盾兵保护
    shield_reduction = _check_shield_protection(state, target)
    base_damage = max(0, base_damage - shield_reduction)

    actual_damage = target.take_damage(base_damage, pen, ignore_armor)
    attacker.damage_dealt += actual_damage

    # ── 战斗日志 ──
    from .formations import get_unit_formation
    fm = get_unit_formation(state, attacker) if target.is_dead or True else None
    fm_id = fm.get('id', '') if fm else ''
    # 获取 step 计数器（从全局步数）
    log_entry = {
        'round': state.round,
        'pid': attacker.player,
        'attacker_id': attacker.uid,
        'attacker_type': attacker.type_id,
        'target_id': target.uid,
        'target_type': target.type_id,
        'damage': actual_damage,
        'kill': target.is_dead,
        'formation_id': fm_id,
    }
    # 每个 GameState 存自己的战斗日志；只有正常对局/旧脚本才镜像到模块级 COMBAT_LOG，
    # 搜索克隆（log_to_global=False）不会相互污染/无限增长全局日志。
    if hasattr(state, 'combat_log') and isinstance(state.combat_log, list):
        state.combat_log.append(dict(log_entry))
    if getattr(state, 'log_to_global', True):
        COMBAT_LOG.append(log_entry)

    result = {
        'damage': actual_damage,
        'killed': target.is_dead,
        'penetration': pen,
        'target_hp_remaining': target.hp,
    }

    # 冲击效果（壮汉）
    if attacker.impact > 0 and not target.is_dead:
        impact_damage = _apply_impact(state, target, attacker)
        if impact_damage > 0:
            result['impact_damage'] = impact_damage
            result['killed'] = target.is_dead or target.hp <= 0

    return result


def _check_shield_protection(state: GameState, target: Unit) -> int:
    """检查盾兵保护：保护值4"""
    for friend in state.players[target.player].alive_units:
        if friend.type_id == 'shield_bearer' and friend.shield_mode != 'broken':
            dr = abs(friend.row - target.row)
            dc = abs(friend.col - target.col)
            if dr + dc <= 1:  # 相邻
                return 4 if friend.shield_mode == 'erected' else 2
    return 0


def _is_blocked_by_shield(state: GameState, attacker: Unit, target: Unit,
                           target_row: int, target_col: int) -> bool:
    """
    检查目标是否受盾兵 erected 模式保护，阻挡远程攻击。
    若被阻挡，标记攻击者 attacked_shield_this_turn = True（该回合不能再移动）。
    例外：弓箭手 (archer) 和弩手 (crossbowman) 不受此限制（攻击完仍可移动）。
    """
    for friend in state.players[target.player].alive_units:
        if friend.type_id != 'shield_bearer' or friend.shield_mode != 'erected':
            continue
        # 盾兵保护范围：自身 + 垂直方向两侧（共3格）
        prange = [friend.row]
        if friend.row > 0: prange.append(friend.row - 1)
        if friend.row < state.config.grid_height - 1: prange.append(friend.row + 1)
        if target_row not in prange or target_col != friend.col:
            continue
        # 判断攻击方向是否被阻挡
        dr = target_row - attacker.row
        dc = target_col - attacker.col
        if abs(dr) >= abs(dc) and dr != 0:
            # 弓箭手和弩手不受此限制
            if attacker.type_id not in ('archer', 'crossbowman'):
                attacker.attacked_shield_this_turn = True
            return True  # 垂直方向被挡
    return False


def _apply_impact(state: GameState, target: Unit, attacker: Unit) -> int:
    """冲击：击退一格，后方有敌军则追加伤害。"""
    # 检查是否在基地内（免疫冲击）
    for pid, base in state.bases.items():
        if base['start_row'] <= target.row <= base['end_row'] and \
           base['start_col'] <= target.col <= base['end_col']:
            return 0  # 基地内免疫冲击

    # 从攻击者位置计算推方向（攻击者反方向）
    dr = target.row - attacker.row
    dc = target.col - attacker.col
    if dr == 0 and dc == 0:
        return 0  # 同位置，不处理
    # 归一化为单位向量（逐格推）
    if abs(dr) >= abs(dc):
        dr = 1 if dr > 0 else -1
        dc = 0
    else:
        dr = 0
        dc = 1 if dc > 0 else -1
    push_row, push_col = target.row + dr, target.col + dc

    if not state.is_in_bounds(push_row, push_col):
        return 0
    if not state.grid.is_passable(push_row, push_col):
        return 0
    occ = state.get_unit_at(push_row, push_col)
    if occ and occ.alive:
        # 后方有敌军，追加伤害
        occ.take_damage(4)
        return 4
    # 移动单位
    target.row, target.col = push_row, push_col
    return 0


# ─── 行动点（每回合首次移动扣除，后续免费） ───

def get_unit_ap_cost(unit: Unit, state: GameState = None) -> float:
    """
    返回移动该单位所需的行动点（允许小数）。
    核心规则：每单位每回合**首次移动**扣 AP，后续移动 0 AP。

    普通兵种：每回合首次移动扣 AP，后续移动免费。
    象兵例外：每次移动都扣 1 AP（不考虑首次/后续）。

    兵种首次移动消耗（非象兵）:
    - 床弩 ballista                → 2 AP
    - 骑兵 cavalry / 骑士 knight   → 2 AP
    - 步兵/弓手/其他               → 1 AP
    - 阵型中单位                    → 1/N (N=阵型单位数)

    注意: knight_apprentice 的移动消耗等同于步兵 (1 AP)。
    """

    # 与 JS GAME_RULES 1.1 / movement_manager.getActionPointCost 对齐：
    # - 每回合首次移动才扣 AP，后续移动免费（象兵也不例外）；
    # - 首次移动统一 1 AP（不再按兵种 2/4）；阵型中为 1/x（x=回合开始最大阵型人数）。
    if unit.moves_this_turn > 0:
        return 0.0
    # 桥接可传入 JS 实际算出的首移 AP（含回合开始阵型快照/一鼓作气等）
    bridged = getattr(unit, 'first_move_ap_cost', None)
    if bridged is not None:
        try:
            return max(0.0, float(bridged))
        except (TypeError, ValueError):
            pass
    base = 1.0
    if state is not None:
        # 桥接的回合开始阵型人数优先（单位已离开阵型仍保留折扣）
        snap = int(getattr(unit, 'turn_start_formation_size', 0) or 0)
        if snap > 1:
            return min(base, 1.0 / snap)
        # 否则按当前检测到的、包含该单位的最大阵型
        try:
            from .formations import find_diagonal_formations, find_wedge_formations, find_snake_formations
            largest = 1
            for ut in ['civilian', 'sword_warrior', 'strong_civilian', 'swift_civilian']:
                for fm in find_diagonal_formations(state, unit.player, ut):
                    if any(p.uid == unit.uid for p in fm.get('pieces', [])):
                        largest = max(largest, len(fm.get('pieces', [])))
            for fm in find_wedge_formations(state, unit.player):
                if any(p.uid == unit.uid for p in fm.get('pieces', [])):
                    largest = max(largest, len(fm.get('pieces', [])))
            for ut in ['archer', 'crossbowman', 'spearman', 'axe_warrior']:
                for fm in find_snake_formations(state, unit.player, ut):
                    if any(p.uid == unit.uid for p in fm.get('pieces', [])):
                        largest = max(largest, len(fm.get('pieces', [])))
            if largest > 1:
                return min(base, 1.0 / largest)
        except Exception:
            pass
    return base


def _get_active_formations_for_unit(state: GameState, unit) -> List[Dict]:
    """返回 unit 所在的所有活跃阵型列表。"""
    from .rules import detect_formations
    all_fm = detect_formations(state, unit.player)
    return [fm for fm in all_fm if unit in fm.get('units', [])]


def can_afford_action(state: GameState, unit: Unit) -> bool:
    """单位是否有足够 AP 移动（允许小数）。"""
    return state.players[unit.player].action_points >= get_unit_ap_cost(unit, state)


def consume_ap(state: GameState, unit: Unit) -> float:
    """
    扣除该单位移动所需的行动点（允许小数）。
    每回合首次移动才扣，后续移动 cost=0。
    返回实际扣除的 AP 值，失败返回 0。
    """
    cost = get_unit_ap_cost(unit, state)
    if cost == 0.0:
        return 0.0
    player = state.players[unit.player]
    if player.action_points < cost - 1e-9:
        return 0.0
    player.action_points -= cost
    return cost


# ─── 阵型检测（简化版: 2人传统对角线 + 3人楔形 + 一字长蛇） ───

def detect_formations(state: GameState, player: int) -> List[Dict]:
    """
    阵型检测入口。
    返回 [{type, units, center_row, center_col, bonus}, ...]
    """
    result = []
    result.extend(_detect_traditional(state, player))
    result.extend(_detect_wedge(state, player))
    result.extend(_detect_snake(state, player))
    return result


def _detect_traditional(state: GameState, player: int) -> List[Dict]:
    """2人传统对角线阵型"""
    alive = state.players[player].alive_units
    formations = []
    for i, u1 in enumerate(alive):
        for u2 in alive[i + 1:]:
            if u1.type_id != u2.type_id:
                continue
            dr = abs(u1.row - u2.row)
            dc = abs(u1.col - u2.col)
            if (dr == 1 and dc == 1):  # 对角线相邻
                center_r = (u1.row + u2.row) // 2
                center_c = (u1.col + u2.col) // 2
                formations.append({
                    'type': 'traditional',
                    'unit_type': u1.type_id,
                    'units': [u1, u2],
                    'center_row': center_r,
                    'center_col': center_c,
                    'bonus': 'attack_power',
                })
    return formations


def _detect_wedge(state: GameState, player: int) -> List[Dict]:
    """3人楔形阵型：3个同类型围一个空格（缺口方向攻击+1距离）"""
    alive = state.players[player].alive_units
    formations = []
    for r in range(1, state.config.grid_height - 1):
        for c in range(1, state.config.grid_width - 1):
            if state.get_unit_at(r, c) is not None:
                continue
            # 检查周围8格中属于该玩家的同类型单位
            from collections import Counter
            nearby = []
            for dr, dc in DIRS_8:
                u = state.get_unit_at(r + dr, c + dc)
                if u and u.alive and u.player == player:
                    nearby.append(u)
            if len(nearby) < 3:
                continue
            # 按类型计数
            type_counts = Counter(u.type_id for u in nearby)
            for tid, cnt in type_counts.items():
                if cnt >= 3:
                    center_r, center_c = r, c
                    # 找缺口方向（没有单位的方向即为缺口）
                    missing_dir = None
                    for dname, (dr, dc) in DIR_OFFSETS.items():
                        nr, nc = r + dr, c + dc
                        occ = state.get_unit_at(nr, nc)
                        if occ and occ.alive and occ.player == player:
                            continue
                        if abs(dr) <= 1 and abs(dc) <= 1 and not (dr == 0 and dc == 0):
                            # 这个方向是缺口
                            missing_dir = dname
                            break
                    if missing_dir:
                        wedge_units = [u for u in nearby if u.type_id == tid][:3]
                        formations.append({
                            'type': 'wedge',
                            'unit_type': tid,
                            'units': wedge_units,
                            'center_row': center_r,
                            'center_col': center_c,
                            'direction': missing_dir,
                            'bonus': 'range+1',
                        })
    return formations


def _detect_snake(state: GameState, player: int) -> List[Dict]:
    """一字长蛇阵(3+)：同行/列连续相邻"""
    alive = state.players[player].alive_units
    positions = {(u.row, u.col): u for u in alive}
    visited = set()
    formations = []

    # 水平方向
    for r in range(state.config.grid_height):
        for c in range(state.config.grid_width):
            if (r, c) in visited or (r, c) not in positions:
                continue
            snake = []
            cc = c
            while cc < state.config.grid_width and (r, cc) in positions:
                snake.append(positions[(r, cc)])
                visited.add((r, cc))
                cc += 1
            if len(snake) >= 3:
                formations.append({
                    'type': 'snake',
                    'unit_type': snake[0].type_id,
                    'units': snake,
                    'center_row': r,
                    'center_col': (snake[0].col + snake[-1].col) // 2,
                    'orientation': 'horizontal',
                    'bonus': 'ap_cost_reduced',
                })

    # 垂直方向
    visited.clear()
    for c in range(state.config.grid_width):
        for r in range(state.config.grid_height):
            if (r, c) in visited or (r, c) not in positions:
                continue
            snake = []
            rr = r
            while rr < state.config.grid_height and (rr, c) in positions:
                snake.append(positions[(rr, c)])
                visited.add((rr, c))
                rr += 1
            if len(snake) >= 3:
                formations.append({
                    'type': 'snake',
                    'unit_type': snake[0].type_id,
                    'units': snake,
                    'center_row': (snake[0].row + snake[-1].row) // 2,
                    'center_col': c,
                    'orientation': 'vertical',
                    'bonus': 'ap_cost_reduced',
                })

    return formations
