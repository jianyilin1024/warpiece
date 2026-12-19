/**
 * local_save_store.js — 按账号隔离的“本机浏览器存档库”
 *
 * 目标：存档保存在玩家自己的电脑浏览器中（IndexedDB 优先，禁用/不可用时退回 localStorage），
 * 不再上传或保存到服务器。键按 accountId 隔离，同一浏览器切换账号互不可见。
 *
 * 记录结构（IDB object store `saves`，keyPath `key`；localStorage 回退存同结构数组）：
 *   { key, accountId, accountUsername, id, name, createdAt, updatedAt,
 *     roundNumber, gameMode, gameModeType, aiPlayerId, aiVersusAi, size, compact /* JSON 字符串 *\/ }
 *
 * API（全部 async，除 backend）：
 *   list(accountId)            → 元数据数组（新→旧，不含存档正文）
 *   load(accountId, id)        → 紧凑存档对象 or null
 *   save(accountId,{name,compact,accountUsername}) → 元数据（同名覆盖，保留 createdAt）
 *   delete(accountId, id)      → boolean
 *   backend()                  → 'indexeddb' | 'localstorage'
 *   _resetBackendForTests()    → 仅测试用：清空后端探测缓存
 */
(function (root) {
    'use strict';
    const DB_NAME = 'warpiece_local_saves_v1';
    const DB_VERSION = 1;
    const STORE = 'saves';
    const LS_PREFIX = 'wp.localSaves.v1:';

    let dbPromise = null;
    let backendName = null; // 'indexeddb' | 'localstorage' | null

    function newId() {
        return 'sv_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
    }
    function requireAccount(accountId) {
        const id = String(accountId == null ? '' : accountId).trim();
        if (!id) throw new Error('缺少账号信息，请先登录账号后再保存/读取本机存档');
        return id;
    }
    function normalizeName(raw) {
        const name = String(raw == null ? '' : raw).trim().slice(0, 120);
        if (!name) throw new Error('请输入存档名称');
        return name;
    }
    function idbSupported() {
        try {
            return typeof root.indexedDB !== 'undefined' && !!root.indexedDB && typeof root.indexedDB.open === 'function';
        } catch (_) { return false; }
    }
    function lsStorage() {
        try { return root.localStorage || null; } catch (_) { return null; }
    }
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
                } catch (_) { /* 交由 onerror */ }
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
        try {
            await openDb();
            backendName = 'indexeddb';
        } catch (_) {
            backendName = 'localstorage';
        }
        return backendName;
    }

    /* ───────── 元数据 ───────── */
    function deriveMeta(compact, fallbackName) {
        const c = compact && typeof compact === 'object' ? compact : {};
        return {
            name: (c.n && String(c.n)) || fallbackName || '未命名存档',
            roundNumber: c.rn !== undefined ? (Number(c.rn) || 1) : 1,
            gameMode: c.m || 'standard',
            gameModeType: c.gt || null,
            aiPlayerId: (c.aip !== undefined && c.aip !== null) ? c.aip : null,
            aiVersusAi: !!c.ava
        };
    }
    function recordToMeta(rec) {
        let meta = {};
        try { meta = deriveMeta(JSON.parse(rec.compact), rec.name); } catch (_) { meta = { name: rec.name || '未命名存档', roundNumber: 1, gameMode: 'standard', gameModeType: null }; }
        const updatedAt = rec.updatedAt || rec.createdAt || Date.now();
        const base = {
            id: rec.id,
            name: rec.name || meta.name || '未命名存档',
            roundNumber: rec.roundNumber != null ? rec.roundNumber : meta.roundNumber,
            gameMode: rec.gameMode || meta.gameMode,
            gameModeType: rec.gameModeType !== undefined ? rec.gameModeType : meta.gameModeType,
            aiPlayerId: rec.aiPlayerId !== undefined ? rec.aiPlayerId : meta.aiPlayerId,
            aiVersusAi: rec.aiVersusAi !== undefined ? !!rec.aiVersusAi : meta.aiVersusAi,
            size: rec.size || (rec.compact ? String(rec.compact).length : 0),
            createdAt: rec.createdAt || rec.updatedAt || Date.now(),
            updatedAt,
            lastModified: updatedAt,
            timestamp: updatedAt
        };
        return base;
    }
    function sortMeta(list) {
        return (list || []).slice().sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    }

    /* ───────── IndexedDB 后端 ───────── */
    function idbList(accountId) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let tx, req;
            try {
                tx = db.transaction(STORE, 'readonly');
                req = tx.objectStore(STORE).index('accountId').getAll(accountId);
            } catch (err) { reject(err); return; }
            req.onsuccess = () => {
                try { resolve(sortMeta((req.result || []).filter(r => r && r.accountId === accountId).map(recordToMeta))); }
                catch (err) { reject(err); }
            };
            req.onerror = () => reject(req.error || new Error('读取本机存档列表失败'));
        }));
    }
    function idbLoad(accountId, recordId) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let tx, req;
            try {
                tx = db.transaction(STORE, 'readonly');
                req = tx.objectStore(STORE).get(accountId + '\u0000' + recordId);
            } catch (err) { reject(err); return; }
            req.onsuccess = () => {
                const rec = req.result;
                if (!rec || rec.accountId !== accountId) { resolve(null); return; }
                try {
                    const compact = JSON.parse(rec.compact);
                    if (!compact || typeof compact !== 'object') throw new Error('存档正文不是有效对象');
                    resolve(compact);
                } catch (_) { reject(new Error('本机存档内容已损坏，无法读取')); }
            };
            req.onerror = () => reject(req.error || new Error('读取本机存档失败'));
        }));
    }
    function idbSave(accountId, payload, compactObj, compactStr) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let tx, store, getAllReq;
            let savedRec = null;
            let failed = false;
            const fail = (err) => { if (failed) return; failed = true; try { tx.abort(); } catch (_) {} reject(err || new Error('保存本机存档失败')); };
            try {
                tx = db.transaction(STORE, 'readwrite');
                store = tx.objectStore(STORE);
                getAllReq = store.index('accountId').getAll(accountId);
            } catch (err) { reject(err); return; }
            getAllReq.onerror = () => fail(getAllReq.error);
            getAllReq.onsuccess = () => {
                try {
                    const rows = getAllReq.result || [];
                    const existing = rows.find(r => r && r.name === payload.name);
                    const now = Date.now();
                    const id = existing ? existing.id : newId();
                    const meta = deriveMeta(compactObj, payload.name);
                    savedRec = {
                        key: accountId + '\u0000' + id,
                        accountId,
                        accountUsername: payload.accountUsername || '',
                        id,
                        name: payload.name,
                        createdAt: existing ? existing.createdAt : now,
                        updatedAt: now,
                        roundNumber: meta.roundNumber,
                        gameMode: meta.gameMode,
                        gameModeType: meta.gameModeType,
                        aiPlayerId: meta.aiPlayerId,
                        aiVersusAi: meta.aiVersusAi,
                        size: compactStr.length,
                        compact: compactStr
                    };
                    store.put(savedRec);
                } catch (err) { fail(err); }
            };
            tx.oncomplete = () => { try { resolve(recordToMeta(savedRec)); } catch (err) { reject(err); } };
            tx.onerror = () => fail(tx.error);
            tx.onabort = () => fail(tx.error || new Error('保存本机存档被中止'));
        }));
    }
    function idbDelete(accountId, recordId) {
        return openDb().then(db => new Promise((resolve, reject) => {
            let tx;
            try { tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(accountId + '\u0000' + recordId); }
            catch (err) { reject(err); return; }
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error || new Error('删除本机存档失败'));
            tx.onabort = () => reject(tx.error || new Error('删除本机存档被中止'));
        }));
    }

    /* ───────── localStorage 回退后端 ───────── */
    function lsKey(accountId) { return LS_PREFIX + accountId; }
    function lsRead(accountId) {
        const st = lsStorage();
        if (!st) throw new Error('本机浏览器存储不可用（localStorage 被禁用）');
        const raw = st.getItem(lsKey(accountId));
        if (!raw) return [];
        try {
            const arr = JSON.parse(raw);
            return Array.isArray(arr) ? arr.filter(r => r && r.accountId === accountId) : [];
        } catch (_) { return []; }
    }
    function lsWrite(accountId, arr) {
        const st = lsStorage();
        if (!st) throw new Error('本机浏览器存储不可用（localStorage 被禁用）');
        try {
            st.setItem(lsKey(accountId), JSON.stringify(arr));
        } catch (_) {
            throw new Error('本机浏览器存储空间不足或不可用，请改用「导出存档文件」保存');
        }
    }
    function lsList(accountId) {
        return sortMeta(lsRead(accountId).map(recordToMeta));
    }
    function lsLoad(accountId, recordId) {
        const rec = lsRead(accountId).find(r => r && r.id === recordId);
        if (!rec) return null;
        try {
            const compact = JSON.parse(rec.compact);
            if (!compact || typeof compact !== 'object') throw new Error('bad');
            return compact;
        } catch (_) { throw new Error('本机存档内容已损坏，无法读取'); }
    }
    function lsSave(accountId, payload, compactObj, compactStr) {
        const arr = lsRead(accountId);
        const existing = arr.find(r => r && r.name === payload.name);
        const now = Date.now();
        const id = existing ? existing.id : newId();
        const meta = deriveMeta(compactObj, payload.name);
        const rec = {
            accountId, accountUsername: payload.accountUsername || '', id,
            name: payload.name,
            createdAt: existing ? existing.createdAt : now,
            updatedAt: now,
            roundNumber: meta.roundNumber,
            gameMode: meta.gameMode,
            gameModeType: meta.gameModeType,
            aiPlayerId: meta.aiPlayerId,
            aiVersusAi: meta.aiVersusAi,
            size: compactStr.length,
            compact: compactStr
        };
        const next = existing ? arr.map(r => r.id === existing.id ? rec : r) : arr.concat([rec]);
        lsWrite(accountId, next);
        return recordToMeta(rec);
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
    function mergeMeta(a, b) {
        const map = new Map();
        for (const x of (a || []).concat(b || [])) {
            if (!x || !x.id) continue;
            const old = map.get(x.id);
            if (!old || (Number(x.updatedAt) || 0) > (Number(old.updatedAt) || 0)) map.set(x.id, x);
        }
        return sortMeta(Array.from(map.values()));
    }
    async function list(accountId) {
        const aid = requireAccount(accountId);
        // 合并两个本机后端：正常情况下只有 IndexedDB；当 IndexedDB 被禁用/打开失败时
        // 存档会降级写入 localStorage，回到正常模式后仍能列出，避免“降级存档隐形”。
        const out = { idb: [], ls: [], idbErr: null, lsErr: null };
        if (idbSupported()) {
            try { out.idb = await idbList(aid); } catch (e) { out.idbErr = e; }
        }
        try { out.ls = lsList(aid); } catch (e) { out.lsErr = e; }
        // 至少一个后端成功 → 返回并集（单后端坏了不会让另一后端已有存档消失）
        if (out.idbErr && out.lsErr) throw out.idbErr;
        if (!idbSupported()) {
            if (out.lsErr) throw out.lsErr;
            return out.ls;
        }
        return mergeMeta(out.idb, out.ls);
    }
    async function load(accountId, recordId) {
        const aid = requireAccount(accountId);
        const rid = String(recordId || '').trim();
        if (!rid) return null;
        let idbErr = null;
        if (idbSupported()) {
            try {
                const v = await idbLoad(aid, rid);
                if (v) return v;
            } catch (e) { idbErr = e; }
        }
        try {
            const v = lsLoad(aid, rid);
            if (v) return v;
        } catch (e) {
            if (!idbErr) throw e;
        }
        if (idbErr) throw idbErr;
        return null;
    }
    async function save(accountId, opts) {
        const aid = requireAccount(accountId);
        const payload = opts || {};
        const name = normalizeName(payload.name);
        const compact = payload.compact;
        if (!compact || typeof compact !== 'object') throw new Error('没有可保存的存档数据');
        let compactStr;
        try { compactStr = JSON.stringify(compact); } catch (_) { throw new Error('存档数据无法序列化'); }
        const use = await resolveBackend();
        const normPayload = { name, accountUsername: String(payload.accountUsername || '') };
        if (use === 'indexeddb') {
            try {
                return await idbSave(aid, normPayload, compact, compactStr);
            } catch (idbErr) {
                // IDB 写入失败（配额/隐私模式异常）→ 尝试 localStorage；仍失败则抛出合并原因
                try { return lsSave(aid, normPayload, compact, compactStr); }
                catch (lsErr) { throw new Error(`本机存储写入失败（IndexedDB: ${idbErr.message}；localStorage: ${lsErr.message}）`); }
            }
        }
        return lsSave(aid, normPayload, compact, compactStr);
    }
    async function remove(accountId, recordId) {
        const aid = requireAccount(accountId);
        const rid = String(recordId || '').trim();
        if (!rid) return false;
        let removed = false, idbErr = null;
        if (idbSupported()) {
            try { if (await idbDelete(aid, rid)) removed = true; } catch (e) { idbErr = e; }
        }
        try { if (lsDelete(aid, rid)) removed = true; } catch (e) { if (!removed && idbErr) throw idbErr; if (!removed) throw e; }
        if (!removed && idbErr) throw idbErr;
        return removed;
    }
    function _resetBackendForTests() {
        try { if (dbPromise) dbPromise.then(db => { try { db.close(); } catch (_) {} }).catch(() => {}); } catch (_) {}
        dbPromise = null;
        backendName = null;
    }

    const api = { list, load, save, delete: remove, backend, _resetBackendForTests, DB_NAME, LS_PREFIX };
    root.LocalSaveStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
