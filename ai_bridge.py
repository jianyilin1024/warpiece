"""AI Bridge — called by server.js to get AI action.

两种模式：
  1) 一次性（兼容旧调用）:
       echo '<state_json>' | python ai_bridge.py [player_id]
  2) 常驻服务（推荐，server/ai_worker.js 使用）:
       python -u ai_bridge.py --serve
       启动完成后输出 {"ready":true}；之后每行一个请求：
         {"_id":1,"state":{...}}
       每行一个响应：
         {"_id":1,"action_type":"MOVE",...}
       进程只导入一次 sim/ai 模块，后续每步毫秒级。

输入 state 字段见旧版说明；输出:
  {"action_type":"MOVE","unit_id":"u1","target_row":5,"target_col":4}
"""
import sys, json, os, contextlib

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

_cache = {}


def _load():
    """加载一次 sim/ai 模块和单位定义（常驻模式复用）。"""
    if _cache.get('loaded'):
        return _cache
    with contextlib.redirect_stdout(sys.stderr):
        from sim.game_state import GameState
        from sim.config import GameConfig, UnitDef
        from sim.unit import Unit
        from sim.actions import ActionType, enumerate_actions, apply_action, Action
        from ai import GreedyAI
        from sim.grid import Grid
        unit_defs = UnitDef.load_all()
    _cache.update({
        'loaded': True,
        'GameState': GameState,
        'GameConfig': GameConfig,
        'UnitDef': UnitDef,
        'Unit': Unit,
        'ActionType': ActionType,
        'enumerate_actions': enumerate_actions,
        'apply_action': apply_action,
        'Action': Action,
        'GreedyAI': GreedyAI,
        'Grid': Grid,
        'unit_defs': unit_defs,
    })
    return _cache


def decide(data):
    """根据 state 选一个动作；返回 dict（不打印）。"""
    c = _load()
    GameState = c['GameState']
    GameConfig = c['GameConfig']
    Unit = c['Unit']
    ActionType = c['ActionType']
    enumerate_actions = c['enumerate_actions']
    GreedyAI = c['GreedyAI']
    Grid = c['Grid']
    unit_defs = c['unit_defs']

    pid = int(data.get('player_id', 1))

    config = GameConfig(
        grid_width=data.get('grid_width', 50),
        grid_height=data.get('grid_height', 30),
    )

    state = GameState(config, unit_defs, {})
    grid_data = data.get('grid_data')
    if grid_data:
        h = len(grid_data)
        w = len(grid_data[0]) if h else 0
        state.grid = Grid(h, w)
    else:
        state.grid = Grid(state.config.grid_height, state.config.grid_width)

    state.current_player = pid
    state.preparation_player = pid
    state.phase = 'battle'
    state.round = data.get('round', 1)

    for u_data in data.get('units', []):
        if u_data.get('player') != pid and u_data.get('player') != (3 - pid):
            continue
        udef = unit_defs.get(u_data.get('type'))
        if not udef:
            continue
        u = Unit.create(
            uid=u_data.get('uid'),
            type_id=u_data.get('type'),
            player=u_data.get('player'),
            row=u_data.get('row'),
            col=u_data.get('col'),
            unit_def=udef,
        )
        u.hp = u_data.get('hp', u.hp)
        u.max_hp = u_data.get('max_hp', u.max_hp)
        u.damage = u_data.get('damage', u.damage)
        u.speed = u_data.get('speed', u.speed)
        u.attack_range = u_data.get('attack_range', u.attack_range)
        u.armor_value = u_data.get('armor_value', u.armor_value)
        u.armor_durability = u_data.get('armor_durability', u.armor_durability)
        u.moves_this_turn = u_data.get('moves_this_turn', 0)
        u.has_attacked = u_data.get('has_attacked', False)
        u.direction = u_data.get('direction', 'right' if u.player == 1 else 'left')
        state.players[u.player].add_unit(u)

    state.players[1].action_points = data.get('action_points_p1', 8)
    state.players[2].action_points = data.get('action_points_p2', 8)

    acts = enumerate_actions(state)
    if not acts:
        return {'action_type': 'END_TURN'}

    ai = GreedyAI(state)
    action = ai.pick_action(acts, pid)
    if action is None:
        return {'action_type': 'END_TURN'}

    return {
        'action_type': ActionType(action.type).name if hasattr(action.type, 'value') else action.type,
        'unit_id': action.unit_id or '',
        'target_row': action.target_row,
        'target_col': action.target_col,
        'deploy_type': action.deploy_type or '',
        'target_unit_id': action.target_unit_id or '',
    }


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
