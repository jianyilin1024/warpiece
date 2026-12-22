# -*- coding: utf-8 -*-
"""3.0 大更新美术素材：军旗 / 城墙 / 箭塔（Pillow 自绘）。
运行: python tools/bigupdate_art.py
"""
from PIL import Image, ImageDraw, ImageFilter
import math, os, random

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'images', 'structures')
os.makedirs(OUT, exist_ok=True)
random.seed(20261222)

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))

def canvas(w, h, scale=2):
    return Image.new('RGBA', (w * scale, h * scale), (0, 0, 0, 0)), scale

def down(img, w, h):
    return img.resize((w, h), Image.LANCZOS)

def rr(d, box, r, fill, outline=None, width=1):
    d.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)

def draw_banner(w, h, horizontal=True, player=1):
    S = 3
    img = Image.new('RGBA', (w * S, h * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    W, H = w * S, h * S
    cloth_dark = (62, 105, 190, 255) if player == 1 else (176, 56, 62, 255)
    cloth = (86, 146, 236, 255) if player == 1 else (226, 82, 88, 255)
    cloth_hi = (156, 200, 255, 255) if player == 1 else (255, 168, 148, 255)
    gold = (233, 190, 86, 255)
    gold_hi = (255, 232, 150, 255)
    wood = (118, 78, 44, 255)
    wood_hi = (168, 118, 68, 255)
    if horizontal:
        # 3:1 画布：旗杆在左，旗面向右飘
        pole_x = int(W * 0.16)
        d.rectangle([pole_x - 9 * S // 2, 10 * S, pole_x + 9 * S // 2, H - 10 * S], fill=wood, outline=(58, 38, 22, 255), width=2 * S)
        d.rectangle([pole_x - 3 * S, 14 * S, pole_x + 2 * S, H - 14 * S], fill=wood_hi)
        # 金色杆顶
        d.ellipse([pole_x - 16 * S, 4 * S, pole_x + 16 * S, 34 * S], fill=gold, outline=(98, 68, 24, 255), width=2 * S)
        d.ellipse([pole_x - 7 * S, 10 * S, pole_x + 7 * S, 24 * S], fill=gold_hi)
        # 旗面：波浪多边形
        x0, x1 = pole_x + 8 * S, W - 10 * S
        top, bot = int(H * 0.13), int(H * 0.84)
        pts_top = []
        pts_bot = []
        n = 16
        for i in range(n + 1):
            t = i / n
            x = x0 + (x1 - x0) * t
            wave = math.sin(t * math.pi * 2.4) * H * 0.035
            pts_top.append((x, top + wave))
            pts_bot.append((x, bot + wave * 0.7))
        poly = pts_top + list(reversed(pts_bot))
        d.polygon(poly, fill=cloth_dark)
        # 内层亮面
        inner = [(x, y + (bot - top) * 0.12 if idx < len(pts_top) else y) for idx, (x, y) in enumerate(poly)]
        d.polygon([(x0 + 10 * S, top + 10 * S), (x1 - 6 * S, top + 12 * S + math.sin(2.4 * math.pi) * H * 0.03),
                   (x1 - 6 * S, bot - 20 * S + math.sin(2.4 * math.pi) * H * 0.02), (x0 + 10 * S, bot - 10 * S)], fill=cloth)
        # 高光褶皱
        for i in range(5):
            t = 0.12 + i * 0.17
            x = x0 + (x1 - x0) * t
            d.line([(x, top + 18 * S), (x + 8 * S, bot - 20 * S)], fill=cloth_hi, width=2 * S)
        # 金边
        d.line(pts_top, fill=gold, width=3 * S, joint='curve')
        d.line(pts_bot, fill=gold, width=3 * S, joint='curve')
        # 中央徽记：菱形 + 剑/星
        cx = (x0 + x1) * 0.52
        cy = (top + bot) * 0.5
        d.ellipse([cx - 44 * S, cy - 44 * S, cx + 44 * S, cy + 44 * S], fill=(36, 52, 86, 190), outline=gold, width=3 * S)
        d.polygon([(cx, cy - 34 * S), (cx + 28 * S, cy), (cx, cy + 34 * S), (cx - 28 * S, cy)], fill=gold)
        d.polygon([(cx, cy - 22 * S), (cx + 16 * S, cy), (cx, cy + 22 * S), (cx - 16 * S, cy)], fill=(250, 244, 200, 255))
        d.line([(cx, cy - 24 * S), (cx, cy + 26 * S)], fill=(86, 56, 24, 255), width=2 * S)
        d.line([(cx - 12 * S, cy - 8 * S), (cx + 12 * S, cy - 8 * S)], fill=(86, 56, 24, 255), width=2 * S)
        # 底部穗子
        for i in range(11):
            x = x0 + 14 * S + i * (x1 - x0 - 28 * S) / 10
            d.line([(x, bot - 2 * S), (x + 2 * S, bot + 12 * S + (i % 2) * 5 * S)], fill=gold, width=2 * S)
    else:
        # 1:3 竖旗：顶部横杆 + 下垂旗面
        pole_y = int(H * 0.14)
        d.rectangle([12 * S, pole_y - 5 * S, W - 12 * S, pole_y + 5 * S], fill=wood, outline=(58, 38, 22, 255), width=2 * S)
        d.rectangle([14 * S, pole_y - 2 * S, W - 14 * S, pole_y + 1 * S], fill=wood_hi)
        d.polygon([(W // 2 - 14 * S, 6 * S), (W // 2 + 14 * S, 6 * S), (W // 2, 28 * S)], fill=gold, outline=(98, 68, 24, 255))
        d.ellipse([W // 2 - 9 * S, 8 * S, W // 2 + 9 * S, 22 * S], fill=gold_hi)
        x0, x1 = int(W * 0.17), int(W * 0.83)
        top = pole_y + 8 * S
        bot = H - 14 * S
        pts_l, pts_r = [], []
        n = 16
        for i in range(n + 1):
            t = i / n
            y = top + (bot - top) * t
            wave = math.sin(t * math.pi * 2.4) * W * 0.035
            pts_l.append((x0 + wave, y))
            pts_r.append((x1 + wave * 0.7, y))
        poly = pts_l + list(reversed(pts_r))
        d.polygon(poly, fill=cloth_dark)
        d.polygon([(x0 + 8 * S, top + 8 * S), (x1 - 8 * S, top + 8 * S), (x1 - 8 * S + 8 * S, bot - 16 * S), (x0 + 8 * S, bot - 16 * S)], fill=cloth)
        for i in range(4):
            t = 0.12 + i * 0.22
            y = top + (bot - top) * t
            d.line([(x0 + 14 * S, y), (x1 - 14 * S, y + 8 * S)], fill=cloth_hi, width=2 * S)
        d.line(pts_l, fill=gold, width=3 * S, joint='curve')
        d.line(pts_r, fill=gold, width=3 * S, joint='curve')
        cx, cy = W * 0.5, (top + bot) * 0.5
        d.ellipse([cx - 44 * S, cy - 44 * S, cx + 44 * S, cy + 44 * S], fill=(36, 52, 86, 190), outline=gold, width=3 * S)
        d.polygon([(cx, cy - 32 * S), (cx + 26 * S, cy), (cx, cy + 32 * S), (cx - 26 * S, cy)], fill=gold)
        d.polygon([(cx, cy - 20 * S), (cx + 15 * S, cy), (cx, cy + 20 * S), (cx - 15 * S, cy)], fill=(250, 244, 200, 255))
        for i in range(7):
            x = x0 + 14 * S + i * (x1 - x0 - 28 * S) / 6
            d.line([(x, bot - 2 * S), (x + 2 * S, bot + 10 * S + (i % 2) * 4 * S)], fill=gold, width=2 * S)
    return down(img, w, h)

def draw_wall(w, h, horizontal=True):
    S = 2
    img = Image.new('RGBA', (w * S, h * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    W, H = w * S, h * S
    stone = (146, 147, 152, 255)
    stone_hi = (190, 190, 196, 255)
    stone_dk = (88, 90, 98, 255)
    mortar = (56, 58, 66, 255)
    if horizontal:
        body = [18, 42, W - 18, H - 18]
        rr(d, body, 6, stone_dk, outline=(34, 36, 42, 255), width=3)
        rr(d, [body[0] + 4, body[1] + 4, body[2] - 4, body[3] - 14], 4, stone)
        # 砖块纹理
        bh = (body[3] - body[1]) // 4
        for row in range(4):
            y = body[1] + 6 + row * bh
            offset = 0 if row % 2 == 0 else 36
            for x in range(body[0] + 6 + offset, body[2] - 8, 64):
                d.line([(x, y), (x, y + bh - 4)], fill=mortar, width=2)
            d.line([(body[0] + 6, y + bh - 2), (body[2] - 6, y + bh - 2)], fill=mortar, width=2)
            # 高光
            d.line([(body[0] + 10, y + 4), (body[2] - 16, y + 4)], fill=stone_hi, width=2)
        # 城垛
        for i in range(8):
            x = body[0] + 12 + i * (body[2] - body[0] - 30) / 7
            rr(d, [x, 14, x + 28, 52], 3, stone_hi, outline=stone_dk, width=2)
            d.line([(x + 6, 18), (x + 6, 46)], fill=(218, 218, 224, 255), width=2)
        # 入口端：左侧石拱门（或阶梯）
        rr(d, [body[0] - 2, H - 78, body[0] + 56, H - 16], 8, (74, 60, 48, 255), outline=(30, 24, 20, 255), width=3)
        rr(d, [body[0] + 8, H - 66, body[0] + 46, H - 16], 6, (152, 118, 78, 255), outline=(54, 40, 26, 255), width=2)
        for yy in range(H - 62, H - 18, 10):
            d.line([(body[0] + 12, yy), (body[0] + 42, yy)], fill=(112, 82, 52, 255), width=2)
        # 草与磨损
        for i in range(20):
            x = random.randint(body[0] + 50, body[2] - 10)
            y = random.randint(body[1] + 20, body[3] - 18)
            d.ellipse([x, y, x + 5, y + 3], fill=(116, 118, 122, 255))
    else:
        body = [24, 18, W - 18, H - 18]
        rr(d, body, 6, stone_dk, outline=(34, 36, 42, 255), width=3)
        rr(d, [body[0] + 4, body[1] + 4, body[2] - 14, body[3] - 4], 4, stone)
        bw = (body[2] - body[0]) // 4
        for col in range(4):
            x = body[0] + 6 + col * bw
            offset = 0 if col % 2 == 0 else 36
            for y in range(body[1] + 6 + offset, body[3] - 8, 64):
                d.line([(x, y), (x + bw - 4, y)], fill=mortar, width=2)
            d.line([(x + bw - 2, body[1] + 8), (x + bw - 2, body[3] - 12)], fill=mortar, width=2)
            d.line([(x + 4, body[1] + 10), (x + 4, body[3] - 16)], fill=stone_hi, width=2)
        for i in range(8):
            y = body[1] + 12 + i * (body[3] - body[1] - 30) / 7
            rr(d, [14, y, 52, y + 28], 3, stone_hi, outline=stone_dk, width=2)
        # 入口端：顶部
        rr(d, [W - 78, body[1] - 2, W - 16, body[1] + 56], 8, (74, 60, 48, 255), outline=(30, 24, 20, 255), width=3)
        rr(d, [W - 66, body[1] + 8, W - 16, body[1] + 46], 6, (152, 118, 78, 255), outline=(54, 40, 26, 255), width=2)
        for xx in range(W - 62, W - 18, 10):
            d.line([(xx, body[1] + 12), (xx, body[1] + 42)], fill=(112, 82, 52, 255), width=2)
    return down(img, w, h)

def draw_tower(w=240, h=240):
    S = 3
    img = Image.new('RGBA', (w * S, h * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    W, H = w * S, h * S
    stone = (140, 142, 150, 255)
    stone_hi = (190, 190, 198, 255)
    stone_dk = (86, 88, 98, 255)
    wood = (122, 80, 44, 255)
    wood_hi = (172, 120, 68, 255)
    # 阴影
    d.ellipse([20 * S, H - 70 * S, W - 20 * S, H - 8 * S], fill=(0, 0, 0, 90))
    # 底座
    rr(d, [38 * S, H - 88 * S, W - 38 * S, H - 34 * S], 12 * S, stone_dk, outline=(30, 32, 38, 255), width=3 * S)
    rr(d, [46 * S, H - 82 * S, W - 46 * S, H - 44 * S], 8 * S, stone)
    # 塔身
    body = [58 * S, 78 * S, W - 58 * S, H - 62 * S]
    rr(d, body, 8 * S, stone_dk, outline=(30, 32, 38, 255), width=3 * S)
    rr(d, [body[0] + 6 * S, body[1] + 6 * S, body[2] - 6 * S, body[3] - 8 * S], 5 * S, stone)
    # 木梁
    for yy in (body[1] + 18 * S, body[1] + 76 * S, body[1] + 134 * S):
        rr(d, [body[0] + 4 * S, yy, body[2] - 4 * S, yy + 12 * S], 3 * S, wood, outline=(58, 38, 22, 255), width=2 * S)
        d.line([(body[0] + 10 * S, yy + 3 * S), (body[2] - 14 * S, yy + 3 * S)], fill=wood_hi, width=2 * S)
    # 石缝
    for yy in range(body[1] + 38 * S, body[3] - 20 * S, 30 * S):
        for xx in range(body[0] + 22 * S, body[2] - 20 * S, 38 * S):
            d.line([(xx, yy), (xx + 18 * S, yy)], fill=(76, 78, 86, 255), width=2 * S)
    # 箭窗
    for xx in (W // 2 - 40 * S, W // 2 + 18 * S):
        rr(d, [xx, body[1] + 32 * S, xx + 22 * S, body[1] + 74 * S], 6 * S, (26, 22, 20, 255), outline=(156, 110, 56, 255), width=2 * S)
        d.rectangle([xx + 8 * S, body[1] + 38 * S, xx + 14 * S, body[1] + 68 * S], fill=(220, 180, 90, 255))
    # 顶部平台 + 城垛
    rr(d, [42 * S, 50 * S, W - 42 * S, 94 * S], 8 * S, stone_hi, outline=(38, 40, 46, 255), width=3 * S)
    for i in range(5):
        x = 48 * S + i * 31 * S
        rr(d, [x, 34 * S, x + 22 * S, 62 * S], 3 * S, stone_hi, outline=stone_dk, width=2 * S)
    # 屋顶/瞭望棚
    d.polygon([(W // 2, 12 * S), (W - 78 * S, 52 * S), (78 * S, 52 * S)], fill=(146, 66, 54, 255), outline=(60, 28, 24, 255))
    d.line([(W // 2, 14 * S), (W // 2, 52 * S)], fill=(246, 200, 110, 255), width=3 * S)
    d.line([(W // 2 - 52 * S, 46 * S), (W // 2 + 52 * S, 46 * S)], fill=(246, 200, 110, 255), width=3 * S)
    # 小旗
    d.rectangle([W // 2 - 2 * S, 0, W // 2 + 3 * S, 28 * S], fill=wood)
    d.polygon([(W // 2 + 3 * S, 4 * S), (W // 2 + 40 * S, 12 * S), (W // 2 + 3 * S, 22 * S)], fill=(236, 196, 88, 255), outline=(92, 62, 24, 255))
    return down(img, w, h)

def icon_from(path, size=128):
    im = Image.open(path).convert('RGBA')
    im.thumbnail((size, size), Image.LANCZOS)
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.alpha_composite(im, ((size - im.width) // 2, (size - im.height) // 2))
    out.save(os.path.join(OUT, 'banner_icon.png'))

if __name__ == '__main__':
    b1h = draw_banner(360, 120, True, 1); b1h.save(os.path.join(OUT, 'banner_horizontal_p1.png'))
    b2h = draw_banner(360, 120, True, 2); b2h.save(os.path.join(OUT, 'banner_horizontal_p2.png'))
    b1v = draw_banner(120, 360, False, 1); b1v.save(os.path.join(OUT, 'banner_vertical_p1.png'))
    b2v = draw_banner(120, 360, False, 2); b2v.save(os.path.join(OUT, 'banner_vertical_p2.png'))
    draw_wall(480, 120, True).save(os.path.join(OUT, 'wall_horizontal.png'))
    draw_wall(120, 480, False).save(os.path.join(OUT, 'wall_vertical.png'))
    draw_tower(240, 240).save(os.path.join(OUT, 'arrow_tower.png'))
    icon_from(os.path.join(OUT, 'banner_horizontal_p1.png'))
    print('art generated:', sorted(os.listdir(OUT)))
