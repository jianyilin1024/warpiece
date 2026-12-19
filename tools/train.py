"""
train.py — AI 自对弈批量模拟 + 录像保存

运行方式：
  python train.py                   # 快速测试
  python train.py --simulate 10000  # 跑一万局并保存最后一局录像
"""
import sys
import os
import time
import json

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from sim.simulator import WarPieceEnv
from sim.replay import ReplayRecorder


def test_env():
    """快速测试环境。"""
    env = WarPieceEnv()
    obs = env.reset()
    print(f"观察形状: {obs.shape}")
    print(f"初始动作数: {len(env._action_list)}")

    for step in range(10):
        if len(env._action_list) == 0:
            break
        idx = 0
        obs, reward, done, info = env.step(idx)
        print(f"  步 {step}: 动作={env._action_list[idx].type.name}, "
              f"奖励={reward:.1f}, 结束={done}")
        if done:
            print(f"  胜者: {info['winner']}")
            break

    env.close()
    print("✅ 环境测试通过!")


def batch_simulate(n: int, save_last: bool = True):
    """
    批量 AI 自对弈模拟。
    Args:
        n: 模拟局数
        save_last: 是否保存最后一局的录像
    """
    print(f"\n{'='*50}", flush=True)
    print(f"开始 {n} 局 AI 自对弈模拟...", flush=True)
    print(f"{'='*50}", flush=True)

    results = {'p1_win': 0, 'p2_win': 0, 'draw': 0, 'total_steps': 0}
    last_recorder = None

    t0 = time.time()

    for i in range(n):
        recorder = ReplayRecorder() if (save_last and i == n - 1) else None
        env = WarPieceEnv(recorder=recorder, deployment_mode=True, use_advanced_ai=True)
        obs = env.reset()

        steps, winner = env.auto_play_full()

        if winner == 1:
            results['p1_win'] += 1
        elif winner == 2:
            results['p2_win'] += 1
        elif winner == 0:
            results['draw'] += 1
        results['total_steps'] += steps

        env.close()

        if (i + 1) % 100 == 0:
            elapsed = time.time() - t0
            rate = (i + 1) / elapsed
            eta = (n - i - 1) / rate
            print(f"  进度: {i+1}/{n} ({100*(i+1)/n:.0f}%)  "
                  f"速度: {rate:.0f}局/秒  剩余: {eta:.0f}s", flush=True)

        if save_last and i == n - 1:
            last_recorder = recorder

    elapsed = time.time() - t0
    print(f"\n{'='*50}", flush=True)
    print(f"完成 {n} 局模拟", flush=True)
    print(f"耗时: {elapsed:.1f}s ({n/elapsed:.0f}局/秒)")
    print(f"  玩家1胜: {results['p1_win']}  ({100*results['p1_win']/n:.1f}%)")
    print(f"  玩家2胜: {results['p2_win']}  ({100*results['p2_win']/n:.1f}%)")
    print(f"  平局:    {results['draw']}  ({100*results['draw']/n:.1f}%)")
    print(f"  平均步数: {results['total_steps']/n:.1f}")
    print(f"{'='*50}")

    # 保存录像
    if save_last and last_recorder:
        replay_dir = 'replays'
        os.makedirs(replay_dir, exist_ok=True)
        timestamp = time.strftime('%Y%m%d_%H%M%S')
        filepath = os.path.join(replay_dir, f'replay_{timestamp}.json')
        last_recorder.save(filepath)

        # 也保存为固定的 latest.json（供游戏读取）
        latest_path = os.path.join(replay_dir, 'latest.json')
        import shutil
        shutil.copy(filepath, latest_path)

        print(f"\n[录像] 最后一局录像已保存:")
        print(f"   {filepath}")
        print(f"   {latest_path}  (latest)")
        print(f"   动作数: {last_recorder.data.total_steps}")
        print(f"   胜者: {last_recorder.data.result.get('winner')}")
        print(f"   轮数: {last_recorder.data.result.get('rounds')}")


if __name__ == '__main__':
    # 检查命令行参数
    if '--simulate' in sys.argv:
        idx = sys.argv.index('--simulate')
        n = int(sys.argv[idx + 1]) if idx + 1 < len(sys.argv) else 10000
        batch_simulate(n)
    else:
        test_env()
