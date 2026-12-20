/* 列王征阵·RTS — Canvas 渲染器 (像素风, 复用 images/ 资产)
 * 常驻显示所有单位攻击范围 (规则八); 移动/攻击/装填动画; 阵型光环; 采矿进度。
 */
'use strict';

const SPRITE_MAP = {
    civilian: ['player_1_civilian.png', 'player_2_civilian.png'],
    strong_civilian: ['player_1_strong_civilian.png', 'player_2_strong_civilian.png'],
    swift_civilian: ['player_1_swift_civilian.png', 'player_2_swift_civilian.png'],
    thrower_civilian: ['player_1_thrower_flash/player_1_thrower_1.png', 'player_2_thrower_flash/player_2_thrower_1.png'],
    mage: ['player_1_magician.png', 'player_2_magician.png'],
    healer: ['player_1_curer.png', 'player_2_curer.png'],
    elephant_warrior: ['elephant_warrior.png', 'elephant_warrior.png'],
    ballista: ['ballista/ballista_base.png', 'ballista/ballista_base.png'],
    generic: ['player_1_unit.png', 'player_2_unit.png']
};

// 多层精灵表 (学习 utils/unit_renderer.js 的叠加渲染: 底座 + 盔甲层 + 武器层)
// base: 底座图(按玩家); layers: 盔甲/盾叠加层; weapon: 武器层; flash: 攻击闪光; knight: 4 向方向图; ballista: 底座+弩弓
const SPRITES = {
    civilian:          { base: p => `player_${p}_civilian.png` },
    strong_civilian:   { base: p => `player_${p}_strong_civilian.png` },
    swift_civilian:    { base: p => `player_${p}_swift_civilian.png` },
    thrower_civilian:  { base: p => `player_${p}_thrower_flash/player_${p}_thrower_1.png` },
    mage:              { base: p => `player_${p}_magician.png` },
    healer:            { base: p => `player_${p}_curer.png` },
    elephant_warrior:  { base: p => p === 1 ? 'elephant_warrior.png' : 'elephant_warrior_2.png' },
    axe_warrior:       { base: p => `player_${p}_unit.png`, layers: ['armor and weapon/armor.png'], weapon: 'armor and weapon/axe.png' },
    armor_destroyer:   { base: p => `player_${p}_unit.png`, layers: ['armor and weapon/ArmorDestroyer.png'] },
    sword_warrior:     { base: p => `player_${p}_unit.png`, layers: ['armor and weapon/armor.png'], weapon: 'armor and weapon/sword.png' },
    spearman:          { base: p => `player_${p}_unit.png`, layers: ['armor and weapon/armor.png'], weapon: 'armor and weapon/spear.png' },
    shield_bearer:     { base: p => `player_${p}_unit.png`, layers: ['armor and weapon/armor.png', 'armor and weapon/shields/shield.png'], layerRot: [0, -45] },
    strongman:         { base: p => `player_${p}_unit.png`, weapon: 'armor and weapon/flagstaff.png', scale: 1.2 },
    archer:            { base: p => `player_${p}_unit.png`, bow: 'armor and weapon/bow_flash/bow_flash_0.png' },
    crossbowman:       { base: p => `player_${p}_unit.png`, bow: 'armor and weapon/crossbow_flash/crossbow_1.png' },
    cavalry:           { base: p => `player_${p}_unit.png`, layers: ['armor and weapon/knight_armor.png'], weapon: 'armor and weapon/machete.png' },
    knight_apprentice: { base: p => `player_${p}_unit.png`, layers: ['armor and weapon/armor.png'], weapon: 'armor and weapon/lance.png', weaponRot: 45 },
    knight:            { knight: true },
    ballista:          { ballista: true },
    generic:           { base: p => `player_${p}_unit.png` }
};

// 骑士方向图: dir → 主方向图 (主游戏 armor and weapon/knights/)
const KNIGHT_DIR = { 0: 'up', 1: 'up', 2: 'right', 3: 'right', 4: 'down', 5: 'down', 6: 'left', 7: 'left' };
const DIRS8 = [[-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1]];

// 武器像素叠加: 简单像素形状画在单位上方, 按面朝翻转 (资产加载失败时回退)
const WEAPON_DRAW = {
    axe_warrior: (ctx, w, h) => { // 斧
        ctx.fillStyle = '#c9c9c9'; ctx.fillRect(w * 0.55, h * 0.42, w * 0.42, h * 0.05);
        ctx.fillStyle = '#8a6d3b'; ctx.fillRect(w * 0.66, h * 0.22, w * 0.16, h * 0.22);
        ctx.fillStyle = '#e0e0e0'; ctx.fillRect(w * 0.72, h * 0.18, w * 0.05, h * 0.3);
    },
    sword_warrior: (ctx, w, h) => {
        ctx.fillStyle = '#e8e8e8'; ctx.fillRect(w * 0.6, h * 0.2, w * 0.07, h * 0.4);
        ctx.fillStyle = '#8a6d3b'; ctx.fillRect(w * 0.56, h * 0.58, w * 0.15, h * 0.06);
    },
    spearman: (ctx, w, h) => {
        ctx.fillStyle = '#8a6d3b'; ctx.fillRect(w * 0.62, h * 0.12, w * 0.06, h * 0.5);
        ctx.fillStyle = '#ddd'; ctx.fillRect(w * 0.58, h * 0.1, w * 0.14, h * 0.06);
    },
    shield_bearer: (ctx, w, h) => {
        ctx.fillStyle = '#5a7bbf'; ctx.fillRect(w * 0.56, h * 0.42, w * 0.2, h * 0.26);
        ctx.fillStyle = '#3c5480'; ctx.fillRect(w * 0.56, h * 0.42, w * 0.2, h * 0.05);
    },
    knight: (ctx, w, h) => {
        ctx.fillStyle = '#d4af37'; ctx.fillRect(w * 0.6, h * 0.1, w * 0.07, h * 0.55);
        ctx.fillStyle = '#f2e6c9'; ctx.fillRect(w * 0.56, h * 0.08, w * 0.15, h * 0.06);
    },
    knight_apprentice: (ctx, w, h) => {
        ctx.fillStyle = '#c9a86a'; ctx.fillRect(w * 0.6, h * 0.15, w * 0.06, h * 0.5);
    },
    armor_destroyer: (ctx, w, h) => {
        ctx.fillStyle = '#b8b8b8'; ctx.fillRect(w * 0.58, h * 0.25, w * 0.1, h * 0.36);
        ctx.fillStyle = '#888'; ctx.fillRect(w * 0.56, h * 0.2, w * 0.14, h * 0.08);
    },
    strongman: (ctx, w, h) => {
        ctx.fillStyle = '#d2a679'; ctx.fillRect(w * 0.58, h * 0.45, w * 0.16, h * 0.12);
    },
    archer: (ctx, w, h) => {
        ctx.fillStyle = '#8a6d3b'; ctx.fillRect(w * 0.6, h * 0.3, w * 0.34, h * 0.05);
    },
    crossbowman: (ctx, w, h) => {
        ctx.fillStyle = '#6b4f2a'; ctx.fillRect(w * 0.6, h * 0.34, w * 0.3, h * 0.07);
    },
    cavalry: (ctx, w, h) => {
        ctx.fillStyle = '#7a5c2e'; ctx.fillRect(w * 0.58, h * 0.35, w * 0.3, h * 0.08);
    },
    mage: (ctx, w, h) => {
        ctx.fillStyle = '#9b59b6'; ctx.fillRect(w * 0.6, h * 0.3, w * 0.18, h * 0.18);
    },
    healer: (ctx, w, h) => {
        ctx.fillStyle = '#27ae60'; ctx.fillRect(w * 0.6, h * 0.3, w * 0.14, h * 0.16);
    }
};

class Renderer {
    constructor(game, canvas) {
        this.game = game;
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.images = {};
        this.ground = null;
        this.cam = { x: 0, y: 0, zoom: 1 };   // 相机: 世界像素平移 + 缩放 (main.js 输入更新)
        this.getSquads = null;        // main.js 注入: (player) => AIController.squads (编队成员显示)
        this.getFormations = null;    // main.js 注入: () => game.formations (引擎阵型显示)
        this._buildGround();
        this._loadSprites();
    }

    // rts/index.html 在 rts/ 子目录 → 资产在仓库根的 images/ (相对上一级)
    _px(path) { return '../images/' + path; }

    _loadSprites() {
        const paths = new Set();
        for (const [k, v] of Object.entries(SPRITE_MAP)) v.forEach(p => paths.add(p));
        for (const [type, spr] of Object.entries(SPRITES)) {
            for (const p of [1, 2]) {
                if (spr.base) paths.add(spr.base(p));
                if (spr.knight) {
                    for (const dn of ['up', 'down', 'left', 'right']) {
                        paths.add(`armor and weapon/knights/p${p}_knight_${dn}.png`);
                    }
                }
            }
            if (spr.layers) spr.layers.forEach(lp => paths.add(lp));
            if (spr.weapon) paths.add(spr.weapon);
            if (spr.bow) paths.add(spr.bow);
        }
        // 弓/弩: 常驻持弓图 + 攻击拉弦帧 (本体: 弓常驻显示, 攻击播 flash 帧)
        for (let i = 1; i <= 4; i++) paths.add(`armor and weapon/bow_flash/bow_flash_${i}.png`);
        for (let i = 2; i <= 6; i++) paths.add(`armor and weapon/crossbow_flash/crossbow_${i}.png`);
        paths.add('armor and weapon/shields/shield2.png');
        paths.add('armor and weapon/shields/broken_shield.png');
        // 床弩: 常驻 + 装填上弦 f1~f21 + 满弦 final + 发射回弹 -1~-4 + 箭
        paths.add('ballista/ballista_crossbow.png');
        for (let i = 1; i <= 21; i++) paths.add(`ballista/ballista_crossbow_f${i}.png`);
        paths.add('ballista/ballista_crossbow_final.png');
        for (let i = 1; i <= 4; i++) paths.add(`ballista/ballista_crossbow_-${i}.png`);
        paths.add('ballista/ballista_crossbow_arrow.png');
        paths.add('grids/grass_grid.png');
        paths.add('grids/grass_grid_2.png');
        paths.add('grids/grass_grid_3.png');
        for (const p of paths) {
            const img = new Image();
            img.onload = () => { this.images[p] = img; };
            img.onerror = () => { /* 回退: 程序化地面/像素占位 */ };
            img.src = this._px(p);
        }
    }

    // 地面: 优先用仓库地砖贴图平铺 (grass_grid*.png), 未就绪/失败则程序化
    _buildGround() {
        const R = this.game.R;
        const w = R.GRID_W * R.CELL, h = R.GRID_H * R.CELL;
        if (!this.ground) {
            this.ground = document.createElement('canvas');
            this.ground.width = w; this.ground.height = h;
        }
        const g = this.ground.getContext('2d');
        const tile = this.images['grids/grass_grid.png'] || this.images['grids/grass_grid_2.png'] || this.images['grids/grass_grid_3.png'];
        if (tile) {
            this._groundReady = true;
            const t2 = this.images['grids/grass_grid_2.png'] || tile;
            const t3 = this.images['grids/grass_grid_3.png'] || tile;
            const tiles = [tile, t2, t3];
            let seed = 7;
            for (let r = 0; r < R.GRID_H; r++) {
                for (let c = 0; c < R.GRID_W; c++) {
                    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
                    g.drawImage(tiles[seed % 3], c * R.CELL, r * R.CELL, R.CELL, R.CELL);
                }
            }
            // 地图边缘暗化 (视觉层次)
            const vg = g.createLinearGradient ? g : null;
            if (vg) {
                g.fillStyle = 'rgba(0,0,0,0.10)';
                g.fillRect(0, 0, w, 2 * R.CELL);
                g.fillRect(0, h - 2 * R.CELL, w, 2 * R.CELL);
            }
        } else {
            // 回退: 草底 + 噪点 (32 位 LCG, 避免 double 溢出条纹)
            g.fillStyle = '#4a7c3f';
            g.fillRect(0, 0, w, h);
            let seed = 7;
            for (let i = 0; i < w * h / 90; i++) {
                seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
                const x = seed % w, y = ((seed / w) | 0) % h;
                g.fillStyle = seed % 3 === 0 ? '#457537' : '#518947';
                g.fillRect(x, y, 2, 2);
            }
        }
        // 地形覆盖: 水域蓝 / 山地灰 (平原保持草底)
        const tType = this.game._terrainType, tH = this.game._terrainH;
        if (tType && tH) {
            for (let r = 0; r < R.GRID_H; r++) {
                for (let c = 0; c < R.GRID_W; c++) {
                    const i = r * R.GRID_W + c;
                    const t = tType[i], h = tH[i];
                    if (t === 2) {
                        // 水域: 深水更深、浅水浅蓝
                        g.fillStyle = h <= -2 ? 'rgba(21,101,192,0.85)' : 'rgba(66,165,245,0.7)';
                        g.fillRect(c * R.CELL, r * R.CELL, R.CELL, R.CELL);
                        g.fillStyle = 'rgba(255,255,255,0.15)';
                        g.fillRect(c * R.CELL + R.CELL * 0.3, r * R.CELL + R.CELL * 0.3, R.CELL * 0.25, R.CELL * 0.2);
                    } else if (t === 1) {
                        // 山地: 高度越高越深, 中央亮纹
                        g.fillStyle = h >= 3 ? '#5d5d5d' : h === 2 ? '#6e6e6e' : '#7f7f7f';
                        g.fillRect(c * R.CELL, r * R.CELL, R.CELL, R.CELL);
                        g.fillStyle = 'rgba(255,255,255,0.12)';
                        g.fillRect(c * R.CELL + 3, r * R.CELL + 3, R.CELL - 6, R.CELL - 6);
                    } else if (t === 0 && h > 0) {
                        // 丘陵/高地 (平原抬升): 越亮越绿 (示例: 高地/丘陵比平原亮)
                        g.fillStyle = h >= 2 ? 'rgba(150,205,120,0.42)' : 'rgba(150,205,120,0.24)';
                        g.fillRect(c * R.CELL, r * R.CELL, R.CELL, R.CELL);
                    } else if (t === 0 && h < 0) {
                        // 低地: 暗绿 (示例: 河岸/湖岸低地)
                        g.fillStyle = 'rgba(20,60,25,0.30)';
                        g.fillRect(c * R.CELL, r * R.CELL, R.CELL, R.CELL);
                    }
                }
            }
        }
        // 网格线
        g.strokeStyle = 'rgba(0,0,0,0.12)';
        g.lineWidth = 1;
        for (let c = 1; c < R.GRID_W; c++) { g.beginPath(); g.moveTo(c * R.CELL, 0); g.lineTo(c * R.CELL, h); g.stroke(); }
        for (let r = 1; r < R.GRID_H; r++) { g.beginPath(); g.moveTo(0, r * R.CELL); g.lineTo(w, r * R.CELL); g.stroke(); }
    }

    _cell() { return this.game.R.CELL; }

    // 单位渲染位置 (移动动画插值)
    _unitPos(u) {
        const C = this._cell();
        if (u.state === 'moving' && u.animDur > 0 && this.game.R.MOVE_ANIM) {   // MOVE_ANIM=false: 瞬移 — 整步停在原格, 到步长时刻出现在目标格
            const t = Math.min(1, u.animT / u.animDur);
            return [
                (u.fromCol + (u.toCol - u.fromCol) * t) * C + C / 2,
                (u.fromRow + (u.toRow - u.fromRow) * t) * C + C / 2
            ];
        }
        return [u.col * C + C / 2, u.row * C + C / 2];
    }



    // ─────────── 地面 / 建筑 / 矿石 ───────────
    drawGround() {
        this.ctx.drawImage(this.ground, 0, 0);
    }

    drawCamp(cp, player) {
        const C = this._cell();
        const r0 = (cp.row - 2) * C, c0 = (cp.col - 2) * C, s = 5 * C;
        const col = player === 1 ? '#3e6cb4' : '#b04040';
        const dark = player === 1 ? '#2c4d80' : '#7a2c2c';
        // 地基
        this.ctx.fillStyle = '#6b6b6b';
        this.ctx.fillRect(c0 + 2, r0 + 2, s - 4, s - 4);
        this.ctx.fillStyle = '#555';
        this.ctx.fillRect(c0 + 4, r0 + 4, s - 8, s - 8);
        // 内院
        this.ctx.fillStyle = '#8a8a72';
        this.ctx.fillRect(c0 + 12, r0 + 12, s - 24, s - 24);
        // 四角塔
        for (const [dr, dc] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
            this.ctx.fillStyle = col;
            this.ctx.fillRect(c0 + dr * (s - 2 * C) + 2, r0 + dc * (s - 2 * C) + 2, C - 4, C - 4);
            this.ctx.fillStyle = dark;
            this.ctx.fillRect(c0 + dr * (s - 2 * C) + 2, r0 + dc * (s - 2 * C) + 2, C - 4, 5);
        }
        // 中央旗帜
        this.ctx.strokeStyle = '#8a6d3b';
        this.ctx.lineWidth = 3;
        this.ctx.beginPath();
        this.ctx.moveTo(c0 + s / 2, r0 + s / 2);
        this.ctx.lineTo(c0 + s / 2, r0 + s / 2 - 2 * C);
        this.ctx.stroke();
        this.ctx.fillStyle = col;
        this.ctx.beginPath();
        this.ctx.moveTo(c0 + s / 2, r0 + s / 2 - 2 * C);
        this.ctx.lineTo(c0 + s / 2 + C * 0.9, r0 + s / 2 - 1.7 * C);
        this.ctx.lineTo(c0 + s / 2, r0 + s / 2 - 1.4 * C);
        this.ctx.fill();
        // 血条
        const hp = Math.max(0, cp.hp / cp.maxHp);
        this.ctx.fillStyle = 'rgba(0,0,0,0.5)';
        this.ctx.fillRect(c0 + 6, r0 - 8, s - 12, 6);
        this.ctx.fillStyle = hp > 0.5 ? '#4caf50' : hp > 0.25 ? '#ff9800' : '#e53935';
        this.ctx.fillRect(c0 + 6, r0 - 8, (s - 12) * hp, 6);
        // 护甲耐久点
        for (let i = 0; i < 3; i++) {
            this.ctx.fillStyle = i < cp.armorDur ? '#cfd8dc' : '#37474f';
            this.ctx.fillRect(c0 + 6 + i * 7, r0 - 1, 5, 3);
        }
        // 产出队列进度 (单位槽: 等待中的单位占营地格子, 出生前显示倒计时)
        const prods = this.game.production.filter(x => x.player === player && x.campId === 'main').slice(0, 3);
        for (let i = 0; i < prods.length; i++) {
            const p = 1 - prods[i].timer / prods[i].total;
            const px = c0 + s / 2 - C * 0.9, py = r0 - 16 - i * 7;
            this.ctx.fillStyle = 'rgba(0,0,0,0.55)';
            this.ctx.fillRect(px, py, C * 1.8, 5);
            this.ctx.fillStyle = '#ffb300';
            this.ctx.fillRect(px, py, C * 1.8 * p, 5);
        }
    }

    // 次级营地: 前线营地 (2x2 砖红) / 次前线营地 (十字 青绿), 像素风 + 血条
    drawSubCamps() {
        const C = this._cell();
        const ctx = this.ctx;
        for (const p of [1, 2]) {
            for (const s of this.game.camps[p].subs) {
                const front = s.kind === 'front';
                const base = p === 1 ? (front ? '#c96a3a' : '#2e8b74') : (front ? '#a34a2a' : '#1f6e5a');
                const dark = p === 1 ? (front ? '#8a4522' : '#1e5c4c') : (front ? '#6e3018' : '#154a3d');
                // 格体
                for (const [r, c] of s.cells) {
                    const x = c * C + 2, y = r * C + 2;
                    ctx.fillStyle = dark;
                    ctx.fillRect(x, y, C - 4, C - 4);
                    ctx.fillStyle = base;
                    ctx.fillRect(x + 3, y + 3, C - 10, C - 10);
                    // 十字纹 (前线=木栅, 次前线=帐顶)
                    ctx.fillStyle = 'rgba(255,255,255,0.25)';
                    if (front) ctx.fillRect(x + C * 0.42, y + 4, 3, C - 11);
                    else ctx.fillRect(x + 5, y + C * 0.42, C - 13, 3);
                }
                // 中央旗 (十字营)
                const anchor = s.cells[0];
                const ax = anchor[1] * C + C / 2, ay = anchor[0] * C + C / 2;
                ctx.strokeStyle = '#8a6d3b';
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax, ay - C * 0.8); ctx.stroke();
                ctx.fillStyle = base;
                ctx.beginPath();
                ctx.moveTo(ax, ay - C * 0.8); ctx.lineTo(ax + C * 0.7, ay - C * 0.62); ctx.lineTo(ax, ay - C * 0.44);
                ctx.fill();
                // 血条 (营地顶, 宽度 = 营地实际列跨距) — 修复: 混用行列坐标导致血条过长/位置错误
                const minR = Math.min(...s.cells.map(c => c[0]));
                const minC = Math.min(...s.cells.map(c => c[1]));
                const maxC = Math.max(...s.cells.map(c => c[1]));
                const bx = minC * C;
                const bw = (maxC - minC + 1) * C;
                const hp = Math.max(0, s.hp / s.maxHp);
                ctx.fillStyle = 'rgba(0,0,0,0.5)';
                ctx.fillRect(bx, minR * C - 8, bw, 5);
                ctx.fillStyle = hp > 0.5 ? '#4caf50' : hp > 0.25 ? '#ff9800' : '#e53935';
                ctx.fillRect(bx, minR * C - 8, bw * hp, 5);
                // 产出队列进度 (单位槽)
                const prods = this.game.production.filter(x => x.player === p && x.campId === s.id).slice(0, 3);
                for (let i = 0; i < prods.length; i++) {
                    const pp = 1 - prods[i].timer / prods[i].total;
                    const pyy = minR * C - 15 - i * 7;
                    ctx.fillStyle = 'rgba(0,0,0,0.55)';
                    ctx.fillRect(bx, pyy, bw * 0.8, 4);
                    ctx.fillStyle = '#ffb300';
                    ctx.fillRect(bx, pyy, bw * 0.8 * pp, 4);
                }
            }
        }
    }

    // 产出中单位虚影: 读条召唤期间, 单位在营地对应槽位从透明渐变为实体 (alpha = 产出进度)
    // 布局与 drawUnit 对齐 (锚点格中心), 避免读完条瞬间虚影与实体错位
    drawProductionGhosts() {
        const C = this._cell();
        const ctx = this.ctx;
        for (const prod of this.game.production) {
            const p = Math.max(0, Math.min(1, 1 - prod.timer / prod.total));
            if (p <= 0) continue;
            const x = prod.anchor[1] * C + C / 2, y = prod.anchor[0] * C + C / 2;
            ctx.save();
            ctx.globalAlpha = p;
            ctx.translate(x, y);
            const spr = SPRITES[prod.type] || SPRITES.generic;
            if (prod.type === 'elephant_warrior') {
                // 象兵 1x2: 与 drawUnit 同布局 (图像右半边 = 锚点格; P1 面东镜像, P2 面西原图)
                const ei = this.images[spr.base(prod.player)];
                if (ei) {
                    if (prod.player === 1) ctx.scale(-1, 1);
                    ctx.drawImage(ei, -1.5 * C, -0.55 * C, C * 2, C * 1.1);
                }
            } else if (spr.ballista) {
                // 床弩 3x3: 底座铺满脚印包围盒 (与 drawUnit 的 sw/sh 一致)
                const bi = this.images['ballista/ballista_base.png'];
                if (bi) ctx.drawImage(bi, -3 * C * 0.45, -3 * C * 0.45, 3 * C * 0.9, 3 * C * 0.9);
            } else {
                // 单格单位: 底座图, P2 朝西镜像 (与 _spawn 出生朝向一致)
                const facingWest = prod.player === 2;
                if (facingWest) ctx.scale(-1, 1);
                const img = this.images[spr.base(prod.player)];
                if (img) ctx.drawImage(img, -C * 0.43, -C * 0.43, C * 0.86, C * 0.86);
            }
            ctx.restore();
        }
    }

    drawOre(o) {
        const C = this._cell();
        const x = o.col * C + C / 2, y = o.row * C + C / 2;
        // 双矿物配色: 金矿金黄 / 铁矿铁灰 (归属光环同色系)
        const col = o.kind === 'iron'
            ? (o.owner === 1 ? '#8aa0b8' : o.owner === 2 ? '#b8907a' : '#9e9e9e')
            : (o.owner === 1 ? '#ffd54a' : o.owner === 2 ? '#e8a33d' : '#d4b83f');
        // 归属光环
        if (o.owner !== 0) {
            this.ctx.fillStyle = col + '33';
            this.ctx.beginPath(); this.ctx.arc(x, y, C * 0.95, 0, Math.PI * 2); this.ctx.fill();
        }
        // 矿簇 (像素风): 铁矿 = 灰岩块, 金矿 = 金色晶簇
        const s = C * 0.8;
        for (const [dx, dy, hh, ww] of [[-0.45, 0.5, 0.75, 0.28], [0.45, 0.55, 0.55, 0.2], [0, 0.45, 0.95, 0.34]]) {
            this.ctx.fillStyle = col;
            this.ctx.beginPath();
            this.ctx.moveTo(x + dx * s, y + dy * s);
            this.ctx.lineTo(x + dx * s - ww * s, y + (dy + hh) * s);
            this.ctx.lineTo(x + dx * s + ww * s, y + (dy + hh) * s);
            this.ctx.fill();
        }
        // 高光
        this.ctx.fillStyle = 'rgba(255,255,255,0.5)';
        this.ctx.fillRect(x - s * 0.2, y + s * 0.35, s * 0.14, s * 0.35);
        // 种类标记: 铁矿横纹 (区别于金矿)
        if (o.kind === 'iron') {
            this.ctx.fillStyle = 'rgba(0,0,0,0.45)';
            this.ctx.fillRect(x - s * 0.28, y + s * 0.05, s * 0.56, 3);
            this.ctx.fillRect(x - s * 0.28, y + s * 0.18, s * 0.56, 3);
        }
    }

    // ─────────── 立盾保护格高亮 (本体 showProtectionRange) ───────────
    drawShieldRanges() {
        const C = this._cell();
        const ctx = this.ctx;
        for (const u of this.game.units) {
            if (u.dead || u.type !== 'shield_bearer' || u.shieldMode !== 'erected' || !u.shield) continue;
            const cells = this.game._shieldCells(u);
            const d = u.dir % 2 === 1 ? (u.dir + 1) % 8 : u.dir;   // 盾面主向 (本体 direction)
            // 半透明黑底 (本体 showProtectionRange: rgba(0,0,0,0.2))
            ctx.fillStyle = 'rgba(0,0,0,0.20)';
            for (const [r, c] of cells) ctx.fillRect(c * C, r * C, C, C);
            // 半包围黑框 (本体 3px solid black): 盾面侧边 3 格全画 + 两端格外侧边 → C 形括号
            ctx.fillStyle = 'rgba(0,0,0,0.95)';
            const [ar, ac] = cells[0];
            for (const [r, c] of cells) {
                const x = c * C, y = r * C;
                if (d === 2) ctx.fillRect(x + C - 3, y, 3, C);        // 面东: 右边
                else if (d === 6) ctx.fillRect(x, y, 3, C);           // 面西: 左边
                else if (d === 4) ctx.fillRect(x, y + C - 3, C, 3);   // 面南: 下边
                else ctx.fillRect(x, y, C, 3);                        // 面北: 上边
                if (r !== ar || c !== ac) {
                    const s = Math.sign((r - ar) * (d === 2 || d === 6 ? 1 : 0) + (c - ac) * (d === 0 || d === 4 ? 1 : 0));
                    if (d === 2 || d === 6) {
                        if (s > 0) ctx.fillRect(x, y + C - 3, C, 3); else ctx.fillRect(x, y, C, 3);
                    } else {
                        if (s > 0) ctx.fillRect(x + C - 3, y, 3, C); else ctx.fillRect(x, y, 3, C);
                    }
                }
            }
        }
    }

    // 攻击范围格: 填充 + 边框 (规则八: 常驻显示; 边框让范围边界更清晰)
    _rangeRect(x, y, w, h, player, alpha) {
        const ctx = this.ctx;
        const a = alpha === undefined ? 0.14 : alpha;
        ctx.fillStyle = player === 1 ? `rgba(80,150,255,${a})` : `rgba(255,90,90,${a})`;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = player === 1 ? 'rgba(80,150,255,0.65)' : 'rgba(255,90,90,0.65)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }

    // ─────────── 攻击范围 (规则八: 常驻显示; 规则: 前方基准制) ───────────
    drawRanges() {
        const C = this._cell();
        const ctx = this.ctx;
        for (const u of this.game.units) {
            if (u.dead) continue;
            const [x, y] = this._unitPos(u);
            const def = u.def;
            // 象兵: 近战扇形 + 远程射线 (主游戏 每回合近战+远程各一次)
            if (u.type === 'elephant_warrior') {
                const foot = this.game._footCells(u);
                const front = foot[1] || [u.row, u.col];
                const v = DIRS8[u.dir];
                const cx = (front[1] + v[1]) * C + C / 2, cy = (front[0] + v[0]) * C + C / 2;
                for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
                    this._rangeRect(cx + dc * C - C / 2, cy + dr * C - C / 2, C, C, u.player);
                }
                const fx = front[1] * C + C / 2, fy = front[0] * C + C / 2;
                if (v[0] === 0 || v[1] === 0) {
                    let rx = fx - C / 2, ry = fy - C / 2, w2 = C, h2 = C;
                    if (v[1] > 0) { rx = fx + C / 2; w2 = def.range * C; }
                    else if (v[1] < 0) { rx = fx - (def.range + 0.5) * C; w2 = def.range * C; }
                    else if (v[0] < 0) { ry = fy - (def.range + 0.5) * C; h2 = def.range * C; }
                    else { ry = fy + C / 2; h2 = def.range * C; }
                    this._rangeRect(rx, ry, w2, h2, u.player, 0.10);
                } else {
                    ctx.save();
                    ctx.translate(fx, fy);
                    ctx.rotate(Math.atan2(v[1], -v[0]));
                    this._rangeRect(-C / 2, -def.range * C, C, def.range * C, u.player, 0.10);
                    ctx.restore();
                }
                continue;
            }
            // 床弩: 自由旋转贯穿射线 (20 格) — 弩头任意角度, 显示 = 全向半径圆 + 当前瞄准线
            if (u.type === 'ballista') {
                const R = def.range;
                if (u.angleDeg !== undefined) {
                    // 全向可射 (淡圆) + 瞄准角射线 (条带本地朝上画, 旋转角 = angleDeg + 90°)
                    ctx.fillStyle = u.player === 1 ? 'rgba(80,150,255,0.05)' : 'rgba(255,90,90,0.05)';
                    ctx.beginPath(); ctx.arc(x, y, R * C, 0, Math.PI * 2); ctx.fill();
                    ctx.strokeStyle = u.player === 1 ? 'rgba(80,150,255,0.30)' : 'rgba(255,90,90,0.30)';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                    ctx.save();
                    ctx.translate(x, y);
                    ctx.rotate(u.angleDeg * Math.PI / 180 + Math.PI / 2);
                    this._rangeRect(-C * 0.5, -R * C, C, R * C, u.player, 0.10);
                    ctx.restore();
                } else {
                    const [dr, dc] = DIRS8[u.dir];
                    if (dr === 0 || dc === 0) {
                        let rx = x - C * 0.5, ry = y - C * 0.5, w2 = C, h2 = C;
                        if (dc > 0) { rx = x + C * 0.5; w2 = R * C; }
                        else if (dc < 0) { rx = x - (R + 0.5) * C; w2 = R * C; }
                        else if (dr < 0) { ry = y - (R + 0.5) * C; h2 = R * C; }
                        else { ry = y + C * 0.5; h2 = R * C; }
                        this._rangeRect(rx, ry, w2, h2, u.player, 0.10);
                    } else {
                        ctx.save();
                        ctx.translate(x, y);
                        ctx.rotate(Math.atan2(dc, -dr));
                        this._rangeRect(-C * 0.5, -R * C, C, R * C, u.player, 0.10);
                        ctx.restore();
                    }
                }
                continue;
            }
            const isMelee = def.range === 1 || def.meleeCells || def.cls === 'civilian' || def.formationOnly;
            if (isMelee) {
                // 近战: 单位/阵型前方基准形状格 (规则: 只能攻击自己前方)
                let cells = this.game.meleeCells(u);
                if (cells === 'pair') {
                    // 传统阵: pairGapCells 返回世界坐标格 (剑兵: 框外两端 2x2 / 民夫: 框内空位) → 按绝对格绘制
                    cells = this.game.pairGapCells(u);
                    if (cells) for (const [r, c] of cells) {
                        this._rangeRect(c * C, r * C, C, C, u.player);
                    }
                } else if (cells) {
                    for (const [dr, dc] of cells) {
                        this._rangeRect(x + (dc - 0.5) * C, y + (dr - 0.5) * C, C, C, u.player);
                    }
                }
            } else {
                // 远程: 沿自身朝向的射线 (弓箭手等只能面朝主方向射击; 灵活攻击/阵型中可斜向)
                // 箭塔驻军 (弓/弩): 类似床弩的全向贯穿射线 — 任意方向可攻击
                const gar = this.game._garrisonTower(u);
                const R = gar ? Math.max(1, def.range - 2) : def.range;
                if (u.dir % 2 === 1 && !def.flexible && !u.formation && !gar) continue;
                if (gar && u.angleDeg !== undefined) {
                    // 驻军自由旋转: 沿 angleDeg 显示瞄准线 (与床弩同款)
                    ctx.save();
                    ctx.translate(x, y);
                    ctx.rotate(u.angleDeg * Math.PI / 180 + Math.PI / 2);
                    this._rangeRect(-C * 0.5, -R * C, C, R * C, u.player, 0.10);
                    ctx.restore();
                    continue;
                }
                const [dr, dc] = DIRS8[u.dir];
                if (dr === 0 || dc === 0) {
                    // 主方向: 1 格宽 × range 长的条
                    let rx = x - C * 0.5, ry = y - C * 0.5, w2 = C, h2 = C;
                    if (dc > 0) { rx = x + C * 0.5; w2 = R * C; }
                    else if (dc < 0) { rx = x - (R + 0.5) * C; w2 = R * C; }
                    else if (dr < 0) { ry = y - (R + 0.5) * C; h2 = R * C; }
                    else { ry = y + C * 0.5; h2 = R * C; }
                    this._rangeRect(rx, ry, w2, h2, u.player, 0.10);
                } else {
                    // 斜向 (灵活攻击/阵型/箭塔驻军): 45° 斜条
                    ctx.save();
                    ctx.translate(x, y);
                    ctx.rotate(Math.atan2(dc, -dr));
                    this._rangeRect(-C * 0.5, -R * C, C, R * C, u.player, 0.10);
                    ctx.restore();
                }
            }
        }
    }

    // ─────────── 城墙 (4x1 像素石墙 + 城垛 + 旗 + 血条) ───────────
    drawWalls() {
        const C = this._cell();
        const ctx = this.ctx;
        for (const w of this.game.walls) {
            const col = w.player === 1 ? '#3e6cb4' : '#b04040';
            // 石墙主体
            for (const [r, c] of w.cells) {
                const x = c * C, y = r * C;
                ctx.fillStyle = '#6e7b8b';
                ctx.fillRect(x + 1, y + 5, C - 2, C - 10);
                ctx.fillStyle = '#57636f';
                ctx.fillRect(x + 1, y + C * 0.55, C - 2, C * 0.45 - 5);
                ctx.fillStyle = 'rgba(0,0,0,0.25)';
                ctx.fillRect(x + C * 0.5, y + 5, 1, C - 10);   // 砖缝
            }
            // 城垛 (每格两垛)
            for (const [r, c] of w.cells) {
                const x = c * C, y = r * C;
                ctx.fillStyle = '#7d8b9a';
                ctx.fillRect(x + 3, y, 9, 6);
                ctx.fillRect(x + 18, y, 9, 6);
            }
            // 玩家色旗帜
            const fx = w.horizontal ? (w.col + 1.5) * C : w.col * C + C * 0.35;
            const fy = w.horizontal ? w.row * C - 12 : (w.row + 1.5) * C - 12;
            ctx.fillStyle = '#6b5a3a';
            ctx.fillRect(fx - 1, fy, 3, 12);
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.moveTo(fx + 2, fy);
            ctx.lineTo(fx + 2 + C * 0.55, fy + 3);
            ctx.lineTo(fx + 2, fy + 6);
            ctx.fill();
            // 血条 (64)
            const hp = Math.max(0, w.hp / w.maxHp);
            const hb = hp > 0.5 ? '#66bb6a' : hp > 0.25 ? '#ffa726' : '#ef5350';
            if (w.horizontal) {
                ctx.fillStyle = 'rgba(0,0,0,0.5)';
                ctx.fillRect(w.col * C + 2, w.row * C - 5, 4 * C - 4, 4);
                ctx.fillStyle = hb;
                ctx.fillRect(w.col * C + 2, w.row * C - 5, (4 * C - 4) * hp, 4);
            } else {
                ctx.fillStyle = 'rgba(0,0,0,0.5)';
                ctx.fillRect(w.col * C - 5, w.row * C + 2, 4, 4 * C - 4);
                ctx.fillStyle = hb;
                ctx.fillRect(w.col * C - 5, w.row * C + 2, 4, (4 * C - 4) * hp);
            }
        }
    }

    // ─────────── 箭塔 (2x2 石木结构 + 垛口 + 旗 + 血条) ───────────
    drawTowers() {
        const C = this._cell();
        const ctx = this.ctx;
        for (const tw of this.game.towers) {
            const col = tw.player === 1 ? '#3e6cb4' : '#b04040';
            const dark = tw.player === 1 ? '#2c4d80' : '#7a2c2c';
            const x = tw.col * C, y = tw.row * C;
            // 石基
            ctx.fillStyle = '#6e7b8b';
            ctx.fillRect(x + 2, y + 2, 2 * C - 4, 2 * C - 4);
            ctx.fillStyle = '#57636f';
            ctx.fillRect(x + 4, y + 4, 2 * C - 8, 2 * C - 8);
            // 木制塔台
            ctx.fillStyle = '#8a6d3b';
            ctx.fillRect(x + 7, y + 7, 2 * C - 14, 2 * C - 14);
            ctx.fillStyle = '#6f5329';
            ctx.fillRect(x + 7, y + 2 * C - 10, 2 * C - 14, 4);
            // 垛口 (四角)
            ctx.fillStyle = '#7d8b9a';
            ctx.fillRect(x + 4, y + 4, 7, 5);
            ctx.fillRect(x + 2 * C - 11, y + 4, 7, 5);
            ctx.fillRect(x + 4, y + 2 * C - 9, 7, 5);
            ctx.fillRect(x + 2 * C - 11, y + 2 * C - 9, 7, 5);
            // 玩家旗帜
            const fx = x + C - 2, fy = y + 4;
            ctx.strokeStyle = '#6b5a3a';
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(fx, fy + C); ctx.lineTo(fx, fy); ctx.stroke();
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.moveTo(fx, fy); ctx.lineTo(fx + C * 0.6, fy + 3); ctx.lineTo(fx, fy + 6);
            ctx.fill();
            // 血条 (32)
            const hp = Math.max(0, tw.hp / tw.maxHp);
            const hb = hp > 0.5 ? '#66bb6a' : hp > 0.25 ? '#ffa726' : '#ef5350';
            ctx.fillStyle = 'rgba(0,0,0,0.5)';
            ctx.fillRect(x + 2, y - 6, 2 * C - 4, 4);
            ctx.fillStyle = hb;
            ctx.fillRect(x + 2, y - 6, (2 * C - 4) * hp, 4);
        }
    }

    // ─────────── 单位 ───────────
    // 床弩弩弓角度 (视觉平滑): 目标 = angleDeg (自由旋转) 或 8 向 (dir*45-90); 东=0° 与旧公式一致。
    // 渲染器维护 headAng 映射 (id → 当前角度), 每帧沿最短弧向目标插值 → 弩头摆动动画 (不污染引擎状态)
    _aimAngle(u, fallbackDeg) {
        const target = u.angleDeg !== undefined ? u.angleDeg : fallbackDeg;
        let cur = this.headAng.get(u.id);
        if (cur === undefined) { this.headAng.set(u.id, target); return target; }
        let d = ((target - cur) % 360 + 540) % 360 - 180;   // 最短弧
        const k = Math.min(1, (this._dt || 1 / 60) * 10);    // ~0.1s 摆到位
        cur = (cur + d * k + 360) % 360;
        this.headAng.set(u.id, cur);
        return cur;
    }
    _ballistaAngle(u) {
        return this._aimAngle(u, u.dir * 45 - 90) * Math.PI / 180;
    }

    drawUnit(u) {
        const C = this._cell();
        const ctx = this.ctx;
        let [x, y] = this._unitPos(u);
        // 多格占位 (象兵 1x2 / 床弩 3x3): 精灵按整个脚印包围盒绘制 (主游戏 occupiedCells 铺格)
        let w = C * 0.86, h = C * 0.86;
        const foot = u.def.foot ? this.game._footCells(u) : null;
        if (foot && foot.length > 1) {
            const minR = Math.min(...foot.map(f => f[0])), maxR = Math.max(...foot.map(f => f[0]));
            const minC = Math.min(...foot.map(f => f[1])), maxC = Math.max(...foot.map(f => f[1]));
            w = (maxC - minC + 1) * C * 0.9;
            h = (maxR - minR + 1) * C * 0.9;
            // 位置保持 _unitPos 插值 (锚点格中心): 移动动画期间平滑过渡;
            // 象兵/床弩的图像基准都是锚点格 (旋转/翻转围绕锚点), 静止时与旧坐标完全一致
        }

        // 阴影
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        ctx.beginPath(); ctx.ellipse(x, y + C * 0.34, w * 0.5, C * 0.12, 0, 0, Math.PI * 2); ctx.fill();

        // 阵型光环 (金色圆环 + 阵型名) — ★ 补充矛楔/传统阵名
        if (u.formation) {
            ctx.strokeStyle = 'rgba(255,215,0,0.85)';
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(x, y, C * 0.62, 0, Math.PI * 2); ctx.stroke();
            // 阵型名
            const fname = u.formation.kind === 'line' ? '长蛇'
                : u.formation.kind === 'wedge' ? '楔形'
                : u.formation.kind === 'arrow' ? '矢型'
                : u.formation.kind === 'spearman_wedge' ? '矛楔'
                : u.formation.kind === 'pair' ? '传统'
                : '阵型';
            ctx.fillStyle = 'rgba(255,215,0,0.95)';
            ctx.font = '9px "Courier New", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(fname, x, y - C * 0.62);
        }

        // ★ 编队角标: AI 编队 (AIController.squads) 成员标识 — 彩色圆点 + #编队id + 模式
        // 待命=待 / 行军=行 / 部署=展; 颜色按编队 id 分配 (黄金角散列)
        if (this.getSquads && !u.def.foot && !u.dead) {
            const squads = this.getSquads(u.player);
            if (squads) {
                for (const s of squads) {
                    if (!s.members.has(u.id)) continue;
                    const hue = (s.id * 137) % 360;
                    const bx = x + C * 0.45, by = y - C * 0.52;
                    ctx.fillStyle = `hsla(${hue},72%,55%,0.92)`;
                    ctx.beginPath(); ctx.arc(bx, by, C * 0.16, 0, Math.PI * 2); ctx.fill();
                    ctx.strokeStyle = 'rgba(0,0,0,0.65)';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                    ctx.fillStyle = '#fff';
                    ctx.font = `bold ${Math.max(8, Math.round(C * 0.2))}px "Courier New", monospace`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    const modeC = s.mode === 'march' ? '行' : s.mode === 'deploy' ? '展' : '待';
                    ctx.fillText(`#${s.id}${modeC}`, bx, by + 0.5);
                    ctx.textBaseline = 'alphabetic';
                    break;
                }
            }
        }

        // 精灵 (多层: 底座 + 盔甲层 + 武器层, 学习 utils/unit_renderer.js)
        const spr = SPRITES[u.type] || SPRITES.generic;
        const facingWest = u.dir >= 5 && u.dir <= 7;
        const sw = w * (spr.scale || 1), sh = h * (spr.scale || 1);
        ctx.save();
        ctx.translate(x, y);
        if (spr.knight) {
            // 骑士: 4 向方向图 (主游戏 armor and weapon/knights/, 64x64)
            // 原版 unit_renderer.js: 64px 原图 scale(1.25) ≈ 80px ≈ 2.67 格 (骑马横跨 2 格以上)
            const ki = this.images[`armor and weapon/knights/p${u.player}_knight_${KNIGHT_DIR[u.dir % 8]}.png`];
            if (ki) {
                const ks = C * (64 * 1.25 / 30);
                ctx.drawImage(ki, -ks / 2, -ks / 2, ks, ks);
            }
        } else if (u.type === 'elephant_warrior') {
            // 象兵: 2x1 大象图。原始图片面朝左 (W): 图像右半边 = 面朝左时的右格 (基准格)。
            // 所有朝向以基准格中心 (= 锚点格中心, 当前原点) 为基准旋转/翻转 — 转向后不漂移
            // (旧实现围绕脚印包围盒中心, 面朝右/下时中心 ≠ 锚点 → 旋转后图像跳格)
            const ei = this.images[spr.base(u.player)];
            if (ei) {
                const d = ((u.dir % 8) + 8) % 8;
                if (d === 2) {
                    ctx.scale(-1, 1);   // 面朝右: 水平镜像 (围绕基准格)
                } else if (d !== 6) {
                    const rot = { 0: Math.PI / 2, 1: 3 * Math.PI / 4, 3: 5 * Math.PI / 4, 4: -Math.PI / 2, 5: -Math.PI / 4, 7: Math.PI / 4 }[d];
                    if (rot !== undefined) ctx.rotate(rot);
                }
                // 图像右半边中心 = 基准格中心 → 图像左上角 = 基准格 - (1.5C, 0.55C)
                ctx.drawImage(ei, -1.5 * C, -0.55 * C, C * 2, C * 1.1);
            }
        } else if (spr.ballista) {
            // 床弩: 底座 + 弩弓 铺满 3x3 (朝面方向旋转, 主游戏 ballista_base + crossbow 叠加)
            // 定格动画: 攻击播回弹 -1~-4 (发射), 装填播上弦 f1~f21, 装填完成满弦 final
            const bi = this.images['ballista/ballista_base.png'];
            let ci = this.images['ballista/ballista_crossbow.png'];
            if (u.state === 'attacking') {
                const fi = 1 + Math.min(3, Math.floor((u.animT / 0.3) * 4));
                ci = this.images[`ballista/ballista_crossbow_-${fi}.png`] || ci;
            } else if (u.reloadT > 0) {
                // 上弦 3 段 (主游戏 3 段状态机), 每段 2s: 段内各播 7 帧 f1..f7 / f8..f14 / f15..f21
                const reload = u.def.reload || 6;
                const p = 1 - u.reloadT / reload;
                const seg = Math.min(2, Math.floor(p * 3));
                const segP = p * 3 - seg;
                const fi = 1 + seg * 7 + Math.min(6, Math.floor(segP * 7));
                ci = this.images[`ballista/ballista_crossbow_f${fi}.png`] || ci;
            } else if (u.def.reload && u.cool > 0) {
                ci = this.images['ballista/ballista_crossbow_final.png'] || ci;   // 装填完满弦待发
            }
            if (bi) ctx.drawImage(bi, -sw / 2, -sh / 2, sw, sh);
            if (ci) {
                ctx.save();
                ctx.rotate(this._ballistaAngle(u));
                ctx.drawImage(ci, -sw / 2, -sh / 2, sw, sh);
                ctx.restore();
            }
            // 攻击时叠加箭矢
            if (u.state === 'attacking') {
                const ai = this.images['ballista/ballista_crossbow_arrow.png'];
                if (ai) {
                    ctx.save();
                    ctx.rotate(this._ballistaAngle(u));
                    ctx.drawImage(ai, -sw / 2, -sh / 2, sw, sh);
                    ctx.restore();
                }
            }
        } else {
            if (facingWest) ctx.scale(-1, 1);
            const bi = this.images[spr.base(u.player)];
            if (bi) ctx.drawImage(bi, -sw / 2, -sh / 2, sw, sh);
            // 盔甲/盾叠加层
            if (spr.layers) {
                spr.layers.forEach((lp, i) => {
                    let path = lp, rot = (spr.layerRot && spr.layerRot[i]) || 0;
                    if (u.type === 'shield_bearer' && i === 1) {
                        // 盾兵盾牌: 立盾 = shield2 正持, 碎盾 = broken, 默认 = shield 斜持
                        if (u.shieldBroken) { path = 'armor and weapon/shields/broken_shield.png'; rot = -45; }
                        else if (u.shieldMode === 'erected') { path = 'armor and weapon/shields/shield2.png'; rot = 0; }
                    }
                    const li = this.images[path];
                    if (!li) return;
                    ctx.save();
                    if (rot) ctx.rotate(rot * Math.PI / 180);
                    ctx.drawImage(li, -sw / 2, -sh / 2, sw, sh);
                    ctx.restore();
                });
            }
            // 武器层 (资产就绪用图, 否则像素回退)
            let drewWeapon = false;
            if (spr.bow) {
                // 弓/弩: 常驻持弓图 (面朝旋转); 攻击播拉弦帧, 弩手装填播上弦帧 (定格动画)
                const isBow = u.type === 'archer';
                let path = spr.bow;
                if (u.state === 'attacking') {
                    const n = isBow ? 4 : 5;   // 弓 flash_1~4 (拉满), 弩 crossbow_6~2 (放弦)
                    const t = Math.min(1, u.animT / 0.3);
                    const fi = isBow
                        ? 1 + Math.min(n - 1, Math.floor(t * n))
                        : n - Math.min(n - 1, Math.floor(t * n));
                    path = isBow ? `armor and weapon/bow_flash/bow_flash_${fi}.png` : `armor and weapon/crossbow_flash/crossbow_${fi + 1}.png`;
                } else if (u.reloadT > 0 && !isBow) {
                    // 弩手装填: 上弦定格 crossbow_2→6 (2s)
                    const p = 1 - u.reloadT / (u.def.reload || 2);
                    const fi = 2 + Math.min(4, Math.floor(p * 5));
                    path = `armor and weapon/crossbow_flash/crossbow_${fi}.png`;
                }
                const bi = this.images[path];
                if (bi) {
                    ctx.save();
                    // 面朝西时外层已 scale(-1,1) 水平镜像 → 旋转角减 180° 抵消
                    // (否则合成垂直镜像, 弓/弩上下颠倒 — 修复 P2 武器图片未对应翻转)
                    ctx.rotate(((u.dir * 45 - 90) - (facingWest ? 180 : 0)) * Math.PI / 180);
                    ctx.drawImage(bi, -sw / 2, -sh / 2, sw, sh);
                    ctx.restore();
                    drewWeapon = true;
                }
            } else if (spr.weapon) {
                const wi = this.images[spr.weapon];
                if (wi) {
                    ctx.save();
                    if (spr.weaponRot) ctx.rotate(spr.weaponRot * Math.PI / 180);
                    ctx.drawImage(wi, -sw / 2, -sh / 2, sw, sh);
                    ctx.restore();
                    drewWeapon = true;
                }
            }
            if (!drewWeapon) {
                const fn = WEAPON_DRAW[u.type];
                if (fn) fn(ctx, sw, sh);
            }
        }
        ctx.restore();

        // 攻击动画: 白闪 + 挥砍
        if (u.state === 'attacking') {
            const t = u.animT / 0.3;
            ctx.fillStyle = `rgba(255,255,255,${0.5 * (1 - t)})`;
            ctx.fillRect(x - w / 2, y - h / 2, w, h);
            const ang = (u.dir * 45 - 90) * Math.PI / 180;
            ctx.strokeStyle = 'rgba(255,255,220,0.9)';
            ctx.lineWidth = 3;
            const s1 = C * 0.5 + t * C * 0.8, s2 = C * 0.9 + t * C * 0.4;
            ctx.beginPath();
            ctx.moveTo(x + Math.cos(ang) * s1, y + Math.sin(ang) * s1);
            ctx.lineTo(x + Math.cos(ang) * s2, y + Math.sin(ang) * s2);
            ctx.stroke();
        }

        // 装填进度 (弩手/床弩)
        if (u.reloadT > 0 && u.def.reload) {
            const p = 1 - u.reloadT / u.def.reload;
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            ctx.fillRect(x - C * 0.35, y - C * 0.78, C * 0.7, 4);
            ctx.fillStyle = '#ffb300';
            ctx.fillRect(x - C * 0.35, y - C * 0.78, C * 0.7 * p, 4);
        }

        // 采矿进度 (健壮民夫 2 倍停顿)
        if (u.mining && u.mining.phase === 'wait') {
            const p = 1 - u.mining.timer / (u.def.mineWait || this.game.R.ORE_MINE_WAIT);
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            ctx.fillRect(x - C * 0.35, y - C * 0.78, C * 0.7, 4);
            ctx.fillStyle = '#4fc3f7';
            ctx.fillRect(x - C * 0.35, y - C * 0.78, C * 0.7 * p, 4);
        }

        // 血条
        const hp = Math.max(0, u.hp / u.maxHp);
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillRect(x - C * 0.35, y - C * 0.68, C * 0.7, 4);
        ctx.fillStyle = hp > 0.5 ? '#66bb6a' : hp > 0.25 ? '#ffa726' : '#ef5350';
        ctx.fillRect(x - C * 0.35, y - C * 0.68, C * 0.7 * hp, 4);
        // 护甲耐久
        if (u.armorDur > 0 && u.def.armor) {
            ctx.fillStyle = '#90a4ae';
            ctx.fillRect(x - C * 0.35, y - C * 0.63, C * 0.7 * (u.armorDur / u.def.armor[1]), 2);
        }
    }

    // 投射物 (记录在渲染器: 攻击时由 main 调用)
    // kind='bolt' → 床弩/箭塔巨箭 (长箭飞行 + 命中闪光); kind='throw' → 投掷者民夫石块 (抛物线); 其余 → 小弹点
    addProjectile(fx, fy, tx, ty, player, kind) {
        if (kind === 'bolt') this.bolts.push({ fx, fy, tx, ty, t: 0, dur: 0.38, player });
        else if (kind === 'throw') this.thrown.push({ fx, fy, tx, ty, t: 0, dur: 0.45, player });
        else this.projectiles.push({ fx, fy, tx, ty, t: 0, dur: 0.18, player });
    }

    // 投掷者民夫投掷动画: 石块抛物线飞向大营 (资源入库时四角齐投)
    drawThrown() {
        const ctx = this.ctx;
        this.thrown = this.thrown.filter(p => p.t < p.dur);
        for (const p of this.thrown) {
            p.t += 1 / 60;
            const k = Math.min(1, p.t / p.dur);
            const x = p.fx + (p.tx - p.fx) * k;
            const y = p.fy + (p.ty - p.fy) * k - Math.sin(k * Math.PI) * 16;   // 抛物线拱高 16px
            ctx.fillStyle = '#b98d5a';
            ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = 'rgba(255,255,255,0.28)';
            ctx.beginPath(); ctx.arc(x - 1, y - 1, 1.4, 0, Math.PI * 2); ctx.fill();
        }
    }

    drawProjectiles() {
        const ctx = this.ctx;
        this.projectiles = this.projectiles.filter(p => p.t < p.dur);
        for (const p of this.projectiles) {
            p.t += 1 / 60;
            const k = Math.min(1, p.t / p.dur);
            const x = p.fx + (p.tx - p.fx) * k, y = p.fy + (p.ty - p.fy) * k;
            ctx.fillStyle = p.player === 1 ? '#ffd54f' : '#ff8a65';
            ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
        }
    }

    // 床弩/箭塔巨箭: 木杆 + 铁头 + 尾羽 + 速度拖尾, 沿飞行方向旋转; 命中末端 → 冲击闪光
    drawBolts() {
        const ctx = this.ctx;
        const C = this._cell();
        if (!this.bolts) this.bolts = [];
        if (!this.impacts) this.impacts = [];
        this.bolts = this.bolts.filter(p => p.t < p.dur);
        for (const p of this.bolts) {
            p.t += 1 / 60;
            const k = Math.min(1, p.t / p.dur);
            const x = p.fx + (p.tx - p.fx) * k, y = p.fy + (p.ty - p.fy) * k;
            if (k >= 1) { this.impacts.push({ x: p.tx, y: p.ty, t: 0 }); continue; }
            const ang = Math.atan2(p.ty - p.fy, p.tx - p.fx);
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(ang);
            const L = C * 0.9, W = C * 0.14;
            // 速度拖尾
            ctx.strokeStyle = 'rgba(255,255,255,0.35)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(-L * 1.6, 0); ctx.lineTo(-L * 0.3, 0);
            ctx.stroke();
            // 木杆
            ctx.fillStyle = '#8a6d3b';
            ctx.fillRect(-L / 2, -W / 2, L * 0.9, W);
            // 铁头
            ctx.fillStyle = '#d9d9d9';
            ctx.beginPath();
            ctx.moveTo(L / 2, 0);
            ctx.lineTo(L * 0.15, -W * 0.9);
            ctx.lineTo(L * 0.15, W * 0.9);
            ctx.closePath(); ctx.fill();
            // 尾羽
            ctx.fillStyle = p.player === 1 ? '#e53935' : '#1e88e5';
            ctx.fillRect(-L / 2, -W * 1.5, W * 0.5, W * 3);
            ctx.restore();
        }
    }

    // 巨箭命中冲击: 扩散白黄环 + 核心闪光
    drawImpacts() {
        const ctx = this.ctx;
        if (!this.impacts) this.impacts = [];
        this.impacts = this.impacts.filter(d => d.t < 0.35);
        for (const d of this.impacts) {
            d.t += 1 / 60;
            const k = d.t / 0.35;
            ctx.globalAlpha = 0.85 * (1 - k);
            ctx.strokeStyle = '#fff8e1';
            ctx.lineWidth = 2.5;
            ctx.beginPath(); ctx.arc(d.x, d.y, 3 + k * 14, 0, Math.PI * 2); ctx.stroke();
            ctx.fillStyle = 'rgba(255,255,255,0.5)';
            ctx.beginPath(); ctx.arc(d.x, d.y, 2 + k * 6, 0, Math.PI * 2); ctx.fill();
            ctx.globalAlpha = 1;
        }
    }

    render() {
        if (!this.projectiles) this.projectiles = [];
        if (!this.deaths) this.deaths = [];
        if (!this.shieldFx) this.shieldFx = [];
        if (!this.headAng) this.headAng = new Map();
        if (!this.bolts) this.bolts = [];
        if (!this.impacts) this.impacts = [];
        if (!this.thrown) this.thrown = [];
        const now = performance.now();
        this._dt = this._lastTs ? (now - this._lastTs) / 1000 : 1 / 60;
        this._lastTs = now;
        // 地砖贴图异步加载完成 → 重建地面
        if (!this._groundReady && (this.images['grids/grass_grid.png'] || this.images['grids/grass_grid_2.png'] || this.images['grids/grass_grid_3.png'])) {
            this._buildGround();
        }
        const ctx = this.ctx;
        const C = this._cell();
        // 相机: 缩放 + 平移 (main.js 滚轮/拖动更新 cam; dpr 由 main.js 设置)
        const z = this.cam ? this.cam.zoom : 1;
        const cx = this.cam ? this.cam.x : 0, cy = this.cam ? this.cam.y : 0;
        const dpr = this.dpr || 1;
        // ★ 修复: 棋盘缩放到小于窗口时, 窗口剩余部分残留上一帧像素 —
        // 先在设备坐标下铺满整个画布底色 (覆盖全部可见区域), 再应用世界变换绘制
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#232b33';
        ctx.fillRect(0, 0, this.canvas.width / dpr, this.canvas.height / dpr);
        ctx.setTransform(dpr * z, 0, 0, dpr * z, -cx * dpr * z, -cy * dpr * z);
        ctx.imageSmoothingEnabled = false;
        this.drawGround();
        this.drawRanges();
        this.drawShieldRanges();
        // 矿石
        for (const o of this.game.ores) this.drawOre(o);
        // 大营
        for (const p of [1, 2]) this.drawCamp(this.game.camps[p], p);
        // 次级营地
        this.drawSubCamps();
        // 产出中单位虚影 (读条渐显)
        this.drawProductionGhosts();
        // 城墙
        this.drawWalls();
        // 箭塔
        this.drawTowers();
        // 单位
        for (const u of this.game.units) if (!u.dead) this.drawUnit(u);
        this.drawProjectiles();
        this.drawThrown();
        this.drawBolts();
        this.drawImpacts();
        this.drawDeaths();
        this.drawShieldFx();
        this.drawHealFx();
    }

    // 治疗闪光 (fx 'heal'): 绿色扩散圈
    drawHealFx() {
        const ctx = this.ctx;
        if (!this.healFx) this.healFx = [];
        this.healFx = this.healFx.filter(d => d.t < 0.6);
        for (const d of this.healFx) {
            d.t += 1 / 60;
            const k = d.t / 0.6;
            ctx.globalAlpha = 0.9 * (1 - k);
            ctx.strokeStyle = '#2ecc71';
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(d.x, d.y, 8 + k * 16, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
        }
    }

    // 盾牌格挡闪光 (fx 'shield')
    drawShieldFx() {
        const ctx = this.ctx;
        if (!this.shieldFx) this.shieldFx = [];
        this.shieldFx = this.shieldFx.filter(d => d.t < 0.4);
        for (const d of this.shieldFx) {
            d.t += 1 / 60;
            const k = d.t / 0.4;
            ctx.globalAlpha = 0.9 * (1 - k);
            ctx.strokeStyle = '#5dade2';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(d.x, d.y, 10 + k * 14, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
        }
    }

    drawDeaths() {
        const ctx = this.ctx;
        this.deaths = this.deaths.filter(d => d.t < 0.8);
        for (const d of this.deaths) {
            d.t += 1 / 60;
            const k = d.t / 0.8;
            ctx.globalAlpha = 0.8 * (1 - k);
            ctx.strokeStyle = '#ff7043';
            ctx.lineWidth = 3;
            const s = 8 + k * 10;
            ctx.beginPath();
            ctx.moveTo(d.x - s, d.y - s); ctx.lineTo(d.x + s, d.y + s);
            ctx.moveTo(d.x + s, d.y - s); ctx.lineTo(d.x - s, d.y + s);
            ctx.stroke();
            ctx.globalAlpha = 1;
        }
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Renderer, SPRITE_MAP };
}
