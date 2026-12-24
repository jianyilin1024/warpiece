# 音频素材说明 · 《羊皮纸与青铜战阵》

- 这31个 OGG 是 War Piece 首张本地原创原声的精选游戏版（3首主版 + 3首循环版 + 25枚音效）。
- 音效第二轮（2026-12-24晚）：新增14枚战斗/法术/部署音效；重做抽牌为柔声低通（重心7760→1597Hz）、火攻改为燃烧蔓延。旧 `sfx_card_draw_parchment.ogg`/`sfx_fire_spell.ogg`已删除。
- WAV母带、生成参数、固定种子、候选淘汰记录与试听页保存在本机 `E:\AI\stable-audio-3\outputs\war_piece_bard\`（不随公开仓库分发）。
- 生成模型：Stable Audio 3 Medium + Small-SFX，本地推理。权重适用 Stability AI Community License；公开发行/商用前按模型目录 LICENSE 核对署名与门槛。
- `catalog.json` 是游戏内 AudioDebug 的静态索引；实际音效轨为 `music/*.ogg`、`sfx/*.ogg`。
- 设置 → 音频调试（仅开发者账号）：只影响当前浏览器本地试听，不写存档、不发网络/权威 intent。
