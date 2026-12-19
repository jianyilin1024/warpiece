# 地形噪声预览工具

用于把“旧随机地图生成器”和 FastNoiseLite 方案生成同尺寸对比图。

## 依赖

- Node.js（读取 `map_editor/map_generator.js`，运行 `utils/FastNoiseLite.js`）
- Python 3 + Pillow（渲染 PNG）

## 用法

```bash
node tools/terrain_preview/generate_previews.js
python tools/terrain_preview/render_previews.py
python tools/terrain_preview/render_palette_options.py

# 3/4/5/6px 等高边缘对比（可见 Edge，同一张地图）
node tools/terrain_preview/render_edge_widths.js
python tools/terrain_preview/compose_edge_widths.py
```

输出到 `docs/images/terrain-preview/`：

- `00-comparison-seed.png`：同一 seed 下四种方案 2×2 对比
- `01-current.png`：旧随机生成器 × 3 seeds
- `02-fbm.png`：FastNoiseLite fBm × 3 seeds
- `03-warped.png`：fBm + domain warp × 3 seeds
- `04-ridged.png`：fBm + Ridged 山脉 × 3 seeds
- `05-plains-height-palettes.png`：平原四档高度配色方案对比
- `08-edge-widths.png`：历史对比图（3/4/5/6px 档位已按用户要求移除，现固定 3px；新图请跑 `render_edge_widths.js`）
- `09-edge-3px.png`：当前等高边缘固定 3px 实拍（`docs/images/terrain-preview/`）

## 说明

- 预览只比较高度/地形形状，不包含河流、湖泊、基地位置、连通性后处理。
- 颜色使用游戏 `CELL_TYPES` 调色板。
- 正式运行时使用 `utils/FastNoiseLite.js` + `utils/TerrainGenerator.js`；
  本目录只用于历史对比/调参，不参与游戏加载。
