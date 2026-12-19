#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""探针：单独长矛兵 vs 单独战斧兵，GreedyAI 自对弈，统计胜率与战斗日志"""
import sys, os, random
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sim.simulator import WarPieceEnv
from sim.rules import COMBAT_LOG
from sim.formations import FORMATION_ATTACK_LOG

def run_one(seed, spear_row=15, spear_col=8, axe_row=15, axe_col=40, max_steps=200):
    random.seed(seed)
    env = WarPieceEnv(deployment_mode=False)
    env.reset()
    st = env.state
    # 清空初始单位
    for p in (1, 2):
        st.players[p].units = []
        st.players[p].action_points = 16
    # 手动放置：P1 单独长矛兵，P2 单独战斧兵
    from sim.unit import Unit
    u1 = Unit.create('s1', 'spearman', 1, spear_row, spear_col, st.unit_defs['spearman'])
    u2 = Unit.create('a1', 'axe_warrior', 2, axe_row, axe_col, st.unit_defs['axe_warrior'])
    st.players[1].add_unit(u1)
    st.players[2].add_unit(u2)
    st.phase = 'battle'
    st.current_player = 1
    st.round = 1
    COMBAT_LOG.clear()
    steps, winner = env.auto_play_full(max_steps=max_steps, fast_mode=True)
    return winner, steps, list(COMBAT_LOG)

def main():
    total = 200
    wins = {1: 0, 2: 0, 0: 0}
    for i in range(total):
        w, steps, log = run_one(1000 + i)
        wins[w] = wins.get(w, 0) + 1
        if i < 3 or w == 1:
            pass
    print(f"单独长矛兵 vs 单独战斧兵 ({total} 局):")
    print(f"  长矛兵胜: {wins.get(1,0)}  ({wins.get(1,0)/total*100:.1f}%)")
    print(f"  战斧兵胜: {wins.get(2,0)}  ({wins.get(2,0)/total*100:.1f}%)")
    print(f"  平局:     {wins.get(0,0)}  ({wins.get(0,0)/total*100:.1f}%)")

    # 详细日志一局
    w, steps, log = run_one(42)
    print(f"\n示例对局 (seed=42, winner=P{w}, steps={steps}):")
    for e in log:
        print(f"  R{e['round']} P{e['pid']} {e['attacker_type']} → {e['target_type']} dmg={e['damage']} kill={e['kill']} fm={e['formation_id'] or '-'}")
    from sim.unit import Unit
    print(f"  阵型攻击日志: {len(FORMATION_ATTACK_LOG)} 条")
    for e in FORMATION_ATTACK_LOG:
        print(f"    P{e['pid']} R{e['round']} {e['unit_type']} {e['formation_id']}")

if __name__ == '__main__':
    main()
