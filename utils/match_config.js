/**
 * match_config.js — v3.1 开局设置（初始金币 512 / 1024）
 *
 * 规则（D3 拍板）：排兵布阵新局初始金币只允许两档，默认 512；
 *   本地：战前选卡页由本地玩家选，双方同档；在线：房主建房时选，写入权威配置/快照，对手只读同步。
 *   legacy 经营模式不受本规则影响（旧1024/自由输入保留兼容）；旧存档恢复读取存档值，不重写。
 * 本模块只做本地选择暂存（sessionStorage: wp.initial_gold_choice）与纯归一化；
 * 在线权威仍由服务端用 normalizeRoomGold() 重新校验。
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.MatchConfig = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
    'use strict';
    var DEFAULT_INITIAL_GOLD = 512;
    var INITIAL_GOLD_OPTIONS = [512, 1024];
    var LEGACY_STANDARD_GOLD = 1024;
    var LOCAL_KEY = 'wp.initial_gold_choice';

    function normalizeInitialGold(value) {
        return typeof value === 'number' && value === 1024 ? 1024 : DEFAULT_INITIAL_GOLD;
    }
    function isValidInitialGold(value) { return value === 512 || value === 1024; }
    function normalizeRoomGold(mode, value) {
        return mode === 'deployment' ? normalizeInitialGold(value) : LEGACY_STANDARD_GOLD;
    }
    /** 旧存档/经营模式保留原值：有限非负整数原样，坏值回退 fallback。 */
    function legacyInitialGold(value, fallback) {
        var n = Number(value);
        if (!isFinite(n) || n < 0) return fallback == null ? LEGACY_STANDARD_GOLD : fallback;
        return Math.floor(n);
    }
    function readLocalInitialGold(storage) {
        try { var s = storage || (root && root.sessionStorage); return s ? normalizeInitialGold(Number(s.getItem(LOCAL_KEY))) : DEFAULT_INITIAL_GOLD; } catch (_) { return DEFAULT_INITIAL_GOLD; }
    }
    function writeLocalInitialGold(value, storage) {
        var v = normalizeInitialGold(value);
        try { var s = storage || (root && root.sessionStorage); if (s) s.setItem(LOCAL_KEY, String(v)); } catch (_) { /* ignore */ }
        return v;
    }
    function consumeLocalInitialGold(storage) {
        var v = readLocalInitialGold(storage);
        try { var s = storage || (root && root.sessionStorage); if (s) s.removeItem(LOCAL_KEY); } catch (_) { /* ignore */ }
        return v;
    }
    return { DEFAULT_INITIAL_GOLD: DEFAULT_INITIAL_GOLD, INITIAL_GOLD_OPTIONS: INITIAL_GOLD_OPTIONS.slice(), LEGACY_STANDARD_GOLD: LEGACY_STANDARD_GOLD, LOCAL_KEY: LOCAL_KEY, normalizeInitialGold: normalizeInitialGold, isValidInitialGold: isValidInitialGold, normalizeRoomGold: normalizeRoomGold, legacyInitialGold: legacyInitialGold, readLocalInitialGold: readLocalInitialGold, writeLocalInitialGold: writeLocalInitialGold, consumeLocalInitialGold: consumeLocalInitialGold };
});
