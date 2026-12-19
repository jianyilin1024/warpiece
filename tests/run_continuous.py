#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""完整对局：贪心AI vs 现有AI，100回合，生成录像。"""
import sys, os, time, random, json

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
REPLAYS_DIR = os.path.join(PROJECT_ROOT, 'replays')
os.makedirs(RESULTS_DIR, exist_ok=True)
os.makedirs(REPLAYS_DIR, exist_ok=True)

LOG_FILE = os.path.join(RESULTS_DIR, 'full_match.log')
RESULT_FILE = os.path.join(RESULTS_DIR, 'full_match_result.json')

MAX_ROUNDS = 100
SEED = 42


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except Exception:
        pass


def main():
    from sim.simulator import WarPieceEnv
    from sim.replay import ReplayRecorder
    from sim.rules import COMBAT_LOG

    map_file = os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json')
    if not os.path.exists(map_file):
        log(f'ERROR: map file not found: {map_file}')
        return 1

    # 清空旧日志
    try:
        open(LOG_FILE, 'w', encoding='utf-8').close()
    except Exception:
        pass

    random.seed(SEED)
    recorder = ReplayRecorder()
    env = WarPieceEnv(
        map_file=map_file,
        use_advanced_ai=True,
        deployment_mode=False,
        ai_players={1: 'greedy', 2: 'advanced'},
        recorder=recorder,
    )
    env.reset()
    env._fast_mode = True

    log(f'map: {map_file}')
    log(f'AI: P1=GreedyAI vs P2=AICombatManager | max_rounds={MAX_ROUNDS} seed={SEED}')
    log(f'initial: P1={len(env.state.players[1].alive_units)} P2={len(env.state.players[2].alive_units)}')
    log('')

    t0 = time.time()
    last_round = env.state.round
    steps = 0
    max_steps = 20000  # 安全上限

    from sim.actions import enumerate_actions

    while steps < max_steps:
        winner = env.state.get_winner()
        if winner is not None:
            break
        if env.state.round > MAX_ROUNDS:
            break

        if env.state.phase == 'preparation':
            acts = enumerate_actions(env.state)
            if not acts:
                break
            env._ai_preparation(acts, env.state.preparation_player)
        else:
            env._ai_battle(None, env.state.current_player)
        steps += 1

        # 回合变化时记录进度
        if env.state.round > last_round:
            elapsed = time.time() - t0
            alive1 = len(env.state.players[1].alive_units)
            alive2 = len(env.state.players[2].alive_units)
            dmg = {1: 0, 2: 0}; atk = {1: 0, 2: 0}; kill = {1: 0, 2: 0}
            for e in COMBAT_LOG:
                dmg[e['pid']] += e['damage']; atk[e['pid']] += 1
                if e['kill']: kill[e['pid']] += 1
            log(f"  R{env.state.round:3d} | step{steps:5d} {elapsed:5.0f}s | "
                f"P1:{atk[1]}a {dmg[1]}d {kill[1]}k {alive1}left | "
                f"P2:{atk[2]}a {dmg[2]}d {kill[2]}k {alive2}left")
            last_round = env.state.round

    winner = env.state.get_winner() or 0
    elapsed = time.time() - t0
    final_round = env.state.round

    # 结束录制并保存录像
    recorder.finish(winner, final_round)
    timestamp = time.strftime('%Y%m%d_%H%M%S')
    replay_file = os.path.join(REPLAYS_DIR, f'greedy_vs_advanced_{timestamp}.json')
    recorder.save(replay_file)
    log(f'replay saved: {replay_file}')

    # 统计
    dmg = {1: 0, 2: 0}; atk = {1: 0, 2: 0}; kill = {1: 0, 2: 0}
    for e in COMBAT_LOG:
        dmg[e['pid']] += e['damage']; atk[e['pid']] += 1
        if e['kill']: kill[e['pid']] += 1

    alive1 = len(env.state.players[1].alive_units)
    alive2 = len(env.state.players[2].alive_units)

    wname = 'GreedyAI WIN' if winner == 1 else ('AICombatManager WIN' if winner == 2 else 'DRAW/TIMEOUT')
    log('')
    log('=' * 60)
    log(f'  RESULT: {wname}')
    log('=' * 60)
    log(f'  rounds: {final_round}  steps: {steps}  time: {elapsed:.0f}s')
    log(f'  P1 GreedyAI:      {atk[1]}atk {dmg[1]}dmg {kill[1]}kill {alive1}alive')
    log(f'  P2 AICombatManager: {atk[2]}atk {dmg[2]}dmg {kill[2]}kill {alive2}alive')
    log(f'  replay: {replay_file}')

    result = {
        'winner': winner, 'winner_name': wname,
        'rounds': final_round, 'steps': steps, 'elapsed': round(elapsed, 1),
        'p1_attacks': atk[1], 'p1_damage': dmg[1], 'p1_kills': kill[1], 'p1_alive': alive1,
        'p2_attacks': atk[2], 'p2_damage': dmg[2], 'p2_kills': kill[2], 'p2_alive': alive2,
        'replay_file': replay_file,
    }
    with open(RESULT_FILE, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    env.close()
    return 0


if __name__ == '__main__':
    log('=== START ===')
    try:
        exit_code = main()
        log('=== DONE ===')
        sys.exit(exit_code)
    except KeyboardInterrupt:
        log('=== INTERRUPTED ===')
        sys.exit(2)
    except Exception as e:
        import traceback
        log(f'ERROR: {e}')
        log(traceback.format_exc())
        sys.exit(1)
