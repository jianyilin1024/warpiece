#!/usr/bin/env python3
"""Render terrain preview JSON to PNG using the game's terrain palette."""
import json
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "docs", "images", "terrain-preview", "terrain-preview-data.json")
OUT = os.path.dirname(DATA)

PALETTE = {
    ("water", -2): "#1565C0",
    ("water", -1): "#42A5F5",
    ("plains", -1): "#2E7D32",
    ("plains", 0): "#388E3C",
    ("plains", 1): "#43A047",
    ("plains", 2): "#4CAF50",
    ("mountain", 1): "#757575",
    ("mountain", 2): "#616161",
    ("mountain", 3): "#424242",
}

def font(size, bold=False):
    names = [
        "C:/Windows/Fonts/msyh.ttc" if bold else "C:/Windows/Fonts/msyh.ttf",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/DejaVuSans.ttf",
        "DejaVuSans.ttf",
    ]
    for n in names:
        try:
            return ImageFont.truetype(n, size)
        except Exception:
            pass
    return ImageFont.load_default()


def draw_panel(draw, cells, x0, y0, cell=10):
    w = len(cells[0])
    h = len(cells)
    for y, row in enumerate(cells):
        for x, cell_data in enumerate(row):
            color = PALETTE.get((cell_data["terrain"], cell_data["height"]), "#ff00ff")
            draw.rectangle([x0 + x * cell, y0 + y * cell, x0 + (x + 1) * cell - 1, y0 + (y + 1) * cell - 1], fill=color)
    # grid
    for x in range(w + 1):
        draw.line([x0 + x * cell, y0, x0 + x * cell, y0 + h * cell], fill=(0, 0, 0, 45), width=1)
    for y in range(h + 1):
        draw.line([x0, y0 + y * cell, x0 + w * cell, y0 + y * cell], fill=(0, 0, 0, 45), width=1)
    draw.rectangle([x0, y0, x0 + w * cell, y0 + h * cell], outline="#0b0f18", width=2)


def render_variant(variant, path):
    cell = 10
    panel_w, panel_h = 50 * cell, 30 * cell
    gap = 18
    margin = 24
    title_h = 48
    seed_h = 24
    width = margin * 2 + panel_w * 3 + gap * 2
    height = margin * 2 + title_h + panel_h + seed_h
    img = Image.new("RGB", (width, height), "#111827")
    draw = ImageDraw.Draw(img, "RGBA")
    draw.text((margin, 12), variant["label"], font=font(20, True), fill="#f8fafc")
    for i, item in enumerate(variant["seeds"]):
        x = margin + i * (panel_w + gap)
        y = margin + title_h
        draw_panel(draw, item["cells"], x, y, cell)
        water_pct = item["stats"]["water"] / 15
        mountain_pct = item["stats"]["mountain"] / 15
        draw.text((x, y + panel_h + 4), f"seed {item['seed']}   水 {water_pct:.0f}% / 山 {mountain_pct:.0f}%", font=font(13), fill="#cbd5e1")
    img.save(path)
    print("saved", path)


def render_comparison(variants, seed_index, path):
    cell = 10
    panel_w, panel_h = 50 * cell, 30 * cell
    gap = 16
    margin = 20
    title_h = 36
    width = margin * 2 + panel_w * 2 + gap
    height = margin * 2 + (title_h + panel_h) * 2 + gap
    img = Image.new("RGB", (width, height), "#111827")
    draw = ImageDraw.Draw(img, "RGBA")
    for idx, variant in enumerate(variants):
        col = idx % 2
        row = idx // 2
        x = margin + col * (panel_w + gap)
        y = margin + row * (title_h + panel_h + gap)
        draw.text((x, y), variant["label"], font=font(16, True), fill="#f8fafc")
        item = variant["seeds"][seed_index]
        draw_panel(draw, item["cells"], x, y + 28, cell)
        draw.text((x + panel_w - 90, y), "seed " + str(item["seed"]), font=font(12), fill="#94a3b8")
    # legend
    legend_y = height - 68
    lx = margin
    for label, color in [("深水", "#1565C0"), ("浅水", "#42A5F5"), ("平原", "#388E3C"), ("高地", "#4CAF50"), ("山脉", "#616161")]:
        draw.rectangle([lx, legend_y, lx + 18, legend_y + 14], fill=color, outline="#0b0f18")
        draw.text((lx + 24, legend_y - 2), label, font=font(11), fill="#cbd5e1")
        lx += 24 + 78
    img.save(path)
    print("saved", path)


def main():
    with open(DATA, "r", encoding="utf-8") as f:
        payload = json.load(f)
    variants = payload["variants"]
    for i, v in enumerate(variants):
        render_variant(v, os.path.join(OUT, f"0{i + 1}-{v['key']}.png"))
    render_comparison(variants, 0, os.path.join(OUT, "00-comparison-seed.png"))


if __name__ == "__main__":
    main()
