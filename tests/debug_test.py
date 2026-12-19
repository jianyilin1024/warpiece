#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""调试：逐步运行检测卡死位置"""
import sys
import os
import random
import traceback

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

print("STEP 1: imports", flush=True)
from sim.simulator import WarPieceEnv
from sim.actions import enumerate_actions, ActionType
from sim.rules import COMBAT_LOG
print("STEP 2: imports OK", flush=True)

map_file = os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json')
random.seed(49)

print("STEP 3: creating env...", flush=True)
env = WarPieceEnv(
    map_file=map_file,
    use_advanced_ai=True,
    deployment_mode=False,
    ai_players={1: 'greedy', 2: 'advanced'},
)
env.reset()
print(f"STEP 4: reset done. P1={len(env.state.players[1].alive_units)}, P2={len(env.state.players[2].alive_units)}", flush=True)

# 手动运行50步
from ai import GreedyAI, AICombatManager

for step in range(50):
    pid = env.state.current_player
    acts = enumerate_actions(env.state)
    if not acts:
        print(f"  step {step}: no actions, ending turn", flush=True)
        env.state.end_turn()
        continue

    winner = env.state.get_winner()
    if winner:
        print(f"  step {step}: winner={winner}", flush=True)
        break

    ai_name = 'greedy' if pid == 1 else 'advanced'
    print(f"  step {step}: pid={pid}({ai_name}) acts={len(acts)}...", flush=True, end='')

    import time
    t0 = time.time()

    if pid == 1:
        action = GreedyAI(env.state).pick_action(acts, pid)
    else:
        action = AICombatManager(env.state).pick_action(acts, pid)

    t1 = time.time()
    print(f" picked {action.type.name if action else 'None'} in {t1-t0:.2f}s", flush=True)

    if action:
        env._ai_apply(action)
    else:
        env.state.end_turn()

print("STEP 5: manual loop done", flush=True)
