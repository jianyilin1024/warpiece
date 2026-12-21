#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 自对弈基准（2026-12-21，TacticalAI 验收）

- 对每个 seed 生成一局，并**交换阵营各打一局**（同一地图/阵容/初始位置镜像），消除先后手/地图侧优势；
- 覆盖多张真实地图（完全平原/经典山地1/经典迷宫1）、多种阵容（步战/机动/混合）与不同初始行位/偏移；
- 对照组：原始 GreedyAI（fast 路径）、修复版 ImprovedGreedyAI（默认 baseline）；
- 统计：胜率/平局率/负率、非法动作率、决策耗时（均值/p95/最大）、平均剩余兵力价值、存活单位、回合数、动作数。

用法：
  python tests/ai_selfplay_bench.py --games 120 --workers 4 --budget 100 --output .out/qa/ai_benchmark.json
  python tests/ai_selfplay_bench.py --games 20 --baseline greedy --output .out/qa/ai_benchmark_greedy.json

说明：
- 模拟器使用标准淘汰胜负（先消灭全部单位者胜；`GameState.check_winner`），不修改游戏规则；
- 为避免必败/不可杀组合拖到 100 回合，基准单独设 round_limit（默认 36 回合；到限未分胜负计平局）与 max_actions；
- 基准直接调用 Python `sim` 模拟器的真实 apply_action（同一套合法动作枚举/状态隔离），不经过 JS 桥接；
  端到端桥接由 tests/ai_bridge_test.js + tests/ai_upgrade_test.py 覆盖。
"""
import argparse
import json
import os
import random
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)


# ── 场景定义：army_a 站左侧(P1 阵营)，army_b 站右侧(P2 阵营) ──
SCENARIOS = {
    # 步战为主：斧兵破甲 + 骑士重击 + 长矛楔形/阵型 + 弓手消耗 + 治疗
    'plains_vanguard': {
        'map': '完全平原.json',
        'army_a': ['axe_warrior'] * 3 + ['knight'] * 1 + ['spearman'] * 3 + ['archer'] * 2 + ['healer'] * 1,
        'army_b': ['axe_warrior'] * 3 + ['knight'] * 1 + ['spearman'] * 3 + ['archer'] * 2 + ['healer'] * 1,
    },
    # 山地混合：骑兵/骑士/斧兵/远程+法师，山地高度差下检验走位、威胁与集火
    'mountain_mixed': {
        'map': '经典山地1.json',
        'army_a': ['cavalry'] * 2 + ['knight'] * 2 + ['axe_warrior'] * 2 + ['archer'] * 2 + ['mage'] * 1 + ['healer'] * 1,
        'army_b': ['cavalry'] * 2 + ['knight'] * 2 + ['axe_warrior'] * 2 + ['archer'] * 2 + ['mage'] * 1 + ['healer'] * 1,
    },
    # 机动/骑兵游击：高移速/穿透，考验威胁地图、集火、反击预测
    'plains_mobile': {
        'map': '完全平原.json',
        'army_a': ['cavalry'] * 3 + ['knight'] * 2 + ['axe_warrior'] * 2 + ['archer'] * 2 + ['healer'] * 1,
        'army_b': ['cavalry'] * 3 + ['knight'] * 2 + ['axe_warrior'] * 2 + ['archer'] * 2 + ['healer'] * 1,
    },
    # 迷宫地形：绕障、高度差与不同初始行位
    'maze_strike': {
        'map': '经典迷宫1.json',
        'army_a': ['cavalry'] * 2 + ['knight'] * 1 + ['axe_warrior'] * 2 + ['spearman'] * 3 + ['archer'] * 1 + ['healer'] * 1,
        'army_b': ['cavalry'] * 2 + ['knight'] * 1 + ['axe_warrior'] * 2 + ['spearman'] * 3 + ['archer'] * 1 + ['healer'] * 1,
    },
}


def _load_defs():
    from sim.config import GameConfig, UnitDef, FormationDef
    return GameConfig.load(), UnitDef.load_all(), FormationDef.load_all()


def _place_army(state, army, pid, side_center_col, base_row, udefs, rng, seed):
    """把 army 放在 side_center_col 附近两列 × 多行；优先非水可站立格，找不到就近 BFS。"""
    h, w = state.config.grid_height, state.config.grid_width
    mid = (w - 1) // 2
    col_base = side_center_col
    placed = 0
    for i, t in enumerate(army):
        row_pref = base_row + (i % 7) + (i // 7) * 2
        # 严格镜像模板（不做随机列偏移/朝向偏移），保证交换阵营时双方初始阵型/AP 折扣机会一致，
        # 只由地图、阵容、seed 决定的镜像位置/行偏移产生差异。
        col_pref = col_base + ((i // 7) if pid == 1 else -(i // 7))
        row_pref = max(1, min(h - 2, row_pref))
        col_pref = max(1, min(w - 2, col_pref))
        chosen = None
        for rad in range(0, 14):
            cands = []
            for dr in range(-rad, rad + 1):
                for dc in range(-rad, rad + 1):
                    if max(abs(dr), abs(dc)) != rad:
                        continue
                    r, c = row_pref + dr, col_pref + dc
                    if not (0 <= r < h and 0 <= c < w):
                        continue
                    cell = state.grid.get(r, c)
                    if cell is None or cell.terrain == 'water':
                        continue
                    if state.get_unit_at(r, c) is not None:
                        continue
                    # 不要贴着对方半场太近（仍保留接敌距离，约 12-18 格）
                    if pid == 1 and c > mid - 2:
                        continue
                    if pid == 2 and c < mid + 2:
                        continue
                    cands.append((abs(dr) + abs(dc), r, c))
            if cands:
                cands.sort()
                _, r, c = cands[0]
                chosen = (r, c)
                break
        if chosen is None:
            # 兜底：任意空位
            for r in range(h):
                for c in range(w):
                    if state.grid.get(r, c) is not None and state.grid.get(r, c).terrain != 'water' and state.get_unit_at(r, c) is None:
                        chosen = (r, c)
                        break
                if chosen:
                    break
        if chosen is None:
            raise RuntimeError('no free cell to place army')
        from sim.unit import Unit
        u = Unit.create(f'u{pid}_{i}', t, pid, chosen[0], chosen[1], udefs[t])
        state.players[pid].add_unit(u)
        placed += 1
    return placed


def create_state(scenario_id, seed, swap=True, round_limit=36, gap=9):
    """创建一局模拟器初始状态。swap=True 时候选方坐 P2（右），对手坐 P1（左）。"""
    cfg, udefs, fdefs = _load_defs()
    from sim.game_state import GameState
    from sim.map_loader import decode_grid
    sc = SCENARIOS[scenario_id]
    raw = json.load(open(os.path.join(ROOT, 'data', 'maps', sc['map']), encoding='utf8'))
    w, h = raw['w'], raw['h']
    state = GameState(cfg, udefs, fdefs, deployment_mode=False)
    state.players[1].units = []
    state.players[2].units = []
    state.grid = decode_grid(raw['g'], w, h)
    state.config.grid_width = w
    state.config.grid_height = h
    state.phase = 'battle'
    state.current_player = 1
    state.round = 1
    state.players[1].action_points = 8
    state.players[2].action_points = 0
    rng = random.Random(100000 + seed * 7919)
    mid = (w - 1) // 2
    # 不同初始位置：中心列/行随 seed 偏移（±1~2 列、±2 行），保证 100+ 局不是完全重复开局
    gap = max(6, min(15, int(gap)))
    left_center = mid - gap - (seed % 3)
    right_center = mid + gap + ((seed // 2) % 3)
    base_row = (h // 2) - 4 + ((seed * 3) % 5) - 2
    # 阵营 A 站左，B 站右
    _place_army(state, sc['army_a'], 1, left_center, base_row, udefs, rng, seed)
    _place_army(state, sc['army_b'], 2, right_center, base_row, udefs, rng, seed)
    return state


def _make_policy(name, state, budget, weights=None, nodes=None):
    from ai import create_ai
    kw = {'time_budget_ms': budget}
    if weights:
        kw['weights'] = weights
    if nodes and name == 'tactical':
        kw['node_budget'] = int(nodes)
    return create_ai(name, state, **kw)


def _final_material(state, pid):
    from ai.evaluation import unit_value
    return round(sum(unit_value(u, state) for u in state.players[pid].alive_units), 2)


def play_one(task):
    scenario_id, seed, swap, candidate, baseline, budget, round_limit, max_actions, gap, weights, nodes = task
    from sim.actions import enumerate_actions, apply_action
    try:
        state = create_state(scenario_id, seed, swap, round_limit, gap=gap)
        cand_pid = 2 if swap else 1
        base_pid = 1 if swap else 2
        cand_policy = _make_policy(candidate, state, budget, weights=weights, nodes=nodes)
        base_policy = _make_policy(baseline, state, budget, nodes=nodes)

        decision_times = []
        illegal_cand = 0
        illegal_base = 0
        actions = 0
        baseline_decision_time = 0.0
        end_reason = 'unknown'
        while True:
            winner = state.get_winner()
            if winner is not None:
                end_reason = 'elimination' if winner != 0 else 'draw_rule'
                break
            if state.round > round_limit:
                end_reason = 'round_limit'
                break
            if actions >= max_actions:
                end_reason = 'action_limit'
                break
            pid = state.current_player
            acts = enumerate_actions(state)
            if not acts:
                end_reason = 'no_actions'
                break
            is_cand = (pid == cand_pid)
            policy = cand_policy if is_cand else base_policy
            t0 = time.perf_counter()
            try:
                action = policy.pick_action(acts, pid)
            except Exception as exc:
                return {'scenario': scenario_id, 'seed': seed, 'swap': swap, 'error': f'{type(exc).__name__}: {exc}'}
            dt = (time.perf_counter() - t0) * 1000.0
            if is_cand:
                decision_times.append(dt)
            else:
                baseline_decision_time += dt
            if action is None:
                end_reason = 'null_action'
                break
            ok = apply_action(state, action)
            actions += 1
            if not ok:
                if is_cand:
                    illegal_cand += 1
                else:
                    illegal_base += 1
                if illegal_cand + illegal_base >= 3:
                    end_reason = 'illegal_action'
                    break
            # 真实状态已原地更新：两个策略都指向同一状态对象
            try:
                cand_policy.state = state
                base_policy.state = state
            except Exception:
                pass

        winner = state.get_winner()
        result = 'draw'
        if winner == cand_pid:
            result = 'win'
        elif winner == base_pid:
            result = 'loss'
        elif end_reason == 'round_limit' and state.round <= round_limit:
            result = 'draw'
        if winner is None and end_reason in ('no_actions', 'null_action', 'illegal_action', 'action_limit'):
            result = 'draw'

        dt_sorted = sorted(decision_times)
        p95 = dt_sorted[min(len(dt_sorted) - 1, int(0.95 * (len(dt_sorted) - 1)))] if dt_sorted else 0.0
        return {
            'scenario': scenario_id, 'seed': seed, 'swap': bool(swap), 'candidate': candidate, 'baseline': baseline,
            'result': result, 'winner': winner, 'candidate_pid': cand_pid, 'end_reason': end_reason,
            'rounds': state.round, 'actions': actions,
            'candidate_decisions': len(decision_times),
            'decision_ms_mean': round(sum(decision_times) / len(decision_times), 3) if decision_times else 0.0,
            'decision_ms_p95': round(p95, 3),
            'decision_ms_max': round(max(decision_times), 3) if decision_times else 0.0,
            'baseline_decision_ms_total': round(baseline_decision_time, 2),
            'illegal_candidate': illegal_cand, 'illegal_baseline': illegal_base,
            'cand_alive': len(state.players[cand_pid].alive_units),
            'base_alive': len(state.players[base_pid].alive_units),
            'cand_material': _final_material(state, cand_pid),
            'base_material': _final_material(state, base_pid),
            'cand_actions_vs_base_pid': cand_pid,
            'end_round': state.round,
        }
    except Exception as exc:
        return {'scenario': scenario_id, 'seed': seed, 'swap': swap, 'candidate': candidate,
                'baseline': baseline, 'error': f'{type(exc).__name__}: {exc}'}


def summarize(games, candidate='tactical', baseline='greedy_fixed'):
    ok_games = [g for g in games if 'error' not in g]
    errors = [g for g in games if 'error' in g]
    n = len(ok_games)
    wins = sum(1 for g in ok_games if g['result'] == 'win')
    losses = sum(1 for g in ok_games if g['result'] == 'loss')
    draws = n - wins - losses
    total_actions = sum(g['actions'] for g in ok_games)
    illegal_c = sum(g['illegal_candidate'] for g in ok_games)
    # 候选方每次决策耗时加权（各局等比；用决策次数加权均值）
    dec_count = sum(g['candidate_decisions'] for g in ok_games)
    dec_mean = (sum(g['decision_ms_mean'] * g['candidate_decisions'] for g in ok_games) / dec_count) if dec_count else 0.0
    dec_p95_avg = (sum(g['decision_ms_p95'] for g in ok_games) / n) if n else 0.0
    dec_max = max((g['decision_ms_max'] for g in ok_games), default=0.0)
    by_scenario = {}
    for sc in sorted(set(g['scenario'] for g in ok_games)):
        rows = [g for g in ok_games if g['scenario'] == sc]
        by_scenario[sc] = {
            'games': len(rows),
            'wins': sum(1 for g in rows if g['result'] == 'win'),
            'losses': sum(1 for g in rows if g['result'] == 'loss'),
            'draws': sum(1 for g in rows if g['result'] == 'draw'),
            'win_rate': round(sum(1 for g in rows if g['result'] == 'win') / max(1, len(rows)), 4),
            'avg_rounds': round(sum(g['rounds'] for g in rows) / max(1, len(rows)), 2),
            'end_reasons': dict(Counter(g['end_reason'] for g in rows)),
        }
    return {
        'candidate': candidate, 'baseline': baseline, 'games_total': len(games), 'games_valid': n, 'errors': len(errors),
        'wins': wins, 'losses': losses, 'draws': draws,
        'win_rate': round(wins / max(1, n), 4),
        'non_loss_rate': round((wins + draws) / max(1, n), 4),
        'draw_rate': round(draws / max(1, n), 4),
        'loss_rate': round(losses / max(1, n), 4),
        'illegal_actions_candidate': illegal_c,
        'illegal_rate_candidate': round(illegal_c / max(1, total_actions), 6),
        'candidate_decisions': dec_count,
        'decision_ms_mean': round(dec_mean, 3),
        'decision_ms_p95_avg_of_games': round(dec_p95_avg, 3),
        'decision_ms_max': round(dec_max, 3),
        'avg_cand_alive': round(sum(g['cand_alive'] for g in ok_games) / max(1, n), 2),
        'avg_base_alive': round(sum(g['base_alive'] for g in ok_games) / max(1, n), 2),
        'avg_cand_material': round(sum(g['cand_material'] for g in ok_games) / max(1, n), 2),
        'avg_base_material': round(sum(g['base_material'] for g in ok_games) / max(1, n), 2),
        'avg_rounds': round(sum(g['rounds'] for g in ok_games) / max(1, n), 2),
        'avg_actions': round(sum(g['actions'] for g in ok_games) / max(1, n), 2),
        'end_reasons': dict(Counter(g['end_reason'] for g in ok_games)),
        'by_scenario': by_scenario,
        'errors_sample': errors[:3],
    }


def main():
    ap = argparse.ArgumentParser(description='TacticalAI 自对弈基准（交换阵营）')
    ap.add_argument('--games', type=int, default=120, help='总局数（偶数，成对交换阵营）')
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--budget', type=float, default=100.0, help='TacticalAI 每步时间预算 ms（默认 100）')
    ap.add_argument('--candidate', default='tactical')
    ap.add_argument('--baseline', default='greedy_fixed', choices=['greedy_fixed', 'greedy', 'improved_greedy'])
    ap.add_argument('--scenarios', default='all', help='all 或逗号分隔场景 id')
    ap.add_argument('--seed', type=int, default=20261221)
    ap.add_argument('--round-limit', type=int, default=36)
    ap.add_argument('--max-actions', type=int, default=900)
    ap.add_argument('--gap', type=int, default=9, help='双方初始中心列到中线的距离（越大开局越远，6~15）')
    ap.add_argument('--weights-json', default='', help='覆盖评估权重 JSON，如 {"threat":0.3,"formation":0.2}')
    ap.add_argument('--weights-file', default='', help='从 JSON 文件读取评估权重覆盖')
    ap.add_argument('--nodes', type=int, default=30, help='TacticalAI 固定搜索节点配额（默认 30；权重搜索可用 12~16 加速筛选）')
    ap.add_argument('--output', default=os.path.join(ROOT, '.out', 'qa', 'ai_benchmark.json'))
    args = ap.parse_args()

    sc_ids = list(SCENARIOS.keys()) if args.scenarios == 'all' else [s.strip() for s in args.scenarios.split(',') if s.strip() in SCENARIOS]
    if not sc_ids:
        raise SystemExit('no scenarios selected')
    games = args.games if args.games % 2 == 0 else args.games + 1
    weights = None
    if args.weights_json:
        weights = json.loads(args.weights_json)
    elif args.weights_file:
        with open(args.weights_file, 'r', encoding='utf-8-sig') as wf:
            weights = json.load(wf)
    tasks = []
    # 成对：同一 seed 交换阵营；按场景轮转，保证各场景及各阵营均衡
    for k in range(games // 2):
        sc = sc_ids[k % len(sc_ids)]
        seed = args.seed + k
        tasks.append((sc, seed, False, args.candidate, args.baseline, args.budget, args.round_limit, args.max_actions, args.gap, weights, args.nodes))
        tasks.append((sc, seed, True, args.candidate, args.baseline, args.budget, args.round_limit, args.max_actions, args.gap, weights, args.nodes))
    # 固定任务顺序（不依赖进程完成顺序），便于复现
    started = time.time()
    results = []
    if args.workers and args.workers > 1:
        with ProcessPoolExecutor(max_workers=args.workers) as ex:
            futs = [ex.submit(play_one, t) for t in tasks]
            for fu in as_completed(futs):
                results.append(fu.result())
                done = len(results)
                if done % max(1, min(10, len(tasks))) == 0:
                    sys.stderr.write(f'[benchmark] {done}/{len(tasks)} games done ({time.time()-started:.1f}s)\n')
                    sys.stderr.flush()
    else:
        for i, t in enumerate(tasks):
            results.append(play_one(t))
            if (i + 1) % max(1, min(10, len(tasks))) == 0:
                sys.stderr.write(f'[benchmark] {i+1}/{len(tasks)} games done ({time.time()-started:.1f}s)\n')
                sys.stderr.flush()
    # 按任务顺序重排后汇总（可复现）
    order = {(t[0], t[1], t[2]): i for i, t in enumerate(tasks)}
    results.sort(key=lambda g: order.get((g.get('scenario'), g.get('seed'), g.get('swap')), 10**9))
    summary = summarize(results, args.candidate, args.baseline)
    summary['elapsed_sec'] = round(time.time() - started, 1)
    summary['settings'] = {
        'games': games, 'budget_ms': args.budget, 'seed': args.seed, 'round_limit': args.round_limit,
        'max_actions': args.max_actions, 'scenarios': sc_ids, 'workers': args.workers,
        'baseline': args.baseline, 'candidate': args.candidate, 'gap': args.gap, 'weights_override': weights, 'nodes': args.nodes,
    }
    out = {'summary': summary, 'games': results}
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    with open(args.output, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    sys.stderr.write(f'[benchmark] saved {args.output}\n')


if __name__ == '__main__':
    main()
