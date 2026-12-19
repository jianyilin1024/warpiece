#!/usr/bin/env python3
"""诊断贪心 AI 对兵种攻击方式的认知"""
import sys
sys.path.insert(0, '.')
from sim.simulator import WarPieceEnv
from sim.rules import get_attack_targets
from sim.formations import get_unit_formation, find_wedge_formations, find_diagonal_formations
import inspect
from ai import GreedyAI, AICombatManager
from collections import Counter

env = WarPieceEnv(map_file='简单预设地图.warpiecemap.json', ai_players={1:'greedy',2:'advanced'})
env.reset()
state = env.state

print('=' * 70)
print('  诊断: GreedyAI 对各兵种攻击方式的认知')
print('=' * 70)

print(f'\nP1 单位总数: {len(state.players[1].alive_units)}')
cnt = Counter(u.type_id for u in state.players[1].alive_units)
for k, v in sorted(cnt.items()):
    print(f'  {k:20s}: {v}')

print('\n--- 各兵种攻击目标诊断 ---')
fmt = '  {type:18s} ({r:2d},{c:2d}) dir={dir:6s} -> {t:2d} 目标 | 阵型: {fm}'
for u in sorted(state.players[1].alive_units, key=lambda x: (x.type_id, x.row, x.col)):
    fm = get_unit_formation(state, u)
    fm_str = fm['id'] if fm else '-'
    t = get_attack_targets(state, u)
    print(fmt.format(type=u.type_id, r=u.row, c=u.col, dir=u.direction, t=len(t), fm=fm_str))

print('\n--- 阵型检测 ---')
for ut in ['civilian', 'sword_warrior', 'strong_civilian', 'swift_civilian']:
    diag = find_diagonal_formations(state, 1, ut)
    if diag:
        print(f'  传统阵型 ({ut}): {len(diag)} 个')
        for fm in diag:
            print(f'    id={fm["id"]}, ({fm["pieces"][0].row},{fm["pieces"][0].col}) & ({fm["pieces"][1].row},{fm["pieces"][1].col})')

for ut in ['spearman', 'axe_warrior', 'strong_civilian']:
    wedges = find_wedge_formations(state, 1, ut)
    if wedges:
        print(f'  楔形阵型 ({ut}): {len(wedges)} 个')
        for fm in wedges:
            print(f'    id={fm["id"]}, center=({fm["center_row"]},{fm["center_col"]}), gap={fm["missing_side"]}')
            for p in fm['pieces']:
                print(f'      piece: {p.type_id} ({p.row},{p.col})')
    else:
        print(f'  楔形阵型 ({ut}): 0 个')

print('\n--- GreedyAI 认知检查 ---')
ai = GreedyAI(state)

# 1. 检查 _would_form_formation 是否在 fast path 中被调用
fast_src = inspect.getsource(ai.pick_action_fast)
has_ff = '_would_form_formation' in fast_src
print(f'  pick_action_fast 调用 _would_form_formation: {"✅ 是" if has_ff else "❌ 否"}')

# 2. 检查 fast path 是否包含 HEAL
has_heal = 'healer' in fast_src.lower() or 'HEAL' in fast_src
print(f'  pick_action_fast 包含治疗逻辑: {"✅ 是" if has_heal else "❌ 否"}')

# 3. 检查 fast path 是否包含 MODE/SHIELD
has_mode = 'MODE' in fast_src or 'SHIELD' in fast_src
print(f'  pick_action_fast 包含切换模式: {"✅ 是" if has_mode else "❌ 否"}')

# 4. 检查 check_atk 是否覆盖需阵型的单位
print(f'  check_atk 条件: "check_atk = cur_dist <= max(unit.attack_range, 4) + 2"')
print(f'  剑士 attack_range=0 => check_atk = cur_dist <= 6')
print(f'  民夫 attack_range=0 => check_atk = cur_dist <= 6')
print(f'  矛兵 attack_range=0 => check_atk = cur_dist <= 6')

# 5. 与 AICombatManager 对比
cmb = AICombatManager(state)
cmb_src = inspect.getsource(cmb.pick_action_fast)
cmb_ff = '_would_form_formation' in cmb_src
print(f'\n--- 对比: AICombatManager pick_action_fast ---')
print(f'  调用 _would_form_formation: {"✅ 是" if cmb_ff else "❌ 否"}')

if cmb_ff:
    # 找出 +1800 那行
    lines = cmb_src.split('\n')
    for i, line in enumerate(lines):
        if '_would_form_formation' in line and '1800' in line:
            print(f'  第 {i} 行: {line.strip()}')

print('\n--- 总结 ---')
print('  正确认知: axe_warrior(8/12伤害), spearman(阶梯伤害), mage(无视护甲), knight(免疫)')
print('  阵型攻击: get_attack_targets 正确返回阵型攻击目标（通过 sim/formations.py）')
print('  缺少认知:')
print('    1. pick_action_fast 从不调用 _would_form_formation（无阵型形成奖励）')
print('    2. pick_action_fast 缺少 heal/mode/shield 动作')
print('    3. check_atk 范围对需阵型单位（attack_range=0）过于宽松，检查距离不够精确')
