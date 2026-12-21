"""
game_state.py — 完整游戏状态容器
"""
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple
import math
import random
import numpy as np

from .config import UnitDef, FormationDef, GameConfig
from .grid import Grid
from .player import Player
from .unit import Unit, Armor


STARTING_UNITS = ['civilian', 'civilian',
                  'sword_warrior', 'sword_warrior',
                  'spearman', 'spearman']


class GameState:

    def __init__(self, config: GameConfig, unit_defs: Dict[str, UnitDef],
                 formation_defs: Dict[str, FormationDef],
                 deployment_mode: bool = False):
        self.config = config
        self.unit_defs = unit_defs
        self.formation_defs = formation_defs
        self.deployment_mode = deployment_mode

        self.grid = Grid(config.grid_width, config.grid_height)
        self.players: Dict[int, Player] = {
            1: Player(player_id=1, gold=config.initial_gold,
                      action_points=config.initial_action_points,
                      max_action_points=config.initial_action_points),
            2: Player(player_id=2, gold=config.initial_gold,
                      action_points=0,
                      max_action_points=config.initial_action_points),
        }
        self.current_player: int = 1
        self.round: int = 1
        self.phase: str = 'preparation'
        self.preparation_player: int = 1
        self.player1_ready: bool = False
        self.player2_ready: bool = False
        self.full_round_counter: int = 0
        self.is_daytime: bool = True
        self._unit_counter: int = 0
        self.bases: Dict[int, dict] = {}
        # 2026-12-21：搜索分支隔离——阵型攻击次数/战斗日志随状态保存（不再用模块全局计数）
        self.formation_attack_counts: Dict[str, int] = {}
        self.combat_log: List[dict] = []
        self.formation_attack_log: List[dict] = []
        self.log_to_global: bool = True  # 仅正常对局/旧脚本写模块级 COMBAT_LOG；搜索克隆置 False
        self.allow_base_upgrade: bool = True  # 桥接时按 JS 客户端真实可升级条件设置

        self._init_bases()

        if self.deployment_mode:
            self._init_deployment()
            self._start_battle_phase()

    def _init_deployment(self):
        """排兵布阵模式：单位按同类型 2×2 对角阵型成组放置。"""
        for pid in [1, 2]:
            mid = self.grid.mid_col()
            for gi in range(0, len(STARTING_UNITS), 2):
                unit_type_a = STARTING_UNITS[gi]
                unit_type_b = STARTING_UNITS[gi + 1]
                placed = False
                for attempt in range(20):
                    if pid == 1:
                        base_col = mid - 4 + attempt % 3
                    else:
                        base_col = mid + (attempt % 3)
                    base_row = 10 + gi * 4 + (attempt // 5)
                    if base_row < 0 or base_row >= self.config.grid_height - 2:
                        continue
                    if base_col < 0 or base_col >= self.config.grid_width - 2:
                        continue
                    # 两个单位放在 2×2 对角线上
                    pos = [(base_row, base_col), (base_row + 1, base_col + 1)]
                    # 如果单位类型不同，另一对位置
                    if unit_type_a == unit_type_b:
                        # 同样类型：只用一对对角位置
                        pass
                    free = True
                    for r, c in pos:
                        if not self.grid.is_passable(r, c) or self.get_unit_at(r, c):
                            free = False
                            break
                    if not free:
                        # 试试另一条对角线
                        pos = [(base_row, base_col + 1), (base_row + 1, base_col)]
                        free = True
                        for r, c in pos:
                            if not self.grid.is_passable(r, c) or self.get_unit_at(r, c):
                                free = False
                                break
                    if free:
                        for ji, unit_type in enumerate([unit_type_a, unit_type_b]):
                            r, c = pos[ji]
                            udef = self.unit_defs.get(unit_type)
                            if udef:
                                u = Unit.create(self._new_uid(), unit_type, pid, r, c, udef)
                                self.players[pid].add_unit(u)
                        placed = True
                        break

    def _new_uid(self) -> str:
        self._unit_counter += 1
        return f"u_{self._unit_counter:x}_{random.getrandbits(32):08x}"

    def _init_bases(self):
        cfg = self.config
        for pid, col in [(1, cfg.player1_base_col), (2, cfg.player2_base_col)]:
            sr = cfg.center_row - cfg.base_size // 2
            sc = col - cfg.base_size // 2
            self.bases[pid] = {
                'player': pid,
                'row': cfg.center_row, 'col': col,
                'start_row': sr, 'start_col': sc,
                'end_row': sr + cfg.base_size - 1,
                'end_col': sc + cfg.base_size - 1,
                'health': cfg.base_health,
                'max_health': cfg.base_health,
                'level': 1,
                'max_level': cfg.base_max_level,
                'armor_value': cfg.base_armor_value,
                'armor_durability': cfg.base_armor_durability,
                'unit_limit': cfg.base_unit_limit,
            }

    # ─── 单位管理 ───

    def place_unit(self, type_id: str, player: int, row: int, col: int) -> Optional[Unit]:
        if not self.grid.is_passable(row, col):
            return None
        # 半区检查
        mid_col = self.grid.mid_col()
        if player == 1 and col >= mid_col:
            return None
        if player == 2 and col < mid_col:
            return None
        # 格子是否被占用
        for u in self.players[1].alive_units + self.players[2].alive_units:
            if u.row == row and u.col == col and u.alive:
                return None
        # 象兵上限
        if type_id == 'elephant_warrior':
            current = sum(1 for u in self.players[player].alive_units
                          if u.type_id == 'elephant_warrior')
            if current >= self.config.elephant_limit:
                return None
        if type_id not in self.unit_defs:
            return None
        udef = self.unit_defs[type_id]
        player_obj = self.players[player]
        if not player_obj.can_afford(udef.base_price):
            return None
        player_obj.spend_gold(udef.base_price)

        unit = Unit.create(self._new_uid(), type_id, player, row, col, udef)
        player_obj.add_unit(unit)
        return unit

    def get_unit_at(self, row: int, col: int) -> Optional[Unit]:
        for u in self.players[1].alive_units + self.players[2].alive_units:
            if u.row == row and u.col == col and u.alive:
                return u
        return None

    def get_current_player_obj(self) -> Player:
        return self.players[self.current_player]

    def is_in_bounds(self, row: int, col: int) -> bool:
        return (0 <= row < self.config.grid_height and
                0 <= col < self.config.grid_width)

    def can_deploy(self, player: int, row: int, col: int) -> bool:
        """准备阶段是否可在此格放置"""
        if not self.grid.is_passable(row, col):
            return False
        if self.get_unit_at(row, col) is not None:
            return False
        mid = self.grid.mid_col()
        if player == 1 and col >= mid:
            return False
        if player == 2 and col < mid:
            return False
        return True

    # ─── 回合流转 ───

    def get_day(self) -> int:
        """返回当前天数（第1天=1，第2天=2... 每24轮一周期）"""
        return (self.round - 1) // 24 + 1

    def get_ap_limit(self) -> int:
        """行动点上限：第一天=16，第二天起=32"""
        base = 16
        if self.get_day() >= 2:
            return base * 2
        return base

    def get_ap_increment(self) -> int:
        """行动点增量：第一天=8，第二天起=16"""
        base = 8
        if self.get_day() >= 2:
            return base * 2
        return base

    def end_turn(self):
        """
        结束当前玩家回合。
        准备阶段：切换到下一玩家准备。
        战斗阶段：切换到对手，累加回合/轮次。
        """
        self.players[self.current_player].reset_all_units()
        self.players[self.current_player].remove_dead()

        if self.phase == 'preparation':
            if self.current_player == 1:
                self.player1_ready = True
                self.current_player = 2
                self.preparation_player = 2
            else:
                self.player2_ready = True
                self._start_battle_phase()
            return

        # 战斗阶段
        prev = self.current_player
        # 切换前收入
        income = self._calc_gold_income()
        self.players[prev].add_gold(income)

        # 冷却减1
        for unit in self.players[prev].alive_units:
            if unit.current_cooldown > 0:
                unit.current_cooldown -= 1
            # 非战斗自愈 (magic/healer/ballista)
            if unit.type_id in ('mage', 'healer', 'ballista') and unit.hp < unit.max_hp:
                from .rules import get_attack_targets
                # 简化：非战斗状态回4HP
                unit.hp = min(unit.max_hp, unit.hp + 4)

        # 切换玩家：行动点为增量系统（每回合 +8，上限 16/32）
        self.current_player = 2 if prev == 1 else 1
        # P2 回合结束 = 一轮完，重置阵型攻击计数
        if prev == 2:
            # 阵型攻击次数按 GameState 隔离（搜索分支互不污染）
            self.formation_attack_counts.clear()
        player = self.players[self.current_player]
        increment = self.get_ap_increment()
        limit = self.get_ap_limit()
        player.action_point_increment = increment
        if player.action_points <= 0:
            player.action_points = min(increment, limit)
        else:
            player.action_points = min(
                player.action_points + increment, limit
            )
        player.max_action_points = limit

        # 大轮次
        if self.current_player == 1:
            self.full_round_counter += 1
            self.round += 1
            # 昼夜交替（每24大轮）
            day_cycle = 24
            self.is_daytime = ((self.round - 1) % day_cycle) < (day_cycle // 2)

    def _calc_gold_income(self) -> int:
        day = (self.round - 1) // 24 + 1
        if day == 1:
            return 16
        elif day == 2:
            return 24
        return 32

    def _start_battle_phase(self):
        self.phase = 'battle'
        self.current_player = 1
        self.formation_attack_counts.clear()
        increment = self.get_ap_increment()
        limit = self.get_ap_limit()
        p1 = self.players[1]
        p1.action_point_increment = increment
        if p1.action_points <= 0:
            p1.action_points = min(increment, limit)
        else:
            p1.action_points = min(p1.action_points + increment, limit)
        p1.max_action_points = limit
        self.players[2].action_points = 0

    # ─── 基地 ───

    def damage_base(self, target_player: int, damage: int):
        base = self.bases.get(target_player)
        if base:
            base['health'] = max(0, base['health'] - damage)

    def upgrade_base(self, player: int) -> bool:
        base = self.bases.get(player)
        if not base or base['level'] >= base['max_level']:
            return False
        cost = self.config.upgrade_cost_day1 if self.round <= 1 else self.config.upgrade_cost_after_day1
        p = self.players[player]
        if not p.spend_gold(cost):
            return False
        base['level'] += 1
        base['health'] = base['max_health']  # 回满
        base['unit_limit'] += 16
        return True

    # ─── 胜负 ───

    def check_winner(self) -> Optional[int]:
        """返回胜利方 player_id，或 None。
        0 = 平局。仅在 battle 阶段判定胜负。"""
        if self.phase == 'preparation':
            return None
        # 100 大轮以上视为平局
        draw_limit = 20 if self.deployment_mode else 100
        if self.round >= draw_limit:
            return 0
        if not self.deployment_mode:
            # 普通模式：基地被毁判定
            for pid in [1, 2]:
                base = self.bases.get(pid)
                if base and base['health'] <= 0:
                    return 3 - pid
        p1n = len(self.players[1].alive_units)
        p2n = len(self.players[2].alive_units)
        if p1n == 0 and p2n == 0:
            return 0
        if p1n == 0:
            return 2
        if p2n == 0:
            return 1
        return None

    def get_winner(self) -> Optional[int]:
        return self.check_winner()

    # ─── 观察编码 ───

    def encode_observation(self) -> np.ndarray:
        """多通道网格编码 (H, W, C)"""
        H, W = self.config.grid_height, self.config.grid_width
        channels = []

        # 0: 地形
        terrain_map = {'plain': 0, 'plains': 0, 'water': 1, 'mountain': 2, 'highland': 3, 'lowland': 4}
        ch_terrain = np.zeros((H, W), dtype=np.float32)
        for r in range(H):
            for c in range(W):
                cell = self.grid.get(r, c)
                if cell:
                    ch_terrain[r, c] = terrain_map.get(cell.terrain, 0)
        channels.append(ch_terrain)

        # 1: 玩家1单位
        # 2: 玩家2单位
        ch_p1 = np.zeros((H, W), dtype=np.float32)
        ch_p2 = np.zeros((H, W), dtype=np.float32)
        for u in self.players[1].alive_units:
            ch_p1[u.row, u.col] = 1.0
        for u in self.players[2].alive_units:
            ch_p2[u.row, u.col] = 1.0
        channels.append(ch_p1)
        channels.append(ch_p2)

        # 3: 血量归一化
        ch_hp = np.zeros((H, W), dtype=np.float32)
        for u in self.players[1].alive_units + self.players[2].alive_units:
            ch_hp[u.row, u.col] = u.hp / max(u.max_hp, 1)
        channels.append(ch_hp)

        # 4: 单位类型 one-hot（压缩编码）
        type_ids = list(self.unit_defs.keys())
        type_to_idx = {t: i for i, t in enumerate(type_ids)}
        ch_types = np.zeros((H, W), dtype=np.float32)
        for u in self.players[1].alive_units + self.players[2].alive_units:
            idx = type_to_idx.get(u.type_id, 0)
            ch_types[u.row, u.col] = (idx + 1) / len(type_ids)
        channels.append(ch_types)

        # 5: 玩家1单位的护甲值归一化
        ch_armor = np.zeros((H, W), dtype=np.float32)
        for u in self.players[1].alive_units + self.players[2].alive_units:
            ch_armor[u.row, u.col] = u.effective_armor / 10.0
        channels.append(ch_armor)

        # 6: 当前玩家标记（全局）
        ch_cur_player = np.full((H, W, 1), self.current_player / 2.0, dtype=np.float32)

        stacked = np.stack(channels, axis=-1)
        stacked = np.concatenate([stacked, ch_cur_player], axis=-1)
        return stacked
