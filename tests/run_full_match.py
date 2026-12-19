#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""完整对局模拟：贪心AI vs 现有AI，100回合上限，支持断点续跑。"""
import sys, os, time, random, json, pickle

# 添加项目根目录到 sys.path
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
os.makedirs(RESULTS_DIR, exist_ok=True)
LOG_FILE = os.path.join(RESULTS_DIR, 'full_match.log')
RESULT_FILE = os.path.join(RESULTS_DIR, 'full_match_result.json')
CHECKPOINT_FILE = os.path.join(RESULTS_DIR, 'full_match_checkpoint.pkl')

MAX_ROUNDS = 100
SEED = 42  # 固定种子，保证可复现

def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except Exception:
        pass

def save_checkpoint(env, steps, round_num):
    """保存检查点，以便断点续跑。"""
    try:
        with open(CHECKPOINT_FILE, 'wb') as f:
            pickle.dump({
                'env': env,
                'steps': steps,
                'round': round_num,
            }, f)
    except Exception as e:
        log(f"  [检查点保存失败: {e}]")

def load_checkpoint():
    """加载检查点。"""
    if not os.path.exists(CHECKPOINT_FILE):
        return None
    try:
        with open(CHECKPOINT_FILE, 'rb') as f:
            data = pickle.load(f)
        log(f"  [从检查点恢复: 步={data['steps']} 回合={data['round']}]")
        return data
    except Exception as e:
        log(f"  [检查点加载失败: {e}, 从头开始]")
        return None

def run():
    from sim.simulator import WarPieceEnv
    from sim.rules import COMBAT_LOG
    from sim.actions import enumerate_actions

    map_file = os.path.join(PROJECT_ROOT, '简单预设地图.warpiecemap.json')

    # 尝试从检查点恢复
    checkpoint = load_checkpoint()
    if checkpoint:
        env = checkpoint['env']
        steps = checkpoint['steps']
        start_round = checkpoint['round']
        log(f"  [恢复成功，从回合 {start_round} 继续]")
    else:
        random.seed(SEED)
        env = WarPieceEnv(
            map_file=map_file,
            use_advanced_ai=True,
            deployment_mode=False,
            ai_players={1: 'greedy', 2: 'advanced'},
        )
        env.reset()
        steps = 0
        start_round = 1
        log(f"地图: {map_file}")
        log(f"AI 配置: P1=贪心AI (GreedyAI)  vs  P2=现有AI (AICombatManager)")
        log(f"回合上限: {MAX_ROUNDS}  种子: {SEED}")
        log(f"初始单位: P1={len(env.state.players[1].alive_units)} P2={len(env.state.players[2].alive_units)}")
        log('')

    t0 = time.time()
    last_log_round = start_round - 1
    last_checkpoint_round = start_round - 1
    winner = None

    while True:
        # 检查胜负
        winner = env.state.get_winner()
        if winner is not None:
            break
        # 检查回合上限
        if env.state.round > MAX_ROUNDS:
            break
        # 获取可用动作
        acts = enumerate_actions(env.state)
        if not acts:
            break
        # 执行 AI 动作
        pid = (env.state.preparation_player if env.state.phase == 'preparation'
               else env.state.current_player)
        if env.state.phase == 'preparation':
            env._ai_preparation(acts, pid)
        else:
            env._ai_battle(acts, pid)
        steps += 1

        # 每回合记录一次进度
        current_round = env.state.round
        if current_round > last_log_round:
            elapsed = time.time() - t0
            alive1 = len(env.state.players[1].alive_units)
            alive2 = len(env.state.players[2].alive_units)

            # 统计当前伤害
            dmg = {1: 0, 2: 0}
            atk = {1: 0, 2: 0}
            kill = {1: 0, 2: 0}
            for e in COMBAT_LOG:
                dmg[e['pid']] += e['damage']
                atk[e['pid']] += 1
                if e['kill']:
                    kill[e['pid']] += 1

            log(f"  回合{current_round:3d} | 步{steps:5d} {elapsed:6.0f}s | "
                f"P1: {atk[1]}攻 {dmg[1]}伤 {kill[1]}杀 剩{alive1} | "
                f"P2: {atk[2]}攻 {dmg[2]}伤 {kill[2]}杀 剩{alive2}")
            last_log_round = current_round

            # 每5回合保存一次检查点
            if current_round - last_checkpoint_round >= 5:
                save_checkpoint(env, steps, current_round)
                last_checkpoint_round = current_round

    winner = env.state.get_winner() or 0
    elapsed = time.time() - t0
    final_round = env.state.round

    # 最终统计
    dmg = {1: 0, 2: 0}
    atk = {1: 0, 2: 0}
    kill = {1: 0, 2: 0}
    for e in COMBAT_LOG:
        dmg[e['pid']] += e['damage']
        atk[e['pid']] += 1
        if e['kill']:
            kill[e['pid']] += 1

    alive1 = len(env.state.players[1].alive_units)
    alive2 = len(env.state.players[2].alive_units)

    wname = '贪心AI胜' if winner == 1 else ('现有AI胜' if winner == 2 else '平局/超时')
    log('')
    log('=' * 70)
    log(f'  最终结果: {wname}')
    log('=' * 70)
    log(f'  总回合: {final_round}  总步数: {steps}  耗时: {elapsed:.0f}s')
    log(f'  P1贪心AI: {atk[1]}次攻击 {dmg[1]}总伤害 {kill[1]}击杀 剩余{alive1}')
    log(f'  P2现有AI: {atk[2]}次攻击 {dmg[2]}总伤害 {kill[2]}击杀 剩余{alive2}')

    result = {
        'winner': winner,
        'winner_name': wname,
        'rounds': final_round,
        'steps': steps,
        'elapsed': round(elapsed, 1),
        'p1_attacks': atk[1], 'p1_damage': dmg[1], 'p1_kills': kill[1], 'p1_alive': alive1,
        'p2_attacks': atk[2], 'p2_damage': dmg[2], 'p2_kills': kill[2], 'p2_alive': alive2,
    }
    with open(RESULT_FILE, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    # 清理检查点
    try:
        os.remove(CHECKPOINT_FILE)
    except Exception:
        pass

    env.close()
    return result

if __name__ == '__main__':
    # 清空日志（新运行）
    try:
        open(LOG_FILE, 'w', encoding='utf-8').close()
    except Exception:
        pass
    log("START 完整对局模拟")
    try:
        result = run()
        log(f"END 完成")
    except Exception as e:
        import traceback
        log(f"ERROR: {e}")
        log(traceback.format_exc())
