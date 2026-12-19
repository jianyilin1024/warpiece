#!/usr/bin/env node
/**
 * local_save_store_test.js — 本机账号存档库（localStorage 降级后端）与导出文件名工具测试
 * 覆盖：账号隔离（同浏览器 A/B 互不可见）、同名覆盖、删除、持久化、坏数据降级、
 *       配额/禁用报错、文件名清洗、SaveFile 安全基名。
 */
'use strict';
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

class FakeStorage {
    constructor() { this.map = new Map(); this.failSet = false; }
    getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
    setItem(k, v) { if (this.failSet) throw new Error('QuotaExceededError'); this.map.set(k, String(v)); }
    removeItem(k) { this.map.delete(k); }
    clear() { this.map.clear(); }
    key(i) { return Array.from(this.map.keys())[i] || null; }
    get length() { return this.map.size; }
}
const fake = new FakeStorage();
globalThis.localStorage = fake;
delete globalThis.indexedDB;
delete globalThis.window;

const Store = require(path.join(ROOT, 'utils', 'local_save_store.js'));
const SaveFile = require(path.join(ROOT, 'utils', 'save_file.js'));

const results = [];
async function check(name, fn) {
    try {
        const detail = await fn();
        results.push({ ok: true, name });
        console.log('  OK    ' + name + (detail ? ' — ' + detail : ''));
    } catch (e) {
        results.push({ ok: false, name, error: e.message });
        console.log('  FAIL  ' + name + ' — ' + e.message);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
function compact(name, rn, extra) {
    return Object.assign({ _v: '3.0', type: 'game_save', n: name, w: 4, h: 4, g: 'd16', rn, m: 'standard', gt: 'hotseat' }, extra || {});
}

(async () => {
    console.log('\n本机账号存档库测试（localStorage 降级后端）');
    console.log('='.repeat(52));
    await check('01 无 IndexedDB 时自动降级 localStorage；缺账号拒绝', async () => {
        const backend = await Store.backend();
        assert(backend === 'localstorage', '应降级 localStorage，实际 ' + backend);
        let threw = false;
        try { await Store.save('', { name: 'x', compact: compact('x', 1) }); } catch (_) { threw = true; }
        assert(threw, '空账号应抛错');
        threw = false;
        try { await Store.list(''); } catch (_) { threw = true; }
        assert(threw, '空账号列表应抛错');
        return 'backend=localstorage；空账号拒绝';
    });

    let aId = '', bId = '';
    await check('02 账号隔离：A 两份、B 一份互不可见，列表新→旧并含元数据', async () => {
        await Store.save('acc_A', { name: 'A 的旧档', compact: compact('A 的旧档', 2), accountUsername: 'alice' });
        await sleep(6);
        await Store.save('acc_B', { name: 'B 的档', compact: compact('B 的档', 7, { gt: 'ai', aip: 2 }), accountUsername: 'bob' });
        await sleep(6);
        aId = (await Store.save('acc_A', { name: 'A 的新档', compact: compact('A 的新档', 5, { m: 'deployment' }), accountUsername: 'alice' })).id;
        bId = (await Store.list('acc_B'))[0].id;
        const la = await Store.list('acc_A');
        const lb = await Store.list('acc_B');
        assert(la.length === 2 && la[0].name === 'A 的新档' && la[1].name === 'A 的旧档', 'A 列表/排序不对：' + q(la));
        assert(lb.length === 1 && lb[0].name === 'B 的档' && lb[0].roundNumber === 7 && lb[0].gameModeType === 'ai' && lb[0].aiPlayerId === 2, 'B 元数据不对：' + q(lb));
        assert(!la.some(x => x.name === 'B 的档') && !lb.some(x => x.name.startsWith('A ')), '账号之间串档');
        return 'A=2 份 / B=1 份；排序与元数据正确';
    });

    await check('03 同名覆盖：保留 id/createdAt、内容更新、不产生重复；跨账号同名互不影响', async () => {
        const before = (await Store.list('acc_A')).find(x => x.name === 'A 的新档');
        await sleep(8);
        const m = await Store.save('acc_A', { name: 'A 的新档', compact: compact('A 的新档', 9), accountUsername: 'alice' });
        const la = await Store.list('acc_A');
        assert(la.filter(x => x.name === 'A 的新档').length === 1, '同名出现重复记录：' + q(la));
        assert(m.id === before.id && m.createdAt === before.createdAt && m.updatedAt >= before.updatedAt, '覆盖未保留 id/createdAt 或时间未更新：' + q({ before, m }));
        assert(m.roundNumber === 9, '覆盖后元数据未更新：' + q(m));
        await Store.save('acc_B', { name: 'A 的新档', compact: compact('A 的新档', 3), accountUsername: 'bob' });
        assert((await Store.list('acc_B')).filter(x => x.name === 'A 的新档').length === 1, 'B 同名保存失败');
        assert((await Store.list('acc_A')).filter(x => x.name === 'A 的新档').length === 1, 'A 的记录被 B 影响');
        return '同账号覆盖 id=' + m.id.slice(0, 8) + '…；账号互不影响';
    });

    await check('04 读取正文/删除/坏记录：load 返回紧凑档、损坏记录报错、delete 后不可见', async () => {
        const saved = (await Store.list('acc_A')).find(x => x.name === 'A 的新档');
        const loaded = await Store.load('acc_A', saved.id);
        assert(loaded && loaded.rn === 9 && loaded.n === 'A 的新档', 'load 正文不对：' + q(loaded));
        const oldA = (await Store.list('acc_A')).find(x => x.name === 'A 的旧档');
        const gone = await Store.delete('acc_A', oldA.id);
        assert(gone === true, 'delete 应返回 true');
        const la = await Store.list('acc_A');
        assert(!la.some(x => x.id === oldA.id) && la.some(x => x.id === aId) && la.length === 1, '删除后列表未更新：' + q(la));
        assert((await Store.delete('acc_A', 'no_such_id')) === false, '删不存在项应返回 false');
        // 损坏记录：列表降级仍返回，load 抛可读错误
        await Store.save('acc_A', { name: '损坏档', compact: compact('损坏档', 1) });
        const bad = (await Store.list('acc_A')).find(x => x.name === '损坏档');
        const key = Store.LS_PREFIX + 'acc_A';
        const arr = JSON.parse(fake.getItem(key));
        arr.find(x => x.id === bad.id).compact = '{broken';
        fake.setItem(key, JSON.stringify(arr));
        let msg = '';
        try { await Store.load('acc_A', bad.id); } catch (e) { msg = e.message; }
        assert(/损坏/.test(msg), '坏正文应报损坏：' + msg);
        await Store.delete('acc_A', bad.id);
        return '正文读取/删除/坏记录报错正常';
    });

    await check('05 持久化与坏桶/配额：重载模块仍可读；JSON 脏数据降级为空；setItem 失败抛可读错', async () => {
        delete require.cache[require.resolve(path.join(ROOT, 'utils', 'local_save_store.js'))];
        const Store2 = require(path.join(ROOT, 'utils', 'local_save_store.js'));
        const la = await Store2.list('acc_A');
        assert(la.length === 1 && la[0].name === 'A 的新档', '重载后本机记录丢失：' + q(la));
        const b = await Store2.list('acc_B');
        assert(b.length === 2, 'B 记录丢失');
        // 整桶脏 JSON → 当空列表
        fake.setItem(Store2.LS_PREFIX + 'acc_C', '{not-json');
        assert((await Store2.list('acc_C')).length === 0, '坏桶应降级空列表');
        // setItem 失败（配额）
        fake.failSet = true;
        let msg = '';
        try { await Store2.save('acc_C', { name: '新档', compact: compact('新档', 1) }); } catch (e) { msg = e.message; }
        fake.failSet = false;
        assert(/空间不足|不可用/.test(msg), '配额失败应抛可读错：' + msg);
        let msg2 = '';
        try { await Store2.save('acc_C', { name: '   ', compact: compact('x', 1) }); } catch (e) { msg2 = e.message; }
        assert(/请输入存档名称/.test(msg2), '空名称应拒绝');
        return '重载持久 / 坏桶空 / 配额可读报错';
    });

    await check('06 导出文件名清洗（% 保留、路径/非法字符替换、始终 .warpiece.json）', async () => {
        assert(SaveFile.safeBase('离线%兜底:测试') === '离线%兜底_测试', '冒号应替换、% 保留：' + SaveFile.safeBase('离线%兜底:测试'));
        assert(SaveFile.safeBase('  a/b\\c*d?e"f<g>h|i  ') === 'a_b_c_d_e_f_g_h_i', '非法字符清洗不对：' + SaveFile.safeBase('  a/b\\c*d?e"f<g>h|i  '));
        assert(SaveFile.safeBase('...') === '存档', '纯点/空应回退存档');
        assert(SaveFile.safeBase('x'.repeat(150)).length === 100, '应截断至 100');
        assert(SaveFile.safeBase('foo.warpiece.json') === 'foo' && SaveFile.safeBase('foo.json') === 'foo', '应去掉已有后缀');
        return '离线%兜底:测试→离线%兜底_测试；非法字符/超长/后缀处理正确';
    });

    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(52));
    console.log('本机账号存档库测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
