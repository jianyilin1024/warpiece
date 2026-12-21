# -*- coding: utf-8 -*-
"""TacticalAI 权重搜索工具（2026-12-22 优化轮）

对修复版贪心（Deterministic，budget 2000 避免软时间截断）做随机/变异权重搜索：
- random：在合理区间内随机采样权重 + 默认档案；
- mutate：围绕给定 base JSON（[{name, weights}]）做高斯变异（可同时给多组 base）；
- hand：评估内置手工档案；
- 指定 --games-file（[[scenario, seed, swap], ...]）选择训练/验证局面；
- 输出 JSON 含每组权重按场景/先后手胜率、平均价值差、完整逐局结果。

示例：
  python tests/ai_weight_search.py --mode mutate --n 4 --base-json bases.json \
    --games-file games.json --workers 10 --out .out/qa/ai_weight_search.json
"""
import sys, os, json, time, argparse, random, math, copy
from concurrent.futures import ProcessPoolExecutor, as_completed
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, ROOT)
from tests.ai_selfplay_bench import play_one

BASE = {'material': 1.0, 'formation': 0.25, 'threat': 0.30, 'position': 0.35,
        'initiative': 0.30, 'unit_count': 0.60, 'action_points': 0.04, 'objective': 0.50}
HAND = {
    'default': dict(BASE),
    'threat060': {**BASE, 'threat': 0.60},
    't060_i10': {**BASE, 'threat': 0.60, 'initiative': 0.10},
    't060_i00': {**BASE, 'threat': 0.60, 'initiative': 0.0},
    't060_i15': {**BASE, 'threat': 0.60, 'initiative': 0.15},
    't060_f15': {**BASE, 'threat': 0.60, 'formation': 0.15},
    't060_f40': {**BASE, 'threat': 0.60, 'formation': 0.40},
    't060_p25': {**BASE, 'threat': 0.60, 'position': 0.25},
}


def run_task(args):
    name, weights, scenario, seed, swap, budget, nodes = args
    t0 = time.time()
    r = play_one((scenario, seed, swap, 'tactical', 'greedy_fixed', budget, 36, 900, 9, weights, nodes))
    r['cfg'] = name; r['weights'] = weights; r['elapsed'] = round(time.time() - t0, 1)
    return r


def random_weights(rng):
    def logu(lo, hi):
        return round(math.exp(rng.uniform(math.log(lo), math.log(hi))), 4)
    return {
        'material': 1.0,
        'formation': logu(0.03, 0.65),
        'threat': round(rng.uniform(0.25, 1.0), 4),
        'position': round(rng.uniform(0.03, 0.8), 4),
        'initiative': round(rng.uniform(0.0, 0.4), 4),
        'unit_count': round(rng.uniform(0.2, 1.2), 4),
        'action_points': round(rng.uniform(0.0, 0.25), 4),
        'objective': 0.5,
    }


def mutate_weights(base, rng, scale=0.3):
    w = dict(base)
    for k, lo, hi, logmode in [('formation', 0.02, 0.8, True), ('threat', 0.1, 1.3, False), ('position', 0.0, 1.0, False),
                               ('initiative', 0.0, 0.6, False), ('unit_count', 0.1, 1.6, False), ('action_points', 0.0, 0.4, False)]:
        v = float(w.get(k, 0.0))
        if logmode:
            v *= math.exp(rng.gauss(0, scale))
        else:
            span = (hi - lo) * 0.35 * scale
            v += rng.gauss(0, span)
        w[k] = round(min(hi, max(lo, v)), 4)
    w['material'] = 1.0
    return w


def summarize(rs, cfg_name):
    rows = [r for r in rs if r.get('cfg') == cfg_name and 'error' not in r]
    errs = [r for r in rs if r.get('cfg') == cfg_name and 'error' in r]
    if not rows:
        return {'name': cfg_name, 'errors': len(errs), 'error_sample': errs[:1]}
    w = sum(1 for r in rows if r['result'] == 'win'); l = sum(1 for r in rows if r['result'] == 'loss'); d = len(rows) - w - l
    by_sc = {}; by_sw = {}
    for sc in sorted(set(r['scenario'] for r in rows)):
        rr = [r for r in rows if r['scenario'] == sc]; c = sum(1 for r in rr if r['result'] == 'win'); ll = sum(1 for r in rr if r['result'] == 'loss')
        by_sc[sc] = {'n': len(rr), 'w': c, 'l': ll, 'd': len(rr) - c - ll, 'wr': round(c / len(rr), 3)}
    for sw in (False, True):
        rr = [r for r in rows if r['swap'] == sw]; c = sum(1 for r in rr if r['result'] == 'win'); ll = sum(1 for r in rr if r['result'] == 'loss')
        by_sw['P2' if sw else 'P1'] = {'n': len(rr), 'w': c, 'l': ll, 'd': len(rr) - c - ll, 'wr': round(c / len(rr), 3) if rr else 0}
    return {'name': cfg_name, 'weights': rows[0]['weights'], 'n': len(rows), 'wins': w, 'losses': l, 'draws': d,
            'win_rate': round(w / len(rows), 4), 'nonloss_rate': round((w + d) / len(rows), 4),
            'avg_margin': round(sum(r['cand_material'] - r['base_material'] for r in rows) / len(rows), 1),
            'avg_cand_alive': round(sum(r['cand_alive'] for r in rows) / len(rows), 2),
            'by_scenario': by_sc, 'by_swap': by_sw, 'errors': len(errs), 'games': rs}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--games-file', required=True)
    ap.add_argument('--mode', choices=['random', 'mutate', 'hand'], default='random')
    ap.add_argument('--n', type=int, default=12)
    ap.add_argument('--seed', type=int, default=12345)
    ap.add_argument('--base-json', default='', help='JSON list of {name, weights} or one weights dict for mutation')
    ap.add_argument('--scale', type=float, default=0.35)
    ap.add_argument('--workers', type=int, default=14)
    ap.add_argument('--budget', type=float, default=2000.0)
    ap.add_argument('--nodes', type=int, default=30)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    rng = random.Random(a.seed)
    games = json.load(open(a.games_file, encoding='utf-8-sig'))
    cands = {}
    if a.mode == 'hand':
        cands.update(HAND)
    elif a.mode == 'mutate':
        base = json.load(open(a.base_json, encoding='utf-8-sig'))
        bases = base if isinstance(base, list) else [{'name': 'base', 'weights': base}]
        for b in bases:
            cands[b['name']] = b['weights']
            for j in range(a.n):
                cands[f"{b['name']}_m{j}"] = mutate_weights(b['weights'], rng, a.scale)
    else:
        cands['default'] = dict(BASE)
        for i in range(a.n):
            cands[f'r{i:02d}'] = random_weights(rng)
    tasks = [(name, w, g[0], g[1], bool(g[2]), a.budget, a.nodes) for name, w in cands.items() for g in games]
    print(f'[search] mode={a.mode} configs={len(cands)} games={len(games)} tasks={len(tasks)} workers={a.workers}', flush=True)
    results = []
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=a.workers) as ex:
        futs = [ex.submit(run_task, t) for t in tasks]
        done = 0
        for fu in as_completed(futs):
            results.append(fu.result()); done += 1
            if done % max(1, len(games)) == 0:
                print(f'[search] {done}/{len(tasks)} in {time.time()-t0:.0f}s', flush=True)
    print(f'[search] eval done in {time.time()-t0:.0f}s', flush=True)
    # keep only summaries + raw games in separate file to limit size
    order = list(cands.keys())
    summaries = [summarize(results, n) for n in order]
    summaries.sort(key=lambda s: (-s.get('win_rate', 0), -s.get('nonloss_rate', 0), -s.get('avg_margin', -1e9)))
    for s in summaries:
        print(f"{s['name']:18s} W/L/D {s.get('wins')}/{s.get('losses')}/{s.get('draws')} wr={s.get('win_rate')} P1={s.get('by_swap',{}).get('P1',{}).get('w')}/{s.get('by_swap',{}).get('P1',{}).get('n')} P2={s.get('by_swap',{}).get('P2',{}).get('w')}/{s.get('by_swap',{}).get('P2',{}).get('n')} margin={s.get('avg_margin')} sc={ {k:v['w'] for k,v in s.get('by_scenario',{}).items()} }", flush=True)
    out = {'settings': {'games_file': a.games_file, 'mode': a.mode, 'n': a.n, 'seed': a.seed, 'nodes': a.nodes, 'budget': a.budget,
                        'elapsed': round(time.time()-t0, 1)}, 'summaries': summaries}
    json.dump(out, open(a.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    json.dump(results, open(a.out + '.raw.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
