from PIL import Image, ImageDraw, ImageFont
import os

base = os.path.dirname(os.path.abspath(__file__))
root = os.path.abspath(os.path.join(base, '..', '..'))
out = os.path.join(root, 'docs', 'images', 'terrain-preview', '10-elephant-topdown.png')

side = Image.open(os.path.join(root, 'images', 'elephant_warrior.png')).convert('RGBA')
top1 = Image.open(os.path.join(root, 'images', 'elephant_warrior_top.png')).convert('RGBA')
top2 = Image.open(os.path.join(root, 'images', 'elephant_warrior_top_p2.png')).convert('RGBA')
down1 = top1.transpose(Image.Transpose.FLIP_TOP_BOTTOM)

items = [
    ('侧视（左右）', side),
    ('俯视·P1（蓝宝石）', top1),
    ('俯视·P2（橙宝石）', top2),
    ('俯视·朝下（P1 镜像）', down1),
]
scale = 5
w, h, gap = 200, 340, 20
canvas = Image.new('RGB', (gap + len(items) * (w + gap), h + 100), '#0f172a')
d = ImageDraw.Draw(canvas)
try:
    font = ImageFont.truetype(r'C:\Windows\Fonts\msyh.ttc', 18)
except Exception:
    font = ImageFont.load_default()
d.text((gap, 18), '象兵：侧视图 / 俯视图（顶甲+宝石、3 条固定带，朝下为垂直镜像）', fill='#e2e8f0', font=font)
for i, (label, im) in enumerate(items):
    target_w = min(w, im.width * scale)
    target_h = min(h, im.height * scale)
    scaled = im.resize((target_w, target_h), Image.Resampling.NEAREST)
    x = gap + i * (w + gap) + (w - target_w) // 2
    y = 68 + (h - target_h) // 2
    canvas.paste(scaled, (x, y), scaled)
    tw = d.textlength(label, font=font)
    d.text((gap + i * (w + gap) + (w - tw) / 2, 48), label, fill='#94a3b8', font=font)
canvas.save(out)
print(out, canvas.size)
