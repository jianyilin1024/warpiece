/* 列王征阵·RTS — 启动与主循环 (AI vs AI 观战)
 * 开局配置: 观战者可配置双方 AI 的可招募单位/招募阶段/战术库 (见配置弹窗)
 */
'use strict';

(function () {
    const cv = document.getElementById('cv');
    const ctx = cv.getContext('2d');

    let game = null, ai1 = null, ai2 = null, renderer = null;
    let paused = true, speed = 1;   // 初始暂停: 等待开局配置
    let lastTs = 0, lastEventCount = 0;
    let cfgP1 = null, cfgP2 = null; // 开局配置 (双方 AI)

    const $ = id => document.getElementById(id);

    // ─────────── 开局 AI 配置 (单位招募 + 阶段 + 战术库) ───────────
    const CFG_STAGES = [[0, '前期'], [150, '中期'], [300, '后期']];

    function defaultCfg() {
        return {
            tactics: Object.fromEntries(Object.keys(AI_TACTICS).map(k => [k, true])),
            recruit: Object.fromEntries(Object.keys(RTS_UNITS).map(t => [t, { on: true, minTime: 0 }]))
        };
    }

    // 构建双方配置面板 (单位清单 + 战术库勾选)
    function buildCfgPanel() {
        for (const p of [1, 2]) {
            const ubox = $('cfgUnits' + p);
            ubox.innerHTML = '';
            for (const t of Object.keys(RTS_UNITS)) {
                const row = document.createElement('div');
                row.className = 'cfg-unit';
                const lab = document.createElement('label');
                const cb = document.createElement('input');
                cb.type = 'checkbox'; cb.checked = true;
                cb.dataset.kind = 'unit'; cb.dataset.p = p; cb.dataset.t = t;
                const nm = document.createElement('span');
                nm.textContent = RTS_UNITS[t].name;
                const sel = document.createElement('select');
                sel.dataset.kind = 'stage'; sel.dataset.p = p; sel.dataset.t = t;
                for (const [v, s] of CFG_STAGES) {
                    const op = document.createElement('option');
                    op.value = v; op.textContent = s;
                    sel.appendChild(op);
                }
                // 勾选状态 → 名称删除线 + 阶段选择禁用
                const sync = () => { nm.classList.toggle('off', !cb.checked); sel.disabled = !cb.checked; };
                cb.addEventListener('change', sync);
                sync();
                lab.appendChild(cb); lab.appendChild(nm);
                row.appendChild(lab); row.appendChild(sel);
                ubox.appendChild(row);
            }
            const tbox = $('cfgTactics' + p);
            tbox.innerHTML = '';
            for (const k of Object.keys(AI_TACTICS)) {
                const row = document.createElement('div');
                row.className = 'cfg-tac';
                const lab = document.createElement('label');
                const cb = document.createElement('input');
                cb.type = 'checkbox'; cb.checked = true;
                cb.dataset.kind = 'tactic'; cb.dataset.p = p; cb.dataset.t = k;
                const nm = document.createElement('span');
                nm.textContent = AI_TACTICS[k];
                const sync = () => nm.classList.toggle('off', !cb.checked);
                cb.addEventListener('change', sync);
                sync();
                lab.appendChild(cb); lab.appendChild(nm);
                row.appendChild(lab);
                tbox.appendChild(row);
                // 进攻态势 / 防御优先互斥: 只能勾选其一 (勾选一个自动取消另一个)
                if (k === 'attack' || k === 'defense') {
                    cb.addEventListener('change', () => {
                        if (!cb.checked) return;
                        const otherK = k === 'attack' ? 'defense' : 'attack';
                        const other = tbox.querySelector(`input[data-t="${otherK}"]`);
                        if (other && other.checked) {
                            other.checked = false;
                            other.dispatchEvent(new Event('change'));
                        }
                    });
                }
            }
        }
    }

    function resetCfgPanel() {
        for (const cb of document.querySelectorAll('#cfgModal input[type="checkbox"]')) {
            cb.checked = true; cb.dispatchEvent(new Event('change'));
        }
        for (const sel of document.querySelectorAll('#cfgModal select')) sel.value = '0';
        // 进攻/防御互斥: 默认保留进攻态势, 防御优先关闭
        for (const p of ['1', '2']) {
            const a = document.querySelector(`#cfgModal input[data-kind="tactic"][data-p="${p}"][data-t="attack"]`);
            const d = document.querySelector(`#cfgModal input[data-kind="tactic"][data-p="${p}"][data-t="defense"]`);
            if (a && d) {
                d.checked = false;
                a.checked = true;
                a.dispatchEvent(new Event('change'));
                d.dispatchEvent(new Event('change'));
            }
        }
    }

    function readCfg(p) {
        const cfg = defaultCfg();
        for (const cb of document.querySelectorAll(`#cfgModal input[data-kind="unit"][data-p="${p}"]`)) {
            cfg.recruit[cb.dataset.t].on = cb.checked;
        }
        for (const sel of document.querySelectorAll(`#cfgModal select[data-p="${p}"]`)) {
            cfg.recruit[sel.dataset.t].minTime = parseInt(sel.value, 10) || 0;
        }
        for (const cb of document.querySelectorAll(`#cfgModal input[data-kind="tactic"][data-p="${p}"]`)) {
            cfg.tactics[cb.dataset.t] = cb.checked;
        }
        return cfg;
    }

    function showCfg() {
        paused = true;
        $('btnPause').textContent = '▶ 继续';
        $('cfgModal').classList.remove('hidden');
    }

    // ─────────── 对局创建 ───────────
    function newGame() {
        game = new Game({ seed: (Math.random() * 1e9) | 0 });
        ai1 = new AIController(game, 1, cfgP1);
        ai2 = new AIController(game, 2, cfgP2);
        renderer = new Renderer(game, cv);
        // 编队/阵型显示钩子: renderer 画单位角标, main.js 刷侧栏面板 (闭包引用实时变量, 重开自动更新)
        renderer.getSquads = p => (p === 1 ? ai1 : ai2).squads;
        renderer.getFormations = () => game.formations;
        cam = renderer.cam;   // 重开时 renderer 重建新相机 → 必须重新绑定 (否则滚轮/拖动更新到失效旧对象)
        window.__rts = { game, ai1, ai2, renderer };   // 调试/测试钩子
        lastEventCount = 0;
        lastKills = { 1: 0, 2: 0 };
        $('banner').classList.add('hidden');
        $('log').innerHTML = '';
        $('btnPause').textContent = '⏸ 暂停';
        paused = false;
        // 修 canvas 尺寸与 dpr
        const dpr = window.devicePixelRatio || 1;
        cv.width = 1500 * dpr; cv.height = 900 * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderer.dpr = dpr;
        if (cam) clampCam();
    }

    // 特效消费: 攻击 → 投射物; 死亡 → 残影
    function consumeFx() {
        for (const f of game.fx) {
            if (f.type === 'attack') {
                const C = game.R.CELL;
                renderer.addProjectile(
                    f.fc * C + C / 2, f.fr * C + C / 2,
                    f.tc * C + C / 2, f.tr * C + C / 2, f.player, f.kind);
            } else if (f.type === 'death') {
                renderer.deaths.push({ x: f.c * game.R.CELL + game.R.CELL / 2, y: f.r * game.R.CELL + game.R.CELL / 2, t: 0 });
            } else if (f.type === 'shield') {
                renderer.shieldFx.push({ x: f.c * game.R.CELL + game.R.CELL / 2, y: f.r * game.R.CELL + game.R.CELL / 2, t: 0 });
            } else if (f.type === 'heal') {
                renderer.healFx.push({ x: f.c * game.R.CELL + game.R.CELL / 2, y: f.r * game.R.CELL + game.R.CELL / 2, t: 0 });
            }
        }
        game.fx.length = 0;
    }

    function feedLog() {
        while (lastEventCount < game.events.length) {
            const ev = game.events[lastEventCount++];
            const el = document.createElement('div');
            el.className = 'ev ' + (ev.p === 1 ? 'p1' : ev.p === 2 ? 'p2' : 'sys');
            el.textContent = `[${ev.t}s] ${ev.msg}`;
            const log = $('log');
            log.appendChild(el);
            while (log.children.length > 60) log.removeChild(log.firstChild);
        }
        const log = $('log');
        log.scrollTop = log.scrollHeight;
    }

    function updateHud() {
        $('g1').textContent = game.players[1].gold;
        $('o1').textContent = game.players[1].ore;
        $('g2').textContent = game.players[2].gold;
        $('o2').textContent = game.players[2].ore;
        $('c1').textContent = game.camps[1].hp;
        $('c2').textContent = game.camps[2].hp;
        $('u1').textContent = game._unitsByPlayer(1).length;
        $('u2').textContent = game._unitsByPlayer(2).length;
        const m = Math.floor(game.time / 60), s = Math.floor(game.time % 60);
        $('clock').textContent = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }

    // ─── 编队编组面板: 每方 AI 编队 (成员 + 模式) + 引擎阵型列表 (0.5s 节流) ───
    const SQUAD_KIND = {
        melee_mix: '混编', spearman: '长矛', sword_warrior: '剑兵', axe_warrior: '战斧',
        armor_destroyer: '破甲锥', shield_bearer: '盾兵', archer: '弓箭', crossbowman: '弩手',
        strongman: '大力士', healer: '治疗', mage: '法师', ballista: '床弩', elephant_warrior: '象兵',
        thrower_civilian: '投掷者', strong_civilian: '健壮民夫', swift_civilian: '迅捷民夫',
        civilian: '民夫', knight_apprentice: '学徒', knight: '骑士', cavalry: '轻骑兵'
    };
    const SQUAD_MODE = { hold: '待命', march: '行军', deploy: '部署' };
    const FORM_NAME = { spearman_wedge: '长矛楔形', wedge: '楔形', line: '一字长蛇', pair: '传统', arrow: '矢型冲锋' };

    function updateSquadPanel() {
        const el = $('squads');
        if (!el || !game || !ai1 || !ai2) return;
        // 0.5s 节流 (每帧重建 DOM 太浪费)
        if (updateSquadPanel._last !== undefined && game.time - updateSquadPanel._last < 0.5) return;
        updateSquadPanel._last = game.time;
        const uname = u => (u && !u.dead) ? (RTS_UNITS[u.type] ? RTS_UNITS[u.type].name + '#' + u.id : u.type + '#' + u.id) : '☠';
        let html = '';
        for (const p of [1, 2]) {
            const squads = (p === 1 ? ai1 : ai2).squads;
            html += `<div class="sq-col ${p === 1 ? 'sq-p1' : 'sq-p2'}">`;
            html += `<div class="sq-title">P${p} ${p === 1 ? '蓝军' : '红军'} 编队 (${squads.length})</div>`;
            if (!squads.length) html += `<div class="sq-empty">无编队</div>`;
            for (const s of squads) {
                const hue = (s.id * 137) % 360;
                const members = [...s.members].map(id => uname(game.units.find(x => x.id === id))).join(' ');
                html += `<div class="sq-item" style="border-left:3px solid hsl(${hue},72%,55%)">` +
                    `<span style="color:hsl(${hue},72%,70%)">#${s.id}</span> ${SQUAD_KIND[s.kind] || s.kind} · <b>${SQUAD_MODE[s.mode] || s.mode}</b>` +
                    `<div class="sq-mem">${members || '—'}</div></div>`;
            }
        }
        const fms = [...game.formations.values()];
        html += `<div class="sq-col"><div class="sq-title">引擎阵型 (${fms.length})</div>`;
        if (!fms.length) html += `<div class="sq-empty">无阵型</div>`;
        for (const f of fms) {
            const names = [f.leaderId, ...f.memberIds].map(id => uname(game.units.find(x => x.id === id))).join(' ');
            html += `<div class="sq-item">${FORM_NAME[f.kind] || f.kind} · P${f.player}<div class="sq-mem">${names}</div></div>`;
        }
        html += `</div>`;
        el.innerHTML = html;
    }

    function frame(ts) {
        requestAnimationFrame(frame);
        const dt = Math.min(0.1, (ts - lastTs) / 1000 || 0.016);
        lastTs = ts;
        if (game && !paused && !game.over) {
            for (let i = 0; i < speed; i++) {
                game.update(dt);
                ai1.tick(dt);
                ai2.tick(dt);
            }
            consumeFx();
            if (game.over) {
                const b = $('banner');
                b.classList.remove('hidden');
                b.innerHTML = `🏁 玩家 ${game.over.winner} 获胜！<div class="sub">${game.over.reason} · 耗时 ${game.time.toFixed(0)}s</div>`;
            }
        }
        if (renderer) {
            renderer.render();
            feedLog();
            updateHud();
            updateSquadPanel();
        }
    }

    $('btnPause').onclick = () => {
        paused = !paused;
        $('btnPause').textContent = paused ? '▶ 继续' : '⏸ 暂停';
    };
    $('btnSpeed').onclick = () => {
        speed = speed === 1 ? 2 : speed === 2 ? 4 : 1;
        $('btnSpeed').textContent = '速度 ' + speed + '×';
    };
    // 配置弹窗: 开局弹出; 重开/配置按钮随时可再调 (重开时对局暂停, 确认后重建)
    $('btnCfg').onclick = () => showCfg();
    $('btnRestart').onclick = () => showCfg();
    $('btnCfgStart').onclick = () => {
        cfgP1 = readCfg(1);
        cfgP2 = readCfg(2);
        $('cfgModal').classList.add('hidden');
        newGame();   // newGame 内部把 paused 复位为 false (开局直接开跑)
    };
    $('btnCfgReset').onclick = () => resetCfgPanel();

    // ── 地图缩放 + 拖动 (滚轮以光标为锚点缩放, 左键拖动平移) ──
    const VIEW_W = 1500, VIEW_H = 900;
    let cam = null, dragging = false, lastMX = 0, lastMY = 0, lastScale = 1;
    function clampCam() {
        if (!cam || !game) return;
        const R = game.R;
        const worldW = R.GRID_W * R.CELL, worldH = R.GRID_H * R.CELL;
        cam.zoom = Math.min(3, Math.max(0.4, cam.zoom));
        if (worldW * cam.zoom <= VIEW_W) cam.x = (worldW - VIEW_W / cam.zoom) / 2;
        else cam.x = Math.min(Math.max(cam.x, 0), worldW - VIEW_W / cam.zoom);
        if (worldH * cam.zoom <= VIEW_H) cam.y = (worldH - VIEW_H / cam.zoom) / 2;
        else cam.y = Math.min(Math.max(cam.y, 0), worldH - VIEW_H / cam.zoom);
    }
    cv.onmousedown = (e) => {
        dragging = true; lastMX = e.clientX; lastMY = e.clientY;
        const rect = cv.getBoundingClientRect();
        lastScale = VIEW_W / rect.width;   // CSS 缩放画布时拖动换算比例 (world px / CSS px)
        if (cv.style) cv.style.cursor = 'grabbing';
    };
    cv.onmousemove = (e) => {
        if (!dragging) return;
        const dx = e.clientX - lastMX, dy = e.clientY - lastMY;
        lastMX = e.clientX; lastMY = e.clientY;
        if (cam) { cam.x -= dx * lastScale / cam.zoom; cam.y -= dy * lastScale / cam.zoom; clampCam(); }
    };
    const endDrag = () => { dragging = false; if (cv.style) cv.style.cursor = 'grab'; };
    cv.onmouseup = endDrag;
    cv.onmouseleave = endDrag;
    cv.onwheel = (e) => {
        e.preventDefault();
        if (!cam) return;
        const rect = cv.getBoundingClientRect();
        const mx = (e.clientX - rect.left) * (VIEW_W / rect.width);
        const my = (e.clientY - rect.top) * (VIEW_H / rect.height);
        const oldZ = cam.zoom;
        const newZ = Math.min(3, Math.max(0.4, oldZ * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        // 以光标位置为锚点缩放
        cam.x = mx / oldZ + cam.x - mx / newZ;
        cam.y = my / oldZ + cam.y - my / newZ;
        cam.zoom = newZ;
        clampCam();
    };
    if (cv.style) cv.style.cursor = 'grab';

    // 开局: 先弹配置面板, 确认后再建对局
    buildCfgPanel();
    showCfg();
    requestAnimationFrame(frame);
})();
