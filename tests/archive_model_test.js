#!/usr/bin/env node
/**
 * archive_model_test.js — 存档库统一模型 / 本机地图库（2026-12-21）
 *
 * 覆盖：
 *  - SaveCodec.mapSignature：地图与存档同地形得到同一指纹，不同地形不同；mapName(mn) 在游戏存档往返保留；
 *  - ArchiveModel.parseArchiveText：紧凑存档/地图、展开地图、旧展开存档、base64、坏输入拒绝；
 *  - uniqueSaveName：同名不覆盖（（导入 2/3…）），过长截断；
 *  - buildFolders：同图存档归入同一地图文件夹；本机地图 > 公共地图 > 存档共用（提取）；去重、排序、命名/来源；
 *  - LocalArchiveStore：账号隔离、保存/列表/读取/删除、按地形指纹去重更新；
 *  - 联调：LocalSaveStore 保存的多个存档 + 本机地图 + 公共地图 → 存档库文件夹。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const SaveCodec = require('../managers/save_codec.js');

function makeMemStorage() {
    const m = new Map();
    return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear(), get length() { return m.size; }, key: i => Array.from(m.keys())[i] ?? null };
}
globalThis.localStorage = makeMemStorage();
try { delete globalThis.indexedDB; } catch (_) {}
const ArchiveModel = require('../utils/archive_model.js');
const LocalArchiveStore = require('../utils/local_archive_store.js');
const LocalSaveStore = require('../utils/local_save_store.js');

let passed = 0, failed = 0;
async function check(name, fn) { try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); } catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); } }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function assertEq(a, b, m) { if (q(a) !== q(b)) throw new Error((m || '断言失败') + '：' + q(a) + ' ≠ ' + q(b)); }

function makeGrid(w, h, variant) {
    const cells = [];
    for (let r = 0; r < h; r++) {
        const row = [];
        for (let c = 0; c < w; c++) {
            let terrainType = 'plains', height = 0;
            if (variant === 'A') {
                if ((r === 0 && c < 4) || c === 2 && r > 2) { terrainType = 'water'; height = -1; }
                else if (r === h - 1 && c < 3) { terrainType = 'mountain'; height = 1; }
            } else if (variant === 'B') {
                if (r < 2) { terrainType = 'mountain'; height = 2; }
                else if (c === 0) { terrainType = 'water'; height = -2; }
                else if (r === h - 1 && c > w - 4) { terrainType = 'plains'; height = 1; }
            } else if (variant === 'C') {
                if (r === 0) { terrainType = 'plains'; height = -1; }
                else if (c === 0) { terrainType = 'mountain'; height = 3; }
            } else if (variant === 'E') {
                if (r === 1) { terrainType = 'mountain'; height = 2; }
                else if (c === 1) { terrainType = 'water'; height = -1; }
            } else {
                if ((r + c) % 7 === 0) { terrainType = 'plains'; height = 1; }
            }
            row.push({ terrainType, height, states: [] });
        }
        cells.push(row);
    }
    return cells;
}
function mapCompact(name, cells) {
    return SaveCodec.mapToCompact({ name, width: cells[0].length, height: cells.length, cells, units: [] });
}
function saveCompact(name, mapOrCells, opts = {}) {
    const map = Array.isArray(mapOrCells) ? mapCompact('map', mapOrCells) : mapOrCells;
    const c = { _v: '3.0', type: 'game_save', n: name, w: map.w, h: map.h, g: map.g };
    if (opts.mn) c.mn = opts.mn;
    if (opts.rn) c.rn = opts.rn;
    if (opts.mode) c.m = opts.mode;
    if (opts.gt) c.gt = opts.gt;
    return c;
}

(async () => {
    console.log('\n存档库模型 / 地图文件夹 / 本机地图库测试\n' + '='.repeat(58));
    const W = 20, H = 10;
    const cellsA = makeGrid(W, H, 'A');
    const cellsB = makeGrid(W, H, 'B');
    const cellsC = makeGrid(W, H, 'C');
    const cellsD = makeGrid(W, H, 'D');

    await check('T1 地图指纹：同地形地图/存档签名相同，不同地形不同；坏数据返回空；存档 mn 往返保留', async () => {
        const mapA = mapCompact('A地图', cellsA);
        const saveA = saveCompact('存档A', mapA, { mn: 'A地图' });
        const sigMapA = SaveCodec.mapSignature(mapA);
        const sigSaveA = SaveCodec.mapSignature(saveA);
        assert(sigMapA && sigMapA === sigSaveA, '地图与同地形存档指纹应一致：' + sigMapA + ' vs ' + sigSaveA);
        assert(SaveCodec.mapSignature(mapCompact('B地图', cellsB)) !== sigMapA, '不同地形指纹不应相同');
        assert(SaveCodec.mapSignature({ _v: '3.0', w: 20, h: 10, g: 'bad' }) === '', '坏 RLE 应返回空签名');
        assert(SaveCodec.mapSignature(null) === '', 'null 应返回空签名');
        // SaveCodec.toCompact/fromCompact 保留 mapName（mn）
        const grid = cellsA.map(row => row.map(c => ({ terrainType: c.terrainType, height: c.height, states: [] })));
        const compact = SaveCodec.toCompact({
            type: 'game_save', name: '带地图名存档', mapName: '我的地图', gridSizeX: W, gridSizeY: H, grid,
            gameMode: 'deployment', gameModeType: 'hotseat', pieces: [], playerStats: {}, bases: {}, trainingCamps: {}, campfires: {}, cards: {}, cardPool: [], cardStates: {}, usedNames: [], formationStates: null, runtime: null,
            currentPlayer: 1, roundNumber: 2, isDaytime: true, isPreparationPhase: false
        });
        assert(compact.mn === '我的地图', 'toCompact 应写入 mn：' + q(compact.mn));
        const back = SaveCodec.fromCompact(compact);
        assert(back.mapName === '我的地图' && back.name === '带地图名存档', 'fromCompact 应还原 mapName');
        assert(SaveCodec.mapSignature(compact) === sigMapA, '游戏存档与地图指纹应一致');
        return `A 地图/存档签名一致 ${sigMapA}；不同地形不同；mn 往返保留`;
    });

    await check('T2 导入解析：紧凑存档 / 紧凑地图 / 展开地图转紧凑 / 旧展开存档 / base64 / 坏输入拒绝', async () => {
        const mapA = mapCompact('地图甲', cellsA);
        const saveA = saveCompact('存档甲', mapA, { mn: '地图甲', rn: 3, mode: 'deployment' });
        let r = ArchiveModel.parseArchiveText(JSON.stringify(saveA), 'a.warpiece.json');
        assert(r.kind === 'save' && r.name === '存档甲' && r.signature === SaveCodec.mapSignature(mapA) && r.roundNumber === 3, '紧凑存档解析不对：' + q(r));
        r = ArchiveModel.parseArchiveText(JSON.stringify(mapA), 'm.warpiecemap.json');
        assert(r.kind === 'map' && r.name === '地图甲' && r.compact.type === 'map_editor_save' && r.signature, '紧凑地图解析不对：' + q(r));
        const expandedMap = { type: 'map_editor_save', name: '展开地图', width: W, height: H, cells: cellsA, units: [] };
        r = ArchiveModel.parseArchiveText(JSON.stringify(expandedMap), 'expanded.json');
        assert(r.kind === 'map' && r.compact._v === '3.0' && r.compact.type === 'map_editor_save' && r.compact.g && r.name === '展开地图', '展开地图应转紧凑：' + q(r.kind));
        assert(r.signature === SaveCodec.mapSignature(mapA), '展开地图转紧凑后指纹应一致');
        const expandedSave = { name: '旧展开档', type: 'game_save', gameMode: 'deployment', gameModeType: 'ai', aiPlayerId: 2, grid: cellsA.map(row => row.map(c => ({ terrainType: c.terrainType, height: c.height, states: [] }))), pieces: [] };
        r = ArchiveModel.parseArchiveText(JSON.stringify(expandedSave), 'old.warpiece.json');
        assert(r.kind === 'save' && r.expanded === true && r.compact === null && r.loadText.startsWith('{') && r.raw && r.raw.gameModeType === 'ai', '展开旧存档应返回 loadText/raw 但不重编码');
        const b64 = Buffer.from(JSON.stringify(saveA), 'utf8').toString('base64');
        r = ArchiveModel.parseArchiveText(b64, 'b64.txt');
        assert(r.kind === 'save' && r.compact && r.signature === SaveCodec.mapSignature(mapA) && r.loadText.startsWith('{'), 'base64 存档解析不对：' + q(r));
        for (const [label, text] of [['空', ''], ['坏JSON', '{bad'], ['数组', '[]'], ['空v3', '{"_v":"3.0"}'], ['任意JSON', '{"hello":1}'], ['坏base64', 'aGVsbG8='], ['截断档', JSON.stringify({ _v: '3.0', type: 'game_save', w: 50, h: 30, g: 'd' })]]) {
            let threw = false;
            try { ArchiveModel.parseArchiveText(text, 'x.json'); } catch (_) { threw = true; }
            assert(threw, label + ' 应被拒绝');
        }
        return '紧凑/展开/ base64 正确识别；6 类坏输入全部拒绝；展开旧档不重编码';
    });

    await check('T3 导入存档重名不覆盖：追加（导入 2/3…），长名截断 ≤120', async () => {
        assertEq(ArchiveModel.uniqueSaveName(['A', 'B'], 'C'), 'C');
        assertEq(ArchiveModel.uniqueSaveName(['A'], 'A'), 'A（导入 2）');
        assertEq(ArchiveModel.uniqueSaveName(['A', 'A（导入 2）'], 'A'), 'A（导入 3）');
        assertEq(ArchiveModel.uniqueSaveName([], 'foo.warpiece.json'), 'foo');
        const longBase = '长'.repeat(130);
        const n1 = ArchiveModel.uniqueSaveName([], longBase);
        assert(n1.length <= 120, '普通长名应 ≤120，实际 ' + n1.length);
        const n2 = ArchiveModel.uniqueSaveName([n1], longBase);
        assert(n2.length <= 120 && /（导入 2）$/.test(n2), '追加后缀后仍应 ≤120 且带（导入 2）：len=' + n2.length);
        return `A→A（导入 2）→A（导入 3）；长名 ${n1.length}/${n2.length} 字符合规`;
    });

    await check('T4 文件夹整理：同名地图按 mn 归档；不同名称/含预置单位的地图各自保留；无地图名的旧存档按地形归为共用地图', async () => {
        const mapA = mapCompact('A地图', cellsA);
        const mapB = mapCompact('B地图', cellsB);
        const mapC = mapCompact('C地图', cellsC);
        const mapD = mapCompact('D本机图', cellsD);
        const t = (n) => 1700000000000 + n * 1000;
        const localMaps = [
            { id: 'mpA', name: '我的A共用图', updatedAt: t(10), compact: mapA },
            { id: 'mpD', name: 'D本机图', updatedAt: t(2), compact: mapD }
        ];
        const serverMaps = [
            { filename: 'A-public.json', name: '公共A', lastModified: t(1), compact: mapA }, // 同地形但不同名 → 独立地图文件夹
            { filename: 'A-local-copy.json', name: '我的A共用图', lastModified: t(11), compact: mapA }, // 同名同内容 → 与本机地图合并（本机优先）
            { filename: 'C.json', name: '公共C', lastModified: t(3), compact: mapC }
        ];
        const saves = [
            { meta: { id: 's1', name: 'A存档1', roundNumber: 2, gameMode: 'deployment', gameModeType: 'hotseat', updatedAt: t(5) }, compact: saveCompact('A存档1', mapA, { mn: '我的A共用图' }) },
            { meta: { id: 's2', name: 'A存档2', roundNumber: 4, gameMode: 'deployment', gameModeType: 'ai', updatedAt: t(8) }, compact: saveCompact('A存档2', mapA, { mn: '我的A共用图' }) }, // 同 mn → 同文件夹
            { meta: { id: 's3', name: 'B存档', roundNumber: 1, gameMode: 'standard', updatedAt: t(6) }, compact: saveCompact('B存档', mapB, { mn: 'B共用地图' }) }, // 无显式地图 → 共用地图（名字取 mn）
            { meta: { id: 's4', name: '旧档无地图名', roundNumber: 7, updatedAt: t(1) }, compact: saveCompact('旧档无地图名', makeGrid(W, H, 'E')) } // 旧档无 mn
        ];
        const { folders, stats } = ArchiveModel.buildFolders({ localMaps, serverMaps, saves });
        assertEq(stats, { folders: 6, saves: 4, localMaps: 2, publicMaps: 2, sharedMaps: 2 }, '统计不对');
        const fA = folders.find(f => f.signature === SaveCodec.mapSignature(mapA));
        assert(fA && fA.source === 'local' && fA.name === '我的A共用图' && fA.mapRecordId === 'mpA' && fA.saves.length === 2 && fA.serverFilename === 'A-local-copy.json', 'A 文件夹不对：' + q({ source: fA && fA.source, name: fA && fA.name, saves: fA && fA.saves.length, server: fA && fA.serverFilename }));
        assertEq(fA.saves.map(s => s.id), ['s2', 's1'], 'A 内存档应按 updatedAt 新→旧');
        const fB = folders.find(f => f.signature === SaveCodec.mapSignature(mapB));
        assert(fB && fB.source === 'extracted' && fB.synthetic === true && fB.name === 'B共用地图' && fB.saves.length === 1 && fB.compact.type === 'map_editor_save' && fB.compact._v === '3.0', 'B 自动整理地图文件夹不对：' + q({ source: fB && fB.source, name: fB && fB.name, comp: fB && fB.compact && fB.compact.type }));
        assert(!fB.compact.u || fB.compact.u.length === 0, '从存档提取的地图不应带单位');
        const fC = folders.find(f => f.signature === SaveCodec.mapSignature(mapC));
        assert(fC && fC.source === 'server' && fC.name === '公共C' && fC.saves.length === 0 && fC.serverFilename === 'C.json', '公共地图 C 文件夹不对');
        const fD = folders.find(f => f.signature === SaveCodec.mapSignature(mapD));
        assert(fD && fD.source === 'local' && fD.saves.length === 0 && fD.name === 'D本机图', '本机无存档地图 D 文件夹不对');
        const f4 = folders.find(f => f.saves.some(s => s.id === 's4'));
        assert(f4 && f4.source === 'extracted' && f4.name === '共用地图 · 旧档无地图名' && f4.signature === SaveCodec.mapSignature(saveCompact('x', makeGrid(W, H, 'E'))), '旧档无 mn 的共用地图名不对：' + q(f4 && f4.name));
        const fPublicA = folders.find(f => f.name === '公共A');
        assert(fPublicA && fPublicA.source === 'server' && fPublicA.saves.length === 0, '同地形不同名的公共地图应独立存在：' + q(fPublicA && { name: fPublicA.name, n: fPublicA.saves.length }));
        // 排序：有存档（A 最新 t8, B t6, 旧档 t1）→ 本机无存档（D）→ 公共无存档（公共A、公共C）
        assertEq(folders.map(f => f.name), ['我的A共用图', 'B共用地图', '共用地图 · 旧档无地图名', 'D本机图', '公共A', '公共C'], '文件夹顺序不对');
        assertEq(fA.width + 'x' + fA.height, W + 'x' + H, '尺寸不对');
        // 没有显式地图时：同 mn 的两个存档归为一个共用地图文件夹
        const onlySaves = ArchiveModel.buildFolders({ saves: [saves[0], saves[1]] });
        assert(onlySaves.folders.length === 1 && onlySaves.folders[0].saves.length === 2 && onlySaves.folders[0].name === '我的A共用图', '同 mn 存档应归为一个文件夹，实际 ' + onlySaves.folders.length);
        // 旧存档（无 mn）在相同地形有多个无单位显式地图时，不擅自归入任何一张，而是单独成为共用地图
        const legacyA = { meta: { id: 's5', name: '旧图A', roundNumber: 2, updatedAt: t(4) }, compact: saveCompact('旧图A', mapA) };
        const amb = ArchiveModel.buildFolders({ localMaps: [localMaps[0]], serverMaps: [serverMaps[0]], saves: [legacyA] });
        const legacyFolder = amb.folders.find(f => f.saves.some(s => s.id === 's5'));
        assert(legacyFolder && legacyFolder.source === 'extracted' && legacyFolder.name === '共用地图 · 旧图A' && amb.folders.filter(f => !f.synthetic).every(f => f.saves.length === 0), '歧义旧存档不应被塞进任意显式地图：' + q(legacyFolder && { name: legacyFolder.name, src: legacyFolder.source }));
        return `6 个文件夹：我的A共用图(本机,2存档,合并同名公共副本) / B共用地图(mn) / 旧档(提取) / D本机图 / 公共A / 公共C；同 mn 合并、无 mn 歧义单独归组`;
    });

    await check('T5 LocalArchiveStore：账号隔离、保存/读取/去重更新（同指纹保留 id/createdAt）、删除、非法地图拒绝', async () => {
        const aid = 'acct_arch_A', bid = 'acct_arch_B';
        const mapA = mapCompact('本机图A', cellsA);
        const mapA2 = mapCompact('本机图A-改', cellsA); // 同地形 → 去重更新
        const mapB = mapCompact('本机图B', cellsB);
        await LocalArchiveStore._resetBackendForTests();
        assertEq(await LocalArchiveStore.backend(), 'localstorage', 'Node 无 IDB 应回退 localstorage');
        const m1 = await LocalArchiveStore.saveMap(aid, { name: '地图一', compact: mapA, accountUsername: 'alice' });
        assert(m1.id && m1.signature === SaveCodec.mapSignature(mapA) && m1.source === 'local' && m1.width === W && m1.height === H, '保存元数据不对：' + q(m1));
        const m2 = await LocalArchiveStore.saveMap(aid, { name: '地图一', compact: mapA2, accountUsername: 'alice' });
        assert(m2.id === m1.id && m2.createdAt === m1.createdAt && m2.name === '地图一', '同名保存应更新同一记录并保留 id/createdAt：' + q({ m1: m1.id, m2: m2.id }));
        const mB = await LocalArchiveStore.saveMap(aid, { name: '地图B', compact: mapB });
        const mAlias = await LocalArchiveStore.saveMap(aid, { name: '地图一别名', compact: mapA, accountUsername: 'alice' });
        assert(mAlias.id !== m1.id && mAlias.signature === m1.signature, '不同名称同地形地图应各自保留：' + q({ id: mAlias.id, sig: mAlias.signature }));
        await LocalArchiveStore.saveMap(bid, { name: 'B账号地图', compact: mapCompact('B账号图', cellsC) });
        const listA = await LocalArchiveStore.listMaps(aid);
        assert(listA.length === 3 && listA.some(x => x.id === m1.id && x.name === '地图一') && listA.some(x => x.id === mAlias.id) && listA.some(x => x.id === mB.id), 'A 列表不对：' + q(listA.map(x => x.name)));
        const listB = await LocalArchiveStore.listMaps(bid);
        assert(listB.length === 1 && listB[0].name === 'B账号地图', 'B 账号隔离失败：' + q(listB.map(x => x.name)));
        const loaded = await LocalArchiveStore.loadMap(aid, m1.id);
        assert(loaded && loaded.type === 'map_editor_save' && loaded.n === '地图一' && SaveCodec.mapSignature(loaded) === SaveCodec.mapSignature(mapA2), 'loadMap 内容不对：' + q(loaded && loaded.n));
        assert((await LocalArchiveStore.loadMap(bid, m1.id)) === null, '跨账号 loadMap 不应读到');
        let threw = false; try { await LocalArchiveStore.saveMap(aid, { name: '坏图', compact: saveCompact('存档', mapA) }); } catch (_) { threw = true; }
        assert(threw, '存档（game_save）不应作为地图保存');
        threw = false; try { await LocalArchiveStore.saveMap('', { name: '无账号', compact: mapA }); } catch (_) { threw = true; }
        assert(threw, '无账号应拒绝保存');
        assertEq(await LocalArchiveStore.deleteMap(aid, m1.id), true, '删除应返回 true');
        const after = await LocalArchiveStore.listMaps(aid);
        assert(after.length === 2 && after.some(x => x.id === mB.id) && after.some(x => x.id === mAlias.id), '删除后列表不对：' + q(after.map(x => x.name)));
        assertEq(await LocalArchiveStore.deleteMap(aid, 'mp_missing'), false, '删不存在应返回 false');
        return `A/B 隔离；同名更新保留 id/createdAt；不同名同地形各自保留；load/delete/拒绝非法数据均正确`;
    });

    await check('T6 联调：LocalSaveStore 的存档 + LocalArchiveStore 本机地图 → 自动生成共用地图文件夹', async () => {
        const aid = 'acct_arch_int';
        const mapA = mapCompact('联调共用图', cellsA);
        const mapB = mapCompact('联调本机图B', cellsB);
        const a1 = await LocalSaveStore.save(aid, { name: '联调存档1', compact: saveCompact('联调存档1', mapA, { mn: '联调共用图', rn: 2 }), accountUsername: 'int' });
        const a2 = await LocalSaveStore.save(aid, { name: '联调存档2', compact: saveCompact('联调存档2', mapA, { mn: '联调共用图', rn: 5 }), accountUsername: 'int' });
        await LocalArchiveStore.saveMap(aid, { name: '我的联调图B', compact: mapB });
        const metas = await LocalSaveStore.list(aid);
        const saves = [];
        for (const meta of metas) saves.push({ meta, compact: await LocalSaveStore.load(aid, meta.id) });
        const localMaps = [];
        for (const mm of await LocalArchiveStore.listMaps(aid)) localMaps.push(Object.assign({ compact: await LocalArchiveStore.loadMap(aid, mm.id) }, mm));
        const { folders } = ArchiveModel.buildFolders({ localMaps, saves });
        const fA = folders.find(f => f.saves.some(s => s.id === a1.id));
        assert(fA && fA.saves.length === 2 && fA.source === 'extracted' && fA.name === '联调共用图' && fA.saves.some(s => s.id === a2.id), '联调 A 文件夹不对：' + q({ fA: fA && fA.name, n: fA && fA.saves.length }));
        const fB = folders.find(f => f.source === 'local');
        assert(fB && fB.name === '我的联调图B' && fB.saves.length === 0, '联调本机图文件夹不对');
        return '本机两个同图存档 + 一张本机地图 → 自动分为“联调共用图(2存档)”与“我的联调图B”文件夹';
    });

    console.log('\n' + '─'.repeat(58));
    console.log(`存档库模型/文件夹/本机地图库测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
