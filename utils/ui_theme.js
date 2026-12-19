/**
 * ui_theme.js — 界面主题加载器 + 切换器
 *
 * - 主题定义：styles/themes/theme-core.css（组件层）+ styles/themes/<id>.css（变量/装饰）
 * - 选择来源：URL 参数 ?ui=<id>  >  localStorage['wp.uiTheme']  >  parchment（默认 A 羊皮纸战争室）
 * - 切回旧界面：?ui=current 或切到「当前」
 * - A 主题额外挂载动态氛围（余烬粒子 / 烛光 / 视差 / 数值跳动 / 回合脉冲），见 mountAmbient()
 * - 切换：左下角小药丸 / Alt+T 循环 / window.UITheme.set(id)
 * - 必须在 <head> 里引入，早于页面样式生效，避免首屏闪烁
 */
(function () {
    'use strict';

    var KEY = 'wp.uiTheme';
    var THEMES = [
        { id: 'current', label: '当前' },
        { id: 'parchment', label: 'A 羊皮纸' },
        { id: 'obsidian', label: 'B 暗金' },
        { id: 'retro', label: 'C 像素' },
        { id: 'glass', label: 'D 玻璃' }
    ];

    var root = document.documentElement;
    var expanded = false;
    var base = (function () {
        var s = document.currentScript && document.currentScript.src;
        if (!s) return '';
        return s.replace(/utils\/ui_theme\.js.*$/, '');
    })();

    // A 主题的动态氛围：余烬粒子 / 视差 / 数值跳动 / 回合脉冲
    var ambient = {
        built: false,
        layer: null,
        canvas: null,
        ctx: null,
        raf: 0,
        last: 0,
        particles: [],
        w: 0,
        h: 0,
        gamePage: false,
        parallaxRaf: 0,
        observed: false
    };

    function prefersReduced() {
        try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
        catch (_) { return false; }
    }

    function isGameDocument() {
        return !!document.getElementById('game-area');
    }

    // 服务端权威引擎会把 index.html 里的脚本原样加载进沙箱（无真实 DOM / rAF）；
    // 那里只跑规则，不需要主题切换器与氛围层，更不能把 rAF 变成 1ms 循环定时器。
    function isRealBrowser() {
        try {
            return typeof window !== 'undefined' &&
                typeof document !== 'undefined' &&
                document.defaultView === window &&
                !!(window.navigator && window.navigator.userAgent !== 'warpiece-authoritative');
        } catch (_) {
            return false;
        }
    }

    function read() {
        try {
            var q = new URLSearchParams(window.location.search).get('ui');
            if (q) {
                // URL 指定的主题也写进 localStorage：跨页跳转（开始页 → 游戏页）后继续生效
                try { window.localStorage.setItem(KEY, q); } catch (_) { /* 隐私模式忽略 */ }
                return q;
            }
        } catch (_) { /* 老浏览器忽略 */ }
        try { return window.localStorage.getItem(KEY) || 'parchment'; } catch (_) { return 'parchment'; }
    }

    function current() {
        for (var i = 0; i < THEMES.length; i++) if (root.classList.contains('theme-' + THEMES[i].id)) return THEMES[i].id;
        return 'current';
    }

    function apply(id, silent) {
        var found = null;
        for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) found = THEMES[i];
        if (!found) found = THEMES[0];

        // 切换主题时临时关掉过渡/动画：避免旧色 → 新色慢慢过渡造成的闪烁，
        // 也避免窗口不可见时 transition 卡在起始值。
        var freeze = document.createElement('style');
        freeze.setAttribute('data-ui-theme-freeze', '1');
        freeze.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}';
        document.head.appendChild(freeze);

        var old = document.querySelectorAll('link[data-ui-theme]');
        for (var j = 0; j < old.length; j++) old[j].parentNode.removeChild(old[j]);
        for (var k = 0; k < THEMES.length; k++) root.classList.remove('theme-' + THEMES[k].id);

        var newLinks = [];
        if (found.id !== 'current') {
            var core = document.createElement('link');
            core.rel = 'stylesheet';
            core.href = base + 'styles/themes/theme-core.css';
            core.setAttribute('data-ui-theme', 'core');
            document.head.appendChild(core);
            newLinks.push(core);

            var link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = base + 'styles/themes/' + found.id + '.css';
            link.setAttribute('data-ui-theme', found.id);
            document.head.appendChild(link);
            newLinks.push(link);

            root.classList.add('theme-' + found.id);
        }

        // freeze 一直保留到新主题 CSS 真正加载完：否则旧主题→默认→新主题的中间态会触发
        // background/color transition；窗口被遮挡时 transition 不推进，颜色会卡在中间值。
        var released = false;
        var finish = function () {
            if (released) return;
            released = true;
            // 强制一次重排，让新样式在移除 freeze 之前生效
            void root.offsetHeight;
            setTimeout(function () {
                if (freeze.parentNode) freeze.parentNode.removeChild(freeze);
            }, 60);
        };
        if (newLinks.length) {
            var pending = newLinks.length;
            var oneDone = function () {
                if (pending > 0 && --pending === 0) finish();
            };
            for (var n = 0; n < newLinks.length; n++) {
                newLinks[n].addEventListener('load', oneDone);
                newLinks[n].addEventListener('error', oneDone);
            }
            setTimeout(finish, 600);
        } else {
            setTimeout(finish, 60);
        }

        if (!silent) {
            try { window.localStorage.setItem(KEY, found.id); } catch (_) { /* 隐私模式忽略 */ }
        }
        render();
        syncAmbient();
        return found.id;
    }

    function render() {
        var el = document.getElementById('ui-theme-switcher');
        if (!el) return;
        el.classList.toggle('collapsed', !expanded);
        var active = current();
        var buttons = el.querySelectorAll('button[data-theme]');
        for (var i = 0; i < buttons.length; i++) {
            buttons[i].classList.toggle('active', buttons[i].getAttribute('data-theme') === active);
        }
    }

    function mount() {
        if (!isRealBrowser()) return;
        if (document.getElementById('ui-theme-switcher')) { render(); return; }
        var el = document.createElement('div');
        el.id = 'ui-theme-switcher';
        el.className = 'ui-theme-switcher';
        var html = '<button type="button" class="ui-theme-toggle" id="ui-theme-toggle" title="切换界面主题 (Alt+T)" aria-label="切换界面主题">🎨</button>' +
            '<span class="label">界面</span>';
        for (var i = 0; i < THEMES.length; i++) {
            html += '<button type="button" data-theme="' + THEMES[i].id + '">' + THEMES[i].label + '</button>';
        }
        el.innerHTML = html;
        el.addEventListener('click', function (e) {
            var t = e.target && e.target.getAttribute && e.target.getAttribute('data-theme');
            if (t) {
                apply(t);
                expanded = false;
                render();
                return;
            }
            if (e.target && e.target.closest && e.target.closest('#ui-theme-toggle')) {
                expanded = !expanded;
                render();
            }
        });
        document.body.appendChild(el);
        document.addEventListener('click', function (e) {
            if (!expanded) return;
            var box = document.getElementById('ui-theme-switcher');
            if (box && !box.contains(e.target)) { expanded = false; render(); }
        });
        buildAmbient();
        render();
        syncAmbient();
    }

    /* ── A 主题动态氛围 ─────────────────────────────────── */

    function makeParticle(randomY) {
        var w = ambient.w || window.innerWidth || 1280;
        var h = ambient.h || window.innerHeight || 800;
        var r = 0.65 + Math.random() * 1.85;
        var hue = Math.random() < 0.24 ? '255, 238, 198' : (Math.random() < 0.62 ? '255, 208, 132' : '255, 174, 92');
        return {
            x: Math.random() * w,
            y: randomY ? Math.random() * h : h + 12 + Math.random() * 50,
            r: r,
            vx: (Math.random() - 0.5) * 9,
            vy: -(7 + Math.random() * 21),
            alpha: 0.13 + Math.random() * 0.42,
            phase: Math.random() * Math.PI * 2,
            speed: 0.35 + Math.random() * 1.05,
            drift: 5 + Math.random() * 15,
            hue: hue
        };
    }

    function seedParticles() {
        var n = ambient.gamePage ? 16 : 34;
        ambient.particles = [];
        for (var i = 0; i < n; i++) ambient.particles.push(makeParticle(true));
    }

    function resizeAmbient() {
        if (!ambient.canvas || !ambient.ctx) return;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        ambient.w = Math.max(1, window.innerWidth || 1280);
        ambient.h = Math.max(1, window.innerHeight || 800);
        ambient.canvas.width = Math.round(ambient.w * dpr);
        ambient.canvas.height = Math.round(ambient.h * dpr);
        ambient.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (!ambient.particles.length) seedParticles();
    }

    function drawAmbient(now) {
        ambient.raf = 0;
        if (current() !== 'parchment' || prefersReduced()) return;
        var ctx = ambient.ctx;
        if (!ctx) return;
        if (!ambient.last) ambient.last = now;
        var dt = Math.min(0.05, (now - ambient.last) / 1000);
        ambient.last = now;
        var w = ambient.w, h = ambient.h;
        ctx.clearRect(0, 0, w, h);
        for (var i = 0; i < ambient.particles.length; i++) {
            var p = ambient.particles[i];
            p.phase += p.speed * dt;
            p.x += (p.vx + Math.sin(p.phase * 0.8) * 6) * dt;
            p.y += p.vy * dt;
            if (p.y < -24 || p.x < -36 || p.x > w + 36) {
                ambient.particles[i] = makeParticle(false);
                continue;
            }
            var tw = 0.58 + 0.42 * Math.sin(p.phase * 1.7 + p.x * 0.01);
            var a = p.alpha * tw;
            var x = p.x + Math.sin(p.phase * 0.7) * p.drift;
            var y = p.y;
            var glowR = p.r * 5.5;
            var g = ctx.createRadialGradient(x, y, 0, x, y, glowR);
            g.addColorStop(0, 'rgba(' + p.hue + ', ' + (a * 0.7).toFixed(3) + ')');
            g.addColorStop(0.45, 'rgba(' + p.hue + ', ' + (a * 0.22).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(' + p.hue + ', 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(x, y, glowR, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(' + p.hue + ', ' + Math.min(1, a * 1.25).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, p.r * 0.62, 0, Math.PI * 2);
            ctx.fill();
        }
        ambient.raf = requestAnimationFrame(drawAmbient);
    }

    function startAmbient() {
        if (ambient.raf || prefersReduced()) return;
        ambient.last = 0;
        ambient.raf = requestAnimationFrame(drawAmbient);
    }

    function stopAmbient() {
        if (ambient.raf) {
            cancelAnimationFrame(ambient.raf);
            ambient.raf = 0;
        }
    }

    function syncAmbient() {
        if (!isRealBrowser()) return;
        if (!document.body) return;
        if (!ambient.built && current() === 'parchment') buildAmbient();
        if (!ambient.built) return;
        var on = current() === 'parchment';
        ambient.gamePage = isGameDocument();
        ambient.layer.classList.toggle('fx-game', ambient.gamePage);
        // 用内联 display 兜底：切到「当前」主题时主题样式表会被移除，仅靠 CSS 无法隐藏
        ambient.layer.style.display = on ? '' : 'none';
        if (!on) {
            stopAmbient();
            return;
        }
        resizeAmbient();
        if (prefersReduced()) {
            stopAmbient();
            if (ambient.ctx) ambient.ctx.clearRect(0, 0, ambient.w, ambient.h);
        } else {
            startAmbient();
        }
    }

    function buildAmbient() {
        if (ambient.built || !document.body) return;
        var layer = document.createElement('div');
        layer.id = 'ui-fx-layer';
        layer.setAttribute('aria-hidden', 'true');
        layer.innerHTML = '<canvas id="ui-fx-canvas"></canvas><div class="ui-fx-glow"></div><div class="ui-fx-vignette"></div>';
        document.body.appendChild(layer);
        ambient.layer = layer;
        ambient.canvas = layer.querySelector('#ui-fx-canvas');
        ambient.ctx = ambient.canvas ? ambient.canvas.getContext('2d') : null;
        ambient.gamePage = isGameDocument();
        ambient.built = true;
        resizeAmbient();
        seedParticles();

        window.addEventListener('resize', function () {
            if (current() !== 'parchment') return;
            resizeAmbient();
            seedParticles();
        }, { passive: true });

        document.addEventListener('visibilitychange', function () {
            if (document.hidden) stopAmbient();
            else syncAmbient();
        });

        document.addEventListener('mousemove', onParallax, { passive: true });
        root.addEventListener('mouseleave', function () {
            root.style.setProperty('--fx-px', '0px');
            root.style.setProperty('--fx-py', '0px');
        });

        setupObservers();
    }

    function onParallax(e) {
        if (current() !== 'parchment' || ambient.gamePage || prefersReduced()) return;
        var cx = e.clientX, cy = e.clientY;
        var w = window.innerWidth || 1280;
        var h = window.innerHeight || 800;
        var nx = Math.max(-0.5, Math.min(0.5, cx / w - 0.5));
        var ny = Math.max(-0.5, Math.min(0.5, cy / h - 0.5));
        root.style.setProperty('--fx-px', (nx * 18).toFixed(1) + 'px');
        root.style.setProperty('--fx-py', (ny * 10).toFixed(1) + 'px');
    }

    function bumpValue(el) {
        if (!el || current() !== 'parchment') return;
        el.classList.remove('stat-bump');
        // 强制重排以重启动画
        void el.offsetWidth;
        el.classList.add('stat-bump');
        if (el._bumpTimer) clearTimeout(el._bumpTimer);
        el._bumpTimer = setTimeout(function () { el.classList.remove('stat-bump'); }, 620);
    }

    function pulseTurn() {
        if (current() !== 'parchment') return;
        var slider = document.querySelector('.turn-slider');
        if (!slider) return;
        slider.classList.remove('turn-pulse');
        void slider.offsetWidth;
        slider.classList.add('turn-pulse');
        syncActivePlayer();
        if (slider._pulseTimer) clearTimeout(slider._pulseTimer);
        slider._pulseTimer = setTimeout(function () { slider.classList.remove('turn-pulse'); }, 960);
    }

    function syncActivePlayer() {
        var ball = document.getElementById('slider-ball');
        if (!ball) return;
        var p1 = ball.classList.contains('player1-turn');
        var p2 = ball.classList.contains('player2-turn');
        var box1 = document.querySelector('.player-info.player1');
        var box2 = document.querySelector('.player-info.player2');
        if (box1) box1.classList.toggle('active-turn', p1 && !p2);
        if (box2) box2.classList.toggle('active-turn', p2 && !p1);
    }

    function setupObservers() {
        if (ambient.observed || !window.MutationObserver || !document.body) return;
        ambient.observed = true;
        var obs = new MutationObserver(function (mutations) {
            if (current() !== 'parchment') return;
            for (var i = 0; i < mutations.length; i++) {
                var node = mutations[i].target;
                var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
                if (!el || !el.closest) continue;
                var stat = el.closest('.stat-value');
                if (stat) bumpValue(stat);
                else {
                    var round = el.closest('#round-number');
                    if (round) bumpValue(round);
                }
            }
        });
        obs.observe(document.body, { subtree: true, childList: true, characterData: true });

        var ball = document.getElementById('slider-ball');
        if (ball) {
            var obs2 = new MutationObserver(function () { pulseTurn(); });
            obs2.observe(ball, { attributes: true, attributeFilter: ['class'] });
        }
        setTimeout(syncActivePlayer, 700);
    }

    function cycle() {
        var idx = 0;
        for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === current()) idx = i;
        return apply(THEMES[(idx + 1) % THEMES.length].id);
    }

    window.UITheme = {
        list: function () { return THEMES.slice(); },
        get: current,
        set: function (id) { return apply(id); },
        cycle: cycle,
        fx: function () {
            return {
                built: ambient.built,
                running: !!ambient.raf,
                particles: ambient.particles.length,
                game: ambient.gamePage,
                reduced: prefersReduced(),
                hidden: document.hidden
            };
        }
    };

    // 立即应用（<head> 阶段），避免首屏闪烁
    apply(read(), true);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mount);
    } else {
        mount();
    }

    document.addEventListener('keydown', function (e) {
        if (e.altKey && (e.key === 't' || e.key === 'T')) {
            e.preventDefault();
            cycle();
        }
    });
})();
