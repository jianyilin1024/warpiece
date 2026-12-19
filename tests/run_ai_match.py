#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI 自对弈模拟脚本 — 自动运行对局 + 终局报告

用法:
  python run_ai_match.py                    # 默认空棋盘 + 排兵布阵
  python run_ai_match.py --map my_map.json  # 自定义地图
  python run_ai_match.py --runs 3           # 连续 3 局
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


def main():
    parser = argparse.ArgumentParser(description='AI 自对弈模拟')
    parser.add_argument('--map', type=str, default=None, help='自定义地图 JSON')
    parser.add_argument('--max-steps', type=int, default=300, help='最大步数')
    parser.add_argument('--seed', type=int, default=None, help='随机种子')
    parser.add_argument('--runs', type=int, default=1, help='对局次数')
    args = parser.parse_args()

    if args.seed is not None:
        random.seed(args.seed)

    for run_idx in range(1, args.runs + 1):
        COMBAT_LOG.clear()
        FORMATION_ATTACK_LOG.clear()

        env = WarPieceEnv(
            map_file=args.map,
            use_advanced_ai=True,
            deployment_mode=(args.map is None),
        )
        obs = env.reset()

        if args.runs == 1:
            print("\n" + "=" * 60)
            print("  初始布局")
            print("=" * 60)
            for pid in [1, 2]:
                alive = env.state.players[pid].alive_units
                print(f"  P{pid} {len(alive)} 单位:")
                for u in alive:
                    print(f"    {u.type_id} ({u.row},{u.col}) hp={u.hp}/{u.max_hp} dir={u.direction}")

        steps, winner = env.auto_play_full(max_steps=args.max_steps)

        # ─── 分析 COMBAT_LOG ───
        total_damage = {1: 0, 2: 0}
        attack_count = {1: 0, 2: 0}
        kill_count = {1: 0, 2: 0}
        formation_attacks = []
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
            if entry['formation_id']:
                formation_attacks.append(entry)

        # 阵型攻击日志
        fm_log = list(FORMATION_ATTACK_LOG)

        # ─── 报告 ───
        sep = "=" * 60
        if args.runs > 1:
            print(f"\n{sep}")
            print(f"  第 {run_idx} 局")
        print(f"\n{sep}")
        print("  AI 自对弈终局报告")
        print(sep)
        print(f"  总步数: {steps}")
        print(f"  总回合: {env.state.round}")

        if winner == 1:
            print(f"  胜者:  🏆 玩家 1")
        elif winner == 2:
            print(f"  胜者:  🏆 玩家 2")
        else:
            print(f"  胜者:  🤝 平局")

        print()
        print(f"─── 战斗统计 ───")
        for pid in [1, 2]:
            print(f"  P{pid}: 攻击 {attack_count[pid]} 次, "
                  f"总伤害 {total_damage[pid]}, "
                  f"击杀 {kill_count[pid]}")

        if damage_by_unit:
            print()
            print("─── 兵种伤害排行 ───")
            for ut, dmg in sorted(damage_by_unit.items(), key=lambda x: -x[1]):
                kills = kill_by_unit.get(ut, 0)
                print(f"  {ut}: {dmg} 伤害, {kills} 击杀")

        if formation_attacks:
            print()
            print("─── 阵型攻击详情 ───")
            for entry in formation_attacks:
                fid = entry['formation_id']
                short = fid.split('_wedge_')[0] if '_wedge_' in fid else fid
                print(f"  R{entry['round']} P{entry['pid']} "
                      f"{entry['attacker_type']} → {entry['target_type']} "
                      f"伤害={entry['damage']} {'💀' if entry['kill'] else ''} "
                      f"[{short}]")

        if fm_log:
            print()
            print("─── 阵型攻击记录（FORMATION_ATTACK_LOG） ───")
            for entry in fm_log:
                print(f"  R{entry.get('round','?')} P{entry.get('pid','?')} "
                      f"{entry.get('unit_type','?')}: {entry.get('formation_id','?')}")

        else:
            print("  (阵型攻击日志无记录)")
        print()
        print("─── 最终存活单位 ───")
        for pid in [1, 2]:
            alive = env.state.players[pid].alive_units
            print(f"  P{pid} ({len(alive)}):")
            for u in alive:
                print(f"    {u.type_id} ({u.row},{u.col}) hp={u.hp}/{u.max_hp}")

        env.close()


if __name__ == '__main__':
    main()
