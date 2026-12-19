from PIL import Image, ImageDraw, ImageFont
import json
import os

W, H = 900, 540
gap = 24
margin = 24
header = 76
canvas = Image.new('RGB', (margin * 2 + W * 2 + gap, margin + header + H * 2 + gap + margin), '#0f172a')
draw = ImageDraw.Draw(canvas)
try:
    font_title = ImageFont.truetype(r'C:\Windows\Fonts\msyh.ttc', 34)
    font_label = ImageFont.truetype(r'C:\Windows\Fonts\msyhbd.ttc', 38)
except Exception:
    font_title = font_label = ImageFont.load_default()
draw.text((margin, margin - 4), '等高边缘宽度对比（同一张地图 · 32px 格子）', fill='#e2e8f0', font=font_title)

qa_dir = r'.out/qa/visible-2026-12-10'
raw_dir = r'.out/edge-widths'
use_qa = all(os.path.exists(os.path.join(qa_dir, f'edge-{w}.png')) for w in [3, 4, 5, 6])
meta = None if use_qa else json.load(open(os.path.join(raw_dir, 'meta.json'), encoding='utf-8'))

for i, pw in enumerate([3, 4, 5, 6]):
    if use_qa:
        # full 1848x989 screenshot；地图位于 (232,140)-(1226,850)
        im = Image.open(os.path.join(qa_dir, f'edge-{pw}.png')).convert('RGB').crop((232, 140, 1226, 850))
    else:
        raw = Image.open(os.path.join(raw_dir, f'raw-{pw}.png')).convert('RGB')
        scale = raw.width / meta['innerWidth']
        r = meta['rect']
        box = (
            max(0, int(round(r['x'] * scale)) - 4),
            max(0, int(round(r['y'] * scale)) - 4),
            min(raw.width, int(round((r['x'] + r['width']) * scale)) + 4),
            min(raw.height, int(round((r['y'] + r['height']) * scale)) + 4),
        )
        im = raw.crop(box)
    im = im.resize((W, H), Image.LANCZOS)
    x = margin + (i % 2) * (W + gap)
    y = margin + header + (i // 2) * (H + gap)
    canvas.paste(im, (x, y))
    draw.rectangle([x, y, x + W, y + H], outline='#475569', width=2)
    label = f'{pw}px'
    tw = draw.textlength(label, font=font_label)
    draw.rectangle([x + 12, y + 12, x + 12 + tw + 28, y + 12 + 56], fill='#0f172a', outline='#3b82f6', width=2)
    draw.text((x + 26, y + 17), label, fill='#ffffff', font=font_label)

out = r'docs/images/terrain-preview/08-edge-widths.png'
os.makedirs(os.path.dirname(out), exist_ok=True)
canvas.save(out)
print(out, canvas.size, 'source=QA' if use_qa else 'source=raw')
