#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
贪心AI vs 现有AI 对战脚本

在"简单预设地图"上运行：
  P1 = 纯贪心AI (GreedyAI)  — 枚举所有移动+攻击，选最大伤害/击杀
  P2 = 现有AI (AICombatManager) — 阵型保持 + 贪心击杀

用法:
  python run_greedy_vs_ai.py                          # 默认简单预设地图
  python run_greedy_vs_ai.py --map other_map.json     # 自定义地图
  python run_greedy_vs_ai.py --runs 3                 # 连续3局
  python run_greedy_vs_ai.py --max-steps 500          # 最大步数
"""
import sys
import os
import argparse
import random
from collections import Counter

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from sim.simulator import WarPieceEnv
from sim.actions import ActionType, Action, enumerate_actions
from sim.rules import COMBAT_LOG
from sim.formations import FORMATION_ATTACK_LOG


def find_preset_map():
    """查找简单预设地图文件。"""
    candidates = [
        '简单预设地图.warpiecemap.json',
        os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json'),
    ]
    for p in candidates:
        if os.path.exists(p):
            return p
    return None


def main():
    parser = argparse.ArgumentParser(description='贪心AI vs 现有AI 对战')
    parser.add_argument('--map', type=str, default=None, help='地图JSON文件路径')
    parser.add_argument('--max-steps', type=int, default=500, help='最大步数')
    parser.add_argument('--seed', type=int, default=None, help='随机种子')
    parser.add_argument('--runs', type=int, default=1, help='对局次数')
    parser.add_argument('--verbose', action='store_true', help='输出每步详情')
    args = parser.parse_args()

    # 确定地图文件
    map_file = args.map
    if map_file is None:
        map_file = find_preset_map()
        if map_file is None:
            print('错误: 未找到"简单预设地图.warpiecemap.json"')
            sys.exit(1)

    if args.seed is not None:
        random.seed(args.seed)

    print(f'地图: {map_file}')
    print(f'AI 配置: P1=贪心AI (GreedyAI)  vs  P2=现有AI (AICombatManager)')

    wins = {1: 0, 2: 0, 0: 0}  # P1胜, P2胜, 平局

    for run_idx in range(1, args.runs + 1):
        COMBAT_LOG.clear()
        FORMATION_ATTACK_LOG.clear()

        env = WarPieceEnv(
            map_file=map_file,
            use_advanced_ai=True,
            deployment_mode=False,
            ai_players={1: 'greedy', 2: 'advanced'},  # P1=贪心, P2=现有
        )
        obs = env.reset()

        if args.runs == 1 or args.verbose:
            print(f"\n{'=' * 60}")
            print("  初始布局")
            print('=' * 60)
            for pid in [1, 2]:
                alive = env.state.players[pid].alive_units
                print(f"  P{pid} ({len(alive)} 单位):")
                for u in alive:
                    print(f"    {u.type_id} ({u.row},{u.col}) "
                          f"hp={u.hp}/{u.max_hp} dir={u.direction}")

        # 运行对局
        steps = 0
        if args.verbose:
            # 逐步输出
            while True:
                winner = env.state.get_winner()
                if winner is not None:
                    break
                if steps >= args.max_steps:
                    break
                acts = enumerate_actions(env.state)
                if not acts:
                    break
                pid = (env.state.preparation_player
                       if env.state.phase == 'preparation'
                       else env.state.current_player)
                ai_name = '贪心' if pid == 1 else '现有'
                old_acts = len(acts)
                if env.state.phase == 'preparation':
                    env._ai_preparation(acts, pid)
                else:
                    env._ai_battle(acts, pid)
                steps += 1
                # 打印非END_TURN动作
                if steps % 20 == 0:
                    alive1 = len(env.state.players[1].alive_units)
                    alive2 = len(env.state.players[2].alive_units)
                    print(f"  步骤{steps} P{pid}({ai_name}) | "
                          f"P1存活:{alive1} P2存活:{alive2} | "
                          f"回合:{env.state.round}")
        else:
            steps, winner = env.auto_play_full(max_steps=args.max_steps)

        winner = env.state.get_winner() or 0
        wins[winner] = wins.get(winner, 0) + 1

        # ─── 分析 COMBAT_LOG ───
        total_damage = {1: 0, 2: 0}
        attack_count = {1: 0, 2: 0}
        kill_count = {1: 0, 2: 0}
        damage_by_unit = {}
        kill_by_unit = Counter()

        for entry in COMBAT_LOG:
            pid = entry['pid']
            total_damage[pid] += entry['damage']
            attack_count[pid] += 1
            if entry['kill']:
                kill_count[pid] += 1
            at = entry['attacker_type']
            damage_by_unit.setdefault(at, 0)
            damage_by_unit[at] += entry['damage']
            if entry['kill']:
                kill_by_unit[at] += 1

        # ─── 报告 ───
        sep = '=' * 60
        if args.runs > 1:
            print(f"\n{sep}")
            print(f"  第 {run_idx} 局")
        print(f"\n{sep}")
        print(f"  贪心AI(P1) vs 现有AI(P2) 终局报告")
        print(sep)
        print(f"  总步数: {steps}")
        print(f"  总回合: {env.state.round}")

        if winner == 1:
            print(f"  胜者:  贪心AI (P1)")
        elif winner == 2:
            print(f"  胜者:  现有AI (P2)")
        else:
            print(f"  胜者:  平局")

        print()
        print(f"─── 战斗统计 ───")
        print(f"  贪心AI(P1): 攻击 {attack_count[1]} 次, "
              f"总伤害 {total_damage[1]}, 击杀 {kill_count[1]}")
        print(f"  现有AI(P2): 攻击 {attack_count[2]} 次, "
              f"总伤害 {total_damage[2]}, 击杀 {kill_count[2]}")

        if damage_by_unit:
            print()
            print("─── 兵种伤害排行 ───")
            for ut, dmg in sorted(damage_by_unit.items(), key=lambda x: -x[1]):
                kills = kill_by_unit.get(ut, 0)
                print(f"  {ut}: {dmg} 伤害, {kills} 击杀")

        print()
        print("─── 最终存活单位 ───")
        for pid in [1, 2]:
            alive = env.state.players[pid].alive_units
            name = '贪心AI' if pid == 1 else '现有AI'
            print(f"  P{pid} {name} ({len(alive)}):")
            for u in alive:
                print(f"    {u.type_id} ({u.row},{u.col}) hp={u.hp}/{u.max_hp}")

        env.close()

    # 多局汇总
    if args.runs > 1:
        print(f"\n{'=' * 60}")
        print(f"  {args.runs} 局汇总")
        print(f"{'=' * 60}")
        print(f"  贪心AI(P1) 胜: {wins.get(1, 0)}")
        print(f"  现有AI(P2) 胜: {wins.get(2, 0)}")
        print(f"  平局:          {wins.get(0, 0)}")


if __name__ == '__main__':
    main()
