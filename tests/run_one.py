#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单局测试 - 带文件日志"""
import sys, os, random, traceback, time

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

LOG_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results', 'run_one.log')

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
    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
    open(LOG_FILE, 'w', encoding='utf-8').close()
except Exception:
    pass

log("START")
try:
    from sim.simulator import WarPieceEnv
    from sim.rules import COMBAT_LOG
    log("IMPORTS OK")

    map_file = os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json')
    random.seed(49)

    env = WarPieceEnv(
        map_file=map_file,
        use_advanced_ai=True,
        deployment_mode=False,
        ai_players={1: 'greedy', 2: 'advanced'},
    )
    env.reset()
    log(f"RESET OK P1={len(env.state.players[1].alive_units)} P2={len(env.state.players[2].alive_units)}")

    # 改为手动步进，便于进度日志
    max_steps = 60
    steps = 0
    last_log_step = 0
    t0 = time.time()
    winner = None
    from sim.actions import enumerate_actions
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
        # 每5步打印一次进度
        if steps - last_log_step >= 5:
            elapsed = time.time() - t0
            log(f"  step {steps} round {env.state.round} phase={env.state.phase} pid={pid} elapsed={elapsed:.1f}s")
            last_log_step = steps
    winner = env.state.get_winner() or 0
    elapsed = time.time() - t0
    log(f"DONE steps={steps} winner={winner} round={env.state.round} elapsed={elapsed:.1f}s")

    dmg = {1:0, 2:0}; atk = {1:0, 2:0}; kill = {1:0, 2:0}
    for e in COMBAT_LOG:
        dmg[e['pid']] += e['damage']
        atk[e['pid']] += 1
        if e['kill']: kill[e['pid']] += 1

    a1 = len(env.state.players[1].alive_units)
    a2 = len(env.state.players[2].alive_units)
    wname = '贪心AI' if winner == 1 else ('现有AI' if winner == 2 else '平局/未结束')
    log(f"RESULT: {wname} | 步{steps} 回合{env.state.round}")
    log(f"  P1贪心: {atk[1]}攻 {dmg[1]}伤 {kill[1]}杀 剩{a1}")
    log(f"  P2现有: {atk[2]}攻 {dmg[2]}伤 {kill[2]}杀 剩{a2}")
    env.close()
except Exception as e:
    log(f"ERROR: {e}")
    log(traceback.format_exc())
log("END")
