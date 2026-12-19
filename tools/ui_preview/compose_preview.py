"""一次性预览：把已截到的 4 套主题（开始菜单 + 战斗界面）拼成一张图。"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
SRC = os.path.join(ROOT, '.out', 'ui-preview')
OUT = os.path.join(ROOT, 'docs', 'images', 'ui-preview', 'ui-00-preview.png')
os.makedirs(os.path.dirname(OUT), exist_ok=True)

THEMES = [('parchment', 'A 羊皮纸战争室'), ('obsidian', 'B 暗金石刻'), ('retro', 'C 像素街机'), ('glass', 'D 极简玻璃')]
SCREENS = [('start-main', '开始菜单'), ('game-battle', '战斗界面')]
CELL_W, CELL_H, GAP, LABEL_W, HEAD_H, ROW_H = 640, 330, 10, 96, 72, 28


def font(size, bold=False):
    for name in (('msyhbd.ttc', 'simhei.ttf') if bold else ('msyh.ttc', 'simsun.ttc')):
        p = os.path.join(r'C:\Windows\Fonts', name)
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


cols, rows = len(THEMES), len(SCREENS)
W = LABEL_W + cols * (CELL_W + GAP) + GAP
H = HEAD_H + rows * (ROW_H + CELL_H + GAP) + GAP
canvas = Image.new('RGB', (W, H), '#0b0f17')
d = ImageDraw.Draw(canvas)
d.text((GAP, 8), '界面主题预览（已截到的 4 套）', fill='#e2e8f0', font=font(22, True))
for c, (tid, label) in enumerate(THEMES):
    d.text((LABEL_W + GAP + c * (CELL_W + GAP) + 4, HEAD_H - 30), label, fill='#fbbf24', font=font(18, True))
for r, (sid, slabel) in enumerate(SCREENS):
    y0 = HEAD_H + r * (ROW_H + CELL_H + GAP)
    d.text((GAP, y0 + ROW_H + 8), slabel, fill='#cbd5e1', font=font(17, True))
    for c, (tid, _) in enumerate(THEMES):
        x = LABEL_W + GAP + c * (CELL_W + GAP)
        y = y0 + ROW_H
        p = os.path.join(SRC, f'{sid}__{tid}.png')
        if not os.path.exists(p):
            d.rectangle([x, y, x + CELL_W, y + CELL_H], outline='#334155', width=2)
            d.text((x + 12, y + 12), '缺少截图', fill='#64748b', font=font(14))
            continue
        im = Image.open(p).convert('RGB')
        w, h = im.size
        im = im.resize((CELL_W, min(int(h * CELL_W / w), CELL_H)), Image.LANCZOS)
        canvas.paste(im, (x, y))
        d.rectangle([x, y, x + CELL_W, y + CELL_H], outline='#334155', width=2)
canvas.save(OUT)
print(OUT, canvas.size)
