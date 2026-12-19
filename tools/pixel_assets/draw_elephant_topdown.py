"""绘制象兵俯视图（朝上，玩家1/玩家2 各一张；朝下由游戏内垂直镜像）。

尺寸 30×61。参考 images/elephant_warrior.png：
- 头顶黄色护具 + 阵营宝石（P1 蓝 / P2 橙）
- 橙色鞍毯 + 金边 + 3 条固定带
- 大耳朵、前伸象鼻、白色象牙
"""
import os
from PIL import Image, ImageDraw

OUT = 'images'
OUTLINE = (5, 5, 5, 255)
DARK = (27, 15, 27, 255)
BODY = (113, 125, 146, 255)
HIGHLIGHT = (139, 142, 160, 255)
SHADOW = (76, 71, 96, 255)
BLANKET = (224, 124, 47, 255)
BLANKET_DARK = (178, 66, 49, 255)
GOLD = (254, 211, 35, 255)
GOLD_DARK = (244, 179, 32, 255)
TUSK = (248, 235, 200, 255)
FOOT = (186, 179, 195, 255)
P1_GEM = (37, 130, 170, 255)
P2_GEM = (240, 138, 36, 255)
CLEAR = (0, 0, 0, 0)


def draw_top(player=1):
    gem = P1_GEM if player == 1 else P2_GEM
    im = Image.new('RGBA', (30, 61), CLEAR)
    d = ImageDraw.Draw(im)

    # 身体（俯视：前宽后窄）
    d.ellipse([2, 17, 28, 58], fill=OUTLINE)
    d.ellipse([3, 18, 27, 56], fill=BODY)
    d.ellipse([5, 20, 13, 53], fill=HIGHLIGHT)
    d.ellipse([19, 21, 26, 54], fill=SHADOW)

    # 尾巴
    d.rectangle([14, 55, 16, 60], fill=OUTLINE)
    d.rectangle([15, 56, 15, 59], fill=DARK)

    # 大耳朵（头两侧，向外展开）
    d.ellipse([-2, 9, 12, 33], fill=OUTLINE)
    d.ellipse([-1, 10, 11, 31], fill=BODY)
    d.ellipse([1, 12, 8, 27], fill=HIGHLIGHT)
    d.ellipse([18, 9, 32, 33], fill=OUTLINE)
    d.ellipse([19, 10, 31, 31], fill=BODY)
    d.ellipse([22, 12, 29, 27], fill=SHADOW)

    # 头（宽大圆润）
    d.ellipse([7, 4, 23, 25], fill=OUTLINE)
    d.ellipse([8, 5, 22, 24], fill=BODY)
    d.ellipse([9, 8, 14, 22], fill=HIGHLIGHT)
    d.ellipse([19, 8, 22, 23], fill=SHADOW)

    # 眼睛
    d.rectangle([9, 16, 10, 18], fill=DARK)
    d.rectangle([20, 16, 21, 18], fill=DARK)

    # 白色象牙：从脸颊两侧向前外弯（较粗）
    d.line([(9, 19), (6, 15), (3, 11)], fill=OUTLINE, width=4)
    d.line([(9, 19), (6, 15), (3, 11)], fill=TUSK, width=2)
    d.line([(21, 19), (24, 15), (27, 11)], fill=OUTLINE, width=4)
    d.line([(21, 19), (24, 15), (27, 11)], fill=TUSK, width=2)

    # 象鼻：粗壮地从额头前缘伸出，向上并略向左卷
    d.line([(15, 9), (15, 5), (14, 2), (11, 1)], fill=OUTLINE, width=8)
    d.line([(15, 9), (15, 5), (14, 2), (11, 1)], fill=BODY, width=6)
    d.line([(14, 6), (13, 3)], fill=HIGHLIGHT, width=2)
    d.ellipse([7, 0, 14, 5], fill=OUTLINE)
    d.ellipse([8, 1, 13, 4], fill=BODY)
    d.rectangle([14, 5, 17, 6], fill=DARK)

    # 头顶黄色护具（小甲片，位于头顶后部）+ 阵营宝石；露出灰色头部
    d.rectangle([10, 9, 20, 14], fill=OUTLINE)
    d.rectangle([11, 10, 19, 13], fill=GOLD)
    d.rectangle([11, 10, 19, 10], fill=GOLD_DARK)
    d.rectangle([11, 13, 19, 13], fill=GOLD_DARK)
    d.rectangle([12, 11, 12, 12], fill=(255, 240, 150, 255))
    d.ellipse([13, 9, 17, 14], fill=OUTLINE)
    d.ellipse([14, 10, 16, 13], fill=gem)
    d.rectangle([15, 11, 15, 11], fill=(255, 255, 255, 230))

    # 鞍毯：橙底金边
    d.rounded_rectangle([8, 28, 22, 43], radius=2, fill=OUTLINE)
    d.rounded_rectangle([9, 29, 21, 42], radius=1, fill=BLANKET)
    d.rectangle([10, 30, 20, 30], fill=GOLD)
    d.rectangle([10, 41, 20, 41], fill=GOLD)

    # 3 条固定带：横跨象身，压住鞍毯（每条 3px，含描边）
    for sy in (31, 35, 39):
        d.rectangle([3, sy, 27, sy + 2], fill=OUTLINE)
        d.rectangle([4, sy + 1, 26, sy + 1], fill=BLANKET_DARK)
        d.rectangle([6, sy + 1, 8, sy + 1], fill=GOLD_DARK)
        d.rectangle([22, sy + 1, 24, sy + 1], fill=GOLD_DARK)
        d.rectangle([14, sy, 16, sy + 2], fill=GOLD)
        d.rectangle([15, sy + 1, 15, sy + 1], fill=GOLD_DARK)

    # 两侧露出的脚
    for x in (0, 25):
        d.rectangle([x, 44, x + 4, 54], fill=OUTLINE)
        d.rectangle([x + 1, 45, x + 3, 52], fill=SHADOW)
        d.rectangle([x + 1, 51, x + 3, 53], fill=FOOT)

    return im


for player, name in ((1, 'elephant_warrior_top.png'), (2, 'elephant_warrior_top_p2.png')):
    draw_top(player).save(os.path.join(OUT, name))
    print('saved', name)
