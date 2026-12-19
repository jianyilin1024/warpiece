"""
grid.py — 网格与地形
"""
from dataclasses import dataclass
from typing import Optional
import numpy as np


@dataclass
class Cell:
    terrain: str = 'plain'    # plain, water, mountain, highland, lowland
    height: int = 0
    is_river: bool = False

    def is_passable(self) -> bool:
        """通过性只由高度差决定（见 rules.can_move_to 的 |Δh| ≤ 1 检查）；
        地形类型不再封锁，单独判断恒可通行。"""
        return True

    def move_cost(self) -> int:
        """进入该格消耗的步数：统一 1 步。"""
        return 1


class Grid:
    """50×30 游戏网格"""

    def __init__(self, width: int, height: int):
        self.width = width
        self.height = height
        # 初始化全平原
        self.cells = np.empty((height, width), dtype=object)
        for r in range(height):
            for c in range(width):
                self.cells[r, c] = Cell()

    def set_terrain(self, row: int, col: int, terrain: str, height: int = 0):
        if 0 <= row < self.height and 0 <= col < self.width:
            self.cells[row, col].terrain = terrain
            self.cells[row, col].height = height

    def get(self, row: int, col: int) -> Optional[Cell]:
        if 0 <= row < self.height and 0 <= col < self.width:
            return self.cells[row, col]
        return None

    def is_passable(self, row: int, col: int) -> bool:
        cell = self.get(row, col)
        return cell is not None and cell.is_passable()

    def mid_col(self) -> int:
        return self.width // 2
