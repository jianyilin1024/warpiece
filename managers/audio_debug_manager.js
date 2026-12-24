/**
 * audio_debug_manager.js — War Piece 首张原声的本地调试音频层（v3.1，开发者专属）
 *
 * 目标：只有开发者账号能在自己这台浏览器里听到/切换/试听声音。
 *  - 不发送任何网络 intent，不写 save/权威快照，不影响其他玩家；
 *  - 普通玩家：无 UI 可见、不创建 Audio、不播放；
 *  - 偏好只写 localStorage['wp.audioDebug.v1']（本机本浏览器）；
 *  - 设置 → 「音频调试」：开关、BGM 主版/循环版、两路音量、局内事件音效、12枚试听。
 *
 * 资源：audio/bard_vol1/ 的 OGG（首张《羊皮纸与青铜战阵》精选）。
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.AudioDebug = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
    'use strict';

    var VERSION = '1.0.0';
    var STORAGE_KEY = 'wp.audioDebug.v1';
    var ASSET_BASE = 'audio/bard_vol1/';
    var DEFAULTS = { enabled: true, bgm: 'theme_loop', bgmVolume: 0.45, sfxVolume: 0.75, eventSfx: true };
    var MUSIC_TRACKS = [
        { id: 'theme_master', title: '列王出征', variant: '主版', loop: false, duration: 60, file: 'music/01_war_piece_theme_master.ogg' },
        { id: 'theme_loop', title: '列王出征', variant: '循环版', loop: true, duration: 58, file: 'music/01_war_piece_theme_loop.ogg' },
        { id: 'night_master', title: '守夜', variant: '主版', loop: false, duration: 45, file: 'music/02_night_watch_master.ogg' },
        { id: 'night_loop', title: '守夜', variant: '循环版', loop: true, duration: 43, file: 'music/02_night_watch_loop.ogg' },
        { id: 'dawn_master', title: '拂晓点兵', variant: '主版', loop: false, duration: 30, file: 'music/03_dawn_muster_master.ogg' },
        { id: 'dawn_loop', title: '拂晓点兵', variant: '循环版', loop: true, duration: 28.5, file: 'music/03_dawn_muster_loop.ogg' }
    ];
    var SFX = [
        { id: 'card_draw', label: '抽牌 · 羊皮纸', use: '选卡 / 抽牌 / 锦囊入手', duration: 1.083, file: 'sfx/sfx_card_draw_parchment.ogg' },
        { id: 'banner_plant', label: '军旗落位', use: '军旗 / 城墙 / 箭塔落位', duration: 0.514, file: 'sfx/sfx_banner_plant.ogg' },
        { id: 'war_drum_horn', label: '战鼓与号角', use: '开战 / 回合 / 整军待援', duration: 1.929, file: 'sfx/sfx_war_drum_horn.ogg' },
        { id: 'swords_clash', label: '刀剑相击', use: '近战 / 格挡 / 斗将', duration: 0.721, file: 'sfx/sfx_swords_clash.ogg' },
        { id: 'crossbow_bolt', label: '弩箭离弦', use: '床弩 / 弓弩发射与命中', duration: 0.654, file: 'sfx/sfx_crossbow_bolt.ogg' },
        { id: 'armor_step', label: '甲靴踏石', use: '选中 / 单步 / 落子', duration: 1.035, file: 'sfx/sfx_armor_step.ogg' },
        { id: 'fire_spell', label: '火攻起焰', use: '火攻 / 灼烧', duration: 2.5, file: 'sfx/sfx_fire_spell.ogg' },
        { id: 'rain_spell', label: '求雨', use: '求雨 / 雨天过渡', duration: 4.0, file: 'sfx/sfx_rain_spell.ogg' },
        { id: 'wind_gust', label: '烈风过野', use: '烈风 / 旗面翻飞', duration: 3.0, file: 'sfx/sfx_wind_gust.ogg' },
        { id: 'night_curse', label: '永夜诅咒', use: '永夜诅咒 / 日月倒悬', duration: 1.875, file: 'sfx/sfx_night_curse.ogg' },
        { id: 'sun_blessing', label: '日光祝福', use: '阳光普照 / 治疗 / 祝福', duration: 1.763, file: 'sfx/sfx_sun_blessing.ogg' },
        { id: 'gold_coins', label: '金币入囊', use: '收入 / 以战养战', duration: 1.31, file: 'sfx/sfx_gold_coins.ogg' },
    ];
    var EVENT_NAMES = ['card:draw', 'card:use', 'card:discard', 'turn:start', 'preparation:complete', 'piece:select', 'piece:place', 'piece:death'];

    function clamp01(v) { var n = Number(v); if (!isFinite(n)) return 0; return Math.max(0, Math.min(1, n)); }
    function findTrack(id) { for (var i = 0; i < MUSIC_TRACKS.length; i++) if (MUSIC_TRACKS[i].id === id) return MUSIC_TRACKS[i]; return null; }
    function findSfx(id) { for (var i = 0; i < SFX.length; i++) if (SFX[i].id === id) return SFX[i]; return null; }
    function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

    function normalizeState(raw) {
        var out = Object.assign({}, DEFAULTS);
        if (!raw || typeof raw !== 'object') return out;
        if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
        if (raw.bgm === 'off' || findTrack(raw.bgm)) out.bgm = raw.bgm;
        if (hasOwn(raw, 'bgmVolume')) out.bgmVolume = clamp01(raw.bgmVolume);
        if (hasOwn(raw, 'sfxVolume')) out.sfxVolume = clamp01(raw.sfxVolume);
        if (typeof raw.eventSfx === 'boolean') out.eventSfx = raw.eventSfx;
        return out;
    }

    /** 把真实的 EventBus 载荷映射成 SFX；不修改事件，不消费事件。 */
    function resolveEventSfx(eventName, data) {
        data = data || {};
        if (eventName === 'card:use') {
            if (data.cardId === 'fire_attack') return { id: 'fire_spell', volumeScale: 0.8, throttleMs: 120 };
            if (data.cardId === 'eternal_night') return { id: 'night_curse', volumeScale: 0.85, throttleMs: 120 };
            if (data.cardId === 'sunshine') return { id: 'sun_blessing', volumeScale: 0.8, throttleMs: 120 };
            if (data.cardId === 'light_possession') return { id: 'sun_blessing', volumeScale: 0.5, throttleMs: 120 };
            return null;
        }
        if (eventName === 'card:draw') return { id: 'card_draw', volumeScale: 0.9, throttleMs: 100 };
        if (eventName === 'card:discard') return { id: 'card_draw', volumeScale: 0.45, throttleMs: 100 };
        if (eventName === 'turn:start') return { id: 'war_drum_horn', volumeScale: 0.45, throttleMs: 500 };
        if (eventName === 'preparation:complete') return { id: 'war_drum_horn', volumeScale: 0.8, throttleMs: 250 };
        if (eventName === 'piece:select') return { id: 'armor_step', volumeScale: 0.32, throttleMs: 180 };
        if (eventName === 'piece:place') return { id: 'armor_step', volumeScale: 0.5, throttleMs: 80 };
        if (eventName === 'piece:death') return { id: 'swords_clash', volumeScale: 0.6, throttleMs: 140 };
        return null;
    }

    function isRealDocument(win) {
        try {
            return !!(win && win.document && win.document.defaultView === win && typeof win.document.createElement === 'function' &&
                win.navigator && win.navigator.userAgent !== 'warpiece-authoritative');
        } catch (_) { return false; }
    }

    function createAudioDebug(options) {
        options = options || {};
        var win = options.window || root;
        var doc = win && win.document ? win.document : null;
        var AudioCtor = options.AudioCtor || (win && win.Audio) || null;
        var storage = options.storage || null;
        if (storage === null) { try { storage = win.localStorage; } catch (_) { storage = null; } }
        var assetBase = options.assetBase || ASSET_BASE;
        var bus = options.eventBus || null;
        if (!bus) { try { if (typeof eventBus !== 'undefined' && eventBus) bus = eventBus; } catch (_) {} }

        var state = readState();
        var bgmAudio = null;
        var currentBgmId = null;
        var sfxPool = {};
        var lastEventAt = {};
        var lastSfxId = null;
        var pendingUnlock = false;
        var notice = null;
        var ui = null;
        var listeners = [];
        var mounted = false;
        var unlockArmed = false;

        function readState() {
            if (!storage) return normalizeState(null);
            try { return normalizeState(JSON.parse(storage.getItem(STORAGE_KEY) || 'null')); } catch (_) { return normalizeState(null); }
        }
        function persist() { try { if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {} }
        function getAccount() {
            try {
                var panel = win && win.AccountPanel;
                if (panel && typeof panel.getAccount === 'function') return panel.getAccount() || null;
                if (win && win.AccountSession && typeof win.AccountSession.current === 'function') return win.AccountSession.current() || null;
            } catch (_) {}
            return null;
        }
        function isDeveloper() { var a = getAccount(); return !!(a && a.isDeveloper === true); }
        function assetUrl(file) { return assetBase + file; }
        function setNotice(text) { notice = text ? { text: text, until: Date.now() + 2600 } : null; syncUi(); }

        function addWinListener(type, fn) {
            try { if (win && typeof win.addEventListener === 'function') { win.addEventListener(type, fn); listeners.push(['win', type, fn]); } } catch (_) {}
        }

        function armUnlock() {
            if (unlockArmed || !doc || typeof doc.addEventListener !== 'function') return;
            unlockArmed = true;
            var opts = { once: true, passive: true, capture: true };
            var handler = function () { unlockArmed = false; if (isDeveloper() && state.enabled && state.bgm !== 'off' && bgmAudio) playBgm(); };
            try { doc.addEventListener('pointerdown', handler, opts); doc.addEventListener('keydown', handler, opts); doc.addEventListener('touchstart', handler, opts); } catch (_) { unlockArmed = false; }
        }

        function playBgm() {
            if (!bgmAudio) return false;
            try {
                var p = bgmAudio.play();
                if (p && typeof p.then === 'function') {
                    p.then(function () { pendingUnlock = false; syncUi(); }).catch(function () { pendingUnlock = true; armUnlock(); syncUi(); });
                } else pendingUnlock = false;
                return true;
            } catch (_) { pendingUnlock = true; armUnlock(); syncUi(); return false; }
        }

        function stopBgm() {
            if (bgmAudio) { try { bgmAudio.pause(); bgmAudio.currentTime = 0; } catch (_) {} }
            bgmAudio = null; currentBgmId = null; pendingUnlock = false;
        }

        function applyBgm(forceRestart) {
            if (!isDeveloper() || !state.enabled || state.bgm === 'off') { stopBgm(); syncUi(); return false; }
            var track = findTrack(state.bgm); if (!track) { stopBgm(); syncUi(); return false; }
            if (!forceRestart && bgmAudio && currentBgmId === track.id) {
                try { bgmAudio.volume = clamp01(state.bgmVolume); } catch (_) {}
                if (bgmAudio.paused && !bgmAudio.ended) playBgm();
                syncUi(); return true;
            }
            stopBgm();
            if (!AudioCtor) { syncUi(); return false; }
            var audio = new AudioCtor(assetUrl(track.file));
            audio.loop = !!track.loop; audio.preload = 'auto'; audio.volume = clamp01(state.bgmVolume);
            bgmAudio = audio; currentBgmId = track.id;
            try {
                if (typeof audio.addEventListener === 'function') {
                    audio.addEventListener('ended', function () { pendingUnlock = false; syncUi(); });
                    audio.addEventListener('error', function () { notice = { text: '音频加载失败：' + track.title, until: Date.now() + 4000 }; syncUi(); });
                }
            } catch (_) {}
            pendingUnlock = false; playBgm(); syncUi(); return true;
        }

        function stopSfx(id) {
            var ids = id ? [id] : Object.keys(sfxPool);
            for (var i = 0; i < ids.length; i++) { var a = sfxPool[ids[i]]; if (a) { try { a.pause(); a.currentTime = 0; } catch (_) {} } }
            if (!id) lastSfxId = null;
            syncUi();
        }

        function previewSfx(id, opts) {
            opts = opts || {}; var def = findSfx(id); if (!def) return false;
            if (!isDeveloper()) return false;
            if (!state.enabled) { setNotice('先勾选「启用调试音频」'); return false; }
            if (opts.fromEvent && !state.eventSfx) return false;
            if (!AudioCtor) return false;
            var a = sfxPool[id];
            if (!a) { a = new AudioCtor(assetUrl(def.file)); sfxPool[id] = a; try { if (typeof a.addEventListener === 'function') a.addEventListener('error', function () { setNotice('音频加载失败：' + def.label); }); } catch (_) {} }
            try { a.pause(); a.currentTime = 0; } catch (_) {}
            try { a.loop = false; a.volume = clamp01(state.sfxVolume * (opts.volumeScale == null ? 1 : opts.volumeScale)); } catch (_) {}
            try { var p = a.play(); if (p && typeof p.catch === 'function') p.catch(function () { setNotice('该音效需要页面交互后才能播放'); }); } catch (_) {}
            lastSfxId = id;
            if (!opts.silent) setNotice((opts.prefix || '试听：') + def.label);
            return true;
        }

        function handleEvent(eventName, data) {
            if (!isDeveloper() || !state.enabled || !state.eventSfx) return false;
            var rule = resolveEventSfx(eventName, data); if (!rule || !findSfx(rule.id)) return false;
            var now = Date.now(); if (now - (lastEventAt[rule.id] || 0) < (rule.throttleMs || 100)) return false;
            lastEventAt[rule.id] = now;
            var ok = previewSfx(rule.id, { fromEvent: true, volumeScale: rule.volumeScale, silent: true });
            if (ok) setNotice(eventName + ' → ' + findSfx(rule.id).label);
            return ok;
        }

        function syncUi() {
            if (!ui) return;
            var dev = isDeveloper();
            ui.section.hidden = !dev;
            if (dev) ui.section.removeAttribute('aria-hidden'); else ui.section.setAttribute('aria-hidden', 'true');
            if (!dev) return;
            ui.enabled.checked = !!state.enabled;
            ui.bgm.value = state.bgm;
            ui.eventSfx.checked = !!state.eventSfx;
            ui.musicVol.value = String(Math.round(state.bgmVolume * 100));
            ui.sfxVol.value = String(Math.round(state.sfxVolume * 100));
            ui.musicOut.textContent = Math.round(state.bgmVolume * 100) + '%';
            ui.sfxOut.textContent = Math.round(state.sfxVolume * 100) + '%';
            var disabled = !state.enabled;
            ui.bgm.disabled = disabled; ui.replay.disabled = disabled || state.bgm === 'off'; ui.eventSfx.disabled = disabled;
            for (var i = 0; i < ui.sfxButtons.length; i++) ui.sfxButtons[i].disabled = disabled;
            var msg;
            if (notice && notice.until > Date.now()) msg = notice.text;
            else if (!state.enabled) msg = '已停用 · 勾选「启用调试音频」后生效';
            else if (state.bgm === 'off') msg = '背景音乐关闭 · 可点下方音效试听';
            else if (pendingUnlock) msg = '等待页面交互后播放背景音乐…';
            else { var t = findTrack(state.bgm); msg = '本地调试中 · 仅你听到 · ' + (t ? t.title + '（' + t.variant + '）' : ''); }
            ui.status.textContent = msg;
        }

        function buildUi() {
            if (ui || !doc) return;
            var host = doc.querySelector('#ui-settings-panel .settings-body');
            if (!host) return;
            var existing = doc.getElementById('audio-debug-section');
            var sec = existing || doc.createElement('section');
            sec.id = 'audio-debug-section'; sec.className = 'settings-section audio-debug-section'; sec.hidden = true;
            var opts = '<option value="off">静音 / 关闭背景音乐</option>';
            for (var i = 0; i < MUSIC_TRACKS.length; i++) { var t = MUSIC_TRACKS[i]; opts += '<option value="' + t.id + '">' + t.title + ' · ' + t.variant + '（' + t.duration + 's）</option>'; }
            var btns = '';
            for (var j = 0; j < SFX.length; j++) { var s = SFX[j]; btns += '<button type="button" class="audio-debug-sfx-btn" data-sfx-id="' + s.id + '" title="' + s.use + '">▶ ' + s.label + '</button>'; }
            if (!existing) {
                sec.innerHTML = [
                    '<h4 class="settings-section-title" id="audio-debug-title">🎵 音频调试 <span class="audio-debug-badge">开发者 · 仅本机</span></h4>',
                    '<div class="audio-debug-sub">只改变你在这台浏览器听到的声音，不发送给对手、不写入存档。</div>',
                    '<label class="settings-check-row audio-debug-row"><span class="settings-check-text"><span class="settings-name">启用调试音频</span></span><input type="checkbox" id="audio-debug-enabled" class="settings-checkbox"></label>',
                    '<div class="audio-debug-field"><label for="audio-debug-bgm">背景音乐</label><select id="audio-debug-bgm">' + opts + '</select><button type="button" id="audio-debug-replay" class="audio-debug-mini" title="从头播放所选曲目">↻ 重播</button></div>',
                    '<div class="audio-debug-field"><label for="audio-debug-music-volume">音乐音量 <output id="audio-debug-music-output">45%</output></label><input type="range" id="audio-debug-music-volume" min="0" max="100" step="1" value="45"></div>',
                    '<div class="audio-debug-field"><label for="audio-debug-sfx-volume">音效音量 <output id="audio-debug-sfx-output">75%</output></label><input type="range" id="audio-debug-sfx-volume" min="0" max="100" step="1" value="75"></div>',
                    '<label class="settings-check-row audio-debug-row"><span class="settings-check-text"><span class="settings-name">局内事件音效</span><span class="settings-desc">选将、落子、抽牌、施法、回合时自动响（只在本机）</span></span><input type="checkbox" id="audio-debug-event-sfx" class="settings-checkbox"></label>',
                    '<div class="audio-debug-sfx-title">音效试听 <span>点击立即播放</span></div>',
                    '<div class="audio-debug-sfx-grid" id="audio-debug-sfx-grid">' + btns + '</div>',
                    '<div class="audio-debug-actions"><button type="button" id="audio-debug-stop-sfx" class="audio-debug-mini">停止音效</button><button type="button" id="audio-debug-reset" class="audio-debug-mini">恢复调试默认</button></div>',
                    '<div class="audio-debug-status" id="audio-debug-status" role="status"></div>'
                ].join('');
                host.appendChild(sec);
            }
            ui = {
                section: sec, enabled: sec.querySelector('#audio-debug-enabled'), bgm: sec.querySelector('#audio-debug-bgm'), replay: sec.querySelector('#audio-debug-replay'),
                musicVol: sec.querySelector('#audio-debug-music-volume'), sfxVol: sec.querySelector('#audio-debug-sfx-volume'), musicOut: sec.querySelector('#audio-debug-music-output'), sfxOut: sec.querySelector('#audio-debug-sfx-output'),
                eventSfx: sec.querySelector('#audio-debug-event-sfx'), status: sec.querySelector('#audio-debug-status'),
                sfxButtons: Array.prototype.slice.call(sec.querySelectorAll('.audio-debug-sfx-btn'))
            };
            sec.addEventListener('change', function (e) {
                var el = e.target; if (!el || !isDeveloper()) return;
                if (el.id === 'audio-debug-enabled') setEnabled(!!el.checked);
                else if (el.id === 'audio-debug-bgm') setBgm(el.value);
                else if (el.id === 'audio-debug-event-sfx') setEventSfx(!!el.checked);
            });
            sec.addEventListener('input', function (e) {
                var el = e.target; if (!el || !isDeveloper()) return;
                if (el.id === 'audio-debug-music-volume') setBgmVolume(Number(el.value) / 100);
                else if (el.id === 'audio-debug-sfx-volume') setSfxVolume(Number(el.value) / 100);
            });
            sec.addEventListener('click', function (e) {
                if (!isDeveloper()) return;
                var target = e.target && e.target.closest ? e.target.closest('button') : null; if (!target) return;
                if (target.classList.contains('audio-debug-sfx-btn')) previewSfx(target.getAttribute('data-sfx-id'));
                else if (target.id === 'audio-debug-replay') setBgm(state.bgm);
                else if (target.id === 'audio-debug-stop-sfx') stopSfx();
                else if (target.id === 'audio-debug-reset') reset();
            });
            syncUi();
        }

        function bindBus() {
            if (!bus || typeof bus.on !== 'function' || bindings.busBound) return;
            for (var i = 0; i < EVENT_NAMES.length; i++) (function (name) {
                var fn = function (data) { handleEvent(name, data); };
                bus.on(name, fn); listeners.push(['bus:' + name, fn]);
            })(EVENT_NAMES[i]);
            bindings.busBound = true;
        }
        var bindings = { busBound: false };

        function onAccountChange() {
            if (!isDeveloper()) { stopBgm(); stopSfx(null); }
            else if (state.enabled) applyBgm(false);
            syncUi();
        }

        function setEnabled(v) { state.enabled = !!v; persist(); if (state.enabled) applyBgm(false); else { stopBgm(); stopSfx(); } syncUi(); return state.enabled; }
        function setBgm(id) { if (!isDeveloper()) return false; state.bgm = (id === 'off' || findTrack(id)) ? id : DEFAULTS.bgm; persist(); applyBgm(true); syncUi(); return state.bgm === id; }
        function setEventSfx(v) { state.eventSfx = !!v; persist(); syncUi(); return state.eventSfx; }
        function setBgmVolume(v) { state.bgmVolume = clamp01(v); persist(); if (bgmAudio) { try { bgmAudio.volume = state.bgmVolume; } catch (_) {} } syncUi(); return state.bgmVolume; }
        function setSfxVolume(v) { state.sfxVolume = clamp01(v); persist(); syncUi(); return state.sfxVolume; }
        function reset() { state = normalizeState(null); persist(); applyBgm(true); syncUi(); return getState(); }
        function refresh() { onAccountChange(); return getState(); }
        function getState() {
            return { state: Object.assign({}, state), developer: isDeveloper(), playingBgm: currentBgmId, pendingUnlock: pendingUnlock, lastSfx: lastSfxId, storageKey: STORAGE_KEY, assetBase: assetBase, version: VERSION };
        }
        function mount() {
            if (mounted || !isRealDocument(win)) return;
            mounted = true; bindBus();
            if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { buildUi(); onAccountChange(); }, { once: true });
            else { buildUi(); onAccountChange(); }
            if (!ui) setTimeout(function () { if (!ui) { buildUi(); onAccountChange(); } }, 0);
            addWinListener('account:change', onAccountChange);
            addWinListener('storage', function (e) { if (e && e.key === STORAGE_KEY) { state = readState(); onAccountChange(); } });
            syncUi();
        }
        function onGameReady() { bindBus(); if (isDeveloper() && state.enabled) applyBgm(false); syncUi(); return getState(); }
        function destroy() {
            stopBgm(); stopSfx(); listenCleanup();
            if (ui && ui.section && ui.section.parentNode) ui.section.parentNode.removeChild(ui.section); ui = null; mounted = false;
        }
        function listenCleanup() {
            for (var i = 0; i < listeners.length; i++) { var l = listeners[i]; try { if (l[0] === 'win') win.removeEventListener(l[1], l[2]); else if (l[0] && l[0].indexOf('bus:') === 0 && bus && typeof bus.off === 'function') bus.off(l[0].slice(4), l[1]); } catch (_) {} }
            listeners = []; bindings.busBound = false;
        }

        return {
            VERSION: VERSION, STORAGE_KEY: STORAGE_KEY, DEFAULTS: DEFAULTS, MUSIC_TRACKS: MUSIC_TRACKS, SFX: SFX,
            mount: mount, onGameReady: onGameReady, isDeveloper: isDeveloper, getState: getState,
            setEnabled: setEnabled, setBgm: setBgm, setEventSfx: setEventSfx, setBgmVolume: setBgmVolume, setSfxVolume: setSfxVolume,
            previewSfx: previewSfx, stopSfx: stopSfx, handleEvent: handleEvent, reset: reset, refresh: refresh, destroy: destroy,
            get account() { return getAccount(); }
        };
    }

    var singleton = createAudioDebug({ window: root });
    if (isRealDocument(root)) {
        if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', function () { singleton.mount(); });
        else singleton.mount();
    }
    var api = Object.assign(singleton, { create: createAudioDebug, normalizeState: normalizeState, resolveEventSfx: resolveEventSfx, MUSIC_TRACKS: MUSIC_TRACKS, SFX: SFX, DEFAULTS: DEFAULTS, STORAGE_KEY: STORAGE_KEY, ASSET_BASE: ASSET_BASE });
    return api;
});
