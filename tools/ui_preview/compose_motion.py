"""把 .out/ui-preview/motion/start-*.jpg 合成 GIF 预览。"""
import glob
import os
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
FRAMES = os.path.join(ROOT, '.out', 'ui-preview', 'motion')
OUT = os.path.join(ROOT, 'docs', 'images', 'ui-preview', 'parchment-motion.gif')

files = sorted(glob.glob(os.path.join(FRAMES, 'start-*.jpg')))
if not files:
    raise SystemExit('没有帧文件，先运行 node tools/ui_preview/capture_motion.js')

W = 1000
frames = []
for f in files:
    im = Image.open(f).convert('RGB')
    h = int(im.height * W / im.width)
    frames.append(im.resize((W, h), Image.LANCZOS))

# 统一量化到 128 色，避免逐帧调色板跳动
pal = [f.quantize(colors=128, method=Image.Quantize.MEDIANCUT) for f in frames]
pal[0].save(OUT, save_all=True, append_images=pal[1:], duration=260, loop=0, optimize=True)
print(OUT, os.path.getsize(OUT), 'bytes', len(frames), 'frames')
