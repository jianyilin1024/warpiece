"""把 .out/ui-preview/<screen>__<theme>.png 拼成对比图。

用法：python tools/ui_preview/compose_ui.py [sheet ...]
输出：docs/images/ui-preview/<sheet>.png
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
SRC = os.path.join(ROOT, '.out', 'ui-preview')
OUT = os.path.join(ROOT, 'docs', 'images', 'ui-preview')
os.makedirs(OUT, exist_ok=True)

THEMES = [
    ('current', '当前界面'),
    ('parchment', 'A 羊皮纸战争室'),
    ('obsidian', 'B 暗金石刻'),
    ('retro', 'C 像素街机'),
    ('glass', 'D 极简玻璃'),
]

# 每张对比图包含的界面（行）
SHEETS = {
    'ui-01-start': ['start-main', 'start-mode', 'start-lobby'],
    'ui-02-game': ['game-battle', 'game-deploy'],
    'ui-03-menus': ['start-modal', 'start-account', 'game-mode'],
    'ui-04-misc': ['game-loading', 'game-controls', 'bugs'],
    'ui-05-editors': ['editor-map', 'editor-campaign', 'editor-formation'],
    'ui-06-standalone': ['editor-map-standalone', 'editor-standalone'],
}

SCREEN_LABELS = {
    'start-main': '开始菜单',
    'start-mode': '游戏方式',
    'start-lobby': '在线大厅',
    'start-modal': '存档选择',
    'start-account': '账号面板',
    'game-loading': '加载界面',
    'game-mode': '模式选择',
    'game-deploy': '排兵布阵',
    'game-deploy-compact': '排兵布阵 · 紧凑',
    'game-battle': '战斗界面',
    'game-battle-compact': '战斗界面 · 紧凑',
    'game-controls': '操作说明',
    'bugs': '公共 BUG 板',
    'editor-map': '地图绘制',
    'editor-campaign': '关卡编辑器',
    'editor-formation': '阵型标注',
    'editor-map-standalone': '地图独立编辑器',
    'editor-standalone': '独立编辑器',
}

CELL_W, CELL_H = 620, 320
GAP = 10
LABEL_W = 132
HEAD_H = 80
ROW_LABEL_H = 30


def font(size, bold=False):
    for name in (('msyhbd.ttc', 'simhei.ttf') if bold else ('msyh.ttc', 'simsun.ttc')):
        p = os.path.join(r'C:\Windows\Fonts', name)
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def load(screen, theme):
    p = os.path.join(SRC, f'{screen}__{theme}.png')
    if not os.path.exists(p):
        return None
    im = Image.open(p).convert('RGB')
    # 截图 1915x989 → 等比缩放到 CELL_W 宽
    w, h = im.size
    nh = int(h * CELL_W / w)
    im = im.resize((CELL_W, min(nh, CELL_H)), Image.LANCZOS)
    if im.size[1] < CELL_H:
        canvas = Image.new('RGB', (CELL_W, CELL_H), '#0b0f17')
        canvas.paste(im, (0, 0))
        im = canvas
    return im


def build(sheet_name, screens):
    cols = len(THEMES)
    rows = len(screens)
    width = LABEL_W + cols * (CELL_W + GAP) + GAP
    height = HEAD_H + rows * (ROW_LABEL_H + CELL_H + GAP) + GAP
    canvas = Image.new('RGB', (width, height), '#0b0f17')
    d = ImageDraw.Draw(canvas)
    f_title = font(22, True)
    f_head = font(18, True)
    f_row = font(17, True)
    f_small = font(14)

    d.text((GAP, 14), '界面主题对比 · ' + ' / '.join(SCREEN_LABELS.get(s, s) for s in screens),
           fill='#e2e8f0', font=f_title)

    for c, (tid, tlabel) in enumerate(THEMES):
        x = LABEL_W + GAP + c * (CELL_W + GAP)
        d.text((x + 4, HEAD_H - 26), tlabel, fill='#fbbf24' if tid != 'current' else '#94a3b8', font=f_head)

    for r, screen in enumerate(screens):
        y0 = HEAD_H + r * (ROW_LABEL_H + CELL_H + GAP)
        d.text((GAP, y0 + ROW_LABEL_H + 8), SCREEN_LABELS.get(screen, screen), fill='#cbd5e1', font=f_row)
        for c, (tid, _) in enumerate(THEMES):
            x = LABEL_W + GAP + c * (CELL_W + GAP)
            im = load(screen, tid)
            y = y0 + ROW_LABEL_H
            if im is None:
                d.rectangle([x, y, x + CELL_W, y + CELL_H], outline='#334155', width=2)
                d.text((x + 12, y + 12), '缺少截图', fill='#64748b', font=f_small)
                continue
            canvas.paste(im, (x, y))
            d.rectangle([x, y, x + CELL_W, y + CELL_H], outline='#334155', width=2)

    out = os.path.join(OUT, sheet_name + '.png')
    canvas.save(out)
    print(out, canvas.size)


if __name__ == '__main__':
    import sys
    wanted = sys.argv[1:] or list(SHEETS)
    for name in wanted:
        if name in SHEETS:
            build(name, SHEETS[name])
        else:
            print('未知对比图：' + name)
