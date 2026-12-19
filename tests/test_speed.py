#!/usr/bin/env python3
import sys, time
sys.path.insert(0, '.')
from sim.simulator import WarPieceEnv
from sim.actions import enumerate_actions

env = WarPieceEnv(map_file='简单预设地图.warpiecemap.json',
                  ai_players={1:'comprehensive', 2:'greedy'})
env.reset()
t0 = time.time()
steps = 0
try:
    while True:
        if env.state.get_winner() is not None:
            break
        if steps >= 50:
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
    elapsed = time.time() - t0
    print(f'steps={steps} time={elapsed:.1f}s avg={elapsed/steps*1000:.0f}ms/step winner={env.state.get_winner()}')
except Exception as e:
    print(f'ERROR: {e}')
    import traceback
    traceback.print_exc()
env.close()
