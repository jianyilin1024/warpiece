"""
config.py — 从 data/*.json 加载游戏配置
Python 训练器和 JS 游戏本体共用同一份数据源。
"""
import json
import os
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

_DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'data')


def _load(name: str) -> dict:
    path = os.path.join(_DATA_DIR, name)
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    data.pop('_comment', None)
    return data


# ─── 单位属性 ───

@dataclass
class UnitDef:
    id: str
    name: str
    damage: int
    armor: int          # 基础护甲
    penetration: int    # 基础穿透
    base_price: int
    hp: int
    speed: int
    range: int
    properties: dict = field(default_factory=dict)

    @staticmethod
    def load_all() -> Dict[str, 'UnitDef']:
        raw = _load('units.json')
        defs = {}
        for uid, u in raw.items():
            defs[uid] = UnitDef(
                id=uid,
                name=u.get('name', uid),
                damage=u['damage'],
                armor=u.get('armor', 0),
                penetration=u.get('penetration', 0),
                base_price=u['basePrice'],
                hp=u['hp'],
                speed=u['speed'],
                range=u['range'],
                properties=u.get('properties', {}),
            )
        return defs


# ─── 阵型定义 ───

@dataclass
class FormationDef:
    key: str
    id: str
    units: List[str]
    cost: int
    line: str            # 'front' | 'mid' | 'back'
    min_count: int
    variants: List[List[tuple]]  # [[(dr, dc), ...], ...] 每个变体是相对偏移列表

    def get_positions(self, ar: int, ac: int, v: int):
        if v < 0 or v >= len(self.variants):
            return []
        return [(ar + dr, ac + dc) for dr, dc in self.variants[v]]

    @staticmethod
    def load_all() -> Dict[str, 'FormationDef']:
        raw = _load('formations.json')
        defs = {}
        for key, fm in raw.items():
            variants = []
            for v in fm['variants']:
                variants.append([(off['dr'], off['dc']) for off in v])
            defs[key] = FormationDef(
                key=key,
                id=fm['id'],
                units=fm['units'],
                cost=fm['cost'],
                line=fm['line'],
                min_count=fm.get('minCount', 1),
                variants=variants,
            )
        return defs


# ─── 游戏全局配置 ───

@dataclass
class GameConfig:
    action_point_limit: int = 10
    grid_width: int = 50
    grid_height: int = 30
    cell_size: int = 30
    gap: int = 1
    base_size: int = 5
    base_damage: int = 1
    base_health: int = 128
    base_armor_value: int = 3
    base_armor_durability: int = 3
    base_max_level: int = 2
    base_unit_limit: int = 32
    player1_base_col: int = 5
    player2_base_col: int = 45
    center_row: int = 15
    initial_gold: int = 32
    initial_action_points: int = 8
    max_training_camps: int = 5
    elephant_limit: int = 2
    campfire_price: int = 6
    campfire_vision_range: int = 7
    campfire_health: int = 12
    upgrade_cost_day1: int = 128
    upgrade_cost_after_day1: int = 256
    recruit_action_points: int = 3
    shield_damage: int = 4
    axe_extra_damage: int = 4
    hexagram_damage: int = 8
    armor_destroyer_damage: int = 24
    thrower_attack_power: int = 6
    delay_ms: int = 100
    death_delay: int = 500

    @staticmethod
    def load() -> 'GameConfig':
        raw = _load('game_config.json')
        cfg = GameConfig()

        g = raw.get('game', {})
        cfg.action_point_limit = g.get('actionPointLimit', 10)

        gr = raw.get('grid', {})
        cfg.grid_width = gr.get('width', 50)
        cfg.grid_height = gr.get('height', 30)
        cfg.cell_size = gr.get('cellSize', 30)
        cfg.gap = gr.get('gap', 1)

        b = raw.get('base', {})
        cfg.base_size = b.get('size', 5)
        cfg.base_damage = b.get('damage', 1)
        cfg.base_health = b.get('health', 128)
        cfg.base_armor_value = b.get('armorValue', 3)
        cfg.base_armor_durability = b.get('armorDurability', 3)
        cfg.base_max_level = b.get('maxLevel', 2)
        cfg.base_unit_limit = b.get('unitLimit', 32)
        cfg.player1_base_col = b.get('player1BaseCol', 5)
        cfg.player2_base_col = b.get('player2BaseCol', 45)
        cfg.center_row = b.get('centerRow', 15)

        plt = raw.get('player', {})
        cfg.initial_gold = plt.get('initialGold', 32)
        cfg.initial_action_points = plt.get('initialActionPoints', 8)
        cfg.max_training_camps = plt.get('maxTrainingCamps', 5)

        bid = raw.get('building', {})
        cf = bid.get('campfire', {})
        cfg.campfire_price = cf.get('price', 6)
        cfg.campfire_vision_range = cf.get('visionRange', 7)
        cfg.campfire_health = cf.get('health', 12)
        cfg.elephant_limit = bid.get('elephantLimit', 2)
        cfg.upgrade_cost_day1 = bid.get('upgradeCostDay1', 128)
        cfg.upgrade_cost_after_day1 = bid.get('upgradeCostAfterDay1', 256)
        cfg.recruit_action_points = bid.get('recruitActionPoints', 3)

        bat = raw.get('battle', {})
        cfg.shield_damage = bat.get('shieldDamage', 4)
        cfg.axe_extra_damage = bat.get('axeExtraDamage', 4)

        fm = raw.get('formation', {})
        cfg.hexagram_damage = fm.get('hexagramDamage', 8)
        cfg.armor_destroyer_damage = fm.get('armorDestroyerDamage', 24)
        cfg.thrower_attack_power = fm.get('throwerAttackPower', 6)

        anim = raw.get('animation', {})
        cfg.delay_ms = anim.get('delayMs', 100)
        cfg.death_delay = anim.get('deathDelay', 500)

        return cfg
