"""A 羊皮纸战争室 2.0 专题展示图（6 个关键界面）。"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
SRC = os.path.join(ROOT, '.out', 'ui-preview')
OUT = os.path.join(ROOT, 'docs', 'images', 'ui-preview', 'ui-07-parchment.png')

ITEMS = [
    ('start-main', '开始菜单：徽记 / 烫金流光 / 错峰入场 / 余烬氛围'),
    ('start-mode', '游戏方式：羊皮纸面板 + 深红烫印标题'),
    ('game-battle', '战斗界面：羊皮纸信息板 / 金环回合 / 地图角饰'),
    ('game-deploy', '排兵布阵：AI 战局桌面背景 + 暖光余烬'),
    ('game-loading', '加载界面：徽记悬浮 / 流光进度条'),
    ('start-lobby', '在线大厅：纸张质感 / 深红标题'),
]

COLS = 2
CELL_W, CELL_H = 900, 465
GAP = 16
LABEL_H = 36
HEAD_H = 74
PAD = 22


def font(size, bold=False):
    for name in (('msyhbd.ttc', 'simhei.ttf') if bold else ('msyh.ttc', 'simsun.ttc')):
        p = os.path.join(r'C:\Windows\Fonts', name)
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


rows = (len(ITEMS) + COLS - 1) // COLS
W = PAD * 2 + COLS * CELL_W + (COLS - 1) * GAP
H = HEAD_H + rows * (LABEL_H + CELL_H + GAP) + PAD
canvas = Image.new('RGB', (W, H), '#150e08')
d = ImageDraw.Draw(canvas)
d.text((PAD, 16), 'A 羊皮纸战争室 2.0 · 动态与细节', fill='#f4dc9d', font=font(28, True))
d.text((W - PAD - 300, 28), '执子落阵 · 以谋定天下', fill='#b79f77', font=font(17))

for i, (screen, label) in enumerate(ITEMS):
    col = i % COLS
    row = i // COLS
    x = PAD + col * (CELL_W + GAP)
    y = HEAD_H + row * (LABEL_H + CELL_H + GAP)
    d.text((x + 4, y + 8), label, fill='#e7d3aa', font=font(18, True))
    y += LABEL_H
    p = os.path.join(SRC, screen + '__parchment.png')
    if not os.path.exists(p):
        d.rectangle([x, y, x + CELL_W, y + CELL_H], outline='#4a3a26', width=2)
        d.text((x + 14, y + 14), '缺少截图', fill='#8a7555', font=font(15))
        continue
    im = Image.open(p).convert('RGB')
    im = im.resize((CELL_W, CELL_H), Image.LANCZOS)
    canvas.paste(im, (x, y))
    d.rectangle([x, y, x + CELL_W - 1, y + CELL_H - 1], outline='#5a3a1d', width=2)

canvas.save(OUT)
print(OUT, canvas.size)
