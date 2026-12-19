#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""快速模式速度测试：运行200步，输出速度统计。"""
import sys, os, time

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from sim.simulator import WarPieceEnv
from sim.rules import COMBAT_LOG
from sim.actions import enumerate_actions

def main():
    print("=" * 60)
    print("  快速模式速度测试（200步）")
    print("=" * 60)

    env = WarPieceEnv(
        map_file=os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json'),
        use_advanced_ai=True,
        deployment_mode=False,
        ai_players={1: 'greedy', 2: 'advanced'},
    )
    env.reset()
    env._fast_mode = True

    t0 = time.time()
    steps = 0
    while steps < 200:
        w = env.state.get_winner()
        if w:
            break
        if env.state.phase == 'preparation':
            acts = enumerate_actions(env.state)
            if not acts:
                break
            env._ai_preparation(acts, env.state.preparation_player)
        else:
            env._ai_battle(None, env.state.current_player)
        steps += 1
        if steps % 50 == 0:
            elapsed = time.time() - t0
            alive1 = len(env.state.players[1].alive_units)
            alive2 = len(env.state.players[2].alive_units)
            print(f"  step {steps:3d} | round {env.state.round:3d} | "
                  f"{elapsed:5.1f}s | P1={alive1} P2={alive2}", flush=True)

    elapsed = time.time() - t0

    # 统计
    dmg = {1: 0, 2: 0}; atk = {1: 0, 2: 0}; kill = {1: 0, 2: 0}
    for e in COMBAT_LOG:
        dmg[e['pid']] += e['damage']; atk[e['pid']] += 1
        if e['kill']: kill[e['pid']] += 1

    print()
    print(f"=== 完成: {steps}步 {env.state.round}回合 {elapsed:.1f}s ===")
    print(f"  P1贪心AI: {atk[1]}攻 {dmg[1]}伤 {kill[1]}杀 剩{len(env.state.players[1].alive_units)}")
    print(f"  P2现有AI: {atk[2]}攻 {dmg[2]}伤 {kill[2]}杀 剩{len(env.state.players[2].alive_units)}")
    print(f"  速度: {steps/elapsed:.1f} 步/秒")
    print(f"  预估100回合: {100 * steps / env.state.round * elapsed / 3600:.1f} 小时" if env.state.round > 0 else "")

    env.close()

if __name__ == '__main__':
    main()
