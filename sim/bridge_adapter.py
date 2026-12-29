"""
bridge_adapter.py — 把 JS `_collectAIBridgeState` 的载荷还原为 Python GameState（2026-12-21）

修复：
- 地图宽高不再颠倒：Grid(width, height)，并读取显式 grid_width/grid_height 与 grid_data 的 [row][col]；
- 完整还原地形/高度（water/plains/mountain 与 height），修掉此前 AI 只能看到全平原 0 高度的问题；
- 还原全部单位字段（护甲值/耐久、穿透、冷却、朝向、已攻击、盾/骑形态、预置的当回合首移 AP 等），
  使模拟器与真实对局一致；同 uid 只建一次（防多格单位重复）。
"""
from typing import Dict, Tuple

from .config import GameConfig, UnitDef, FormationDef
from .game_state import GameState
from .grid import Grid
from .unit import Unit

# JS 地形名 → 模拟器内部名（统一用 JS 的 'plains'；兼容旧 'plain'）
_TERRAIN_NORMALIZE = {
    'plain': 'plains', 'plains': 'plains', 'grass': 'plains',
    'water': 'water', 'mountain': 'mountain', 'hill': 'plains', 'highland': 'plains', 'lowland': 'plains',
}


def _num(v, default=0.0):
    try:
        if v is None:
            return default
        return float(v)
    except (TypeError, ValueError):
        return default


def _int(v, default=0):
    try:
        if v is None:
            return default
        return int(round(float(v)))
    except (TypeError, ValueError):
        return default


def _normalize_terrain(name) -> str:
    s = str(name or 'plains').strip().lower()
    return _TERRAIN_NORMALIZE.get(s, 'plains')


def build_state_from_bridge(data: dict, unit_defs=None, formation_defs=None) -> Tuple[GameState, dict]:
    """由桥接请求载荷构建独立的 GameState。

    支持的最小载荷（供测试直接构造）：player_id / grid_width / grid_height / grid_data / units /
    action_points_p1 / action_points_p2；缺省地图尺寸时从 grid_data 推断。
    返回 (state, meta)；meta 包含 width/height/units_added/skipped。
    """
    data = data or {}
    unit_defs = unit_defs if unit_defs is not None else UnitDef.load_all()
    formation_defs = formation_defs if formation_defs is not None else {}
    pid = _int(data.get('player_id', 1), 1)
    if pid not in (1, 2):
        pid = 1

    grid_data = data.get('grid_data')
    if not isinstance(grid_data, list):
        grid_data = None
    inferred_h = len(grid_data) if grid_data else 0
    inferred_w = len(grid_data[0]) if (grid_data and isinstance(grid_data[0], list)) else 0
    w = _int(data.get('grid_width'), inferred_w or 50)
    h = _int(data.get('grid_height'), inferred_h or 30)
    if w <= 0:
        w = inferred_w or 50
    if h <= 0:
        h = inferred_h or 30

    config = GameConfig(grid_width=w, grid_height=h)
    state = GameState(config, unit_defs, formation_defs, deployment_mode=False)
    # 额外加入工事伪单位定义（只影响本次桥接状态，不修改全局 unit_defs）
    local_defs = dict(unit_defs)
    for _sid, _price in (('banner', 120), ('arrow_tower', 30), ('wall', 16)):
        if _sid not in local_defs:
            local_defs[_sid] = UnitDef(
                id=_sid, name=_sid, damage=0, armor=0, penetration=0,
                base_price=_price, hp=1, speed=0, range=0, properties={},
            )
    state.unit_defs = local_defs
    state.grid = Grid(w, h)
    state.config.grid_width = w
    state.config.grid_height = h

    # ── 地形/高度（按 [row][col]）──
    if grid_data:
        rows = min(h, len(grid_data))
        for r in range(rows):
            row = grid_data[r]
            if not isinstance(row, list):
                continue
            cols = min(w, len(row))
            for c in range(cols):
                cell = row[c]
                if cell is None:
                    continue
                if isinstance(cell, dict):
                    terrain = _normalize_terrain(cell.get('terrainType', cell.get('terrain', 'plains')))
                    height = _int(cell.get('height', 0), 0)
                else:
                    terrain = 'plains'
                    height = 0
                state.grid.set_terrain(r, c, terrain, height)

    state.current_player = pid
    state.preparation_player = pid
    state.phase = 'battle'
    state.round = max(1, _int(data.get('round', 1), 1))
    state.player1_ready = True
    state.player2_ready = True
    p1_ap = _num(data.get('action_points_p1', data.get('action_points', 8)), 8.0)
    p2_ap = _num(data.get('action_points_p2', 8), 8.0)
    state.players[1].action_points = p1_ap
    state.players[2].action_points = p2_ap
    state.players[pid].action_points = _num(data.get('action_points', p1_ap if pid == 1 else p2_ap), p1_ap if pid == 1 else p2_ap)
    state.players[1].max_action_points = 16
    state.players[2].max_action_points = 16
    # 金币/基地等级（UPGRADE 枚举/模拟需要；缺省用配置默认）
    if data.get('gold_p1') is not None:
        state.players[1].gold = _int(data.get('gold_p1'), state.players[1].gold)
    if data.get('gold_p2') is not None:
        state.players[2].gold = _int(data.get('gold_p2'), state.players[2].gold)
    base_levels = data.get('base_levels')
    if isinstance(base_levels, dict):
        for bpid in (1, 2):
            binfo = base_levels.get(str(bpid), base_levels.get(bpid))
            if isinstance(binfo, dict) and bpid in state.bases:
                try:
                    state.bases[bpid]['level'] = max(1, _int(binfo.get('level', 1), 1))
                    state.bases[bpid]['max_level'] = max(1, _int(binfo.get('maxLevel', 2), 2))
                except Exception:
                    pass
    state.allow_base_upgrade = bool(data.get('can_upgrade_base', False))
    state.log_to_global = False  # 常驻 worker 内部不写模块级日志，避免无限累积
    # 迷雾对局：载荷里的敌军只是当前视野内可见者；敌方列表为空 ≠ 敌方已被消灭。
    state.fog_limited = bool(data.get('fog_limited', False))
    # 来自 JS 真实对局的桥接状态：启用与 JS 一致的更严格兵种规则（如骑士方向锥/锁向）。
    # 纯 Python 自对弈基准（不走桥接）保持既有简化模拟，避免基准行为被这次 JS 修复连带改变。
    state.bridge_mode = True

    # ── 单位 ──
    seen = set()
    added = 0
    skipped = 0
    for u_data in data.get('units', []) or []:
        if not isinstance(u_data, dict):
            skipped += 1
            continue
        uid = str(u_data.get('uid') or u_data.get('id') or '').strip()
        if not uid:
            uid = 'u_%d' % (added + 1)
        if uid in seen:
            skipped += 1
            continue
        seen.add(uid)
        p = _int(u_data.get('player'), 0)
        if p not in (1, 2):
            skipped += 1
            continue
        type_id = u_data.get('type') or u_data.get('type_id')
        udef = unit_defs.get(type_id)
        if not udef:
            skipped += 1
            continue
        r = _int(u_data.get('row'), -1)
        c = _int(u_data.get('col'), -1)
        if not (0 <= r < h and 0 <= c < w):
            skipped += 1
            continue
        try:
            u = Unit.create(uid=uid, type_id=type_id, player=p, row=r, col=c, unit_def=udef)
        except Exception:
            skipped += 1
            continue
        # 真实对局字段覆盖（只覆盖载荷里确有的字段，缺省沿用单位定义）
        if 'hp' in u_data:
            u.hp = _int(u_data.get('hp'), u.hp)
            u.max_hp = _int(u_data.get('max_hp'), max(u.max_hp, u.hp))
        elif 'max_hp' in u_data:
            u.max_hp = _int(u_data.get('max_hp'), u.max_hp)
        for attr in ('damage', 'speed', 'attack_range', 'armor_value', 'armor_durability', 'penetration',
                     'armor_penetration', 'armor_break', 'impact', 'formation_attack_power'):
            if attr in u_data and u_data.get(attr) is not None:
                try:
                    setattr(u, attr, _int(u_data.get(attr), getattr(u, attr, 0)))
                except Exception:
                    pass
        # penetration 与 armor_penetration 在模拟器里是两个字段：JS 通常只传 armor_penetration
        if u_data.get('armor_penetration') is not None:
            u.armor_penetration = _int(u_data.get('armor_penetration'), 0)
            u.penetration = _int(u_data.get('penetration', u.armor_penetration), u.armor_penetration)
        elif u_data.get('penetration') is not None:
            u.penetration = _int(u_data.get('penetration'), 0)
            if u.armor_penetration == 0:
                u.armor_penetration = u.penetration
        if u_data.get('magic_attack') is not None:
            u.magic_attack = bool(u_data.get('magic_attack'))
        if u_data.get('flexible_attack') is not None:
            u.flexible_attack = bool(u_data.get('flexible_attack'))
        if u_data.get('first_attack_immunity') is not None:
            u.first_attack_immunity = bool(u_data.get('first_attack_immunity'))
        if u_data.get('shield_mode'):
            u.shield_mode = str(u_data.get('shield_mode'))
        if u_data.get('cavalry_mode'):
            u.cavalry_mode = str(u_data.get('cavalry_mode'))
        if u_data.get('direction'):
            u.direction = str(u_data.get('direction'))
        elif p == 1:
            u.direction = 'right'
        else:
            u.direction = 'left'
        if 'height' in u_data:
            u.height = _int(u_data.get('height'), 0)
        else:
            cell = state.grid.get(r, c)
            u.height = cell.height if cell else 0
        u.moves_this_turn = _int(u_data.get('moves_this_turn', 0), 0)
        u.has_moved = bool(u_data.get('has_moved', u.moves_this_turn > 0))
        u.has_attacked = bool(u_data.get('has_attacked', False))
        u.attacked_shield_this_turn = bool(u_data.get('attacked_shield_this_turn', False))
        if 'first_move_ap_cost' in u_data and u_data.get('first_move_ap_cost') is not None:
            u.first_move_ap_cost = _num(u_data.get('first_move_ap_cost'), 1.0)
        if 'turn_start_formation_size' in u_data:
            u.turn_start_formation_size = _int(u_data.get('turn_start_formation_size', 0), 0)
        if u_data.get('current_cooldown') is not None:
            u.current_cooldown = _int(u_data.get('current_cooldown'), 0)
        if u_data.get('attack_cooldown') is not None:
            u.attack_cooldown = _int(u_data.get('attack_cooldown'), 0)
        # statuses: JS 传 {stunned:true,...} 或列表 → 统一 dict
        st = u_data.get('statuses')
        if isinstance(st, dict):
            u.statuses = dict(st)
        elif isinstance(st, (list, tuple, set)):
            u.statuses = {str(x): True for x in st}
        # 多格单位：保留锚点/占据格；get_unit_at 仍以锚点为准，但不重复建单位
        occ = u_data.get('occupied_cells') or u_data.get('occupiedCells')
        cells = []
        if isinstance(occ, list):
            for cell in occ:
                if isinstance(cell, dict) and 'row' in cell and 'col' in cell:
                    cells.append((_int(cell['row']), _int(cell['col'])))
                elif isinstance(cell, (list, tuple)) and len(cell) >= 2:
                    cells.append((_int(cell[0]), _int(cell[1])))
        if cells:
            u.occupied_cells = cells
        state.players[p].add_unit(u)
        added += 1

    # 工事（军旗/箭塔/城墙）→ 不可移动、不参加行动枚举的伪单位。
    # 真实 JS 端由 fortification_manager 结算；Python 仅用它们评估目标价值、射程与攻击意图。
    state.blocked_cells = set()
    occupied = set()
    for _p in (1, 2):
        for _u in state.players[_p].alive_units:
            occupied.add((_u.row, _u.col))
    fort_added = 0
    for f_data in data.get('fortifications', []) or []:
        if not isinstance(f_data, dict):
            continue
        ftype = str(f_data.get('type') or '')
        if ftype not in ('banner', 'arrow_tower', 'wall'):
            continue
        fp = _int(f_data.get('player', 0), 0)
        if fp not in (1, 2):
            continue
        cells = f_data.get('cells') or [{'row': f_data.get('row'), 'col': f_data.get('col')}]
        coords = []
        for c in cells:
            try:
                rr, cc = _int(c.get('row'), -1), _int(c.get('col'), -1)
            except Exception:
                continue
            if 0 <= rr < h and 0 <= cc < w:
                coords.append((rr, cc))
        if not coords:
            continue
        # JS 已选择离 AI 最近且未被单位占据的可用格作为锚点；优先尊重它，
        # 缺失/冲突时才退回第一个空格。否则宽建筑（1×3 军旗）会总落在远侧，
        # AI 从另一侧贴近时仍看不到可攻击目标。
        pref = (_int(f_data.get('row'), -1), _int(f_data.get('col'), -1))
        if pref in coords and pref not in occupied:
            anchor = pref
        else:
            anchor = next((rc for rc in coords if rc not in occupied), None)
        if anchor is None:
            continue
        fuid = 'fort_%s' % (str(f_data.get('id') or ('%s_%s_%d' % (ftype, fp, fort_added))),)
        fu = Unit.create(
            uid=fuid, type_id=ftype, player=fp,
            row=anchor[0], col=anchor[1], unit_def=local_defs[ftype],
        )
        fu.max_hp = max(1, _int(f_data.get('max_hp'), 1))
        fu.hp = max(0, min(fu.max_hp, _int(f_data.get('hp'), fu.max_hp)))
        if fu.hp <= 0:
            continue
        fu.damage = 0
        fu.speed = 0
        fu.attack_range = 0
        fu.armor_value = 0
        fu.armor_durability = 0
        fu.is_structure = True
        fu.has_attacked = False
        state.players[fp].add_unit(fu)
        occupied.add(anchor)
        fort_added += 1
        # 军旗/城墙的非锚点格也阻挡通行；箭塔格本身可被单位站立，不额外封锁。
        if ftype in ('banner', 'wall'):
            for rc in coords:
                if rc != anchor:
                    state.blocked_cells.add(rc)

    meta = {'player_id': pid, 'width': w, 'height': h, 'units_added': added, 'units_skipped': skipped}
    meta['fortifications_added'] = fort_added
    return state, meta
