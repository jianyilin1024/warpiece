#!/usr/bin/env python3
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sim.simulator import WarPieceEnv

env = WarPieceEnv(map_file=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                                         '简单预设地图.warpiecemap.json'))
env.reset()
steps, winner = env.auto_play_full(fast_mode=True)
a1 = len(env.state.players[1].alive_units)
a2 = len(env.state.players[2].alive_units)
rnd = env.state.round
sys.stdout.write(f'GreedyAI vs GreedyAI: {steps}步, 胜者=P{winner}, 回合{rnd}, 存活P1={a1} P2={a2}\n')
sys.stdout.flush()
env.close()
