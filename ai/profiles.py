"""
ai/profiles.py — 阵容/先后手感知的权重档案（2026-12-22 权重优化轮）

只依据**己方可见阵容**与己方先后手（P1=先手、P2=后手）选择权重，不使用敌方隐藏信息、不改规则/AP：
- 通用/GENERAL（t045）：threat 0.45、initiative 0.10，其余默认；步战/机动场景与默认后手档案；
- 山地法师混编（MAGE）：己方有法师 → 先手用 M4（更重视威胁/阵型、较少残局贴近），后手沿用 t045；
- 迷宫长矛骑兵混编（SPEAR_CAV）：己方仍有长矛≥1 且骑兵≥1（且无法师）→ 先手用 P1_MAZE（低威胁、高位置/
  主动性/击杀数量），后手用 P2_MAZE；用“仍有”而非初始数量判定，避免战斗中先损失一两个兵就切回通用档案
  （训练集实测静态 P1_MAZE 优于中途切换）；若长矛或骑兵打光则回退通用 t045；
- 其它阵容 → t045。
这些档案由 48 局确定性训练集（4 场景 × 镜像初始位置 × 交换阵营）分场景/分先后手权重搜索得到，
在独立 holdout 种子上复测；显式 weights / weights_by_player 传入时优先于档案选择（对照实验用）。
"""
from collections import Counter

from .evaluation import DEFAULT_WEIGHTS


def _w(**kw):
    w = dict(DEFAULT_WEIGHTS)
    w.update(kw)
    return w


# 通用：步战/机动均 100% 训练胜率的基线档案
PROFILE_T045 = _w(threat=0.45, initiative=0.10)
# 山地先手：m4（训练集 mountain P1 6/6）
PROFILE_M4 = _w(formation=0.3423, threat=0.5603, position=0.3016, initiative=0.0382,
                unit_count=0.6856, action_points=0.0192, objective=0.5)
# 迷宫先手：default_m1（低威胁、高位置/主动性/击杀数量；训练集 maze P1 4/6，较 t045 的 3/6 提升）
PROFILE_P1_MAZE = _w(formation=0.281, threat=0.1634, position=0.4501, initiative=0.4335,
                     unit_count=0.9707, action_points=0.0644, objective=0.5)
# 迷宫后手：m0_m1（训练集 maze P2 5/6；比 t045 的 4胜1平1负多 1 胜；其余场景后手不用此档案）
PROFILE_P2_MAZE = _w(formation=0.3045, threat=0.2495, position=0.6932, initiative=0.0716,
                     unit_count=0.226, action_points=0.0999, objective=0.5)

PROFILES = {
    't045': PROFILE_T045,
    'mountain_p1_m4': PROFILE_M4,
    'p1_maze_dm1': PROFILE_P1_MAZE,
    'p2_maze_m0m1': PROFILE_P2_MAZE,
}


def detect_doctrine(state, pid):
    """按己方存活阵容判断战术类型：mage / spear_cav / general。"""
    try:
        types = Counter(u.type_id for u in state.players[pid].alive_units)
    except Exception:
        return 'general'
    if types.get('mage', 0) >= 1:
        return 'mage'
    if types.get('spearman', 0) >= 1 and types.get('cavalry', 0) >= 1:
        return 'spear_cav'
    return 'general'


def profile_name_for(state, pid: int) -> str:
    """返回该局面应使用的档案名（仅己方阵容 + 先后手）。"""
    doctrine = detect_doctrine(state, pid)
    try:
        ipid = int(pid)
    except Exception:
        ipid = 1
    if doctrine == 'mage':
        return 'mountain_p1_m4' if ipid == 1 else 't045'
    if doctrine == 'spear_cav':
        return 'p1_maze_dm1' if ipid == 1 else 'p2_maze_m0m1'
    return 't045'


def weights_for_state(state, pid: int) -> dict:
    return dict(PROFILES.get(profile_name_for(state, pid), PROFILE_T045))
