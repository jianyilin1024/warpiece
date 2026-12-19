"""紧凑模式对比图：A 羊皮纸下 标准 vs 紧凑（排兵布阵 / 战斗界面）。"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
SRC = os.path.join(ROOT, '.out', 'ui-preview')
OUT = os.path.join(ROOT, 'docs', 'images', 'ui-preview', 'ui-08-compact.png')

ROWS = [
    ('排兵布阵', 'game-deploy', 'game-deploy-compact'),
    ('战斗界面', 'game-battle', 'game-battle-compact'),
]
COLS = [('game-deploy', '标准布局'), ('game-deploy-compact', '紧凑布局（H）')]
CELL_W, CELL_H = 900, 465
GAP = 14
LABEL_H = 34
HEAD_H = 108
PAD = 20


def font(size, bold=False):
    for name in (('msyhbd.ttc', 'simhei.ttf') if bold else ('msyh.ttc', 'simsun.ttc')):
        p = os.path.join(r'C:\Windows\Fonts', name)
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


W = PAD * 2 + 2 * CELL_W + GAP
H = HEAD_H + len(ROWS) * (LABEL_H + CELL_H + GAP)
canvas = Image.new('RGB', (W, H), '#150e08')
d = ImageDraw.Draw(canvas)
d.text((PAD, 14), '紧凑模式对比 · A 羊皮纸战争室', fill='#f4dc9d', font=font(28, True))
d.text((PAD, 56), '按 H 或顶栏「紧凑」按钮开启：顶栏/面板/单位信息/建筑/卡牌/状态区全部贴近，地图获得更多空间', fill='#b79f77', font=font(15))

for c, (sid, label) in enumerate(COLS):
    x = PAD + c * (CELL_W + GAP)
    d.text((x + 4, HEAD_H - 30), label, fill='#e7d3aa', font=font(19, True))

for r, (rowLabel, normalId, compactId) in enumerate(ROWS):
    y0 = HEAD_H + r * (LABEL_H + CELL_H + GAP)
    d.text((PAD, y0 + 6), rowLabel, fill='#c9b58e', font=font(17, True))
    for c, sid in enumerate([normalId, compactId]):
        x = PAD + c * (CELL_W + GAP)
        y = y0 + LABEL_H
        p = os.path.join(SRC, sid + '__parchment.png')
        if not os.path.exists(p):
            d.rectangle([x, y, x + CELL_W, y + CELL_H], outline='#4a3a26', width=2)
            d.text((x + 14, y + 14), '缺少截图 ' + sid, fill='#8a7555', font=font(15))
            continue
        im = Image.open(p).convert('RGB').resize((CELL_W, CELL_H), Image.LANCZOS)
        canvas.paste(im, (x, y))
        d.rectangle([x, y, x + CELL_W - 1, y + CELL_H - 1], outline='#5a3a1d', width=2)

canvas.save(OUT)
print(OUT, canvas.size)
