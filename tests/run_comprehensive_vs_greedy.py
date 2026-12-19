#!/usr/bin/env python3
"""
ComprehensiveGreedyAI vs GreedyAI 对战脚本
P1 = ComprehensiveGreedyAI (综合贪心: 击杀+存活双目标)
P2 = GreedyAI (纯贪心: 仅击杀最大)
"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sim.simulator import WarPieceEnv
from sim.actions import enumerate_actions
from sim.rules import COMBAT_LOG
from sim.formations import FORMATION_ATTACK_LOG

map_file = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        '简单预设地图.warpiecemap.json')

print('=' * 70)
print('  ComprehensiveGreedyAI(P1) vs GreedyAI(P2)')
print(f'  地图: {map_file}')
print('=' * 70)

env = WarPieceEnv(map_file=map_file, ai_players={1: 'comprehensive', 2: 'greedy'})
env.reset()

# 全局步进
steps = 0
while True:
    winner = env.state.get_winner()
    if winner is not None:
        break
    if steps >= 500:
        break
    acts = enumerate_actions(env.state)
    if not acts:
        break
    pid = (env.state.preparation_player if env.state.phase == 'preparation'
           else env.state.current_player)
    if env.state.phase == 'preparation':
        env._ai_preparation(acts, pid)
    else:
        env._ai_battle(acts, pid)
    steps += 1

winner = env.state.get_winner() or 0

# 战斗统计
total_damage = {1: 0, 2: 0}
attack_count = {1: 0, 2: 0}
kill_count = {1: 0, 2: 0}
for entry in COMBAT_LOG:
    pid = entry['pid']
    total_damage[pid] += entry['damage']
    attack_count[pid] += 1
    if entry['kill']:
        kill_count[pid] += 1

alive1 = len(env.state.players[1].alive_units)
alive2 = len(env.state.players[2].alive_units)

print(f'\n{"=" * 70}')
print(f'  终局报告')
print(f'{"=" * 70}')
print(f'  总步数: {steps}  总回合: {env.state.round}')
wname = {1: 'ComprehensiveGreedyAI', 2: 'GreedyAI', 0: '平局'}.get(winner, '未知')
print(f'  胜者:  {wname} (P{winner})')

print(f'\n─── 战斗统计 ───')
print(f'  Comprehensive(P1): {attack_count[1]:3d} 次攻击, {total_damage[1]:3d} 伤害, {kill_count[1]:2d} 击杀, 存活 {alive1:2d} 单位')
print(f'  GreedyAI(P2):      {attack_count[2]:3d} 次攻击, {total_damage[2]:3d} 伤害, {kill_count[2]:2d} 击杀, 存活 {alive2:2d} 单位')

print(f'\n─── P1 最终存活单位 ───')
for u in sorted(env.state.players[1].alive_units, key=lambda x: x.type_id):
    print(f'  {u.type_id:18s} ({u.row:2d},{u.col:2d}) hp={u.hp}/{u.max_hp}')

if env.state.players[2].alive_units:
    print(f'\n─── P2 最终存活单位 ───')
    for u in sorted(env.state.players[2].alive_units, key=lambda x: x.type_id):
        print(f'  {u.type_id:18s} ({u.row:2d},{u.col:2d}) hp={u.hp}/{u.max_hp}')
else:
    print(f'\n─── P2 全部阵亡 ───')

env.close()
