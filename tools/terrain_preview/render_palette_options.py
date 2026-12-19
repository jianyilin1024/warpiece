#!/usr/bin/env python3
"""Render plains-height palette options on the same 50x30 terrain sample."""
import json
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "docs", "images", "terrain-preview", "terrain-preview-data.json")
OUT = os.path.join(ROOT, "docs", "images", "terrain-preview")

CURRENT = {
    ("water", -2): "#1565C0", ("water", -1): "#42A5F5",
    ("plains", -1): "#2E7D32", ("plains", 0): "#388E3C", ("plains", 1): "#43A047", ("plains", 2): "#4CAF50",
    ("mountain", 1): "#757575", ("mountain", 2): "#616161", ("mountain", 3): "#424242",
}

PALETTE_A = {
    ("water", -2): "#1565C0", ("water", -1): "#42A5F5",
    ("plains", -1): "#1F5A2E", ("plains", 0): "#3F8F3F", ("plains", 1): "#8FB43A", ("plains", 2): "#C89B45",
    ("mountain", 1): "#8A8A8A", ("mountain", 2): "#666666", ("mountain", 3): "#444444",
}

PALETTE_B = {
    ("water", -2): "#1565C0", ("water", -1): "#42A5F5",
    ("plains", -1): "#0F4D2A", ("plains", 0): "#2E7D32", ("plains", 1): "#9CCB3B", ("plains", 2): "#E0B84A",
    ("mountain", 1): "#8A8A8A", ("mountain", 2): "#666666", ("mountain", 3): "#444444",
}

PALETTES = [
    ("现状：四档绿色", CURRENT, False),
    ("方案 A：自然海拔色", PALETTE_A, True),
    ("方案 B：高对比海拔色", PALETTE_B, True),
    ("方案 C：保留绿色 + 等高边缘", CURRENT, True),
]

def font(size, bold=False):
    for n in [
        "C:/Windows/Fonts/msyh.ttc" if bold else "C:/Windows/Fonts/msyh.ttf",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/DejaVuSans.ttf",
        "DejaVuSans.ttf",
    ]:
        try:
            return ImageFont.truetype(n, size)
        except Exception:
            pass
    return ImageFont.load_default()


def draw_map(draw, cells, x0, y0, palette, with_edges, cell=12):
    w = len(cells[0])
    mh = len(cells)
    for y, row in enumerate(cells):
        for x, cd in enumerate(row):
            color = palette.get((cd["terrain"], cd["height"]), "#ff00ff")
            x1 = x0 + x * cell
            y1 = y0 + y * cell
            draw.rectangle([x1, y1, x1 + cell - 1, y1 + cell - 1], fill=color)
    # height-step edges: light top / dark bottom + left/right edge
    if with_edges:
        for y, row in enumerate(cells):
            for x, cd in enumerate(row):
                x1 = x0 + x * cell
                y1 = y0 + y * cell
                h = cd["height"]
                # only for plains differences; water/mountain boundaries use dark outline
                if y > 0:
                    nh = cells[y - 1][x]["height"]
                    if h != nh:
                        color = "#e8f5b0" if h > nh else "#122016"
                        draw.line([x1, y1, x1 + cell - 1, y1], fill=color, width=2)
                if x > 0:
                    wh = cells[y][x - 1]["height"]
                    if h != wh:
                        color = "#dcedb0" if h > wh else "#122016"
                        draw.line([x1, y1, x1, y1 + cell - 1], fill=color, width=1)
    # grid lines
    for x in range(w + 1):
        draw.line([x0 + x * cell, y0, x0 + x * cell, y0 + mh * cell], fill=(0, 0, 0, 35), width=1)
    for y in range(mh + 1):
        draw.line([x0, y0 + y * cell, x0 + w * cell, y0 + y * cell], fill=(0, 0, 0, 35), width=1)
    draw.rectangle([x0, y0, x0 + w * cell, y0 + mh * cell], outline="#05080f", width=2)


def draw_legend(draw, x, y, palette, cell=12):
    entries = [("低地 -1", ("plains", -1)), ("平原 0", ("plains", 0)), ("高地 1", ("plains", 1)), ("丘陵 2", ("plains", 2))]
    lx = x
    for label, key in entries:
        draw.rectangle([lx, y, lx + 14, y + 12], fill=palette.get(key, "#f0f"), outline="#05080f")
        draw.text((lx + 20, y - 2), label, font=font(12), fill="#e5edf7")
        lx += 112


def main():
    with open(DATA, "r", encoding="utf-8") as f:
        payload = json.load(f)
    # 用 ridged 方案做比较，因为它同时有海、平原、山
    ridged = next(v for v in payload["variants"] if v["key"] == "ridged")
    cells = ridged["seeds"][0]["cells"]
    cell = 12
    panel_w, panel_h = 50 * cell, 30 * cell
    gap, margin, title_h, legend_h = 20, 26, 40, 34
    width = margin * 2 + panel_w * 2 + gap
    height = margin * 2 + (title_h + panel_h + legend_h) * 2 + gap
    img = Image.new("RGB", (width, height), "#0f172a")
    draw = ImageDraw.Draw(img, "RGBA")
    draw.text((margin, 10), "平原高度配色方案 · 同一张 50×30 地形（seed 20261213）", font=font(20, True), fill="#f8fafc")
    for i, (label, palette, edges) in enumerate(PALETTES):
        col, row = i % 2, i // 2
        x = margin + col * (panel_w + gap)
        y = margin + title_h + row * (title_h + panel_h + legend_h + gap)
        draw.text((x, y), label, font=font(16, True), fill="#f8fafc")
        draw_map(draw, cells, x, y + 28, palette, edges, cell)
        draw_legend(draw, x, y + 28 + panel_h + 8, palette, cell)
    img.save(os.path.join(OUT, "05-plains-height-palettes.png"))
    print("saved", os.path.join(OUT, "05-plains-height-palettes.png"))


if __name__ == "__main__":
    main()
