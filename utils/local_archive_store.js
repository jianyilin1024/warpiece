/**
 * local_archive_store.js — 本机“地图文件夹”里的地图存储（2026-12-21 存档库）
 *
 * 存档库把存档与地图统一管理：
 *  - 存档仍由 LocalSaveStore 保存（按账号隔离，IndexedDB/localStorage）；
 *  - 玩家绘制/导入的地图由本模块保存（按账号隔离）；公共地图来自服务端 /api/maps，不落本机；
 *  - ArchiveModel 再按地图指纹（SaveCodec.mapSignature）把存档分到对应的地图文件夹：
 *      本机地图 > 公共地图 > 从存档内嵌地图自动整理的“共用地图”。
 *
 * 记录（IDB object store `maps`，keyPath `key`；localStorage 回退存数组）：
 *   { key, accountId, accountUsername, id, name, width, height, signature, size,
 *     createdAt, updatedAt, compact /* JSON 字符串，type=map_editor_save *\/ }
 *
 * API（全部 async，除 backend）：
 *   listMaps(accountId) → 元数据数组（新→旧，按 signature 去重）
 *   loadMap(accountId,id) → 地图紧凑对象 or null
 *   saveMap(accountId,{name,compact,accountUsername}) → 元数据（同地形指纹覆盖更新，保留 createdAt）
 *   deleteMap(accountId,id) → boolean
 *   backend() → 'indexeddb' | 'localstorage'
 *   _resetBackendForTests()
 */
(function (root) {
    'use strict';
    const DB_NAME = 'warpiece_local_archive_v1';
    const DB_VERSION = 1;
    const STORE = 'maps';
    const LS_PREFIX = 'wp.localArchive.v1:';
    let dbPromise = null;
    let backendName = null;
    let NodeCodec = null;
    try { if (typeof module !== 'undefined' && module.exports) NodeCodec = require('../managers/save_codec.js'); } catch (_) { /* browser */ }

    function codec() {
        try { if (typeof SaveCodec !== 'undefined' && SaveCodec && typeof SaveCodec.mapSignature === 'function') return SaveCodec; } catch (_) { /* ignore */ }
        if (root && root.SaveCodec && typeof root.SaveCodec.mapSignature === 'function') return root.SaveCodec;
        return NodeCodec;
    }
    function newId() { return 'mp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9); }
    function requireAccount(accountId) {
        const id = String(accountId == null ? '' : accountId).trim();
        if (!id) throw new Error('缺少账号信息，请先登录账号后再保存/读取本机地图');
        return id;
    }
    function normalizeName(raw) {
        const name = String(raw == null ? '' : raw).trim().slice(0, 120);
        if (!name) throw new Error('请输入地图名称');
        return name;
    }
    function idbSupported() {
        try { return typeof root.indexedDB !== 'undefined' && !!root.indexedDB && typeof root.indexedDB.open === 'function'; } catch (_) { return false; }
    }
    function lsStorage() { try { return root.localStorage || null; } catch (_) { return null; } }
    function openDb() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            let req;
            try { req = root.indexedDB.open(DB_NAME, DB_VERSION); } catch (err) { reject(err); return; }
            req.onupgradeneeded = () => {
                try {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE)) {
                        const store = db.createObjectStore(STORE, { keyPath: 'key' });
                        store.createIndex('accountId', 'accountId', { unique: false });
                    }
                } catch (_) { /* onerror */ }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
            req.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用'));
        });
        dbPromise.catch(() => { dbPromise = null; });
        return dbPromise;
    }
    async function resolveBackend() {
        if (backendName) return backendName;
        if (!idbSupported()) { backendName = 'localstorage'; return backendName; }
        try { await openDb(); backendName = 'indexeddb'; } catch (_) { backendName = 'localstorage'; }
        return backendName;
    }
    function metaOf(rec, compactStr) {
        const updatedAt = Number(rec.updatedAt || rec.createdAt) || Date.now();
        return {
            id: rec.id, name: rec.name || '未命名地图',
            width: Number(rec.width) || 0, height: Number(rec.height) || 0,
            signature: rec.signature || '', size: Number(rec.size) || (compactStr ? String(compactStr).length : 0),
            source: 'local', createdAt: Number(rec.createdAt) || updatedAt, updatedAt,
            lastModified: updatedAt, timestamp: updatedAt
        };
    }
    function sortAndDedupe(list) {
        const byKey = new Map();
        for (const m of list || []) {
            if (!m || !m.id) continue;
            const old = byKey.get(m.id);
            if (!old || (Number(m.updatedAt) || 0) > (Number(old.updatedAt) || 0)) byKey.set(m.id, m);
        }
        const byName = new Map();
        for (const m of byKey.values()) {
            const k = m.name || ('id:' + m.id);
            const old = byName.get(k);
            if (!old || (Number(m.updatedAt) || 0) > (Number(old.updatedAt) || 0)) byName.set(k, m);
        }
        return Array.from(byName.values()).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    }

    /* ───────── IndexedDB ───────── */
    function idbList(accountId) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let tx, req;
            try { tx = db.transaction(STORE, 'readonly'); req = tx.objectStore(STORE).index('accountId').getAll(accountId); }
            catch (err) { reject(err); return; }
            req.onsuccess = () => { try { resolve((req.result || []).filter(r => r && r.accountId === accountId).map(r => metaOf(r))); } catch (err) { reject(err); } };
            req.onerror = () => reject(req.error || new Error('读取本机地图列表失败'));
        }));
    }
    function idbLoad(accountId, recordId) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let req;
            try { req = db.transaction(STORE, 'readonly').objectStore(STORE).get(accountId + '\u0000' + recordId); }
            catch (err) { reject(err); return; }
            req.onsuccess = () => {
                const rec = req.result;
                if (!rec || rec.accountId !== accountId) { resolve(null); return; }
                try {
                    const compact = JSON.parse(rec.compact);
                    if (!compact || typeof compact !== 'object') throw new Error('地图内容不是有效对象');
                    resolve(compact);
                } catch (_) { reject(new Error('本机地图内容已损坏，无法读取')); }
            };
            req.onerror = () => reject(req.error || new Error('读取本机地图失败'));
        }));
    }
    function idbPut(rec) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let tx;
            try { tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(rec); }
            catch (err) { reject(err); return; }
            tx.oncomplete = () => resolve(metaOf(rec));
            tx.onerror = () => reject(tx.error || new Error('保存本机地图失败'));
            tx.onabort = () => reject(tx.error || new Error('保存本机地图被中止'));
        }));
    }
    function idbDelete(accountId, recordId) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let tx;
            try { tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(accountId + '\u0000' + recordId); }
            catch (err) { reject(err); return; }
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error || new Error('删除本机地图失败'));
        }));
    }

    /* ───────── localStorage 回退 ───────── */
    function lsKey(accountId) { return LS_PREFIX + accountId; }
    function lsRead(accountId) {
        const st = lsStorage();
        if (!st) throw new Error('本机浏览器存储不可用（localStorage 被禁用）');
        const raw = st.getItem(lsKey(accountId));
        if (!raw) return [];
        try { const arr = JSON.parse(raw); return Array.isArray(arr) ? arr.filter(r => r && r.accountId === accountId) : []; } catch (_) { return []; }
    }
    function lsWrite(accountId, arr) {
        const st = lsStorage();
        if (!st) throw new Error('本机浏览器存储不可用（localStorage 被禁用）');
        try { st.setItem(lsKey(accountId), JSON.stringify(arr)); }
        catch (_) { throw new Error('本机浏览器存储空间不足或不可用，请改用「下载地图」保存文件'); }
    }
    function lsList(accountId) { return sortAndDedupe(lsRead(accountId).map(r => metaOf(r))); }
    function lsLoad(accountId, recordId) {
        const rec = lsRead(accountId).find(r => r && r.id === recordId);
        if (!rec) return null;
        try { const compact = JSON.parse(rec.compact); if (!compact || typeof compact !== 'object') throw new Error('bad'); return compact; }
        catch (_) { throw new Error('本机地图内容已损坏，无法读取'); }
    }
    function lsPut(rec) {
        const arr = lsRead(rec.accountId).filter(r => r.id !== rec.id && r.name !== rec.name);
        arr.push(rec);
        lsWrite(rec.accountId, arr);
        return metaOf(rec);
    }
    function lsDelete(accountId, recordId) {
        const arr = lsRead(accountId);
        const next = arr.filter(r => r.id !== recordId);
        if (next.length === arr.length) return false;
        lsWrite(accountId, next);
        return true;
    }

    /* ───────── Public API ───────── */
    async function backend() { return resolveBackend(); }
    async function listMaps(accountId) {
        const aid = requireAccount(accountId);
        const out = { idb: [], ls: [], idbErr: null, lsErr: null };
        if (idbSupported()) { try { out.idb = await idbList(aid); } catch (e) { out.idbErr = e; } }
        try { out.ls = lsList(aid); } catch (e) { out.lsErr = e; }
        if (out.idbErr && out.lsErr) throw out.idbErr;
        if (!idbSupported()) { if (out.lsErr) throw out.lsErr; return out.ls; }
        return sortAndDedupe(out.idb.concat(out.ls));
    }
    async function loadMap(accountId, recordId) {
        const aid = requireAccount(accountId);
        const rid = String(recordId || '').trim();
        if (!rid) return null;
        let idbErr = null;
        if (idbSupported()) {
            try { const v = await idbLoad(aid, rid); if (v) return v; } catch (e) { idbErr = e; }
        }
        try { const v = lsLoad(aid, rid); if (v) return v; } catch (e) { if (!idbErr) throw e; }
        if (idbErr) throw idbErr;
        return null;
    }
    async function saveMap(accountId, opts) {
        const aid = requireAccount(accountId);
        const payload = opts || {};
        const codecRef = codec();
        if (!codecRef) throw new Error('存档编解码模块未加载');
        let compact = payload.compact;
        if (compact && typeof compact === 'object' && compact.type !== 'map_editor_save' && Array.isArray(compact.cells)) {
            compact = codecRef.mapToCompact({ name: payload.name || compact.name || '地图', width: compact.width, height: compact.height || compact.cells.length, cells: compact.cells, units: compact.units || [] });
        }
        if (!compact || compact.type !== 'map_editor_save' || !codecRef.validate(compact, 'map_editor_save')) {
            throw new Error('不是有效的地图数据（需要 map_editor_save 紧凑格式）');
        }
        const name = normalizeName(payload.name || compact.n);
        compact = Object.assign({}, compact, { n: name });
        const signature = codecRef.mapSignature(compact);
        if (!signature) throw new Error('地图网格无法识别，保存失败');
        let compactStr;
        try { compactStr = JSON.stringify(compact); } catch (_) { throw new Error('地图数据无法序列化'); }
        // 地图按“名称”管理：同名覆盖更新（保留 id/createdAt）；不同名称即使地形相同也各自保留（例如自绘的同地形地图、经典山地1/数据集0）
        const existing = (await listMaps(aid)).find(m => m.name === name) || null;
        const now = Date.now();
        const rec = {
            key: aid + '\u0000' + (existing ? existing.id : newId()),
            accountId: aid, accountUsername: String(payload.accountUsername || ''),
            id: existing ? existing.id : newId(),
            name, width: Number(compact.w) || 0, height: Number(compact.h) || 0,
            signature, size: compactStr.length,
            createdAt: existing ? (Number(existing.createdAt) || now) : now,
            updatedAt: now, compact: compactStr
        };
        rec.key = aid + '\u0000' + rec.id;
        const use = await resolveBackend();
        if (use === 'indexeddb') {
            try { return await idbPut(rec); }
            catch (idbErr) {
                try { return lsPut(rec); }
                catch (lsErr) { throw new Error(`本机地图保存失败（IndexedDB: ${idbErr.message}；localStorage: ${lsErr.message}）`); }
            }
        }
        return lsPut(rec);
    }
    async function deleteMap(accountId, recordId) {
        const aid = requireAccount(accountId);
        const rid = String(recordId || '').trim();
        if (!rid) return false;
        let removed = false, idbErr = null;
        if (idbSupported()) { try { if (await idbDelete(aid, rid)) removed = true; } catch (e) { idbErr = e; } }
        try { if (lsDelete(aid, rid)) removed = true; } catch (e) { if (!removed && idbErr) throw idbErr; if (!removed) throw e; }
        if (!removed && idbErr) throw idbErr;
        return removed;
    }
    function _resetBackendForTests() {
        try { if (dbPromise) dbPromise.then(db => { try { db.close(); } catch (_) {} }).catch(() => {}); } catch (_) {}
        dbPromise = null; backendName = null;
    }
    const api = { listMaps, loadMap, saveMap, deleteMap, backend, _resetBackendForTests, DB_NAME, LS_PREFIX };
    root.LocalArchiveStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
