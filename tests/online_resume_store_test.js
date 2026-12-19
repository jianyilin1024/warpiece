#!/usr/bin/env node
/** online_resume_store_test.js — 断线续玩本机存档单元测试（2026-12-19） */
'use strict';
const S = require('../utils/online_resume_store.js');
let passed = 0, failed = 0;
function check(name, fn) { try { const d = fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); } catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); } }
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function makeStorage() { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => m.delete(k), _map: m }; }
function rec(resumeId, playerId, extra = {}) { return Object.assign({ resumeId, playerId, resumeToken: 'tok_' + playerId, sealedCheckpoint: 'v1.aaaa.bbbb.' + 'x'.repeat(30), mapName: '完全平原.json', mode: 'standard', round: 1, seq: 0, expiresAt: Date.now() + 60000, state: 'active' }, extra); }

console.log('\n断线续玩本机存档单元测试\n' + '='.repeat(46));
const storage = makeStorage(); S._setStorageForTests(storage);
check('01 按账号隔离保存/读取；同步 localStorage 写入；不混入离线存档键', () => {
    assert(S.save('acctA', rec('rs1', 1)), '保存 A 失败');
    assert(S.save('acctB', rec('rs2', 1)), '保存 B 失败');
    assert(S.list('acctA').length === 1 && S.list('acctA')[0].resumeId === 'rs1', 'A 数据不对');
    assert(S.list('acctB').length === 1 && S.list('acctB')[0].resumeId === 'rs2', 'B 数据不对');
    assert(S.list('acctC').length === 0, '不存在账号应为空');
    assert(storage._map.has(S._keyFor('acctA')) && S._keyFor('acctA').startsWith('warpiece.onlineResume.v1:'), '本机键不对：' + S._keyFor('acctA'));
    assert(!Array.from(storage._map.keys()).some(k => k.includes('localSaves') || k.includes('warpiece_local_saves')), '不应污染离线存档键');
    return 'A/B 独立各 1 条；专用键 ' + S._keyFor('acctA');
});
check('02 同账号同 resumeId 两个座位可并存；同键覆盖；最多保留 2 条（最新优先）', () => {
    S.clear('acctA');
    S.save('acctA', rec('rs1', 1)); S.save('acctA', rec('rs1', 2));
    assert(S.list('acctA').length === 2, '两个座位应并存 2 条');
    const before = S.get('acctA', 'rs1', 1).seq;
    S.save('acctA', rec('rs1', 1, { seq: 5 }));
    assert(S.list('acctA').length === 2 && S.get('acctA', 'rs1', 1).seq === 5 && before === 0, '同键应覆盖而不是新增');
    S.save('acctA', rec('rs3', 1)); S.save('acctA', rec('rs4', 1));
    const list = S.list('acctA');
    assert(list.length === 2 && list.every(r => r.resumeId !== 'rs1'), '超过 2 条应淘汰最旧：' + q(list.map(r => r.resumeId)));
    return 'rs1/p1、rs1/p2 并存；同键 seq 0→5 覆盖；新记录把最旧挤掉，仅留 2 条';
});
check('03 断线/重新激活状态与 updatedAt；过期 prune 清理', () => {
    S.clear('acctA'); S.save('acctA', rec('rs9', 1));
    assert(S.markDisconnected('acctA', 'rs9', 1) && S.get('acctA', 'rs9', 1).state === 'disconnected' && S.get('acctA', 'rs9', 1).disconnectedAt > 0, 'markDisconnected 失败');
    assert(S.markActive('acctA', 'rs9', 1) && S.get('acctA', 'rs9', 1).state === 'active' && S.get('acctA', 'rs9', 1).disconnectedAt === undefined, 'markActive 失败');
    S.save('acctA', rec('old', 1, { expiresAt: Date.now() - 1000 }));
    assert(S.list('acctA').every(r => r.resumeId !== 'old'), '过期记录不应默认列出');
    assert(S.list('acctA', { includeExpired: true }).some(r => r.resumeId === 'old'), 'includeExpired 应能看到过期记录');
    const removed = S.prune('acctA');
    assert(removed >= 1 && S.get('acctA', 'old', 1) === null, 'prune 未清理过期记录：' + removed);
    return 'disconnected↔active 切换；过期列表隐藏；prune 删除 ' + removed + ' 条';
});
check('04 损坏 JSON 自愈；缺少字段拒绝保存；删除/清空账号', () => {
    S.clear('acctX');
    storage.setItem(S._keyFor('acctX'), '{broken json');
    assert(S.list('acctX').length === 0 && storage.getItem(S._keyFor('acctX')) === null, '坏 JSON 应清理为空');
    assert(S.save('acctX', { resumeId: 'x' }) === false, '缺 sealedCheckpoint 应拒绝');
    S.save('acctX', rec('rx', 1)); S.save('acctX', rec('ry', 1));
    assert(S.remove('acctX', 'rx', 1) && S.list('acctX').length === 1, '单条删除失败');
    S.clear('acctX'); assert(S.list('acctX').length === 0, '清空失败');
    return '坏 JSON 清理；非法记录拒存；单条删除与清空正常';
});
check('05 配额写入失败自动淘汰旧条重试，不抛异常阻塞游戏', () => {
    const st = makeStorage(); let failOnce = true; const orig = st.setItem;
    st.setItem = (k, v) => { if (failOnce && String(v).length > 300) { failOnce = false; throw new Error('QuotaExceededError'); } return orig(k, v); };
    S._setStorageForTests(st); S.clear('acctQ');
    S.save('acctQ', rec('q1', 1)); S.save('acctQ', rec('q2', 1));
    // 第三条触发配额失败 → 实现会先删除旧条再写
    const ok = S.save('acctQ', rec('q3', 1));
    assert(ok === true && S.list('acctQ').length >= 1 && S.list('acctQ').some(r => r.resumeId === 'q3'), '配额失败未降级成功：' + q(S.list('acctQ').map(r => r.resumeId)));
    S._setStorageForTests(storage);
    return 'setItem 抛 QuotaExceeded 后自动裁剪重试成功，保留最新记录';
});
S._resetStorageForTests();
console.log('\n' + '─'.repeat(46));
console.log(`断线续玩本机存档测试结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
