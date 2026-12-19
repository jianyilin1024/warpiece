#!/usr/bin/env python3
"""最终验证：P1=ComprehensiveGreedyAI v2 vs P2=AICombatManager"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sim.simulator import WarPieceEnv
from sim.actions import enumerate_actions
from sim.rules import COMBAT_LOG

map_file = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        '简单预设地图.warpiecemap.json')

env = WarPieceEnv(map_file=map_file, ai_players={1: 'comprehensive', 2: 'advanced'})
env.reset()

steps = 0
while True:
    if env.state.get_winner() is not None:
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

# 统计
dmg = {1: 0, 2: 0}
atk = {1: 0, 2: 0}
kill = {1: 0, 2: 0}
unit_kills = {1: {}, 2: {}}
for e in COMBAT_LOG:
    p = e['pid']
    dmg[p] += e['damage']
    atk[p] += 1
    if e['kill']:
        kill[p] += 1
        tid = e['target_type']
        unit_kills[p][tid] = unit_kills[p].get(tid, 0) + 1

# 检查 damage_dealt 是否被威胁值使用
from ai import ComprehensiveGreedyAI
ai = ComprehensiveGreedyAI(env.state)
sample_target = env.state.players[2].alive_units[0] if env.state.players[2].alive_units else None

wname = {1: 'Comprehensive(v2)', 2: 'AICombatManager', 0: '平局'}.get(winner, '?')
alive1 = len(env.state.players[1].alive_units)
alive2 = len(env.state.players[2].alive_units)

print(f'胜者: {wname} (P{winner})  步数: {steps}  回合: {env.state.round}')
print(f'P1: {atk[1]}攻 {dmg[1]}伤 {kill[1]}杀 存活{alive1}  |  P2: {atk[2]}攻 {dmg[2]}伤 {kill[2]}杀 存活{alive2}')
print(f'P1击杀: {unit_kills[1]}')
print(f'P2击杀: {unit_kills[2]}')

env.close()
