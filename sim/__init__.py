"""
sim — War Piece 无头模拟器

供 RL 自对弈训练使用的纯 Python 游戏引擎。
"""
from .config import GameConfig, UnitDef, FormationDef
from .game_state import GameState
from .simulator import WarPieceEnv
