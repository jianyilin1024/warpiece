# 金戈与风雷 · 游戏音效第二版

25 个动作与环境音采用新生成的拟音、合成层和混音，编码为单声道 44.1 kHz Ogg Vorbis。保留全部文件名、事件标识和音乐文件。床弩上弦与七帧动画对齐，时长 0.56 秒。

另附 1 个由甲靴起音裁短淡出的 0.09 秒派生轻点 `sfx/sfx_unit_select.ogg`：单击或框选单位使用它，放置单位仍使用 `sfx_unit_deploy.ogg`，两者不再混用。目录共 26 个 SFX（25 个 RC1 重制 + 1 个选中派生音）。

- 正式玩家从设置调整音量，第一次点击或按键后启用。静音会立即停止仍在播放的音效。
- 开发者可在音频调试面板逐个试听。音效映射见 `managers/audio_debug_manager.js`，正式播放见 `managers/audio_manager.js`。
- 公共事件在结算生效后发声。联机重连时单独收到历史结果不会补播。
- `catalog.json` 列出文件名与标称时长。`tests/audio_manager_visible_test.js` 在浏览器中核对文件摘要、解码结果、时长和峰值。

## 既有音乐

原有三首主版和三首循环版沿用项目原有来源说明，使用 Stable Audio 3 制作。原音乐的许可记录参见 `catalog.json`。
