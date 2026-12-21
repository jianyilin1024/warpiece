"""
unit.py — 单位模型（完整版）
包含全部单位属性和游戏中使用的特殊能力标记。
"""
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple
from .config import UnitDef


@dataclass
class Armor:
    """护甲系统：value=减伤值，durability=耐久度（每次受击-1，归零后失效）"""
    value: int
    durability: int


@dataclass
class Status:
    """状态效果"""
    type: str
    value: Any


# 状态类型常量
STATUS_ARMOR_BREAK = 'ARMOR_BREAK'          # 碎甲（减 armor.value）
STATUS_ARMOR_PENETRATION = 'ARMOR_PENETRATION'  # 护甲穿透（减 effective_armor）
STATUS_FLEXIBLE_ATTACK = 'FLEXIBLE_ATTACK'      # 灵活攻击（可向非朝向方向攻击）
STATUS_FLEXIBLE_SHOT = 'FLEXIBLE_SHOT'          # 灵活射击（找最近敌人）
STATUS_MAGIC_ATTACK = 'MAGIC_ATTACK'            # 魔法攻击（无视护甲）
STATUS_IMPACT = 'IMPACT'                        # 冲击（击退+连伤）
STATUS_IMPACT_RESISTANCE = 'IMPACT_RESISTANCE'  # 冲击抗性
STATUS_FIRST_ATTACK_IMMUNITY = 'FIRST_ATTACK_IMMUNITY'  # 首次受击免疫（骑士）


@dataclass
class Unit:
    id: str            # 显示用
    uid: str           # 唯一标识
    type_id: str       # 'archer', 'knight', …
    player: int        # 1 或 2
    row: int
    col: int

    hp: int
    max_hp: int
    damage: int
    speed: int
    attack_range: int
    armor_value: int = 0       # 基础护甲
    armor_durability: int = 0  # 基础护甲耐久（0 表示无护甲）
    penetration: int = 0       # 基础穿透

    # 回合状态
    has_moved: bool = False
    has_attacked: bool = False
    moves_this_turn: int = 0
    # 桥接同步：首移 AP（由 JS movementManager.getActionPointCost 算出；None=按模拟器规则估算）
    first_move_ap_cost: Optional[float] = None
    # 桥接同步：回合开始时所属最大阵型人数（AP 折扣）；0=按当前检测阵型估算
    turn_start_formation_size: int = 0

    # 战斗属性
    direction: str = 'right'          # 面向
    height: int = 0                   # 所在格高度
    formation_attack_power: int = 0   # 阵型中攻击力

    # 特殊能力标记
    auto_attack: bool = False               # 骑士：自动攻击相邻敌人
    requires_formation: bool = False        # 骑士学徒：阵型中才能攻击
    flexible_attack: bool = False           # 战斧/弩/骑兵：任意方向攻击
    armor_break: int = 0                    # 碎甲值（战斧1、象兵1）
    armor_penetration: int = 0              # 穿透值（破甲锥6、弩2、骑兵4）
    impact: int = 0                         # 冲击值（壮汉1）
    magic_attack: bool = False              # 魔法攻击无视护甲
    cavalry_mode: str = 'melee'             # 骑兵模式 melee/archer
    attack_cooldown: int = 0                # 冷却回合数（魔/治疗/床弩=3）
    current_cooldown: int = 0               # 当前冷却
    fire_type: str = 'direct'               # arc(抛射)/direct(直射)
    first_attack_immunity: bool = False      # 骑士首次受击免疫
    shield_mode: str = 'raised'             # 盾兵模式 raised/erected/broken

    # 多格单位
    occupied_cells: List[Tuple[int, int]] = field(default_factory=list)

    # 状态集合
    statuses: Dict[str, Any] = field(default_factory=dict)

    # 统计数据
    attacked_shield_this_turn: bool = False  # 本回合是否攻击过盾牌（攻击后不可移动）
    used_shield_this_turn: bool = False      # 本回合是否已切换过盾牌模式
    damage_dealt: int = 0
    damage_taken: int = 0
    proficiency: int = 0

    is_dead: bool = False

    # 阵型标记
    in_formation: bool = False
    formation_type: Optional[str] = None

    def __post_init__(self):
        if not self.occupied_cells:
            self.occupied_cells = [(self.row, self.col)]
        if self.formation_attack_power == 0:
            self.formation_attack_power = self.damage

    @property
    def alive(self) -> bool:
        return not self.is_dead and self.hp > 0

    @property
    def effective_armor(self) -> int:
        if self.armor_value > 0 and self.armor_durability > 0:
            return self.armor_value
        return 0

    def take_damage(self, amount: int, pen: int = 0, ignore_armor: bool = False):
        """承受伤害。
        Args:
            amount: 基础伤害
            pen: 穿透值（削减有效护甲）
            ignore_armor: 是否无视护甲
        """
        if ignore_armor:
            effective = 0
        else:
            effective = max(0, self.effective_armor - pen)
            # 耐久减1
            if self.armor_durability > 0:
                self.armor_durability -= 1

        final_damage = max(0, amount - effective)  # 可以为 0，不强制最低 1
        self.hp -= final_damage
        self.damage_taken += final_damage
        if self.hp <= 0:
            self.hp = 0
            self.is_dead = True
        return final_damage

    def reset_turn(self):
        self.has_moved = False
        self.has_attacked = False
        self.moves_this_turn = 0
        self.attacked_shield_this_turn = False
        self.used_shield_this_turn = False

    def can_act(self) -> bool:
        return self.alive and not self.has_attacked

    def apply_armor_break(self, value: int):
        """碎甲：降低 armor_value"""
        self.armor_value = max(0, self.armor_value - value)

    @property
    def is_ranged(self) -> bool:
        return self.attack_range > 1

    @staticmethod
    def create(uid: str, type_id: str, player: int,
               row: int, col: int, unit_def: UnitDef,
               extra_hp: int = 0) -> 'Unit':
        props = dict(unit_def.properties)
        u = Unit(
            id=uid, uid=uid, type_id=type_id,
            player=player, row=row, col=col,
            hp=unit_def.hp + extra_hp,
            max_hp=unit_def.hp + extra_hp,
            damage=unit_def.damage,
            armor_value=props.get('armorValue', unit_def.armor),
            armor_durability=props.get('armorDurability', 0),
            penetration=unit_def.penetration,
            speed=unit_def.speed,
            attack_range=unit_def.range,
            formation_attack_power=unit_def.damage,
            armor_break=props.get('armorBreak', 0),
            armor_penetration=props.get('armorPenetration', 0),
            impact=props.get('impact', 0),
            auto_attack=props.get('autoAttack', False),
            requires_formation=props.get('requiresFormation', False),
            flexible_attack=props.get('flexibleAttack', False),
            magic_attack=props.get('magicAttack', False),
            cavalry_mode=props.get('cavalryMode', 'melee'),
            attack_cooldown=props.get('attackCooldown', 0),
            fire_type=props.get('fireType', 'direct'),
            shield_mode='raised',
            direction='right' if player == 1 else 'left',
        )
        # 象兵的特殊护甲
        if 'maxArmor' in props:
            u.armor_value = props['maxArmor']
            u.armor_durability = props.get('maxArmorDurability', 12)
        return u

    def clone_basic(self) -> 'Unit':
        """创建副本（用于转换/训练升级）"""
        return Unit(
            id=self.id, uid=self.uid, type_id=self.type_id,
            player=self.player, row=self.row, col=self.col,
            hp=self.hp, max_hp=self.max_hp,
            damage=self.damage,
            armor_value=self.armor_value,
            armor_durability=self.armor_durability,
            penetration=self.penetration,
            speed=self.speed, attack_range=self.attack_range,
        )
