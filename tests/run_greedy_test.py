#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""10局对战测试：贪心AI vs 现有AI，结果写入文件"""
import sys
import os
import time
import random
from collections import Counter

# 添加项目根目录到 sys.path
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
os.makedirs(RESULTS_DIR, exist_ok=True)
RESULT_FILE = os.path.join(RESULTS_DIR, 'greedy_test_result.txt')
LOG_FILE = os.path.join(RESULTS_DIR, 'greedy_test.log')

def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except Exception:
        pass

# 清空日志
try:
    open(LOG_FILE, 'w', encoding='utf-8').close()
except Exception:
    pass

def write_result(content):
    try:
        with open(RESULT_FILE, 'w', encoding='utf-8') as f:
            f.write(content)
    except Exception:
        pass

try:
    from sim.simulator import WarPieceEnv
    from sim.rules import COMBAT_LOG
    from sim.formations import FORMATION_ATTACK_LOG
    from sim.actions import enumerate_actions

    map_file = os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json')
    if not os.path.exists(map_file):
        log(f'错误: 地图文件不存在: {map_file}')
        sys.exit(1)

    log(f'地图: {map_file}')
    log(f'AI 配置: P1=贪心AI (GreedyAI)  vs  P2=现有AI (AICombatManager)')
    log(f'对局数: 10  max_steps=100')
    log('')

    wins = {1: 0, 2: 0, 0: 0}
    stats = []
    result_lines = [
        f'地图: {map_file}',
        'AI 配置: P1=贪心AI (GreedyAI)  vs  P2=现有AI (AICombatManager)',
        '对局数: 10  max_steps=100',
        '',
    ]

    for run_idx in range(1, 11):
        t0 = time.time()
        COMBAT_LOG.clear()
        FORMATION_ATTACK_LOG.clear()
        random.seed(run_idx * 7 + 42)

        env = WarPieceEnv(
            map_file=map_file,
            use_advanced_ai=True,
            deployment_mode=False,
            ai_players={1: 'greedy', 2: 'advanced'},
        )
        env.reset()

        # 手动步进，便于进度日志
        max_steps = 100
        steps = 0
        winner = None
        last_log = 0
        while steps < max_steps:
            winner = env.state.get_winner()
            if winner is not None:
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
            if steps - last_log >= 20:
                elapsed = time.time() - t0
                log(f"  局{run_idx} step {steps} round {env.state.round} elapsed={elapsed:.0f}s")
                last_log = steps

        winner = env.state.get_winner() or 0
        wins[winner] = wins.get(winner, 0) + 1
        elapsed = time.time() - t0

        # 统计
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
        stat = {
            'run': run_idx, 'winner': winner, 'steps': steps,
            'round': env.state.round, 'elapsed': elapsed,
            'dmg1': total_damage[1], 'dmg2': total_damage[2],
            'atk1': attack_count[1], 'atk2': attack_count[2],
            'kill1': kill_count[1], 'kill2': kill_count[2],
            'alive1': alive1, 'alive2': alive2,
        }
        stats.append(stat)

        wname = '贪心AI' if winner == 1 else ('现有AI' if winner == 2 else '平局/未结束')
        line = (f"  第{run_idx:2d}局: {wname} | "
                f"回合{env.state.round:3d} 步{steps:4d} {elapsed:.0f}s | "
                f"P1: {attack_count[1]}攻 {total_damage[1]}伤 {kill_count[1]}杀 剩{alive1} | "
                f"P2: {attack_count[2]}攻 {total_damage[2]}伤 {kill_count[2]}杀 剩{alive2}")
        log(line)
        result_lines.append(line)

        # 每局结束后立即写结果文件
        summary = list(result_lines) + ['', '--- 进行中 ---', f'已完成: {run_idx}/10']
        write_result('\n'.join(summary))

        env.close()

    # 汇总
    log('')
    log('=' * 70)
    log('  10局汇总')
    log('=' * 70)
    log(f'  贪心AI(P1) 胜: {wins.get(1, 0)}')
    log(f'  现有AI(P2) 胜: {wins.get(2, 0)}')
    log(f'  平局/未结束:   {wins.get(0, 0)}')
    log('')

    avg_dmg1 = sum(s['dmg1'] for s in stats) / len(stats)
    avg_dmg2 = sum(s['dmg2'] for s in stats) / len(stats)
    avg_kill1 = sum(s['kill1'] for s in stats) / len(stats)
    avg_kill2 = sum(s['kill2'] for s in stats) / len(stats)
    avg_atk1 = sum(s['atk1'] for s in stats) / len(stats)
    avg_atk2 = sum(s['atk2'] for s in stats) / len(stats)
    avg_time = sum(s['elapsed'] for s in stats) / len(stats)

    log(f'  平均攻击次数: P1={avg_atk1:.1f}  P2={avg_atk2:.1f}')
    log(f'  平均总伤害:   P1={avg_dmg1:.1f}  P2={avg_dmg2:.1f}')
    log(f'  平均击杀数:   P1={avg_kill1:.1f}  P2={avg_kill2:.1f}')
    log(f'  平均耗时:     {avg_time:.0f}s/局')

    result_lines.extend([
        '',
        '=' * 70,
        '  10局汇总',
        '=' * 70,
        f'  贪心AI(P1) 胜: {wins.get(1, 0)}',
        f'  现有AI(P2) 胜: {wins.get(2, 0)}',
        f'  平局/未结束:   {wins.get(0, 0)}',
        '',
        f'  平均攻击次数: P1={avg_atk1:.1f}  P2={avg_atk2:.1f}',
        f'  平均总伤害:   P1={avg_dmg1:.1f}  P2={avg_dmg2:.1f}',
        f'  平均击杀数:   P1={avg_kill1:.1f}  P2={avg_kill2:.1f}',
        f'  平均耗时:     {avg_time:.0f}s/局',
    ])
    write_result('\n'.join(result_lines))

except Exception as e:
    import traceback
    log(f'错误: {e}')
    log(traceback.format_exc())
    write_result(f'错误: {e}\n{traceback.format_exc()}')
