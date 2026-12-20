#!/usr/bin/env node
/**
 * collaborator_feedback_test.js — 采纳《warpiece-feedback》后的回归（2026-12-20）
 *
 * 覆盖：
 *  - 空营占领：攻方存活单位（ID 去重）≥3 且营内无守军 → 进攻方胜；1/2 人仅进入不结束；有守军不触发；P1/P2 对称。
 *  - 单移/群移共用同一套占领判定；多格单位不按格子重复计人。
 *  - 训练说明与实际转职属性同源：所有可用训练按钮 + 全兵种描述字段与 Unit.setUnitProperties / data/units.json 一致。
 *  - 批量训练面板描述同样由真实属性生成。
 *  - F1 控制说明不再写死“每回合可移动两次”，写明首次移动/兵种步数、S/空格/Ctrl+方向键。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { AuthoritativeMatch } = require('../server/engine/match');

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const game = mode => new AuthoritativeMatch({ mode, mapName: '完全平原.json' });
const step = (row, col, dx = 1) => ({ from: { row, col }, to: { row, col: col + dx } });
const batch = moves => ({ type: 'moveGroup', moves });

/** 与协作者脚本相同的进营场景：P1/P2 × 1..4 人；单人走 move，多人走 moveGroup */
async function occupation(p, n) {
    const m = game('standard'), g = m.game, b = g.structureManager.getBase(3 - p);
    try {
        if (p === 2) assert((await m.applyIntent(1, { type: 'endTurn' })).ok, '轮到 P2 失败');
        const dir = p === 1 ? 1 : -1;
        const col = (p === 1 ? b.startCol : b.endCol) - dir;
        assert(g.structureManager.hasOpponentUnitsInEnemyBase(p) === false, '前置：空营不应有守军');
        const moves = [];
        for (let i = 0; i < n; i++) {
            const row = b.startRow + 1 + i;
            assert(g.placePiece(row, col, p, 'civilian'), '营外放置失败');
            moves.push(step(row, col, dir));
        }
        const res = await m.applyIntent(p, n === 1 ? { type: 'move', ...moves[0] } : batch(moves));
        const inside = moves.filter(x => g.grid[x.to.row] && g.grid[x.to.row][x.to.col] && g.grid[x.to.row][x.to.col].player === p).length;
        assert(res.ok, `进营操作被拒：${q({ code: res.code, err: res.error })}`);
        assert(inside === n, `应进入 ${n} 人，实际 ${inside}`);
        if (n >= 3) assert(m.finished && m.winner === p, `${n} 人（无守军）应判 P${p} 胜：${q({ finished: m.finished, winner: m.winner, inside })}`);
        else assert(!m.finished, `${n} 人不应结束对局`);
        return `进入 ${inside} 人；winner=${m.winner}；finished=${m.finished}`;
    } finally { m.dispose(); }
}

(async () => {
    console.log('\n协作者反馈回归：空营占领 / 训练属性说明 / F1 控制说明\n' + '='.repeat(64));

    for (const p of [1, 2]) {
        for (const n of [1, 2, 3, 4]) {
            await check(`B${p}-${n} 空营占领：P${p} ${n} 人进入空营（${n >= 3 ? '≥3 → 攻方胜' : '不足3 → 不结束'}）`, () => occupation(p, n));
        }
        await check(`B${p}-守军 营内已有 ${p === 1 ? 'P2' : 'P1'} 守军时，4 名攻方不触发占领胜利`, async () => {
            const m = game('standard'), g = m.game, b = g.structureManager.getBase(3 - p);
            try {
                for (let i = 0; i < 4; i++) assert(g.placePiece(b.startRow + i, b.startCol, p, 'civilian'), '放攻方失败');
                assert(g.placePiece(b.endRow, b.endCol, 3 - p, 'civilian'), '放守军失败');
                const ended = g.checkGameEnd();
                assert(!ended && !m.finished && !m.winner, '有守军不应判占领胜利：' + q({ ended, finished: m.finished, winner: m.winner }));
                return '4 攻方 + 1 守军 → 不结束';
            } finally { m.dispose(); }
        });
    }

    await check('B-去重 同一多格单位只计 1 人；存活单位 ID 去重；checkEnemyInBase 返回攻方存活人数', async () => {
        const m = game('standard'), g = m.game;
        try {
            const b = g.structureManager.getBase(2);
            const cells = [];
            for (let r = b.startRow; r <= b.endRow; r++) for (let c = b.startCol; c <= b.endCol; c++) { g.grid[r][c] = null; cells.push([r, c]); }
            // 直接放对象以模拟多格单位（同一对象出现在多个格子）：应只算 1 人
            const UnitClass = g.grid.flat().find(Boolean).constructor;
            const big = new UnitClass(1, cells[0][0], cells[0][1], 'elephant_warrior'); big.id = 'dedupe_big';
            g.grid[cells[0][0]][cells[0][1]] = big;
            g.grid[cells[1][0]][cells[1][1]] = big;
            assert(g.battleManager.checkEnemyInBase(1) === 1, '同一单位占两格应只计 1 人，实际 ' + g.battleManager.checkEnemyInBase(1));
            const a = new UnitClass(1, cells[2][0], cells[2][1], 'civilian'); a.id = 'dedupe_a'; g.grid[cells[2][0]][cells[2][1]] = a;
            const c = new UnitClass(1, cells[3][0], cells[3][1], 'civilian'); c.id = 'dedupe_c'; g.grid[cells[3][0]][cells[3][1]] = c;
            assert(g.battleManager.checkEnemyInBase(1) === 3, '3 个不同存活单位应计 3 人，实际 ' + g.battleManager.checkEnemyInBase(1));
            // 加一名守军 → 0（不触发占领）
            const d = new UnitClass(2, cells[4][0], cells[4][1], 'civilian'); d.id = 'dedupe_def'; g.grid[cells[4][0]][cells[4][1]] = d;
            assert(g.battleManager.checkEnemyInBase(1) === 0, '有守军应返回 0，实际 ' + g.battleManager.checkEnemyInBase(1));
            // 标记攻方死亡 → 不计
            g.grid[cells[4][0]][cells[4][1]] = null;
            a.isDead = true; g.grid[cells[2][0]][cells[2][1]] = null;
            assert(g.battleManager.checkEnemyInBase(1) === 2, '死亡单位不应计入，实际 ' + g.battleManager.checkEnemyInBase(1));
            return '同一单位 2 格 → 1；3 个不同单位 → 3；有守军 → 0；死亡单位不计 → 2';
        } finally { m.dispose(); }
    });

    await check('T-单项 训练按钮描述与转职后实际属性一致（剑兵护甲3 / 矛兵护甲3 / 骑士学徒移速5 / 迅捷民夫 6·6·5）', async () => {
        const m = game('standard'), g = m.game, tm = g.trainingManager;
        try {
            const UnitClass = g.grid.flat().find(Boolean).constructor;
            const src = new UnitClass(1, 15, 15, 'civilian');
            g.playerManager.players[1].trainingPoints = 20;
            g.playerManager.players[1].gold = 200;
            const targets = [
                ['sword_warrior', { hp: 8, armor: 3, move: 3 }],
                ['spearman', { hp: 8, armor: 3, move: 2 }],
                ['knight_apprentice', { hp: 10, armor: 4, move: 5, atk: 10 }],
                ['swift_civilian', { hp: 6, armor: 0, move: 5, atk: 6 }]
            ];
            const out = [];
            for (const [type, exp] of targets) {
                const opt = tm.getAvailableTrainings(src).find(t => t.type === type);
                assert(opt, '缺少训练选项 ' + type);
                const stats = tm.getTrainingStats(type);
                for (const [k, v] of Object.entries(exp)) assert(stats[k] === v, `${type}.${k} 期望 ${v}，实际 ${stats[k]}`);
                assert(opt.desc === tm.describeTraining(type), type + ' 描述未走统一属性源');
                // 正则口径与协作者脚本一致：描述里每个生命值/护甲/移速数字都必须等于真实属性
                const fields = [...opt.desc.matchAll(/(生命值|攻击力|护甲|移速)\s*(\d+)/g)];
                const keyMap = { '生命值': 'hp', '攻击力': 'atk', '护甲': 'armor', '移速': 'move' };
                assert(fields.length >= 3, type + ' 描述缺少属性字段：' + opt.desc);
                for (const x of fields) assert(Number(x[2]) === stats[keyMap[x[1]]], `${type} 描述「${x[0]}」与实际不符：${opt.desc}`);
                out.push(type + '：' + opt.desc);
            }
            return out.join('；');
        } finally { m.dispose(); }
    });

    await check('T-全兵种 所有训练目标的 describeTraining 数值与 getTrainingStats 一致；批量面板同源刷新', async () => {
        const m = game('standard'), g = m.game, tm = g.trainingManager;
        try {
            const allTypes = ['swift_civilian', 'thrower_civilian', 'strong_civilian', 'sword_warrior', 'spearman',
                'knight_apprentice', 'armor_destroyer', 'cavalry', 'axe_warrior', 'strongman', 'shield_bearer',
                'archer', 'crossbowman', 'ballista', 'knight', 'mage', 'healer'];
            const keys = ['swift', 'thrower', 'strong', 'sword', 'spear', 'knight-apprentice', 'armor-destroyer', 'cavalry',
                'axe', 'strongman', 'shield', 'archer', 'crossbowman', 'ballista', 'knight', 'mage', 'healer'];
            const keyToType = { swift: 'swift_civilian', thrower: 'thrower_civilian', strong: 'strong_civilian', sword: 'sword_warrior', spear: 'spearman', 'knight-apprentice': 'knight_apprentice', 'armor-destroyer': 'armor_destroyer', cavalry: 'cavalry', axe: 'axe_warrior', strongman: 'strongman', shield: 'shield_bearer', archer: 'archer', crossbowman: 'crossbowman', ballista: 'ballista', knight: 'knight', mage: 'mage', healer: 'healer' };
            for (const type of allTypes) {
                const stats = tm.getTrainingStats(type);
                assert(stats && stats.hp > 0, type + ' 无真实属性');
                const desc = tm.describeTraining(type);
                const fields = [...desc.matchAll(/(生命值|攻击力|护甲|移速|射程)\s*(\d+)/g)];
                const keyMap = { '生命值': 'hp', '攻击力': 'atk', '护甲': 'armor', '移速': 'move', '射程': 'range' };
                assert(fields.length >= 2, type + ' 描述过短：' + desc);
                for (const x of fields) assert(Number(x[2]) === stats[keyMap[x[1]]], `${type} 描述字段 ${x[0]} 与实际不符：${desc} vs ${q(stats)}`);
            }
            const html = keys.map(k => `<button id="batch-train-${k}"><span class="btn-desc">旧文案</span></button>`).join('');
            const out = tm._applyBatchTrainingDescriptions(html);
            assert(!out.includes('旧文案'), '批量旧文案未被替换');
            for (const k of keys) {
                const desc = tm.describeTraining(keyToType[k]);
                assert(out.includes(desc), `批量按钮 ${k} 描述未同源：期望包含 ${desc}`);
            }
            return `17 个训练目标描述字段全部与真实属性一致；17 个批量按钮描述均由同一属性源生成`;
        } finally { m.dispose(); }
    });

    await check('H-F1 控制说明：去掉“每回合可移动两次”，写明首次移动/兵种步数、S/空格、Ctrl+方向键', async () => {
        const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
        const start = html.indexOf('id="controls-overlay"');
        const end = html.indexOf('id="dim-overlay"', start);
        assert(start > 0 && end > start, '未找到 F1 控制说明区域');
        const help = html.slice(start, end);
        assert(!/每回合可移动两次/.test(help), 'F1 仍写死每回合移动两次');
        assert(/首次移动消耗行动点/.test(help) && /可移动步数因兵种与状态而异/.test(help), '未说明首次移动扣点 / 步数因兵种状态而异');
        assert(/Ctrl\+方向键/.test(help), '缺少 Ctrl+方向键 原地转向说明');
        assert(/空格/.test(help) && /<b>S<\/b> 不是移动键/.test(help), '缺少 S 不是移动键 / 空格说明');
        return 'F1 文案已更新：首次移动/步数因兵种状态而异；S/空格/Ctrl+方向键 均有说明';
    });

    console.log('\n' + '─'.repeat(64));
    console.log(`协作者反馈回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
