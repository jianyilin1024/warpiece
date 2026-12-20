/**
 * local_auto_resume.js — 本机/热座/人机对局的“刷新自动续玩”（2026-12-20）
 *
 * 目标：玩家按 F5 / 浏览器刷新当前对局页时，不重开游戏、不回到模式选择，而是恢复刷新前的局面。
 *
 * 实现：
 *  - 每次操作（game.emitOperation）、定时（约 2.5s）以及 pagehide/beforeunload/切后台时，
 *    把 SaveManager.createSaveData() → SaveCodec.toCompact() 的紧凑存档写入 **sessionStorage**
 *    （同一标签页刷新保留、新标签页互不干扰）。
 *  - game.initialize() 在 **检测到本次导航是 reload** 且存在本机快照时恢复：
 *    applySaveData → 跳过模式选择 → 继续进入游戏（仍走原有读档初始化流程）。
 *    在线对局不参与（由服务器断线续玩/重连处理；isOnlineMode 时本模块拒绝保存）。
 *  - 对局结束（endGame / 投降 / 返回主菜单/失败跳转）会 clear()；明确开始新局或读其它档时由
 *    startGame / 开始页清理。这样刷新不会把已结束的旧局复活。
 *
 * 注意：
 *  - 只有真正的页面 reload（performance.navigation type = reload）才恢复；从开始页正常“开始新游戏”
 *    的 navigate 不会误恢复上一局。
 *  - 使用 sessionStorage：刷新/本标签页内前进后退保留；关闭标签页自动消失；不污染手动存档库。
 *  - 服务端权威沙箱无真实 DOM/sessionStorage，attach 不会被执行；脚本对无 window 环境安全。
 */
(function () {
    'use strict';

    var KEY = 'wp.autoResume.v1';
    var VERSION = 1;
    var attachedGame = null;
    var attached = false;
    var pendingTimer = null;
    var intervalTimer = null;
    var lastSaveAt = 0;

    function root() {
        return (typeof window !== 'undefined') ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
    }

    function storage() {
        try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
        } catch (_) { /* 某些隐私设置禁用 */ }
        return null;
    }

    function isRealBrowser() {
        try {
            var w = root();
            return !!(w && typeof document !== 'undefined' && typeof document.createElement === 'function' &&
                w.navigator && w.navigator.userAgent !== 'warpiece-authoritative');
        } catch (_) { return false; }
    }

    /** 本次页面导航是否为刷新（F5 / 浏览器刷新按钮 / Page.reload）。 */
    function isReloadNavigation() {
        try {
            var w = root();
            if (!w || !w.performance) return false;
            if (typeof w.performance.getEntriesByType === 'function') {
                var navs = w.performance.getEntriesByType('navigation');
                if (navs && navs.length && navs[0] && navs[0].type) return navs[0].type === 'reload';
            }
            if (w.performance.navigation) return w.performance.navigation.type === 1;
        } catch (_) { /* ignore */ }
        return false;
    }

    function clear() {
        if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
        try { var s = storage(); if (s) s.removeItem(KEY); } catch (_) { /* ignore */ }
    }

    /** 读取自动续玩记录（未做存档有效性校验；调用方用 _decodeSaveData 解）。 */
    function readRecord() {
        try {
            var s = storage();
            if (!s) return null;
            var raw = s.getItem(KEY);
            if (!raw) return null;
            var rec = JSON.parse(raw);
            if (!rec || rec.v !== VERSION || typeof rec.compactText !== 'string' || !rec.compactText) return null;
            return rec;
        } catch (_) { return null; }
    }

    function readCompact() {
        var rec = readRecord();
        return rec ? rec.compactText : null;
    }

    function isAutoResumeEligible(game) {
        return !!(game && game._gameInitialized && !game.isOnlineMode && !game.isServerMode &&
            game.gameActive !== false && !game.isGameOver);
    }

    function save(game, reason) {
        if (!game) game = attachedGame;
        if (!game) return false;
        if (!isAutoResumeEligible(game)) {
            if (game && game.gameActive === false) clear();
            return false;
        }
        try {
            var w = root();
            // SaveCodec 是 index.html 里顶层 class 声明（全局词法绑定，不在 window 上）；优先取词法绑定
            var SC = null;
            try { if (typeof SaveCodec !== 'undefined' && SaveCodec) SC = SaveCodec; } catch (_) { /* ignore */ }
            if (!SC && w && w.SaveCodec) SC = w.SaveCodec;
            if (!SC || typeof SC.toCompact !== 'function') return false;
            if (!game.saveManager || typeof game.saveManager.createSaveData !== 'function') return false;
            var saveData = game.saveManager.createSaveData('本机自动续玩');
            var compact = SC.toCompact(saveData);
            var compactText = JSON.stringify(compact);
            var s = storage();
            if (!s) return false;
            var rec = {
                v: VERSION,
                savedAt: Date.now(),
                reason: String(reason || 'auto'),
                gameMode: game.gameMode || 'standard',
                gameModeType: game.gameModeType || 'hotseat',
                round: game.turnManager ? game.turnManager.roundNumber : 1,
                currentPlayer: game.playerManager ? game.playerManager.currentPlayerId : 1,
                isPreparationPhase: !!game.isPreparationPhase,
                width: game.gridSizeX,
                height: game.gridSizeY,
                compactText: compactText
            };
            s.setItem(KEY, JSON.stringify(rec));
            lastSaveAt = rec.savedAt;
            return true;
        } catch (e) {
            // 配额/隐私模式等：不打断游戏（自动续玩失败仅意味着刷新不会恢复）
            try { console.warn('[AutoResume] 保存失败（不影响当前对局）:', e && e.message); } catch (_) { /* ignore */ }
            return false;
        }
    }

    /** 取消旧定时器并立即同步保存（pagehide/beforeunload/切后台用）。 */
    function flush(game, reason) {
        if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
        return save(game || attachedGame, reason || 'flush');
    }

    function requestSave(game, reason, delay) {
        game = game || attachedGame;
        if (!game) return;
        if (pendingTimer) clearTimeout(pendingTimer);
        var wait = Math.max(0, Number(delay) || 0);
        pendingTimer = setTimeout(function () {
            pendingTimer = null;
            save(game, reason || 'request');
        }, wait);
        try { if (pendingTimer && typeof pendingTimer.unref === 'function') pendingTimer.unref(); } catch (_) { /* ignore */ }
    }

    function attach(game) {
        if (!game || attached) return;
        attached = true;
        attachedGame = game;
        var w = root();
        // 操作后防抖保存（移动/攻击/出牌/结束回合/布阵放置等都会 emitOperation）
        try {
            if (typeof game.onOperation === 'function') {
                game.onOperation(function () { requestSave(game, 'operation', 260); });
            }
        } catch (_) { /* ignore */ }
        // 低频兜底：有些状态变化不走 emitOperation（训练面板选择、设置等）
        intervalTimer = setInterval(function () {
            try {
                if (typeof document !== 'undefined' && document.hidden) return;
                if (!isAutoResumeEligible(game)) return;
                requestSave(game, 'interval', 40);
            } catch (_) { /* ignore */ }
        }, 2400);
        try { if (intervalTimer && typeof intervalTimer.unref === 'function') intervalTimer.unref(); } catch (_) { /* ignore */ }

        if (isRealBrowser() && w && typeof w.addEventListener === 'function') {
            var onLeave = function () { flush(game, 'pagehide'); };
            w.addEventListener('pagehide', onLeave);
            w.addEventListener('beforeunload', function () { flush(game, 'beforeunload'); });
            try {
                document.addEventListener('visibilitychange', function () {
                    try {
                        if (document.visibilityState === 'hidden') flush(game, 'hidden');
                        else requestSave(game, 'visible', 180);
                    } catch (_) { /* ignore */ }
                });
            } catch (_) { /* ignore */ }
        } else if (w && typeof w.addEventListener === 'function') {
            // 无真实 DOM 的测试环境：只保留定时兜底，不挂页面事件
        }
        // 初始化完成后立刻留一份快照（哪怕玩家还没做任何操作）
        requestSave(game, 'initial', 180);
    }

    var api = {
        KEY: KEY,
        VERSION: VERSION,
        isReloadNavigation: isReloadNavigation,
        readRecord: readRecord,
        readCompact: readCompact,
        save: save,
        flush: flush,
        requestSave: requestSave,
        clear: clear,
        attach: attach,
        isAttached: function () { return attached; },
        lastSaveAt: function () { return lastSaveAt; }
    };

    var r = root();
    if (r) r.LocalAutoResume = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
