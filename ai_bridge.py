"""AI Bridge — called by server.js to get AI action（2026-12-21 升级版）.

两种模式：
  1) 一次性（兼容旧调用）:
       echo '<state_json>' | python ai_bridge.py [player_id]
  2) 常驻服务（推荐，server/ai_worker.js 使用）:
       python -u ai_bridge.py --serve
       启动完成后输出 {"ready":true}；之后每行一个请求：
         {"_id":1,"state":{...}}
       每行一个响应：
         {"_id":1,"action_type":"MOVE",...}

输入 state 字段见 game.js `_collectAIBridgeState`：
  player_id / round / grid_width / grid_height / grid_data[row][col]{terrainType,height}
  action_points_p1 / action_points_p2 / can_upgrade_base / units[{uid,type,player,row,col,...}]
选择策略：请求里 ai_strategy → 环境变量 AI_STRATEGY → 默认 'tactical'
  'tactical'（默认，TacticalAI：效用+束搜索+敌方反击预测，失败回退修复版贪心）；
  'greedy' / 'original'（原始 GreedyAI 对照）；'greedy_fixed' / 'improved'（修复版贪心）。
时间预算：请求 ai_time_budget_ms 或环境变量 AI_TIME_BUDGET_MS（默认 800ms，仅极端慢机护栏；搜索按固定 30 节点配额确定性推进，典型决策 100~350ms）。基准/对照用 2000ms 彻底关闭软截断。
输出: {"action_type":"MOVE","unit_id":"u1","target_row":5,"target_col":4,...}
"""
import sys
import json
import os
import time
import contextlib

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

_cache = {}
DEFAULT_STRATEGY = 'tactical'
DEFAULT_TIME_BUDGET_MS = 800.0


def _load():
    """加载一次 sim/ai 模块和单位定义（常驻模式复用）。"""
    if _cache.get('loaded'):
        return _cache
    with contextlib.redirect_stdout(sys.stderr):
        from sim.config import GameConfig, UnitDef
        from sim.unit import Unit
        from sim.actions import ActionType, enumerate_actions, apply_action, Action
        from ai import GreedyAI, create_ai
        from sim.bridge_adapter import build_state_from_bridge
    _cache.update({
        'loaded': True,
        'GameConfig': GameConfig,
        'UnitDef': UnitDef,
        'Unit': Unit,
        'ActionType': ActionType,
        'enumerate_actions': enumerate_actions,
        'apply_action': apply_action,
        'Action': Action,
        'GreedyAI': GreedyAI,
        'create_ai': create_ai,
        'build_state_from_bridge': build_state_from_bridge,
        'unit_defs': UnitDef.load_all(),
    })
    return _cache


def action_to_wire(action, ActionType):
    """Action → JSON 可序列化 dict（兼容旧字段）。"""
    if action is None:
        action_type = 'END_TURN'
        unit_id = ''
        tr = tc = -1
        deploy_type = ''
        target_unit_id = ''
    else:
        try:
            action_type = ActionType(action.type).name
        except Exception:
            action_type = getattr(action.type, 'name', str(action.type))
        unit_id = action.unit_id or ''
        tr = int(action.target_row if action.target_row is not None else -1)
        tc = int(action.target_col if action.target_col is not None else -1)
        deploy_type = action.deploy_type or ''
        target_unit_id = action.target_unit_id or ''
    return {
        'action_type': action_type,
        'unit_id': unit_id,
        'target_row': tr,
        'target_col': tc,
        'deploy_type': deploy_type,
        'target_unit_id': target_unit_id,
    }


def _action_found(acts, action):
    if action is None:
        return False
    sig = (int(action.type), action.unit_id, int(action.target_row), int(action.target_col),
           action.deploy_type, action.target_unit_id)
    for a in acts:
        if (int(a.type), a.unit_id, int(a.target_row), int(a.target_col),
                a.deploy_type, a.target_unit_id) == sig:
            return True
    return False


def decide(data):
    """根据 state 选一个动作；返回 dict（不打印）。"""
    c = _load()
    ActionType = c['ActionType']
    Unit = c['Unit']
    enumerate_actions = c['enumerate_actions']
    create_ai = c['create_ai']
    build_state_from_bridge = c['build_state_from_bridge']
    unit_defs = c['unit_defs']

    data = data or {}
    pid = int(data.get('player_id', 1))
    if pid not in (1, 2):
        pid = 1

    t0 = time.perf_counter()
    try:
        state, meta = build_state_from_bridge(data, unit_defs=unit_defs)
    except Exception as exc:
        # 桥接状态本身异常时返回安全 END_TURN，不杀 worker
        sys.stderr.write('[ai_bridge] build_state failed: %s\n' % exc)
        return {'action_type': 'END_TURN', 'unit_id': '', 'target_row': -1, 'target_col': -1,
                'deploy_type': '', 'target_unit_id': '', 'ai_strategy': 'fallback_end',
                '_ai_error': f'{type(exc).__name__}: {exc}'}

    # 准备阶段（兼容旧式 DEPLOY 调用；game.js 桥接当前只在战斗 AI 回合调用）
    phase = str(data.get('phase') or 'battle').lower()
    if phase == 'preparation':
        state.phase = 'preparation'
        state.preparation_player = pid
        # 桥接只给当前 pid 的 AP；部署花费金币
        try:
            state.players[pid].gold = int(data.get('gold', state.players[pid].gold))
        except Exception:
            pass

    acts = enumerate_actions(state)
    if not acts:
        return {'action_type': 'END_TURN', 'unit_id': '', 'target_row': -1, 'target_col': -1,
                'deploy_type': '', 'target_unit_id': '', 'ai_strategy': 'no_actions'}

    strategy = str(data.get('ai_strategy') or os.environ.get('AI_STRATEGY') or DEFAULT_STRATEGY).strip().lower()
    budget_raw = data.get('ai_time_budget_ms')
    if budget_raw is None:
        budget_raw = os.environ.get('AI_TIME_BUDGET_MS', DEFAULT_TIME_BUDGET_MS)
    try:
        budget = max(5.0, min(5000.0, float(budget_raw)))
    except (TypeError, ValueError):
        budget = DEFAULT_TIME_BUDGET_MS

    ai = None
    action = None
    used_strategy = strategy
    ai_stats = {}
    try:
        ai = create_ai(strategy, state, time_budget_ms=budget)
        action = ai.pick_action(acts, pid)
        ai_stats = getattr(ai, 'last_stats', {}) or {}
    except Exception as exc:
        sys.stderr.write('[ai_bridge] %s failed: %s: %s; fallback to greedy_fixed\n' % (strategy, type(exc).__name__, exc))
        used_strategy = 'greedy_fixed_fallback'
        action = None

    if action is None or not _action_found(acts, action):
        # 回退修复后的贪心（仍返回合法动作）；再不行才 END_TURN
        if used_strategy != 'greedy_fixed_fallback':
            sys.stderr.write('[ai_bridge] illegal/NULL action from %s; fallback to greedy_fixed\n' % strategy)
        used_strategy = 'greedy_fixed_fallback'
        try:
            fb = create_ai('greedy_fixed', state, time_budget_ms=budget)
            action = fb.pick_action(acts, pid)
        except Exception as exc:
            sys.stderr.write('[ai_bridge] fallback greedy_fixed failed: %s; use GreedyAI\n' % exc)
            try:
                action = c['GreedyAI'](state).pick_action(acts, pid)
            except Exception:
                action = None
        if action is None or not _action_found(acts, action):
            action = next((a for a in acts if a.type == ActionType.END_TURN), None)

    wire = action_to_wire(action, ActionType)
    wire['ai_strategy'] = used_strategy
    wire['_ai_elapsed_ms'] = round((time.perf_counter() - t0) * 1000.0, 2)
    if ai_stats:
        wire['_ai_stats'] = {k: v for k, v in ai_stats.items() if k in ('nodes', 'finalists', 'fallback', 'elapsed_ms', 'timed_out')}
    return wire


def _read_payload():
    if len(sys.argv) > 1 and os.path.isfile(sys.argv[1]):
        with open(sys.argv[1], 'r', encoding='utf-8') as f:
            return f.read()
    return sys.stdin.read()


def _serve():
    _load()
    print(json.dumps({'ready': True}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get('_id')
            data = req.get('state', req)
            with contextlib.redirect_stdout(sys.stderr):
                action = decide(data)
            resp = dict(action)
        except Exception as exc:  # 单条请求失败不影响后续
            resp = {'error': f'{type(exc).__name__}: {exc}'}
        if rid is not None:
            resp['_id'] = rid
        print(json.dumps(resp), flush=True)
    return


def main():
    if '--serve' in sys.argv[1:]:
        _serve()
        return
    raw = _read_payload()
    if not raw.strip():
        print(json.dumps({'action_type': 'END_TURN'}))
        return
    data = json.loads(raw)
    with contextlib.redirect_stdout(sys.stderr):
        action = decide(data)
    print(json.dumps(action))


if __name__ == '__main__':
    main()
