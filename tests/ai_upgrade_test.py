#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 升级回归/验收测试（2026-12-21）

覆盖：
- 桥接地图宽高/地形/多格单位去重/已攻击状态；
- 合法动作枚举：已攻击单位不再枚举 MOVE/ROTATE；转向消耗 AP/移动次数；
- 治疗 AP/治疗量、移动 AP 与阵型折扣、桥接首移 AP；
- 每个 GameState 独立的阵型攻击次数与战斗日志（搜索分支隔离）；
- 威胁地图（当前/潜在/AP 预算）；
- 统一评估（兵力/阵型/威胁/主动性/击杀数量）；
- 桥接工事伪单位（2026-12-28 7sw6）：军旗/箭塔/城墙可被攻击、尊重近侧锚点、军旗/城墙非锚点阻挡、
  伪工事不枚举行动、骑士/盾兵桥接不枚举独立 ATTACK；
- TacticalAI：三个分散长矛兵多步组阵、长矛阵攻击范围内有效攻击、高价值受威胁撤退、
  不可通过地形绕行、超时返回合法备用、无动作时主动结束回合；
- 100 局自对弈基准见 tests/ai_selfplay_bench.py（本文件仅做快速回归）。

运行: python tests/ai_upgrade_test.py
"""
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from sim.config import GameConfig, UnitDef, FormationDef
from sim.game_state import GameState
from sim.grid import Grid
from sim.unit import Unit
from sim.actions import Action, ActionType as AT, enumerate_actions, apply_action
from sim.clone import clone_state
from sim.rules import get_attack_targets, get_reachable_cells, get_unit_ap_cost, COMBAT_LOG
from sim.formations import (find_wedge_formations, find_diagonal_formations,
                            get_formation_attack_positions, record_formation_attack,
                            can_formation_attack, FORMATION_ATTACK_LOG)
from sim.bridge_adapter import build_state_from_bridge
from ai import TacticalAI, ImprovedGreedyAI, GreedyAI, create_ai
from ai.evaluation import (evaluate_state, explain_state, unit_value, formation_signals,
                           initiative_score, unit_count_score, estimate_attack_damage)
from ai.threat import build_threat_map, threat_balance
from ai.search import _distance_map

CFG = GameConfig.load()
UDEFS = UnitDef.load_all()
FDEFS = FormationDef.load_all()


def flat_state(w=12, h=12, deployment_mode=False):
    st = GameState(CFG, UDEFS, FDEFS, deployment_mode=deployment_mode)
    st.players[1].units = []
    st.players[2].units = []
    st.grid = Grid(w, h)
    st.config.grid_width = w
    st.config.grid_height = h
    st.phase = 'battle'
    st.current_player = 1
    st.round = 1
    st.players[1].action_points = 8
    st.players[2].action_points = 8
    st.log_to_global = False
    return st


def add(st, uid, type_id, pid, r, c, **kw):
    u = Unit.create(uid, type_id, pid, r, c, UDEFS[type_id])
    for k, v in kw.items():
        setattr(u, k, v)
    st.players[pid].add_unit(u)
    return u


def by_id(acts, typ=None):
    return [a for a in acts if typ is None or a.type == typ]


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


# ─────────────────────── 1. 桥接/地图/多格单位 ───────────────────────
def test_bridge_dimensions_terrain():
    w, h = 20, 7
    grid = []
    for r in range(h):
        row = []
        for c in range(w):
            if c < 2:
                row.append({'terrainType': 'water', 'height': -2})
            elif c == 10:
                row.append({'terrainType': 'mountain', 'height': 2})
            elif c > 17:
                row.append({'terrainType': 'plains', 'height': 1})
            else:
                row.append({'terrainType': 'plains', 'height': 0})
        grid.append(row)
    data = {'player_id': 1, 'round': 1, 'grid_width': w, 'grid_height': h, 'grid_data': grid,
            'action_points_p1': 8, 'action_points_p2': 8,
            'units': [
                {'uid': 'a', 'type': 'archer', 'player': 1, 'row': 3, 'col': 4, 'hp': 6, 'max_hp': 6, 'damage': 6, 'speed': 2, 'attack_range': 12, 'direction': 'right', 'armor_value': 0, 'armor_durability': 0},
                {'uid': 'b', 'type': 'spearman', 'player': 2, 'row': 3, 'col': 17, 'hp': 8, 'max_hp': 8, 'damage': 8, 'speed': 2},
            ]}
    st, meta = build_state_from_bridge(data, unit_defs=UDEFS)
    check(st.grid.width == 20 and st.grid.height == 7, f'grid dims {st.grid.width}x{st.grid.height}')
    check(st.config.grid_width == 20 and st.config.grid_height == 7, 'config dims')
    check(st.is_in_bounds(6, 19), 'col 19 must be valid on 20-wide map')
    check(not st.is_in_bounds(7, 0), 'row 7 must be invalid on 7-high map')
    check(st.grid.get(3, 10).terrain == 'mountain' and st.grid.get(3, 10).height == 2, 'mountain/height restored')
    check(st.grid.get(3, 0).terrain == 'water' and st.grid.get(3, 0).height == -2, 'water/height restored')
    check(st.grid.get(3, 18).height == 1, 'east highland height restored')
    check(meta['units_added'] == 2 and len(st.players[1].alive_units) == 1, 'units built')
    acts = enumerate_actions(st)
    check(len(acts) > 0, 'actions enumerated')

    # 旧 bug 场景：50x30 地图，坐标 (15,45) 必须合法（旧代码 Grid(h,w)=30x50 会判越界）
    w2, h2 = 50, 30
    g2 = [[{'terrainType': 'plains', 'height': 0} for _ in range(w2)] for _ in range(h2)]
    data2 = {'player_id': 1, 'grid_width': w2, 'grid_height': h2, 'grid_data': g2, 'units': [
        {'uid': 'p', 'type': 'archer', 'player': 1, 'row': 15, 'col': 45, 'hp': 6, 'max_hp': 6, 'speed': 2, 'attack_range': 12},
        {'uid': 'q', 'type': 'archer', 'player': 2, 'row': 15, 'col': 30, 'hp': 6, 'max_hp': 6, 'speed': 2, 'attack_range': 12},
    ]}
    st2, meta2 = build_state_from_bridge(data2, unit_defs=UDEFS)
    check(meta2['units_added'] == 2, f'50x30 units added {meta2}')
    u = st2.players[1].get_unit_by_id('p')
    check(u is not None and (u.row, u.col) == (15, 45), 'unit at (15,45) exists on 50x30')
    check(st2.is_in_bounds(15, 45), '50x30 (15,45) in bounds')


def test_bridge_dedupe_and_multicell():
    data = {'player_id': 1, 'grid_width': 10, 'grid_height': 10,
            'grid_data': [[{'terrainType': 'plains', 'height': 0} for _ in range(10)] for _ in range(10)],
            'units': [
                # 同一个 uid 重复出现（旧 JS 遍历多格单位会重复喂给 Python）
                {'uid': 'multi1', 'type': 'ballista', 'player': 1, 'row': 4, 'col': 4, 'hp': 20, 'max_hp': 20, 'damage': 20, 'speed': 2, 'attack_range': 15, 'occupied_cells': [{'row': 4, 'col': 4}, {'row': 4, 'col': 5}]},
                {'uid': 'multi1', 'type': 'ballista', 'player': 1, 'row': 4, 'col': 5, 'hp': 20, 'max_hp': 20, 'damage': 20, 'speed': 2, 'attack_range': 15},
                {'uid': 'e1', 'type': 'axe_warrior', 'player': 2, 'row': 4, 'col': 8, 'hp': 12, 'max_hp': 12, 'damage': 12, 'speed': 3},
            ]}
    st, meta = build_state_from_bridge(data, unit_defs=UDEFS)
    check(meta['units_added'] == 2 and meta['units_skipped'] == 1, f"dedupe meta {meta}")
    check(len(st.players[1].alive_units) == 1, 'only one multi-cell unit')
    b = st.players[1].get_unit_by_id('multi1')
    check(b is not None and len(b.occupied_cells) >= 2, 'occupied_cells preserved')
    acts = enumerate_actions(st)
    check(sum(1 for a in acts if a.unit_id == 'multi1' and a.type == AT.MOVE) > 0, 'multi-cell can move')
    # 每个动作至多一个、无重复（同 unit/type/target 不重复）
    sigs = [(a.type, a.unit_id, a.target_row, a.target_col, a.target_unit_id) for a in acts]
    check(len(sigs) == len(set(sigs)), 'action list no duplicates')


def test_attacked_units_not_enumerated_for_move_or_rotate():
    st = flat_state(12, 12)
    arch = add(st, 'arch', 'archer', 1, 5, 5, has_attacked=True)
    add(st, 'dummy', 'civilian', 2, 5, 10)
    add(st, 'idle', 'archer', 1, 8, 8)
    acts = enumerate_actions(st)
    arch_acts = [a for a in acts if a.unit_id == 'arch' and a.type in (AT.MOVE, AT.ROTATE)]
    check(len(arch_acts) == 0, f'attacked archer still has {len(arch_acts)} move/rotate actions')
    idle_acts = [a for a in acts if a.unit_id == 'idle' and a.type == AT.MOVE]
    check(len(idle_acts) > 0, 'non-attacked unit still has moves')
    # 直接 apply 已攻击单位 MOVE 也必须失败（并应等于旧 bug 的“枚举出但执行失败”已被消除）
    check(not apply_action(st, Action(AT.MOVE, 'arch', 5, 6)), 'attacked unit move must fail')
    # 攻击过盾牌（非弓/弩）同样不能移动
    st2 = flat_state(12, 12)
    add(st2, 'ax', 'axe_warrior', 1, 5, 5, attacked_shield_this_turn=True)
    add(st2, 'd', 'civilian', 2, 5, 10)
    acts2 = enumerate_actions(st2)
    check(not any(a.unit_id == 'ax' and a.type in (AT.MOVE, AT.ROTATE) for a in acts2), 'attacked-shield unit moves enumerated')
    # 非 attacked 的弓兵仍可移动
    st3 = flat_state(12, 12)
    add(st3, 'a', 'archer', 1, 5, 5)
    add(st3, 'd', 'civilian', 2, 5, 10)
    check(any(a.unit_id == 'a' and a.type == AT.MOVE for a in enumerate_actions(st3)), 'idle archer no move')


def test_rotation_costs_ap_and_moves():
    st = flat_state(10, 10)
    u = add(st, 's', 'axe_warrior', 1, 5, 5, speed=2, direction='right')
    add(st, 'd', 'civilian', 2, 8, 8)
    ap0 = st.players[1].action_points
    ra = next(a for a in enumerate_actions(st) if a.unit_id == 's' and a.type == AT.ROTATE and a.target_row == 4 and a.target_col == 5)
    check(apply_action(st, ra), 'rotate up should apply')
    check(abs(st.players[1].action_points - (ap0 - 1.0)) < 1e-9, f'first rotate AP {st.players[1].action_points}')
    check(u.moves_this_turn == 1, 'rotate counts a move')
    # 第二次转向：本回合已移动 → 不再扣 AP，但继续占用移动次数
    ra2 = next(a for a in enumerate_actions(st) if a.unit_id == 's' and a.type == AT.ROTATE and a.target_row == 4 and a.target_col == 6)
    check(apply_action(st, ra2), 'second rotate applies')
    check(abs(st.players[1].action_points - (ap0 - 1.0)) < 1e-9, 'second rotate free AP')
    check(u.moves_this_turn == 2, 'second rotate moves')
    check(not any(a.unit_id == 's' and a.type == AT.ROTATE for a in enumerate_actions(st)), 'no rotate after speed exhausted')


# ─────────────────────── 2. AP/治疗/阵型隔离 ───────────────────────
def test_ap_and_heal_parity():
    st = flat_state(12, 12)
    u = add(st, 'cav', 'cavalry', 1, 5, 5, speed=6)
    add(st, 'd', 'civilian', 2, 8, 10)
    check(abs(get_unit_ap_cost(u, st) - 1.0) < 1e-9, 'first move base cost 1 (cavalry no 2 AP special)')
    st.players[1].action_points = 8
    m1 = next(a for a in enumerate_actions(st) if a.unit_id == 'cav' and a.type == AT.MOVE and (a.target_row, a.target_col) == (5, 6))
    check(apply_action(st, m1), 'first move')
    check(abs(st.players[1].action_points - 7.0) < 1e-9, f'first move AP {st.players[1].action_points}')
    m2 = next(a for a in enumerate_actions(st) if a.unit_id == 'cav' and a.type == AT.MOVE and (a.target_row, a.target_col) == (5, 7))
    check(apply_action(st, m2), 'second move')
    check(abs(st.players[1].action_points - 7.0) < 1e-9, 'second move free')

    # 桥接首移 AP（阵型折扣 1/3）优先
    st2 = flat_state(12, 12)
    u2 = add(st2, 'sp', 'spearman', 1, 5, 5, first_move_ap_cost=1.0 / 3.0)
    add(st2, 'd', 'civilian', 2, 9, 10)
    st2.players[1].action_points = 8
    m = next(a for a in enumerate_actions(st2) if a.unit_id == 'sp' and a.type == AT.MOVE)
    check(apply_action(st2, m), 'formation discounted move')
    check(abs(st2.players[1].action_points - (8.0 - 1.0 / 3.0)) < 1e-6, f'formation AP {st2.players[1].action_points}')

    # 治疗：1 AP、+6 HP、不能重复/不可超过上限
    st3 = flat_state(12, 12)
    add(st3, 'heal', 'healer', 1, 5, 5, attack_range=12)
    tgt = add(st3, 'ally', 'axe_warrior', 1, 6, 5, hp=5, max_hp=12)
    add(st3, 'e', 'civilian', 2, 10, 10)
    st3.players[1].action_points = 8
    heal_acts = [a for a in enumerate_actions(st3) if a.type == AT.HEAL]
    check(len(heal_acts) >= 1, 'heal enumerated')
    check(apply_action(st3, heal_acts[0]), 'heal applies')
    check(tgt.hp == 11, f'heal +6 capped {tgt.hp}')
    check(abs(st3.players[1].action_points - 7.0) < 1e-9, f'heal AP {st3.players[1].action_points}')
    check(not any(a.type == AT.HEAL for a in enumerate_actions(st3)), 'healer cannot heal twice')


def _wedge_state():
    """在 12x12 平地造一个 P1 长矛楔形：中心 (5,5)；P2 靶在楔形实际攻击位 (9,0)。"""
    st = flat_state(12, 12)
    a = add(st, 's1', 'spearman', 1, 4, 5)
    b = add(st, 's2', 'spearman', 1, 6, 5)
    c = add(st, 's3', 'spearman', 1, 5, 4)
    t = add(st, 't', 'sword_warrior', 2, 9, 0)
    return st, [a, b, c], t


def test_formation_attack_counts_isolated():
    st, units, target = _wedge_state()
    fms = find_wedge_formations(st, 1)
    check(len(fms) >= 1, 'wedge not detected')
    # 找到可攻击目标的那个阵型/单位
    attacker = None
    target_cell = None
    for u in units:
        tg = get_attack_targets(st, u)
        if tg:
            attacker = u
            target_cell = (tg[0][0], tg[0][1])
            break
    check(attacker is not None, 'no wedge attacker can reach target')

    fid = None
    for fm in fms:
        if any(p.uid == attacker.uid for p in fm['pieces']):
            fid = fm['id']
            break
    check(fid, 'attacker wedge id')

    # 两个独立状态：A 上记录两次，B 上次数不变（旧全局 dict 会串）
    stA = clone_state(st)
    stB = clone_state(st)
    for _ in range(2):
        record_formation_attack(1, stA.round, fid, stA)
    check(not can_formation_attack(1, stA.round, fid, 2, stA), 'stateA formation exhausted')
    check(can_formation_attack(1, stB.round, fid, 2, stB), 'stateB formation must be independent')
    # 克隆 A 并重置不影响 B / 全局
    stC = clone_state(st)
    check(can_formation_attack(1, stC.round, fid, 2, stC), 'clone C independent')
    # 真实状态仍可攻击（没有政治污染）
    check(can_formation_attack(1, st.round, fid, 2, st), 'original state untouched')

    # 战斗日志隔离：搜索克隆 log_to_global=False，不写全局 COMBAT_LOG
    global_before = len(COMBAT_LOG)
    w1 = clone_state(st)
    ok = apply_action(w1, Action(AT.ATTACK, attacker.uid, target_cell[0], target_cell[1]))
    check(ok, 'attack in clone should succeed')
    check(len(w1.combat_log) >= 1, 'clone has own combat_log')
    check(len(COMBAT_LOG) == global_before, 'clone must not append global COMBAT_LOG')
    # 原状态未变
    check(target.hp == 8, f'original target hp changed: {target.hp}')

    # 完整 apply_action 攻击在真实状态生效、在克隆上独立
    w2 = clone_state(st)
    tg2 = get_attack_targets(w2, w2.players[1].get_unit_by_id(attacker.uid))
    check(len(tg2) > 0, 'clone attacker targets')
    ok2 = apply_action(w2, Action(AT.ATTACK, attacker.uid, tg2[0][0], tg2[0][1]))
    check(ok2, 'clone wedge attack')
    check(st.get_unit_at(target.row, target.col).hp == 8, 'original target hp unchanged after clone attack')


def test_threat_map():
    st = flat_state(14, 10)
    add(st, 'ours', 'spearman', 1, 5, 5)
    # 敌方骑兵在右侧 6 格，当前打不到；潜在可移动到贴身并攻击
    add(st, 'cav', 'cavalry', 2, 5, 11, direction='left', speed=6, attack_range=1)
    st.players[2].action_points = 0
    cur = build_threat_map(st, 1, include_potential=False)
    full = build_threat_map(st, 1, include_potential=True)
    check(cur['current'].get((5, 5), 0) == 0, f"current threat should be 0: {cur['current']}")
    check(full['potential'].get((5, 5), 0) > 0, f"potential threat should be >0: {full['potential']}")
    # 敌方当前处于我方近战攻击范围时，反方向威胁为 0
    st2 = flat_state(14, 10)
    add(st2, 'ours', 'archer', 1, 5, 5)
    add(st2, 'enemy', 'axe_warrior', 2, 5, 6, direction='left')
    tm = build_threat_map(st2, 1, include_potential=False)
    check(tm['current'].get((5, 5), 0) > 0, 'adjacent enemy archer should threaten axe')

    # threat_balance：有直接威胁时不应为正攻击方优势
    tb = threat_balance(st, 1)
    check(isinstance(tb, float), 'threat_balance float')


# ─────────────────────── 3. 评估函数 ───────────────────────
def test_evaluation_components():
    st = flat_state(14, 10)
    a = add(st, 'a', 'axe_warrior', 1, 5, 5)
    e = add(st, 'e', 'axe_warrior', 2, 5, 7)
    base_own = unit_value(a, st)
    base_enemy = unit_value(e, st)
    check(base_own > 0 and base_enemy > 0, 'unit values positive')
    a.hp = 1
    check(unit_value(a, st) < base_own, 'lower hp -> lower value')
    a.hp = 12
    # 击杀一个残血敌人 → 兵力/数量项都改善（不能被 initiative 反向惩罚）
    st2 = clone_state(st)
    st2.players[1].action_points = 8
    st2.players[2].action_points = 8
    before = evaluate_state(st2, 1)
    enemy = st2.players[2].alive_units[0]
    enemy.hp = 1
    before_low = evaluate_state(st2, 1)
    safe = clone_state(st2)
    safe.players[2].units = []
    after_kill = evaluate_state(safe, 1)
    check(after_kill > before_low, f'killing low-hp enemy should improve eval: {before_low} -> {after_kill}')
    check(unit_count_score(safe, 1) == 1.0, 'unit count diff')

    # 先手/均势 initiative 为 0；领先才为正
    eq = flat_state(14, 10)
    add(eq, 'a', 'axe_warrior', 1, 5, 5)
    add(eq, 'e', 'axe_warrior', 2, 5, 8)
    check(abs(initiative_score(eq, 1)) < 1e-9, 'equal material initiative 0')
    lead = clone_state(eq)
    lead.players[2].units[0].hp = 1
    check(initiative_score(lead, 1) > 0, 'leading side should get initiative')

    # 阵型：完整楔形 > 差一步 > 完全分散
    formed, _, _ = _wedge_state()
    sig_formed = formation_signals(formed, 1)
    check(sig_formed['wedges'] >= 1 and sig_formed['points'] > 0, f'formed wedge signals {sig_formed}')

    scattered = flat_state(14, 14)
    add(scattered, 's1', 'spearman', 1, 2, 2)
    add(scattered, 's2', 'spearman', 1, 10, 2)
    add(scattered, 's3', 'spearman', 1, 2, 10)
    add(scattered, 'e', 'civilian', 2, 12, 12)
    sig_scattered = formation_signals(scattered, 1)
    check(sig_formed['points'] > sig_scattered['points'], f"wedge should score > scattered {sig_formed['points']} vs {sig_scattered['points']}")

    near = flat_state(14, 14)
    add(near, 's1', 'spearman', 1, 4, 5)
    add(near, 's2', 'spearman', 1, 6, 5)
    add(near, 's3', 'spearman', 1, 5, 9)
    add(near, 'e', 'civilian', 2, 12, 12)
    sig_near = formation_signals(near, 1)
    check(sig_near['points'] > sig_scattered['points'], 'near-formation setup should score > scattered')


# ─────────────────────── 4. TacticalAI 验收场景 ───────────────────────
def _tactical_loop(st, pid, max_actions=9, budget=120, node_budget=30):
    tac = create_ai('tactical', st, time_budget_ms=budget, node_budget=node_budget)
    chosen = []
    for _ in range(max_actions):
        if st.get_winner() is not None:
            break
        if st.current_player != pid:
            break
        acts = enumerate_actions(st)
        if not acts:
            break
        a = tac.pick_action(acts, pid)
        if a is None:
            break
        chosen.append(a)
        check(apply_action(st, a), f'illegal action selected: {a}')
        if a.type == AT.END_TURN:
            break
    return tac, chosen


def test_three_scattered_spearmen_multi_step_formation():
    """三个分散长矛兵：TacticalAI 应规划多步组阵（而不是直冲/闲置）。"""
    st = flat_state(14, 12)
    # 目标楔形中心 (5,5)，三个相邻位 (4,5),(6,5),(5,6)；三人分别 2/2/1 步可到
    add(st, 's1', 'spearman', 1, 3, 4)
    add(st, 's2', 'spearman', 1, 7, 4)
    add(st, 's3', 'spearman', 1, 5, 7)
    add(st, 'dummy', 'civilian', 2, 9, 11)  # 远处非威胁目标，避免立即终局
    st.players[1].action_points = 8
    tac, chosen = _tactical_loop(st, 1, max_actions=10, budget=150, node_budget=30)
    wedges = find_wedge_formations(st, 1)
    types = [a.type for a in chosen]
    check(len(wedges) >= 1, f'spearmen did not form a wedge; actions={[(int(a.type), a.unit_id, a.target_row, a.target_col) for a in chosen]} positions={[(u.uid,u.row,u.col) for u in st.players[1].alive_units]}')
    check(AT.END_TURN not in types[:1], 'AI should not end turn immediately')
    # 至少有一个移动/转向的多步行动序列（不是一次攻击）
    check(any(t in (AT.MOVE, AT.ROTATE) for t in types), 'no multi-step setup actions')


def test_spear_formation_attacks_enemy_in_range():
    st, units, target = _wedge_state()
    # 将敌人放在任一长矛楔形可攻击位置
    fms = find_wedge_formations(st, 1)
    pos = get_formation_attack_positions(fms[0], st)
    placed = False
    for r, c in pos:
        if st.is_in_bounds(r, c) and st.get_unit_at(r, c) is None:
            target.row, target.col = r, c
            placed = True
            break
    check(placed, 'no free formation attack position')
    tg = [(r, c, t) for u in units for r, c, t in get_attack_targets(st, u)]
    if not tg:
        # gap 方向导致攻击位不同：尝试在目标附近所有单位里找可攻击者
        check(False, f'no spearman can attack target at {(target.row,target.col)}; wedge {fms[0]}')
    attacker = next(u for u in units if any(t.uid == target.uid for _, _, t in get_attack_targets(st, u)))
    tac = create_ai('tactical', st, time_budget_ms=120)
    acts = enumerate_actions(st)
    # 若有可击杀攻击（spearman 8 dmg vs sword 8hp），按战术纪律优先击杀
    check(any(a.type == AT.ATTACK and a.unit_id == attacker.uid for a in acts), 'attack action enumerated')
    a = tac.pick_action(acts, 1)
    check(a is not None and a.type == AT.ATTACK, f'Tactical should attack target in formation range, got {a}')
    check(apply_action(st, a), 'formation attack applies')


def test_high_value_unit_retreats_or_is_protected():
    st = flat_state(14, 12)
    doc = add(st, 'heal', 'healer', 1, 5, 5, hp=6, max_hp=6)
    add(st, 'guard', 'axe_warrior', 1, 4, 5)
    # 敌方重骑兵贴近治疗师；治疗师受伤会被击杀，撤退/保命/击杀威胁都是合理反应
    enemy = add(st, 'raider', 'cavalry', 2, 5, 7, hp=12, max_hp=12, damage=12, speed=6, direction='left')
    add(st, 'far', 'civilian', 2, 10, 11)
    st.players[1].action_points = 8
    tac = create_ai('tactical', st, time_budget_ms=120)
    acts = enumerate_actions(st)
    a = tac.pick_action(acts, 1)
    check(a is not None, 'no action')
    ok = apply_action(st, a)
    check(ok, f'illegal choice {a}')
    healer = st.players[1].get_unit_by_id('heal')
    healer_moved = a.unit_id == 'heal' and a.type == AT.MOVE
    threat_killed = a.type == AT.ATTACK and a.target_unit_id is None and (a.target_row, a.target_col) == (enemy.row, enemy.col)
    if not enemy.alive:
        threat_killed = True
    # 检查治疗师是否移动到更远/更安全位置（按与最近敌人的距离）
    dist_before = min(abs(5 - e.row) + abs(5 - e.col) for e in st.players[2].alive_units)
    dist_after = min(abs(healer.row - e.row) + abs(healer.col - e.col) for e in st.players[2].alive_units)
    # 近卫移动到治疗师与敌骑之间/贴敌（更近或等距）也算获得保护
    guard = st.players[1].get_unit_by_id('guard')
    guard_interpose = False
    if guard is not None and a.unit_id == 'guard' and a.type == AT.MOVE:
        gd = min(abs(guard.row - e.row) + abs(guard.col - e.col) for e in st.players[2].alive_units)
        guard_interpose = gd <= 1 and gd <= dist_after
    protected = healer_moved or dist_after > dist_before or threat_killed or guard_interpose
    check(protected, f'high-value healer unprotected: action {a}, healer {(healer.row, healer.col)}, enemy {(enemy.row, enemy.col)}, alive={enemy.alive}')


def test_obstacle_detour_bfs():
    """地图不可直接通过的高墙：绕行距离 > 曼哈顿，首步应沿绕行方向而非撞墙。"""
    st = flat_state(9, 7)
    # 第 4 列整列为高墙(height 3)，只在行 0 留缺口；单位在 (3,2)，敌人在 (3,6)
    for r in range(1, 7):
        st.grid.set_terrain(r, 4, 'mountain', 3)
    st.grid.set_terrain(0, 4, 'plains', 0)
    add(st, 's', 'axe_warrior', 1, 3, 2, speed=3)
    add(st, 'e', 'civilian', 2, 3, 6)
    dist = _distance_map(st, 1)
    manhattan = abs(3 - 3) + abs(6 - 2)
    check(dist[3][2] > manhattan, f'BFS should detour around wall: {dist[3][2]} vs manhattan {manhattan}')
    # 墙格本身不可进入（高度差>1）
    reach = get_reachable_cells(st, st.players[1].get_unit_by_id('s'))
    check((3, 3) in reach and (3, 4) not in reach, f'reachable around wall {reach}')
    tac = create_ai('tactical', st, time_budget_ms=150, node_budget=30)
    acts = enumerate_actions(st)
    a = tac.pick_action(acts, 1)
    check(a is not None and a.type == AT.MOVE, f'expected detour move, got {a}')
    # 第一步应向上（朝缺口），而不是朝墙/向下
    check(a.target_row < 3 and a.target_col >= 2, f'detour move should head toward gap, got {a}')
    check(apply_action(st, a), 'detour move applies')


def test_search_timeout_returns_legal_action():
    st, units, target = _wedge_state()
    st.players[1].action_points = 8
    st.players[2].action_points = 8
    tac = create_ai('tactical', st, time_budget_ms=0.01, node_budget=40)
    acts = enumerate_actions(st)
    t0 = time.perf_counter()
    a = tac.pick_action(acts, 1)
    dt = time.perf_counter() - t0
    sigs = [(x.type, x.unit_id, x.target_row, x.target_col, x.target_unit_id) for x in acts]
    check(a is not None, 'timeout returned None')
    check((a.type, a.unit_id, a.target_row, a.target_col, a.target_unit_id) in sigs, f'timeout returned illegal {a}')
    check(dt < 3.0, f'timeout decision too slow {dt:.2f}s')


def test_end_turn_when_no_useful_action():
    st = flat_state(12, 12)
    # 我方唯一单位已攻击且步数耗尽 → 没有可做的攻击/移动/转向，应 END_TURN
    add(st, 'a', 'archer', 1, 5, 5, has_attacked=True, moves_this_turn=2, speed=2)
    add(st, 'e', 'civilian', 2, 5, 10)
    acts = enumerate_actions(st)
    check(all(a.type in (AT.END_TURN, AT.SHIELD, AT.MODE, AT.UPGRADE, AT.HEAL, AT.TRAINING_CAMP) for a in acts), 'unexpected actions')
    tac = create_ai('tactical', st, time_budget_ms=100)
    a = tac.pick_action(acts, 1)
    check(a is not None and a.type == AT.END_TURN, f'expected END_TURN, got {a}')


def test_create_ai_and_fallback():
    st = flat_state(10, 10)
    add(st, 'a', 'archer', 1, 5, 5)
    add(st, 'e', 'civilian', 2, 5, 9)
    check(isinstance(create_ai('greedy', st), GreedyAI), 'greedy alias')
    check(isinstance(create_ai('greedy_fixed', st), ImprovedGreedyAI), 'fixed greedy alias')
    check(isinstance(create_ai('tactical', st), TacticalAI), 'tactical alias')
    # 原 Greedy 类保留（不是被替换/改名）
    acts = enumerate_actions(st)
    for name in ('greedy', 'greedy_fixed', 'tactical'):
        ai = create_ai(name, st)
        a = ai.pick_action(acts, 1)
        check(a is not None and any(a.type == x.type and a.unit_id == x.unit_id and a.target_row == x.target_row and a.target_col == x.target_col for x in acts), f'{name} returned illegal {a}')


def test_adaptive_weight_profiles_and_side_weights():
    """权重档案：按己方阵容/先后手选取；P1/P2 可分别覆盖；显式 weights 优先。"""
    from ai.profiles import detect_doctrine, profile_name_for, weights_for_state
    from ai.evaluation import DEFAULT_WEIGHTS

    # 通用（步战/机动/少量单位）：t045
    gen = flat_state(14, 14)
    add(gen, 'a', 'axe_warrior', 1, 5, 5)
    add(gen, 'b', 'knight', 1, 5, 6)
    check(detect_doctrine(gen, 1) == 'general', 'generic doctrine')
    check(profile_name_for(gen, 1) == 't045' and profile_name_for(gen, 2) == 't045', 'general profile')
    check(abs(weights_for_state(gen, 1)['threat'] - 0.45) < 1e-9, 't045 threat')

    # 法师混编（山地）：先手 M4（m4），后手 t045
    mage = flat_state(14, 14)
    for i, t in enumerate(['mage', 'cavalry', 'cavalry', 'knight', 'knight', 'axe_warrior', 'axe_warrior', 'archer', 'archer', 'healer']):
        add(mage, f'm{i}', t, 1, 2 + i, 3)
    check(detect_doctrine(mage, 1) == 'mage', 'mage doctrine')
    check(profile_name_for(mage, 1) == 'mountain_p1_m4', 'mage P1 profile')
    check(profile_name_for(mage, 2) == 't045', 'mage P2 profile')
    check(abs(weights_for_state(mage, 1)['threat'] - 0.5603) < 1e-9, 'm4 threat')

    # 长矛+骑兵（迷宫）：先手 p1_maze_dm1，后手 p2_maze_m0m1；损失 1 矛/1 骑后仍识别（不中途切档）
    maze = flat_state(14, 14)
    for i, t in enumerate(['cavalry', 'cavalry', 'knight', 'axe_warrior', 'axe_warrior', 'spearman', 'spearman', 'spearman', 'archer', 'healer']):
        add(maze, f'z{i}', t, 1, 2 + i, 3)
        add(maze, f'w{i}', t, 2, 2 + i, 9)
    check(detect_doctrine(maze, 1) == 'spear_cav', 'maze doctrine')
    check(profile_name_for(maze, 1) == 'p1_maze_dm1' and profile_name_for(maze, 2) == 'p2_maze_m0m1', 'maze profiles by side')
    check(abs(weights_for_state(maze, 1)['threat'] - 0.1634) < 1e-9, 'maze P1 threat')
    check(abs(weights_for_state(maze, 2)['threat'] - 0.2495) < 1e-9, 'maze P2 threat')
    maze.players[1].get_unit_by_id('z5').is_dead = True  # 少 1 矛
    maze.players[1].get_unit_by_id('z0').is_dead = True  # 少 1 骑
    check(detect_doctrine(maze, 1) == 'spear_cav', 'maze doctrine should persist after losing one spear/cav')
    # 骑兵全部阵亡 → 回退通用
    maze.players[1].get_unit_by_id('z1').is_dead = True
    check(detect_doctrine(maze, 1) == 'general', 'no cavalry -> fallback general')

    # 显式 weights 覆盖档案；weights_by_player 按 pid 选择
    st = flat_state(12, 12)
    add(st, 'a', 'axe_warrior', 1, 5, 5)
    add(st, 'b', 'axe_warrior', 2, 5, 8)
    ai = create_ai('tactical', st, weights={'threat': 0.777})
    ai._select_weights(1)
    check(abs(ai.weights['threat'] - 0.777) < 1e-9, 'explicit weights should override profiles')
    side = create_ai('tactical', st, weights={'P1': {'threat': 0.611}, 'P2': {'threat': 0.222}})
    side._select_weights(1); check(abs(side.weights['threat'] - 0.611) < 1e-9, 'P1 side weights')
    side._select_weights(2); check(abs(side.weights['threat'] - 0.222) < 1e-9, 'P2 side weights')
    # 未显式指定时，按当前执子方档案（构造 P2 迷宫局面）
    maze2 = flat_state(14, 14)
    for i, t in enumerate(['cavalry', 'cavalry', 'spearman', 'spearman', 'spearman', 'axe_warrior', 'archer', 'healer']):
        add(maze2, f'q{i}', t, 2, 2 + i, 3)
    auto = create_ai('tactical', maze2)
    auto._select_weights(2)
    check(abs(auto.weights['threat'] - 0.2495) < 1e-9, 'auto P2 maze profile')
    # 档案权重仍完整包含全部默认键
    for k in DEFAULT_WEIGHTS:
        check(k in auto.weights, f'missing weight key {k}')


def test_fog_limited_no_false_win_and_elephant_move_parity():
    """公共 BUG av68/d12r：迷雾下视野无敌军不能误判胜利；象兵只能正方向前进，不能给对角 MOVE。"""
    from ai.evaluation import winner_for_search

    # av68：P2 仅剩一个看不到任何敌人的 archer。旧逻辑 get_winner()=P2 → 永远 END_TURN 罚站。
    st = flat_state(32, 32)
    st.current_player = 2
    st.players[2].action_points = 32
    archer = add(st, 'a1', 'archer', 2, 2, 29, direction='right')
    st.fog_limited = True
    check(st.get_winner() == 2, 'precondition: 空敌军列表让 get_winner 误判 P2 胜')
    check(winner_for_search(st, 2) is None, 'fog_limited 且敌军不可见时不能判胜')
    check(clone_state(st).fog_limited is True, 'clone_state 需保留 fog_limited')
    tac = TacticalAI(st, time_budget_ms=2000, node_budget=30)
    acts = enumerate_actions(st)
    picked = tac.pick_action(acts, 2)
    check(picked is not None and picked.type == AT.MOVE, f'无可见敌人时应搜索推进而不是 END_TURN，实际 {picked.type if picked else None}')
    check(fog_limited_payload_is_not_limited(), 'bridge 缺省 fog_limited=False（对照）')

    # 非迷雾对局（基准/热座）仍按原终局语义：敌方 0 单位 → 正常判胜。
    st2 = flat_state(10, 10); st2.current_player = 2; st2.players[2].action_points = 8
    add(st2, 'a2', 'archer', 2, 2, 8, direction='left')
    check(winner_for_search(st2, 2) == 2, '非迷雾对局终局判胜保持不变')

    # 桥接 payload 的 fog_limited 标记进入 GameState
    payload = {
        'player_id': 2, 'round': 1, 'grid_width': 8, 'grid_height': 8,
        'grid_data': [[{'terrainType': 'plains', 'height': 0} for _ in range(8)] for _ in range(8)],
        'units': [{'uid': 'a1', 'type': 'archer', 'player': 2, 'row': 2, 'col': 7, 'hp': 6,
                   'direction': 'right', 'occupied_cells': [{'row': 2, 'col': 7}]}],
        'fog_limited': True,
    }
    bst, _ = build_state_from_bridge(payload, unit_defs=UDEFS)
    check(bst.fog_limited is True, 'bridge_adapter 应读取 fog_limited')
    check(winner_for_search(bst, 2) is None, '桥接迷雾状态不误判胜利')

    # d12r：象兵朝 down-left（斜向）时不能直接前进；朝 right 且前方身躯格合法时仅能正前一步；
    # 前方身躯格被占则不可移动；旧实现会给 (3,17)->(4,16) 这类对角 MOVE，被 JS moveElephantWarrior 拒绝。
    es = flat_state(12, 12)
    ele = add(es, 'el', 'elephant_warrior', 1, 5, 5, direction='down-left')
    ele.occupied_cells = [(5, 5), (6, 4)]
    check(get_reachable_cells(es, ele) == [], '斜向象兵不能直接移动（JS 只接受正方向）')
    ele.direction = 'right'; ele.occupied_cells = [(5, 5), (5, 6)]
    r = get_reachable_cells(es, ele)
    check(r == [(5, 6)], f'正面象兵应只枚举前进一步，实际 {r}')
    a = next(x for x in enumerate_actions(es) if x.type == AT.MOVE and x.unit_id == 'el')
    check(apply_action(es, a), '象兵前进应可应用')
    check((ele.row, ele.col) == (5, 6) and ele.occupied_cells == [(5, 6), (5, 7)], '象兵身躯应整体平移')
    es2 = flat_state(12, 12)
    ele2 = add(es2, 'el2', 'elephant_warrior', 1, 5, 5, direction='right'); ele2.occupied_cells = [(5, 5), (5, 6)]
    add(es2, 'block', 'axe_warrior', 2, 5, 7)
    check(get_reachable_cells(es2, ele2) == [], '象兵身躯新格被占时不可前进')


def test_cavalry_cannot_enter_mountain():
    """轻骑兵不能进入山脉格（与 JS 单步/批量/权威端同一规则）。

    - 纯 Python 与桥接模式（真实对局）都排除 mountain；AI 不会枚举/执行必被 JS 拒绝的 MOVE；
    - 只限制“进入”：从山脉离开、ROTATE 原地转向（面向山）、MODE 切换形态（不移动）仍允许；
    - knight 不受此限；拒绝时 AP/位置/朝向/计步零副作用。
    """
    from sim.rules import can_move_to, move_unit

    # ── 纯 Python 基准模式（bridge_mode=False）──
    st = flat_state(9, 9)
    st.grid.set_terrain(4, 5, 'mountain', 1)
    cav = add(st, 'cav', 'cavalry', 1, 4, 4, direction='up')
    add(st, 'en', 'archer', 2, 4, 8, direction='left')
    reach = get_reachable_cells(st, cav)
    check((4, 5) not in reach, f'cavalry reachable 不应含 mountain：{reach}')
    check((4, 3) in reach and (3, 4) in reach and (3, 5) in reach, f'cavalry 应仍可走其它平原/绕山格：{reach}')
    check(can_move_to(st, cav, 4, 5) is False, 'can_move_to 应拒绝 cavalry→mountain')
    check(move_unit(st, cav, 4, 5) is False, 'move_unit 应拒绝 cavalry→mountain')
    check((cav.row, cav.col) == (4, 4) and cav.moves_this_turn == 0 and not cav.has_moved
          and st.players[1].action_points == 8, '被拒后 AP/位置/计步应有零副作用')
    acts = enumerate_actions(st)
    cav_moves = [(a.target_row, a.target_col) for a in acts if a.type == AT.MOVE and a.unit_id == 'cav']
    check((4, 5) not in cav_moves and len(cav_moves) > 0, f'合法动作不应枚举 cavalry→mountain MOVE：{cav_moves}')
    check(apply_action(st, Action(AT.MOVE, 'cav', 4, 5)) is False, 'apply_action(MOVE→mountain) 应失败')
    check((cav.row, cav.col) == (4, 4) and cav.moves_this_turn == 0
          and st.players[1].action_points == 8, '非法 MOVE apply 后仍应零副作用')

    # ROTATE 面向山：原地转向不移动 → 仍允许；转完进山仍被拒
    rots = [a for a in acts if a.type == AT.ROTATE and a.unit_id == 'cav'
            and (a.target_row, a.target_col) == (4, 5)]
    check(len(rots) == 1, '面向山的 ROTATE 应仍可枚举（转向不移动）')
    check(apply_action(st, rots[0]) is True, 'cavalry 面向山 ROTATE 应成功')
    check(cav.direction == 'right' and (cav.row, cav.col) == (4, 4), 'ROTATE 不应移动位置')
    check((4, 5) not in get_reachable_cells(st, cav), 'ROTATE 后进山仍应被拒')

    # MODE（切换骑射/近战）不移动 → 仍允许；切完进山仍被拒
    st_mode = flat_state(9, 9)
    st_mode.grid.set_terrain(4, 5, 'mountain', 1)
    cav_mode = add(st_mode, 'cav', 'cavalry', 1, 4, 4, direction='right')
    modes = [a for a in enumerate_actions(st_mode) if a.type == AT.MODE and a.unit_id == 'cav']
    check(len(modes) == 1, 'cavalry MODE 应可枚举')
    check(apply_action(st_mode, modes[0]) is True, 'cavalry MODE 应成功')
    check(cav_mode.cavalry_mode == 'archer' and (cav_mode.row, cav_mode.col) == (4, 4),
          'MODE 不应移动单位')
    check((4, 5) not in get_reachable_cells(st_mode, cav_mode), '骑射形态仍不能进入 mountain')

    # knight 不受限（可进山）
    st_k = flat_state(9, 9)
    st_k.grid.set_terrain(6, 5, 'mountain', 1)
    knight = add(st_k, 'kn', 'knight', 1, 6, 4, direction='right')
    check((6, 5) in get_reachable_cells(st_k, knight), 'knight 应可进入 mountain（不受骑兵规则误伤）')
    check(move_unit(st_k, knight, 6, 5) is True and (knight.row, knight.col) == (6, 5),
          'knight move_unit→mountain 应成功')

    # 已在山上的 cavalry 可以离开（只限制“进入”）
    st_lv = flat_state(9, 9)
    st_lv.grid.set_terrain(2, 4, 'mountain', 1)
    cav_lv = add(st_lv, 'cav', 'cavalry', 1, 2, 4, direction='right')
    check((2, 5) in get_reachable_cells(st_lv, cav_lv), '山上的 cavalry 应可走向平原')
    check(move_unit(st_lv, cav_lv, 2, 5) is True and (cav_lv.row, cav_lv.col) == (2, 5),
          'cavalry 从 mountain 离开应成功')

    # ── 桥接模式（真实对局）：mountain 地形还原，规则与纯 Python 一致 ──
    grid = [[{'terrainType': ('mountain' if (r == 4 and c == 5) else 'plains'),
              'height': (1 if (r == 4 and c == 5) else 0)} for c in range(9)] for r in range(9)]
    payload = {
        'player_id': 1, 'round': 1, 'grid_width': 9, 'grid_height': 9,
        'grid_data': grid, 'action_points_p1': 8, 'action_points_p2': 8,
        'units': [
            {'uid': 'cav', 'type': 'cavalry', 'player': 1, 'row': 4, 'col': 4, 'hp': 10, 'max_hp': 10,
             'damage': 8, 'speed': 6, 'direction': 'up', 'cavalry_mode': 'melee'},
            {'uid': 'en', 'type': 'archer', 'player': 2, 'row': 4, 'col': 8, 'hp': 6, 'max_hp': 6,
             'damage': 6, 'speed': 2, 'attack_range': 12, 'direction': 'left'},
        ],
    }
    bst, _ = build_state_from_bridge(payload, unit_defs=UDEFS)
    check(bst.bridge_mode is True, '桥接状态应标记 bridge_mode=True')
    check(bst.grid.get(4, 5).terrain == 'mountain' and bst.grid.get(4, 5).height == 1,
          '桥接应还原 mountain/height')
    bcav = bst.players[1].get_unit_by_id('cav')
    check((4, 5) not in get_reachable_cells(bst, bcav), '桥接模式 cavalry reachable 不应含 mountain')
    bacts = enumerate_actions(bst)
    check(not any(a.type == AT.MOVE and a.unit_id == 'cav' and (a.target_row, a.target_col) == (4, 5)
                  for a in bacts), '桥接模式不应枚举 cavalry→mountain MOVE')
    check(move_unit(bst, bcav, 4, 5) is False and (bcav.row, bcav.col) == (4, 4)
          and bst.players[1].action_points == 8, '桥接模式 move_unit 拒绝且零副作用')
    return True


def fog_limited_payload_is_not_limited():
    """辅助：缺省 fog_limited 时为 False（基准对局不会触发迷雾终局保护）。"""
    payload = {
        'player_id': 2, 'round': 1, 'grid_width': 6, 'grid_height': 6,
        'grid_data': [[{'terrainType': 'plains', 'height': 0} for _ in range(6)] for _ in range(6)],
        'units': [{'uid': 'a1', 'type': 'archer', 'player': 2, 'row': 2, 'col': 4, 'hp': 6,
                   'direction': 'right', 'occupied_cells': [{'row': 2, 'col': 4}]}],
    }
    bst, _ = build_state_from_bridge(payload, unit_defs=UDEFS)
    check(bst.fog_limited is False, '缺省不应被标记 fog_limited')
    from ai.evaluation import winner_for_search
    check(winner_for_search(bst, 2) == 2, '缺省非迷雾状态保持终局判胜')
    return True


def test_bridge_structures_are_targetable_but_not_actors():
    """2026-12-28 7sw6：AI 桥接注入军旗/工事伪单位；可被攻击但绝不作为可行动单位。"""
    grid = [[{'terrainType': 'plains', 'height': 0} for _ in range(12)] for _ in range(12)]
    payload = {
        'player_id': 2, 'round': 3, 'grid_width': 12, 'grid_height': 12,
        'grid_data': grid, 'action_points_p1': 8, 'action_points_p2': 12,
        'units': [
            {'uid': 'axe1', 'type': 'axe_warrior', 'player': 2, 'row': 5, 'col': 8,
             'hp': 12, 'max_hp': 12, 'damage': 12, 'speed': 3, 'attack_range': 1,
             'direction': 'left', 'armor_value': 6, 'armor_durability': 10},
            {'uid': 'knight1', 'type': 'knight', 'player': 2, 'row': 2, 'col': 2,
             'hp': 16, 'max_hp': 16, 'damage': 8, 'speed': 5, 'attack_range': 3,
             'direction': 'right', 'armor_value': 4, 'armor_durability': 8},
            {'uid': 'shield1', 'type': 'shield_bearer', 'player': 2, 'row': 8, 'col': 8,
             'hp': 10, 'max_hp': 10, 'damage': 4, 'speed': 2, 'attack_range': 1,
             'direction': 'left', 'shield_mode': 'raised'},
            {'uid': 'p1archer', 'type': 'archer', 'player': 1, 'row': 2, 'col': 3,
             'hp': 6, 'max_hp': 6, 'damage': 6, 'speed': 2, 'attack_range': 12,
             'direction': 'left'},
            {'uid': 'p1civ', 'type': 'civilian', 'player': 1, 'row': 8, 'col': 7,
             'hp': 10, 'max_hp': 10, 'damage': 4, 'speed': 2, 'attack_range': 1,
             'direction': 'right'},
        ],
        'fortifications': [
            # JS 选出的近侧锚点 (5,7)；另一格 (5,6) 必须封锁通行
            {'id': 'ban1', 'type': 'banner', 'player': 1, 'row': 5, 'col': 7,
             'hp': 100, 'max_hp': 100, 'cells': [{'row': 5, 'col': 6}, {'row': 5, 'col': 7}]},
            # 1×4 城墙：锚点 (9,7)，其余三格封锁
            {'id': 'wall1', 'type': 'wall', 'player': 1, 'row': 9, 'col': 7,
             'hp': 32, 'max_hp': 32,
             'cells': [{'row': 9, 'col': 5}, {'row': 9, 'col': 6}, {'row': 9, 'col': 7}, {'row': 9, 'col': 8}]},
            # 箭塔：2×2，保留四格（可站立，不加入 blocked_cells）
            {'id': 'tower1', 'type': 'arrow_tower', 'player': 1, 'row': 10, 'col': 2,
             'hp': 40, 'max_hp': 40,
             'cells': [{'row': 10, 'col': 2}, {'row': 10, 'col': 3}, {'row': 11, 'col': 2}, {'row': 11, 'col': 3}]},
        ],
    }
    st, meta = build_state_from_bridge(payload, unit_defs=UDEFS)
    check(meta.get('fortifications_added') == 3, f'应注入3个工事，实际 {meta.get("fortifications_added")}')
    ghosts = [u for u in st.players[1].alive_units if getattr(u, 'is_structure', False)]
    check(len(ghosts) == 3 and all(u.type_id in ('banner', 'arrow_tower', 'wall') for u in ghosts),
          '工事伪单位缺失/类型错')
    ban = next(u for u in ghosts if u.type_id == 'banner')
    check((ban.row, ban.col) == (5, 7) and ban.hp == 100 and ban.max_hp == 100,
          f'军旗应尊重 JS 近侧锚点 (5,7)、HP100，实际 {(ban.row, ban.col, ban.hp, ban.max_hp)}')
    check(ban.is_structure is True, '军旗必须标记 is_structure')
    # 非锚点格封锁通行；箭塔不整塔封锁
    check((5, 6) in st.blocked_cells and (5, 7) not in st.blocked_cells, '军旗非锚点未封锁/锚点被误封')
    check(all((9, c) in st.blocked_cells for c in (5, 6, 8)) and (9, 7) not in st.blocked_cells,
          f'城墙非锚点封锁错: {sorted(st.blocked_cells)}')
    check(not any((r, c) in st.blocked_cells for r in (10, 11) for c in (2, 3)), '箭塔格不应加入 blocked_cells')

    acts = enumerate_actions(st)
    ghost_uids = {u.uid for u in ghosts}
    check(not any(a.unit_id in ghost_uids for a in acts), '工事伪单位不应产生任何可执行动作')
    # 斧兵在军旗锚点左侧相邻 → 可攻击且 AI 目标列表含军旗
    axe = st.players[2].get_unit_by_id('axe1')
    targets = get_attack_targets(st, axe)
    check(any((r, c) == (5, 7) and getattr(t, 'is_structure', False) for r, c, t in targets),
          f'斧兵应能攻击军旗锚点(5,7)，实际 {[(r, c, t.type_id) for r, c, t in targets]}')
    axe_atks = [a for a in acts if a.type == AT.ATTACK and a.unit_id == 'axe1']
    check(len(axe_atks) == 1 and (axe_atks[0].target_row, axe_atks[0].target_col) == (5, 7),
          f'斧兵军旗 ATTACK 动作缺失/错误: {[(a.target_row, a.target_col) for a in axe_atks]}')
    # 骑士/盾兵只随移动或自身交互，桥接不再发出独立 ATTACK，避免 JS 端 TypeError/无效执行
    check(not any(a.type == AT.ATTACK and a.unit_id in ('knight1', 'shield1') for a in acts),
          '桥接不应给骑士/盾兵枚举独立 ATTACK（应走 JS 移动自动攻击/立盾）')
    check(get_attack_targets(st, st.players[2].get_unit_by_id('knight1')) == [], '骑士桥接攻击目标应为空')
    # 评估：军旗高价值、攻击军旗令 P2 评分上升
    before_eval = evaluate_state(st, 2)
    check(unit_value(ban, st) > unit_value(axe, st), '军旗目标价值应高于普通斧兵')
    check(apply_action(st, axe_atks[0]) is True, '斧兵攻击军旗伪单位应可应用')
    check(ban.hp == 92, f'8伤命中后军旗应为92HP，实际 {ban.hp}')
    check(evaluate_state(st, 2) > before_eval, '攻击敌方军旗后 P2 评估应上升')
    return True


def main():
    tests = [(k, v) for k, v in sorted(globals().items()) if k.startswith('test_') and callable(v)]
    passed = 0
    failed = []
    t0 = time.time()
    for name, fn in tests:
        try:
            fn()
            passed += 1
            print(f'PASS {name}')
        except Exception as exc:
            failed.append((name, f'{type(exc).__name__}: {exc}'))
            print(f'FAIL {name}: {type(exc).__name__}: {exc}')
    print(f'\nAI tests: {passed}/{len(tests)} passed in {time.time()-t0:.1f}s')
    if failed:
        for n, e in failed:
            print(' -', n, ':', e)
        sys.exit(1)


if __name__ == '__main__':
    main()
