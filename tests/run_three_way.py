#!/usr/bin/env python3
"""三 AI 循环赛：每对 5 局"""
import sys, os, random, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from collections import Counter
from sim.simulator import WarPieceEnv
from sim.actions import enumerate_actions
from sim.rules import COMBAT_LOG

map_file = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        '简单预设地图.warpiecemap.json')

AIS = {
    'comprehensive': 'ComprehensiveGreedyAI (击杀+存活)',
    'greedy':        'GreedyAI (纯贪心)',
    'advanced':      'AICombatManager (现有AI)',
}

def run_match(p1_type, p2_type, seed):
    COMBAT_LOG.clear()
    random.seed(seed)
    env = WarPieceEnv(map_file=map_file, ai_players={1: p1_type, 2: p2_type})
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
    winner = env.state.get_winner() if env.state else 0
    dmg = {1: 0, 2: 0}
    atk = {1: 0, 2: 0}
    kill = {1: 0, 2: 0}
    rnd = 0
    if env.state:
        for e in COMBAT_LOG:
            p = e['pid']
            dmg[p] += e['damage']
            atk[p] += 1
            if e['kill']:
                kill[p] += 1
        rnd = env.state.round
    env.close()
    return {'winner': winner, 'steps': steps, 'round': rnd,
            'dmg': dmg, 'atk': atk, 'kill': kill}

print('=' * 72)
print('  WarPiece AI 三方循环赛（每对 5 局）')
print('=' * 72)

matchups = [
    ('comprehensive', 'greedy', '综合贪心 vs 纯贪心'),
    ('comprehensive', 'advanced', '综合贪心 vs 现有AI'),
    ('greedy', 'advanced', '纯贪心 vs 现有AI'),
]

for p1, p2, label in matchups:
    print(f'\n── {label} ──')
    wins = Counter()
    total = {'dmg': {1: 0, 2: 0}, 'atk': {1: 0, 2: 0}, 'kill': {1: 0, 2: 0}, 'steps': 0}
    for run in range(5):
        seed = run * 13 + 42
        r = run_match(p1, p2, seed)
        wins[r['winner']] += 1
        for k in ['dmg', 'atk', 'kill']:
            total[k][1] += r[k][1]
            total[k][2] += r[k][2]
        total['steps'] += r['steps']
        wname = {1: AIS[p1].split()[0], 2: AIS[p2].split()[0], 0: '平局'}[r['winner']]
        print(f'  [{run+1}]胜者: {wname:>12s} 步{r["steps"]:3d} 回合{r["round"]:3d}  '
              f'P1 {r["dmg"][1]:3d}伤 {r["atk"][1]:2d}攻 {r["kill"][1]:2d}杀  '
              f'P2 {r["dmg"][2]:3d}伤 {r["atk"][2]:2d}攻 {r["kill"][2]:2d}杀')

    # 汇总
    print(f'  {"─" * 40}')
    print(f'  P1({AIS[p1].split()[0]}) vs P2({AIS[p2].split()[0]}): '
          f'P1 {wins.get(1,0)}胜 / P2 {wins.get(2,0)}胜 / 平 {wins.get(0,0)}')
    print(f'  平均: P1 {total["atk"][1]/5:.0f}攻 {total["dmg"][1]/5:.0f}伤 {total["kill"][1]/5:.0f}杀 '
          f'| P2 {total["atk"][2]/5:.0f}攻 {total["dmg"][2]/5:.0f}伤 {total["kill"][2]/5:.0f}杀')
