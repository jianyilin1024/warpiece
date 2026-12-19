"""
player.py — 玩家状态
"""
from dataclasses import dataclass, field
from typing import List
from .unit import Unit


@dataclass
class Player:
    player_id: int
    gold: int = 32
    action_points: int = 8
    max_action_points: int = 16
    action_point_increment: int = 8
    units: List[Unit] = field(default_factory=list)
    base_health: int = 128
    base_max_health: int = 128
    base_level: int = 1
    training_camps: int = 0

    @property
    def alive_units(self):
        return [u for u in self.units if u.alive]

    def get_unit_by_id(self, uid: str) -> Unit:
        for u in self.units:
            if u.uid == uid and u.alive:
                return u
        return None

    def add_unit(self, unit: Unit):
        self.units.append(unit)

    def remove_dead(self):
        self.units = [u for u in self.units if u.alive]

    def can_afford(self, cost: int) -> bool:
        return self.gold >= cost

    def spend_gold(self, amount: int) -> bool:
        if self.gold >= amount:
            self.gold -= amount
            return True
        return False

    def add_gold(self, amount: int):
        self.gold += amount

    def reset_all_units(self):
        for u in self.units:
            u.reset_turn()

    def can_act(self) -> bool:
        """是否有至少一个单位可以行动"""
        return any(u.can_act() for u in self.alive_units)
