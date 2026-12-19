#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单局对战 - 通过命令行参数指定局号和max_steps，结果写入文件"""
import sys, os, time, random, json

# 添加项目根目录到 sys.path
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

def run(match_idx, max_steps=100):
    from sim.simulator import WarPieceEnv
    from sim.rules import COMBAT_LOG
    from sim.actions import enumerate_actions

    map_file = os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json')
    random.seed(match_idx * 7 + 42)

    env = WarPieceEnv(
        map_file=map_file,
        use_advanced_ai=True,
        deployment_mode=False,
        ai_players={1: 'greedy', 2: 'advanced'},
    )
    env.reset()

    t0 = time.time()
    steps = 0
    winner = None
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

    winner = env.state.get_winner() or 0
    elapsed = time.time() - t0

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
    result = {
        'match': match_idx,
        'winner': winner,
        'steps': steps,
        'round': env.state.round,
        'elapsed': round(elapsed, 1),
        'dmg1': total_damage[1], 'dmg2': total_damage[2],
        'atk1': attack_count[1], 'atk2': attack_count[2],
        'kill1': kill_count[1], 'kill2': kill_count[2],
        'alive1': alive1, 'alive2': alive2,
    }
    env.close()
    return result

if __name__ == '__main__':
    match_idx = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    max_steps = int(sys.argv[2]) if len(sys.argv) > 2 else 100
    results_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
    os.makedirs(results_dir, exist_ok=True)
    result_file = os.path.join(results_dir, f'match_{match_idx}.json')
    try:
        r = run(match_idx, max_steps)
        with open(result_file, 'w', encoding='utf-8') as f:
            json.dump(r, f, ensure_ascii=False, indent=2)
        wname = '贪心AI' if r['winner'] == 1 else ('现有AI' if r['winner'] == 2 else '平局')
        print(f"局{match_idx}: {wname} | 步{r['steps']} 回合{r['round']} {r['elapsed']}s | "
              f"P1: {r['atk1']}攻 {r['dmg1']}伤 {r['kill1']}杀 剩{r['alive1']} | "
              f"P2: {r['atk2']}攻 {r['dmg2']}伤 {r['kill2']}杀 剩{r['alive2']}", flush=True)
    except Exception as e:
        import traceback
        with open(result_file, 'w', encoding='utf-8') as f:
            json.dump({'match': match_idx, 'error': str(e), 'traceback': traceback.format_exc()}, f, ensure_ascii=False, indent=2)
        print(f"局{match_idx}: 错误 {e}", flush=True)
        traceback.print_exc()
