"""
sim/map_loader.py — 加载 .warpiecemap.json 地图文件

支持 v3.0 RLE 地形编码（a~i 为类型字母，可选数字为数量；j~z 为计数字母+1位类型数字）
"""
from typing import Dict, List, Optional, Tuple
import json
import os

from .config import UnitDef, GameConfig
from .game_state import GameState
from .grid import Grid, Cell
from .player import Player
from .unit import Unit


# 地形字母 → (terrain_type, height)
TERRAIN_MAP = {
    'a': ('water', -2),
    'b': ('water', -1),
    'c': ('plains', -1),   # 低地
    'd': ('plains', 0),    # 平原
    'e': ('plains', 1),    # 高地
    'f': ('plains', 2),    # 丘陵
    'g': ('mountain', 1),
    'h': ('mountain', 2),
    'i': ('mountain', 3),
}

# 计数字母 → 数值 (j=10 … z=26)
COUNT_LETTERS = {chr(ord('j') + i): 10 + i for i in range(17)}  # j=10…z=26


def decode_grid(encoded: str, w: int, h: int) -> Grid:
    """将 RLE 编码的 g 字段解码为 Grid 对象。"""
    grid = Grid(w, h)
    
    # RLE 解码：展开为地形索引数字串
    terrain_indices = rle_decode(encoded)
    
    # 填入网格
    for i, idx in enumerate(terrain_indices):
        if i >= w * h:
            break
        row = i // w
        col = i % w
        terrain_type, height = TERRAIN_MAP.get(idx, ('plains', 0))
        grid.set_terrain(row, col, terrain_type, height)
    
    return grid


def rle_decode(encoded: str) -> List[str]:
    """
    将 RLE 字符串展开为地形字母列表。
    
    模式1: 类型字母(a-i) + 可选数字(1+)
    模式2: 计数字母(j-z) + 1位类型数字
    """
    result = []
    i = 0
    while i < len(encoded):
        ch = encoded[i]
        
        if 'a' <= ch <= 'i':
            # 模式1：类型字母
            count = 0
            j = i + 1
            while j < len(encoded) and encoded[j].isdigit():
                count = count * 10 + int(encoded[j])
                j += 1
            if count == 0:
                count = 1
            result.extend([ch] * count)
            i = j
            
        elif 'j' <= ch <= 'z':
            # 模式2：计数字母 + 1 位类型数字
            count = COUNT_LETTERS.get(ch, 10)
            if i + 1 < len(encoded) and '0' <= encoded[i + 1] <= '8':
                type_ch = chr(ord('a') + int(encoded[i + 1]))
                result.extend([type_ch] * count)
                i += 2
            else:
                # fallback
                i += 1
        else:
            i += 1
    
    return result


def load_map(filepath: str) -> dict:
    """加载 .warpiecemap.json 文件，返回 {'name', 'width', 'height', 'cells', 'units'}。"""
    with open(filepath, 'r', encoding='utf-8') as f:
        data = json.load(f)
    
    w = data.get('w', 50)
    h = data.get('h', 30)
    encoded = data.get('g', '')
    
    grid = decode_grid(encoded, w, h)
    units = data.get('u', [])
    
    return {
        'name': data.get('n', '未命名地图'),
        'width': w,
        'height': h,
        'grid': grid,
        'units': units,
    }


def apply_map_to_state(state: GameState, map_data: dict, unit_defs: dict = None):
    """将地图数据应用到 GameState。"""
    # 替换网格
    if hasattr(state, 'config'):
        grid = map_data['grid']
        state.config.grid_width = getattr(grid, 'width', state.config.grid_width)
        state.config.grid_height = getattr(grid, 'height', state.config.grid_height)
    state.grid = map_data['grid']
    
    # 清除现有玩家单位
    for pid in [1, 2]:
        state.players[pid].units = []
        state.players[pid]._unit_map = {}
    
    state._unit_counter = 0
    
    # 放置单位
    for u_data in map_data['units']:
        uid = state._new_uid()
        type_id = u_data['t']
        pid = u_data['p']
        row = u_data['r']
        col = u_data['c']
        
        udef = unit_defs.get(type_id) if unit_defs else None
        if udef is None:
            from .config import UnitDef
            # 创建默认配置
            udef = _default_unit_def(type_id)
        
        u = Unit.create(uid, type_id, pid, row, col, udef)
        state.players[pid].add_unit(u)
    
    # 部署模式：直接进入战斗阶段
    state.phase = 'preparation'
    state.preparation_player = 1
    # 跳过准备阶段
    state.phase = 'battle'
    state.current_player = 1
    state.player1_ready = True
    state.player2_ready = True
    
    from .formations import reset_formation_attack_counts
    reset_formation_attack_counts(state)


def _default_unit_def(type_id: str):
    """为没有配置的单位创建默认定义。"""
    from .config import UnitDef
    
    defaults = {
        'civilian':        {'hp': 8,  'armor': 0, 'speed': 3, 'attack_power': 0, 'range': 0, 'cooldown': 0, 'type': 'infantry', 'base_price': 4},
        'archer':          {'hp': 6,  'armor': 0, 'speed': 3, 'attack_power': 4, 'range': 12, 'cooldown': 0, 'type': 'ranged', 'base_price': 6},
        'sword_warrior':   {'hp': 12, 'armor': 2, 'speed': 3, 'attack_power': 8, 'range': 0, 'cooldown': 0, 'type': 'infantry', 'base_price': 6},
        'spearman':        {'hp': 10, 'armor': 1, 'speed': 2, 'attack_power': 6, 'range': 0, 'cooldown': 0, 'type': 'infantry', 'base_price': 7},
        'crossbowman':     {'hp': 6,  'armor': 0, 'speed': 2, 'attack_power': 6, 'range': 16, 'cooldown': 1, 'type': 'ranged', 'base_price': 6},
        'shield_bearer':   {'hp': 16, 'armor': 4, 'speed': 2, 'attack_power': 0, 'range': 0, 'cooldown': 0, 'type': 'infantry', 'base_price': 12},
        'knight':          {'hp': 18, 'armor': 2, 'speed': 5, 'attack_power': 10, 'range': 0, 'cooldown': 0, 'type': 'cavalry', 'base_price': 36},
        'knight_apprentice':{'hp':10, 'armor': 1, 'speed': 4, 'attack_power': 6, 'range': 0, 'cooldown': 0, 'type': 'cavalry', 'base_price': 8},
        'healer':          {'hp': 8,  'armor': 0, 'speed': 3, 'attack_power': 0, 'range': 12, 'cooldown': 0, 'type': 'ranged', 'base_price': 32},
        'mage':            {'hp': 8,  'armor': 0, 'speed': 3, 'attack_power': 6, 'range': 20, 'cooldown': 0, 'type': 'ranged', 'base_price': 0},
        'ballista':        {'hp': 12, 'armor': 2, 'speed': 1, 'attack_power': 8, 'range': 15, 'cooldown': 1, 'type': 'ranged', 'base_price': 32},
        'elephant_warrior':{'hp': 30, 'armor': 2, 'speed': 2, 'attack_power': 10, 'range': 0, 'cooldown': 0, 'type': 'infantry', 'base_price': 100},
        'cavalry':         {'hp': 10, 'armor': 1, 'speed': 6, 'attack_power': 8, 'range': 0, 'cooldown': 0, 'type': 'cavalry', 'base_price': 18},
        'strongman':       {'hp': 12, 'armor': 1, 'speed': 2, 'attack_power': 6, 'range': 0, 'cooldown': 0, 'type': 'infantry', 'base_price': 8},
        'thrower_civilian':{'hp': 6,  'armor': 0, 'speed': 3, 'attack_power': 5, 'range': 3, 'cooldown': 0, 'type': 'ranged', 'base_price': 0},
    }
    
    d = defaults.get(type_id, {'hp':10, 'armor':0, 'speed':3, 'attack_power':4, 'range':0, 'cooldown':0, 'type':'infantry', 'base_price':6})
    
    return UnitDef(
        unit_id=type_id,
        name=type_id,
        max_hp=d['hp'],
        armor=d['armor'],
        speed=d['speed'],
        attack_power=d['attack_power'],
        attack_range=d['range'],
        attack_cooldown=d['cooldown'],
        unit_type=d['type'],
        base_price=d['base_price'],
    )
