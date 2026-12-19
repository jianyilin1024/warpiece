/**
 * 最简战棋 · 民夫阵型页面
 *
 * 民夫不能主动攻击；所有伤害来自“2 名民夫对角成阵，缺口自动打人”。
 * 页面只依赖 rules.js / ai.js，无构建步骤，可直接 file:// 打开。
 */
(function () {
    'use strict';

    const R = window.MinimalRules;
    const AI = window.MinimalAI;
    const canvas = document.getElementById('board');

    if (!R || !AI || !canvas) {
        document.body.innerHTML = '<p style="color:#fff;padding:24px;font-family:sans-serif">rules.js / ai.js 加载失败。</p>';
        return;
    }

    const SIZE = 640;
    const BOARD = R.RULES.BOARD;
    const CELL = SIZE / BOARD;
    const ROUND_LIMIT = Math.ceil(R.RULES.TURN_LIMIT / 2);

    const ctx = canvas.getContext('2d');
    const hintEl = document.getElementById('hint');
    const p1Card = document.getElementById('p1-card');
    const p2Card = document.getElementById('p2-card');
    const p1CountEl = document.getElementById('p1-count');
    const p2CountEl = document.getElementById('p2-count');
    const p1PendingEl = document.getElementById('p1-pending');
    const p2PendingEl = document.getElementById('p2-pending');
    const turnLabelEl = document.getElementById('turn-label');
    const turnSubEl = document.getElementById('turn-sub');
    const btnWait = document.getElementById('btn-wait');
    const btnEnd = document.getElementById('btn-end');
    const btnRestart = document.getElementById('btn-restart');
    const aiToggle = document.getElementById('ai-toggle');
    const logEl = document.getElementById('log');

    let game = R.createGame();
    let selectedId = null;
    let hoverCell = null;
    let effects = [];
    let flashes = [];
    let animHandle = null;
    let message = null;
    let aiEnabled = true;
    let aiThinking = false;
    let aiTimer = null;
    let aiSteps = 0;
    let logs = [];

    // ── 基础工具 ──────────────────────────────────────────

    function nameOf(player) {
        return player === 1 ? '蓝方' : '红方';
    }

    function selectedUnit() {
        return selectedId ? R.getUnit(game, selectedId) : null;
    }

    function humanTurn() {
        return !game.over && !(aiEnabled && game.current === 2);
    }

    function reasonText(reason) {
        switch (reason) {
            case 'too-far': return '超出移动范围（最多 3 格）。';
            case 'occupied': return '目标格已有单位。';
            case 'already-moved': return '该民夫本回合已经移动过。';
            case 'not-your-turn': return '还没轮到这一方。';
            case 'out-of-bounds': return '目标格在棋盘外。';
            case 'game-over': return '对局已结束。';
            default: return '无法执行该操作（' + reason + '）。';
        }
    }

    function pushLog(text) {
        logs.unshift(text);
        if (logs.length > 8) logs.pop();
        renderLog();
    }

    function renderLog() {
        if (!logEl) return;
        logEl.innerHTML = '';
        if (logs.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'log-empty';
            empty.textContent = '暂无事件。移动民夫、形成阵型后，战报会记录在这里。';
            logEl.appendChild(empty);
            return;
        }
        logs.forEach(function (text) {
            const item = document.createElement('div');
            item.className = 'log-item';
            item.textContent = text;
            logEl.appendChild(item);
        });
    }

    // ── 画布尺寸 ──────────────────────────────────────────

    function resizeCanvas() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const target = Math.round(SIZE * dpr);
        if (canvas.width !== target || canvas.height !== target) {
            canvas.width = target;
            canvas.height = target;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        draw();
    }

    // ── 渲染基础 ──────────────────────────────────────────

    function fillRoundRect(x, y, w, h, radius, color) {
        if (w <= 0 || h <= 0) return;
        const r = Math.min(radius, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
    }

    function drawBoard() {
        ctx.fillStyle = '#0d141d';
        ctx.fillRect(0, 0, SIZE, SIZE);

        for (let r = 0; r < BOARD; r++) {
            for (let c = 0; c < BOARD; c++) {
                ctx.fillStyle = (r + c) % 2 === 0 ? '#1a2430' : '#1e2a38';
                ctx.fillRect(c * CELL, r * CELL, CELL, CELL);
            }
        }

        ctx.fillStyle = 'rgba(78,161,255,.045)';
        ctx.fillRect(0, 0, CELL * 2, SIZE);
        ctx.fillStyle = 'rgba(255,107,107,.045)';
        ctx.fillRect(SIZE - CELL * 2, 0, CELL * 2, SIZE);

        ctx.strokeStyle = 'rgba(140,175,210,.10)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i <= BOARD; i++) {
            const p = i * CELL + 0.5;
            ctx.moveTo(p, 0);
            ctx.lineTo(p, SIZE);
            ctx.moveTo(0, p);
            ctx.lineTo(SIZE, p);
        }
        ctx.stroke();

        ctx.strokeStyle = 'rgba(90,125,160,.55)';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, SIZE - 2, SIZE - 2);
    }

    function drawFormations() {
        const formations = R.detectFormations(game);
        for (let i = 0; i < formations.length; i++) {
            const formation = formations[i];
            const selected = selectedId && formation.unitIds.indexOf(selectedId) !== -1;
            const marked = formation.units.some(function (u) { return u.attackedThisRound; });
            const rgb = formation.player === 1 ? '78,161,255' : '255,107,107';
            const alpha = marked ? 0.16 : (selected ? 0.6 : 0.28);

            const bx = formation.block.col * CELL;
            const by = formation.block.row * CELL;
            const bw = CELL * 2;

            if (selected) {
                ctx.save();
                ctx.strokeStyle = 'rgba(255,224,138,.9)';
                ctx.lineWidth = 2;
                ctx.setLineDash([6, 5]);
                ctx.strokeRect(bx + 3, by + 3, bw - 6, bw - 6);
                ctx.restore();
            }

            const a = formation.units[0];
            const b = formation.units[1];
            if (a && b) {
                ctx.save();
                ctx.strokeStyle = selected ? 'rgba(255,224,138,.85)' : 'rgba(' + rgb + ',' + (alpha + 0.12) + ')';
                ctx.lineWidth = selected ? 2.5 : 1.5;
                ctx.setLineDash([5, 4]);
                ctx.beginPath();
                ctx.moveTo(a.col * CELL + CELL / 2, a.row * CELL + CELL / 2);
                ctx.lineTo(b.col * CELL + CELL / 2, b.row * CELL + CELL / 2);
                ctx.stroke();
                ctx.restore();
            }

            for (let g = 0; g < formation.gaps.length; g++) {
                const gap = formation.gaps[g];
                const gx = gap.col * CELL;
                const gy = gap.row * CELL;
                const occupant = game.board[gap.row][gap.col];
                const hasEnemy = occupant && occupant.player !== formation.player;

                if (hasEnemy) {
                    ctx.save();
                    ctx.fillStyle = 'rgba(255,70,70,.16)';
                    ctx.fillRect(gx + 2, gy + 2, CELL - 4, CELL - 4);
                    ctx.strokeStyle = 'rgba(255,90,90,.85)';
                    ctx.lineWidth = 2;
                    ctx.setLineDash([5, 4]);
                    ctx.strokeRect(gx + 7, gy + 7, CELL - 14, CELL - 14);
                    ctx.restore();
                } else {
                    ctx.save();
                    ctx.fillStyle = marked
                        ? 'rgba(255,190,60,.03)'
                        : (selected ? 'rgba(255,190,60,.16)' : 'rgba(255,190,60,.08)');
                    ctx.fillRect(gx + 2, gy + 2, CELL - 4, CELL - 4);
                    ctx.strokeStyle = marked ? 'rgba(255,190,60,.16)' : 'rgba(255,190,60,.42)';
                    ctx.lineWidth = 1;
                    ctx.setLineDash([4, 4]);
                    ctx.strokeRect(gx + 8, gy + 8, CELL - 16, CELL - 16);
                    const cx = gx + CELL / 2;
                    const cy = gy + CELL / 2;
                    ctx.beginPath();
                    ctx.moveTo(cx, cy - 4);
                    ctx.lineTo(cx + 4, cy);
                    ctx.lineTo(cx, cy + 4);
                    ctx.lineTo(cx - 4, cy);
                    ctx.closePath();
                    ctx.fillStyle = marked ? 'rgba(255,190,60,.13)' : 'rgba(255,190,60,.45)';
                    ctx.fill();
                    ctx.restore();
                }
            }
        }
    }

    function drawReachable() {
        const unit = selectedUnit();
        if (!unit || unit.moved || !humanTurn()) return;

        const reach = R.reachable(game, unit);
        reach.forEach(function (distance, k) {
            if (distance === 0) return;
            const parts = k.split(',');
            const r = Number(parts[0]);
            const c = Number(parts[1]);
            const x = c * CELL;
            const y = r * CELL;
            ctx.fillStyle = 'rgba(78,161,255,.15)';
            ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4);
            ctx.beginPath();
            ctx.arc(x + CELL / 2, y + CELL / 2, 3, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(160,215,255,.55)';
            ctx.fill();
        });
    }

    function drawHover() {
        if (!hoverCell || !humanTurn()) return;
        const x = hoverCell.col * CELL;
        const y = hoverCell.row * CELL;
        ctx.fillStyle = 'rgba(255,255,255,.035)';
        ctx.fillRect(x, y, CELL, CELL);
        ctx.strokeStyle = 'rgba(255,255,255,.14)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, CELL - 1, CELL - 1);
    }

    function drawUnits() {
        for (let i = 0; i < game.units.length; i++) {
            const unit = game.units[i];
            const cx = unit.col * CELL + CELL / 2;
            const cy = unit.row * CELL + CELL / 2;
            const radius = CELL * 0.30;
            const isMoved = unit.moved && unit.player === game.current && !game.over;

            ctx.save();
            ctx.globalAlpha = isMoved ? 0.45 : 1;

            ctx.beginPath();
            ctx.arc(cx, cy + 3, radius, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(0,0,0,.34)';
            ctx.fill();

            const grad = ctx.createRadialGradient(
                cx - radius * 0.35, cy - radius * 0.40, radius * 0.12,
                cx, cy, radius
            );
            if (unit.player === 1) {
                grad.addColorStop(0, '#7cbaff');
                grad.addColorStop(1, '#2f6fd0');
            } else {
                grad.addColorStop(0, '#ff9b9b');
                grad.addColorStop(1, '#b33a3a');
            }
            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            ctx.fillStyle = grad;
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = unit.player === 1 ? 'rgba(190,222,255,.9)' : 'rgba(255,205,205,.9)';
            ctx.stroke();

            ctx.fillStyle = 'rgba(255,255,255,.96)';
            ctx.font = '600 ' + Math.round(CELL * 0.32) + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('民', cx, cy + 1);

            const barW = CELL * 0.58;
            const barH = 5;
            const barX = cx - barW / 2;
            const barY = cy + radius + 5;
            fillRoundRect(barX, barY, barW, barH, 2.5, 'rgba(0,0,0,.55)');
            const ratio = Math.max(0, Math.min(1, unit.hp / unit.maxHp));
            if (ratio > 0) {
                const color = ratio > 0.5 ? '#5ad07a' : (ratio > 0.25 ? '#ffd166' : '#ff5b5b');
                fillRoundRect(barX, barY, barW * ratio, barH, 2.5, color);
            }

            if (unit.attackedThisRound) {
                ctx.beginPath();
                ctx.arc(cx + radius * 0.78, cy - radius * 0.78, 3.2, 0, Math.PI * 2);
                ctx.fillStyle = '#ffd166';
                ctx.fill();
            }

            if (selectedId === unit.id) {
                ctx.beginPath();
                ctx.arc(cx, cy, radius + 6, 0, Math.PI * 2);
                ctx.strokeStyle = '#ffe08a';
                ctx.lineWidth = 2.5;
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(cx, cy, radius + 10, 0, Math.PI * 2);
                ctx.strokeStyle = 'rgba(255,224,138,.22)';
                ctx.lineWidth = 5;
                ctx.stroke();
            }

            ctx.restore();
        }
    }

    function drawFlashes() {
        const now = performance.now();
        for (let i = 0; i < flashes.length; i++) {
            const flash = flashes[i];
            const age = now - flash.start;
            if (age < 0 || age > 700) continue;
            const alpha = 1 - age / 700;

            for (let g = 0; g < flash.gaps.length; g++) {
                const gap = flash.gaps[g];
                const x = gap.col * CELL;
                const y = gap.row * CELL;
                ctx.save();
                ctx.fillStyle = 'rgba(255,60,60,' + (0.18 * alpha) + ')';
                ctx.fillRect(x + 3, y + 3, CELL - 6, CELL - 6);
                ctx.strokeStyle = 'rgba(255,80,80,' + alpha + ')';
                ctx.lineWidth = 3;
                ctx.strokeRect(x + 3, y + 3, CELL - 6, CELL - 6);
                ctx.restore();
            }

            const units = flash.unitIds.map(function (id) {
                return R.getUnit(game, id);
            }).filter(Boolean);
            if (units.length === 2) {
                ctx.save();
                ctx.strokeStyle = 'rgba(255,120,120,' + alpha + ')';
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.moveTo(units[0].col * CELL + CELL / 2, units[0].row * CELL + CELL / 2);
                ctx.lineTo(units[1].col * CELL + CELL / 2, units[1].row * CELL + CELL / 2);
                ctx.stroke();
                ctx.restore();
            }
        }
    }

    function drawEffects() {
        const now = performance.now();
        for (let i = 0; i < effects.length; i++) {
            const effect = effects[i];
            const age = now - effect.start;
            if (age < 0 || age > 700) continue;
            const p = age / 700;
            const x = effect.col * CELL + CELL / 2;
            const y = effect.row * CELL + CELL / 2 - 8 - p * 28;
            ctx.save();
            ctx.globalAlpha = 1 - p * p;
            ctx.font = '700 22px "Segoe UI", "Microsoft YaHei", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.lineWidth = 4;
            ctx.strokeStyle = 'rgba(0,0,0,.65)';
            ctx.strokeText(effect.text, x, y);
            ctx.fillStyle = effect.color;
            ctx.fillText(effect.text, x, y);
            ctx.restore();
        }
    }

    function drawOverlay() {
        ctx.save();
        ctx.fillStyle = 'rgba(6,10,16,.78)';
        ctx.fillRect(0, 0, SIZE, SIZE);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const title = game.winner === 'draw'
            ? '平局'
            : (game.winner === 1 ? '蓝方胜利' : '红方胜利');
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 44px "Microsoft YaHei", "PingFang SC", sans-serif';
        ctx.fillText(title, SIZE / 2, SIZE / 2 - 26);

        ctx.fillStyle = '#9fb3c8';
        ctx.font = '16px "Segoe UI", "Microsoft YaHei", sans-serif';
        ctx.fillText('蓝方 ' + R.aliveCount(game, 1) + ' 人 · 红方 ' + R.aliveCount(game, 2) + ' 人',
            SIZE / 2, SIZE / 2 + 26);
        ctx.fillText('点击「重新开始」再来一局', SIZE / 2, SIZE / 2 + 58);
        ctx.restore();
    }

    function draw() {
        drawBoard();
        drawFormations();
        drawReachable();
        drawHover();
        drawUnits();
        drawFlashes();
        drawEffects();
        if (game.over) drawOverlay();
    }

    // ── 特效动画 ──────────────────────────────────────────

    function addEffect(hit) {
        effects.push({
            row: hit.row,
            col: hit.col,
            text: '-' + hit.damage,
            color: hit.killed ? '#ffb3b3' : '#ff8a8a',
            start: performance.now()
        });
        startFx();
    }

    function addFlash(event) {
        flashes.push({
            unitIds: event.unitIds.slice(),
            gaps: event.gaps.map(function (gap) { return { row: gap.row, col: gap.col }; }),
            start: performance.now()
        });
        startFx();
    }

    function startFx() {
        if (animHandle === null) {
            animHandle = requestAnimationFrame(animateFx);
        }
    }

    function animateFx() {
        const now = performance.now();
        effects = effects.filter(function (effect) { return now - effect.start < 700; });
        flashes = flashes.filter(function (flash) { return now - flash.start < 700; });
        draw();
        if (effects.length > 0 || flashes.length > 0) {
            animHandle = requestAnimationFrame(animateFx);
        } else {
            animHandle = null;
            draw();
        }
    }

    function handlePassiveEvents(events, prefix) {
        if (!events || events.length === 0) return;

        const summaries = [];
        for (let i = 0; i < events.length; i++) {
            const event = events[i];
            addFlash(event);

            const parts = [];
            for (let h = 0; h < event.hits.length; h++) {
                const hit = event.hits[h];
                addEffect(hit);
                parts.push(
                    nameOf(hit.player) + '民夫 -' + hit.damage +
                    (hit.killed ? '（击杀）' : '（剩 ' + hit.hpAfter + '）')
                );
            }

            const text = nameOf(event.player) + '阵型被动攻击：' + parts.join('，');
            summaries.push(text);
            pushLog((prefix ? '[' + prefix + '] ' : '') + text);
        }

        message = summaries.join('；');
    }

    // ── 界面状态 ──────────────────────────────────────────

    function pendingCount(player) {
        return R.unitsOf(game, player).filter(function (unit) { return !unit.moved; }).length;
    }

    function formationCount(player) {
        return R.detectFormations(game).filter(function (f) { return f.player === player; }).length;
    }

    function selectedFormations() {
        const unit = selectedUnit();
        if (!unit) return [];
        return R.detectFormations(game).filter(function (f) {
            return f.unitIds.indexOf(unit.id) !== -1;
        });
    }

    function hintText() {
        if (game.over) {
            if (game.winner === 'draw') {
                return ROUND_LIMIT + ' 回合内未分胜负，平局。点击「重新开始」再来一局。';
            }
            return nameOf(game.winner) + '全歼对方，获胜。点击「重新开始」再来一局。';
        }
        if (message) return message;
        if (aiThinking && game.current === 2) return '红方 AI 正在行动…';

        const unit = selectedUnit();
        if (!unit) {
            return '点击己方民夫：蓝格移动。两名民夫对角相邻成阵，橙色缺口内的敌人会自动挨打；民夫不能主动攻击。';
        }
        if (unit.moved) {
            return '该民夫本回合已经移动；点击其他民夫继续。';
        }

        const formations = selectedFormations();
        if (formations.length > 0) {
            const marked = formations.every(function (f) {
                return f.units.some(function (u) { return u.attackedThisRound; });
            });
            const hasEnemyInGap = formations.some(function (f) {
                return f.gaps.some(function (gap) {
                    const occupant = game.board[gap.row][gap.col];
                    return occupant && occupant.player !== f.player;
                });
            });

            if (hasEnemyInGap && !marked) {
                return '此阵型缺口中有敌人：结算时会自动攻击 6 点。';
            }
            if (marked) {
                return '此阵型本轮已经攻击过，下一轮才能再次触发。';
            }
            return '已选' + nameOf(unit.player) + '民夫：蓝格移动。此阵型已成立，缺口内暂无敌人。';
        }

        return '已选' + nameOf(unit.player) + '民夫（' + unit.hp + '/' + unit.maxHp +
            ' HP）：蓝格移动。再移一名民夫到对角位置，就能形成阵型。';
    }

    function refresh() {
        const selected = selectedUnit();
        if (selectedId && (!selected || selected.player !== game.current || game.over)) {
            selectedId = null;
        }

        const p1Alive = R.aliveCount(game, 1);
        const p2Alive = R.aliveCount(game, 2);
        p1CountEl.textContent = String(p1Alive);
        p2CountEl.textContent = String(p2Alive);

        const p1Formations = formationCount(1);
        const p2Formations = formationCount(2);
        if (game.over) {
            p1PendingEl.textContent = '—';
            p2PendingEl.textContent = '—';
        } else if (game.current === 1) {
            p1PendingEl.textContent = '待移动 ' + pendingCount(1) + ' · 阵型 ' + p1Formations;
            p2PendingEl.textContent = '待命 · 阵型 ' + p2Formations;
        } else {
            p1PendingEl.textContent = '待命 · 阵型 ' + p1Formations;
            p2PendingEl.textContent = '待移动 ' + pendingCount(2) + ' · 阵型 ' + p2Formations;
        }

        p1Card.classList.toggle('active', !game.over && game.current === 1);
        p2Card.classList.toggle('active', !game.over && game.current === 2);

        if (game.over) {
            turnLabelEl.textContent = game.winner === 'draw'
                ? '平局'
                : nameOf(game.winner) + '胜利';
        } else {
            turnLabelEl.textContent = nameOf(game.current) + '回合' +
                (aiThinking && game.current === 2 ? ' · AI' : '');
        }

        const round = Math.min(Math.ceil(game.turn / 2), ROUND_LIMIT);
        turnSubEl.textContent = '第 ' + round + ' / ' + ROUND_LIMIT + ' 回合 · 每方 10 人';

        const sel = selectedUnit();
        btnWait.disabled = !(humanTurn() && sel && !sel.moved);
        btnEnd.disabled = !humanTurn();
        aiToggle.checked = aiEnabled;

        hintEl.textContent = hintText();
        draw();
    }

    // ── 操作 ──────────────────────────────────────────────

    function doMove(row, col) {
        const unit = selectedUnit();
        if (!unit) return;
        if (unit.moved) {
            message = '该民夫本回合已经移动过。';
            refresh();
            return;
        }

        message = null;
        const result = R.moveAndResolve(game, unit, row, col);
        if (!result.ok) {
            message = reasonText(result.reason);
            refresh();
            return;
        }

        if (result.passive && result.passive.length > 0) {
            handlePassiveEvents(result.passive, '移动触发');
        } else {
            const forms = R.detectFormations(game).filter(function (f) {
                return f.unitIds.indexOf(unit.id) !== -1;
            });
            message = forms.length > 0
                ? '已移动并成阵：橙色缺口内的敌人会被自动攻击。'
                : '已移动。再移动一名民夫到对角位置即可成阵。';
        }

        if (!R.getUnit(game, unit.id)) selectedId = null;
        refresh();
    }

    function doWait() {
        if (!humanTurn()) return;
        const unit = selectedUnit();
        if (!unit || unit.moved) return;
        const result = R.waitUnit(game, unit);
        selectedId = null;
        message = result.ok ? '该民夫原地待机。' : reasonText(result.reason);
        refresh();
    }

    function doEndTurn() {
        if (!humanTurn()) return;
        stopAI();
        R.endTurn(game);
        selectedId = null;
        message = null;

        if (!game.over) {
            const start = R.startTurn(game);
            if (start.events.length > 0) handlePassiveEvents(start.events, '回合开始');
        }

        refresh();
        if (!game.over) maybeStartAI();
    }

    function doRestart() {
        stopAI();
        game = R.createGame();
        selectedId = null;
        hoverCell = null;
        effects = [];
        flashes = [];
        message = null;
        logs = [];
        aiSteps = 0;
        R.startTurn(game);
        renderLog();
        refresh();
    }

    function onCell(row, col) {
        if (!humanTurn()) return;

        const clicked = R.unitAt(game, row, col);
        const unit = selectedUnit();

        if (!unit) {
            if (clicked && clicked.player === game.current && !clicked.moved) {
                selectedId = clicked.id;
                message = null;
                refresh();
            } else if (clicked) {
                message = clicked.player === game.current
                    ? '该民夫本回合已经移动过。'
                    : '民夫不能主动攻击。让敌人进入橙色缺口，阵型才会自动打它。';
                refresh();
            }
            return;
        }

        if (clicked === unit) {
            selectedId = null;
            message = null;
            refresh();
            return;
        }

        if (clicked && clicked.player === game.current) {
            if (!clicked.moved) {
                selectedId = clicked.id;
                message = null;
            } else {
                message = '该民夫本回合已经移动过。';
            }
            refresh();
            return;
        }

        if (clicked && clicked.player !== game.current) {
            message = '民夫不能主动攻击。把敌人夹进橙色缺口，阵型会自动攻击它。';
            refresh();
            return;
        }

        if (unit.moved) {
            message = '该民夫本回合已经移动过。';
            refresh();
            return;
        }

        const reach = R.reachable(game, unit);
        if (reach.has(R.key(row, col))) {
            doMove(row, col);
        } else {
            message = '超出移动范围（最多 3 格）。';
            refresh();
        }
    }

    // ── AI 回合 ───────────────────────────────────────────

    function stopAI() {
        if (aiTimer !== null) {
            clearTimeout(aiTimer);
            aiTimer = null;
        }
        aiThinking = false;
    }

    function scheduleAI(delay) {
        if (aiTimer !== null) clearTimeout(aiTimer);
        aiTimer = setTimeout(runAIStep, delay);
    }

    function maybeStartAI() {
        if (!aiEnabled || game.over || game.current !== 2) return;
        aiSteps = 0;
        aiThinking = true;
        message = null;
        refresh();
        scheduleAI(320);
    }

    function endAITurn() {
        R.endTurn(game);
        aiThinking = false;
        selectedId = null;
        message = null;

        if (!game.over) {
            const start = R.startTurn(game);
            if (start.events.length > 0) handlePassiveEvents(start.events, '回合开始');
        }

        refresh();
    }

    function runAIStep() {
        aiTimer = null;
        if (!aiEnabled || game.over || game.current !== 2) {
            aiThinking = false;
            refresh();
            return;
        }

        aiSteps++;
        if (aiSteps > 200) {
            endAITurn();
            return;
        }

        const step = AI.chooseStep(game);
        if (!step || step.type === 'none') {
            aiThinking = false;
            refresh();
            return;
        }
        if (step.type === 'endTurn') {
            endAITurn();
            return;
        }

        message = null;
        const result = AI.applyStep(game, step);
        if (result && result.passive && result.passive.length > 0) {
            handlePassiveEvents(result.passive, 'AI');
        }

        refresh();
        if (game.over) {
            aiThinking = false;
            refresh();
            return;
        }
        scheduleAI(step.type === 'move' ? 280 : 80);
    }

    // ── 输入 ──────────────────────────────────────────────

    function pointToCell(event) {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        const x = (event.clientX - rect.left) / rect.width * SIZE;
        const y = (event.clientY - rect.top) / rect.height * SIZE;
        if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return null;
        return {
            row: Math.floor(y / CELL),
            col: Math.floor(x / CELL)
        };
    }

    canvas.addEventListener('click', function (event) {
        if (!humanTurn()) return;
        const cell = pointToCell(event);
        if (cell) onCell(cell.row, cell.col);
    });

    canvas.addEventListener('mousemove', function (event) {
        const cell = pointToCell(event);
        const changed = (!cell && hoverCell) ||
            (cell && (!hoverCell || cell.row !== hoverCell.row || cell.col !== hoverCell.col));
        if (changed) {
            hoverCell = cell;
            draw();
        }
    });

    canvas.addEventListener('mouseleave', function () {
        if (hoverCell) {
            hoverCell = null;
            draw();
        }
    });

    window.addEventListener('keydown', function (event) {
        const tag = (event.target && event.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;

        if (event.code === 'Space') {
            if (!humanTurn() || !selectedUnit()) return;
            event.preventDefault();
            doWait();
        } else if (event.code === 'Enter') {
            if (!humanTurn()) return;
            event.preventDefault();
            doEndTurn();
        } else if (event.code === 'Escape') {
            if (selectedId) {
                selectedId = null;
                message = null;
                refresh();
            }
        }
    });

    btnWait.addEventListener('click', function () {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        doWait();
    });

    btnEnd.addEventListener('click', function () {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        doEndTurn();
    });

    btnRestart.addEventListener('click', function () {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        doRestart();
    });

    aiToggle.addEventListener('change', function () {
        aiEnabled = aiToggle.checked;
        if (!aiEnabled) {
            stopAI();
            refresh();
        } else if (game.current === 2 && !game.over) {
            maybeStartAI();
        } else {
            refresh();
        }
    });

    window.addEventListener('resize', resizeCanvas);

    // ── 启动 ──────────────────────────────────────────────

    resizeCanvas();
    R.startTurn(game);
    renderLog();
    refresh();
})();
