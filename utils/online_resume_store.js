/**
 * utils/online_resume_store.js — 在线对局“断线续玩”本机存档（2026-12-19）
 *
 * 只负责把服务器下发的**不可读密封检查点** + 续玩票据同步写入本机 localStorage；
 * 不存账号登录 token、不存明文权威状态、不参与离线读档列表。
 *
 * 同步 API（pagehide/visibilitychange 可安全 flush），按账号隔离；
 * 同一账号最多保留 2 条，按 (resumeId, playerId) 去重，最新覆盖旧。
 */
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    try { if (root) root.OnlineResumeStore = api; } catch (_) { /* ignore */ }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
    'use strict';
    const KEY_PREFIX = 'warpiece.onlineResume.v1:';
    const MAX_RECORDS = 2;
    const TTL_MS = 24 * 60 * 60 * 1000;
    let storageOverride = null;

    function getStorage() {
        if (storageOverride) return storageOverride;
        try {
            if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
        } catch (_) { /* ignore */ }
        return null;
    }

    function keyFor(accountId) {
        return KEY_PREFIX + String(accountId == null ? 'guest' : accountId);
    }

    function nowMs() { return Date.now(); }

    function normalizeAccount(accountId) {
        return accountId == null ? '' : String(accountId);
    }

    function safeParse(raw) {
        if (!raw || typeof raw !== 'string') return null;
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            return parsed;
        } catch (_) { return null; }
    }

    /** 从 localStorage 读出某账号记录（坏数据自愈清空） */
    function readAll(accountId) {
        const storage = getStorage();
        if (!storage) return [];
        const key = keyFor(accountId);
        let raw = null;
        try { raw = storage.getItem(key); } catch (_) { return []; }
        if (!raw) return [];
        const parsed = safeParse(raw);
        if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.records)) {
            try { storage.removeItem(key); } catch (_) { /* ignore */ }
            return [];
        }
        return parsed.records.filter(r => r && typeof r === 'object' && r.resumeId && r.sealedCheckpoint);
    }

    function writeAll(accountId, records) {
        const storage = getStorage();
        if (!storage) return false;
        const key = keyFor(accountId);
        const payload = JSON.stringify({ v: 1, updatedAt: nowMs(), records });
        try {
            storage.setItem(key, payload);
            return true;
        } catch (_) {
            // 配额满：先淘汰最旧一条再试；仍失败则不阻塞游戏
            try {
                if (records.length > 1) {
                    const trimmed = records.slice(0, records.length - 1);
                    storage.setItem(key, JSON.stringify({ v: 1, updatedAt: nowMs(), records: trimmed }));
                    return true;
                }
                storage.removeItem(key);
                storage.setItem(key, JSON.stringify({ v: 1, updatedAt: nowMs(), records: records.slice(0, 1) }));
                return true;
            } catch (_e) { return false; }
        }
    }

    function isExpired(record, now) {
        if (!record) return true;
        const exp = Number(record.expiresAt);
        if (!Number.isFinite(exp) || exp <= 0) return false;
        return exp <= (Number.isFinite(now) ? now : nowMs());
    }

    function clone(v) {
        try { return JSON.parse(JSON.stringify(v)); } catch (_) { return null; }
    }

    function list(accountId, opts) {
        const o = opts || {};
        const account = normalizeAccount(accountId);
        if (!account) return [];
        let records = readAll(account);
        if (!o.includeExpired) records = records.filter(r => !isExpired(r));
        records.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        return records.map(clone);
    }

    function get(accountId, resumeId, playerId) {
        const account = normalizeAccount(accountId);
        if (!account || !resumeId) return null;
        const found = readAll(account).find(r => r.resumeId === resumeId && Number(r.playerId) === Number(playerId));
        return found ? clone(found) : null;
    }

    /**
     * 保存/覆盖一条检查点记录。
     * record 必须包含 resumeId/playerId/sealedCheckpoint；服务端字段原样保存用于大厅展示。
     */
    function save(accountId, record) {
        const account = normalizeAccount(accountId);
        if (!account || !record || !record.resumeId || !record.playerId || !record.sealedCheckpoint) return false;
        const rec = clone(record);
        if (!rec) return false;
        rec.accountId = account;
        rec.schema = 1;
        const existing = readAll(account);
        // 同一毫秒内连续保存多个记录时保持严格递增，确保“最新写入”不会被同时间戳排到旧记录后面
        const latestExisting = existing.reduce((mx, r) => Math.max(mx, Number(r.updatedAt) || 0), 0);
        rec.updatedAt = Math.max(nowMs(), latestExisting + 1);
        if (!rec.savedAt) rec.savedAt = rec.updatedAt;
        if (!rec.expiresAt) rec.expiresAt = rec.updatedAt + TTL_MS;
        rec.state = rec.state || 'active';
        const records = existing.filter(r => !(r.resumeId === rec.resumeId && Number(r.playerId) === Number(rec.playerId)));
        records.push(rec);
        records.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        const kept = records.slice(0, MAX_RECORDS);
        return writeAll(account, kept);
    }

    function remove(accountId, resumeId, playerId) {
        const account = normalizeAccount(accountId);
        if (!account) return false;
        if (!resumeId) return writeAll(account, []);
        const records = readAll(account).filter(r => !(r.resumeId === resumeId && (playerId == null || Number(r.playerId) === Number(playerId))));
        return writeAll(account, records);
    }

    function clear(accountId) {
        const account = normalizeAccount(accountId);
        if (!account) return false;
        const storage = getStorage();
        if (!storage) return false;
        try { storage.removeItem(keyFor(account)); return true; } catch (_) { return false; }
    }

    function prune(accountId, now) {
        const account = normalizeAccount(accountId);
        if (!account) return 0;
        const t = Number.isFinite(now) ? now : nowMs();
        const all = readAll(account);
        const kept = all.filter(r => !isExpired(r, t));
        if (kept.length !== all.length) writeAll(account, kept);
        return all.length - kept.length;
    }

    function markDisconnected(accountId, resumeId, playerId) {
        const account = normalizeAccount(accountId);
        if (!account || !resumeId) return false;
        const records = readAll(account);
        let changed = false;
        for (const r of records) {
            if (r.resumeId === resumeId && (playerId == null || Number(r.playerId) === Number(playerId))) {
                r.state = 'disconnected';
                r.disconnectedAt = nowMs();
                r.updatedAt = nowMs();
                changed = true;
            }
        }
        if (changed) writeAll(account, records);
        return changed;
    }

    function markActive(accountId, resumeId, playerId) {
        const account = normalizeAccount(accountId);
        if (!account || !resumeId) return false;
        const records = readAll(account);
        let changed = false;
        for (const r of records) {
            if (r.resumeId === resumeId && (playerId == null || Number(r.playerId) === Number(playerId))) {
                r.state = 'active';
                delete r.disconnectedAt;
                changed = true;
            }
        }
        if (changed) writeAll(account, records);
        return changed;
    }

    return {
        KEY_PREFIX, MAX_RECORDS, TTL_MS,
        list, get, save, remove, clear, prune, markDisconnected, markActive, isExpired,
        _keyFor: keyFor,
        _setStorageForTests(storage) { storageOverride = storage || null; },
        _resetStorageForTests() { storageOverride = null; }
    };
});
