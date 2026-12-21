/**
 * archive_library.js — 存档库（合并存档与地图；按地图文件夹管理）（2026-12-21）
 *
 * 入口：开始页「存档库」按钮 / `window.ArchiveLibrary.open()`。
 * 数据来源：
 *  - 本机存档：LocalSaveStore（账号隔离）
 *  - 本机地图：LocalArchiveStore（账号隔离；地图绘制保存到本机存档库 / 导入地图文件）
 *  - 公共地图：GET /api/maps（内置地图 + 玩家保存到服务器的地图）
 * 分组由 ArchiveModel.buildFolders 完成：地图指纹相同 → 同一地图文件夹（共用地图 + 存档们）。
 *
 * 兼容：存档行仍用 .modal-item / .modal-item-name / .modal-item-btn 结构（旧存档测试/流程可用）；
 *       地图文件夹标题使用 .archive-folder / .archive-map-* 独立类，不计入 .modal-item 列表。
 */
(function (root) {
    'use strict';
    const ST = { callbacks: {}, account: null, data: null, opening: false, toolbarWired: false };
    function q(id) { return document.getElementById(id); }
    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = String(text);
        return e;
    }
    function fmtTime(ts) {
        const d = ts ? new Date(Number(ts)) : null;
        return (d && !isNaN(d.getTime())) ? d.toLocaleString('zh-CN') : '时间未知';
    }
    function modeLabel(gameMode) { return gameMode === 'deployment' ? '排兵布阵模式' : '经营模式'; }
    function saveDetail(meta) {
        let label = '回合 ' + (Number(meta.roundNumber) || 1) + ' · ' + modeLabel(meta.gameMode);
        if (meta.gameModeType === 'ai') label += ' · 人机';
        else if (meta.gameModeType === 'ai_vs_ai') label += ' · AI 对战';
        else if (meta.gameModeType === 'hotseat') label += ' · 热座';
        return label;
    }
    function serverMapsFromList(list) {
        return (Array.isArray(list) ? list : []).map(item => ({
            filename: item.filename,
            name: item.name || String(item.filename || '').replace(/\.json$/i, ''),
            lastModified: item.lastModified || item.mtime || item.timestamp || 0,
            mtime: item.mtime || 0
        }));
    }
    // ApiClient 是 api_client.js 里的顶层 class（全局词法绑定，不在 window 上）；优先取词法绑定
    function apiClient() {
        try { if (typeof ApiClient !== 'undefined' && ApiClient) return ApiClient; } catch (_) { /* ignore */ }
        return root.ApiClient || null;
    }
    async function loadArchiveData(account) {
        const localSaves = [];
        const localMaps = [];
        let serverMaps = [];
        let serverError = '';
        const aid = account && account.id ? account.id : '';
        if (aid) {
            try {
                const metas = await root.LocalSaveStore.list(aid);
                const loaded = await Promise.all((metas || []).map(async meta => {
                    try { const compact = await root.LocalSaveStore.load(aid, meta.id); return compact ? { meta, compact } : null; } catch (_) { return null; }
                }));
                for (const x of loaded) if (x) localSaves.push(x);
            } catch (e) { console.warn('[Archive] 读取本机存档失败:', e && e.message); }
            try {
                const metas = await root.LocalArchiveStore.listMaps(aid);
                const loaded = await Promise.all((metas || []).map(async meta => {
                    try { const compact = await root.LocalArchiveStore.loadMap(aid, meta.id); return compact ? Object.assign({ compact }, meta) : null; } catch (_) { return null; }
                }));
                for (const x of loaded) if (x) localMaps.push(x);
            } catch (e) { console.warn('[Archive] 读取本机地图失败:', e && e.message); }
        }
        try {
            const api = apiClient();
            if (!api) throw new Error('ApiClient 未加载');
            const list = await api.listMaps();
            const maps = serverMapsFromList(list);
            const loaded = await Promise.all(maps.map(async m => {
                try { const compact = await api.loadMap(m.filename); return compact ? Object.assign({ compact }, m) : null; } catch (_) { return null; }
            }));
            serverMaps = loaded.filter(Boolean);
        } catch (e) {
            serverError = '公共地图暂时读取失败（仍可使用本机存档与本机地图）';
            console.warn('[Archive] 读取公共地图失败:', e && e.message);
        }
        const grouped = root.ArchiveModel.buildFolders({ localMaps, serverMaps, saves: localSaves });
        grouped.serverError = serverError;
        return grouped;
    }

    function makeBtn(cls, text, title, onClick) {
        const b = el('button', cls, text);
        b.type = 'button';
        if (title) b.title = title;
        if (onClick) b.addEventListener('click', onClick);
        return b;
    }
    function renderSaveRow(save, folder, account) {
        const row = el('div', 'modal-item archive-save-item');
        row.dataset.saveId = save.id || '';
        row.dataset.signature = folder.signature;
        const info = el('div', 'modal-item-info');
        const head = el('div', 'archive-save-head');
        head.appendChild(el('span', 'archive-kind-badge save', '存档'));
        head.appendChild(el('span', 'modal-item-name', save.name || '未命名存档'));
        info.appendChild(head);
        info.appendChild(el('div', 'modal-item-detail', saveDetail(save)));
        info.appendChild(el('div', 'modal-item-date', fmtTime(save.updatedAt || save.lastModified || save.createdAt)));
        row.appendChild(info);
        const actions = el('div', 'modal-item-actions');
        const loadBtn = makeBtn('modal-item-btn primary', '读取', '读取这个存档，继续对局', () => {
            if (ST.callbacks.onLoadSave && ST.account) ST.callbacks.onLoadSave(ST.account, save);
            close();
        });
        loadBtn.dataset.action = 'load';
        actions.appendChild(loadBtn);
        const exportBtn = makeBtn('modal-item-btn export', '导出', '导出为 .warpiece.json 存档文件（备份/换设备用）', async () => {
            try {
                let compact = save.compact;
                if (!compact && ST.account) compact = await root.LocalSaveStore.load(ST.account.id, save.id);
                if (!compact) throw new Error('本机存档不存在或已被删除');
                root.SaveFile.downloadCompact(compact, save.name);
            } catch (e) { alert('导出存档失败: ' + e.message); }
        });
        exportBtn.dataset.action = 'export';
        actions.appendChild(exportBtn);
        const deleteBtn = makeBtn('modal-item-btn delete', '删除', '删除本机上的这份存档（不可恢复；不会删除它所在的地图文件夹）', async () => {
            if (!ST.account) return;
            const msg = `确定删除 @${ST.account.username} 的本机存档「${save.name}」吗？\n删除后不可恢复（建议先「导出」备份）。\n它所在的地图文件夹与共用这张地图的其他存档不受影响。`;
            const ok = (typeof root.wpAskConfirm === 'function') ? await root.wpAskConfirm(msg) : confirm(msg);
            if (!ok) return;
            try {
                await root.LocalSaveStore.delete(ST.account.id, save.id);
                await open({ status: `已删除存档「${save.name}」`, highlightSignature: folder.signature });
            } catch (e) { alert('删除本机存档失败: ' + e.message); }
        });
        deleteBtn.dataset.action = 'delete';
        actions.appendChild(deleteBtn);
        row.appendChild(actions);
        return row;
    }
    function renderFolder(folder, account) {
        const card = el('div', 'archive-folder');
        card.dataset.signature = folder.signature;
        card.dataset.source = folder.source;
        const head = el('div', 'archive-folder-head');
        const icon = el('div', 'archive-map-icon', '🗺');
        icon.setAttribute('aria-hidden', 'true');
        const info = el('div', 'archive-map-info');
        const titleRow = el('div', 'archive-map-title-row');
        titleRow.appendChild(el('span', 'archive-kind-badge map', '地图'));
        const name = el('span', 'archive-map-name', folder.name || '未命名地图');
        name.title = folder.name || '';
        titleRow.appendChild(name);
        info.appendChild(titleRow);
        const metaText = `${folder.width || '?'}×${folder.height || '?'} · ${root.ArchiveModel.sourceLabel(folder.source)} · ${folder.saves.length ? folder.saves.length + ' 个存档' : '暂无存档'}`;
        info.appendChild(el('div', 'archive-map-meta', metaText));
        head.appendChild(icon);
        head.appendChild(info);
        const mapActions = el('div', 'archive-map-actions');
        mapActions.appendChild(makeBtn('archive-map-btn primary', '用此地图开新局', '用这张地图开始新对局（随后选择排兵布阵/经营模式；新存档会自动归入这个文件夹）', () => {
            const cb = ST.callbacks.onUseMap;
            const f = folder;
            close();
            if (cb) cb(f);
        }));
        mapActions.appendChild(makeBtn('archive-map-btn', '导出地图', '导出为 .warpiecemap.json 地图文件（可分享给其他玩家导入）', () => {
            try { root.SaveFile.downloadMap(folder.compact, folder.name); }
            catch (e) { alert('导出地图失败: ' + e.message); }
        }));
        if (folder.source === 'local' && folder.mapRecordId) {
            mapActions.appendChild(makeBtn('archive-map-btn danger', '删除地图', '删除本机上的这张地图（共用它的存档仍保留，会继续按存档内嵌地图归组）', async () => {
                if (!ST.account) return;
                const msg = `确定删除本机地图「${folder.name}」吗？\n共用这张地图的 ${folder.saves.length} 个存档仍会保留（自动改用存档内的地图归组），公共地图与其它本机地图不受影响。`;
                const ok = (typeof root.wpAskConfirm === 'function') ? await root.wpAskConfirm(msg) : confirm(msg);
                if (!ok) return;
                try {
                    await root.LocalArchiveStore.deleteMap(ST.account.id, folder.mapRecordId);
                    await open({ status: `已删除本机地图「${folder.name}」`, highlightSignature: folder.signature });
                } catch (e) { alert('删除本机地图失败: ' + e.message); }
            }));
        }
        head.appendChild(mapActions);
        card.appendChild(head);
        const savesWrap = el('div', 'archive-folder-saves');
        if (!folder.saves.length) {
            savesWrap.appendChild(el('div', 'archive-folder-empty', '这个地图文件夹里还没有存档 · 点「用此地图开新局」并保存后，存档会自动归到这里'));
        } else {
            for (const save of folder.saves) savesWrap.appendChild(renderSaveRow(save, folder, account));
        }
        card.appendChild(savesWrap);
        return card;
    }
    function render(data, opts) {
        opts = opts || {};
        const account = ST.account;
        const overlay = q('modal-overlay');
        const title = q('modal-title');
        const list = q('modal-list');
        const toolbar = q('archive-toolbar');
        const summary = q('archive-summary');
        const status = q('archive-status');
        if (title) title.textContent = account ? `存档库（@${account.username} · 本机）` : '存档库（未登录 · 公共地图）';
        if (list) {
            list.innerHTML = '';
            if (!account) {
                list.appendChild(el('div', 'modal-empty', '未登录：当前只显示公共地图。登录账号后可查看/保存本机存档、本机地图与共用地图文件夹。'));
            } else if (!data.folders.some(f => f.saves.length)) {
                list.appendChild(el('div', 'modal-empty', `@${account.username} 在本机还没有存档：先开始游戏，在游戏里点「存档」即可保存到本机；也可以直接使用下面的地图开新局。`));
            }
            if (!data.folders.length) {
                list.appendChild(el('div', 'archive-empty', '还没有地图文件夹：点上方「导入地图文件」，或到「地图绘制」画一张地图保存到本机存档库。'));
            }
            for (const folder of data.folders) list.appendChild(renderFolder(folder, account));
        }
        if (toolbar) toolbar.style.display = 'block';
        if (summary) {
            const s = data.stats || { folders: 0, saves: 0, localMaps: 0, publicMaps: 0 };
            const bits = [`${s.folders} 个地图文件夹`, `${s.saves} 个存档`];
            if (s.localMaps) bits.push(`本机地图 ${s.localMaps}`);
            if (s.publicMaps) bits.push(`公共地图 ${s.publicMaps}`);
            if (s.sharedMaps) bits.push(`存档共用地图 ${s.sharedMaps}`);
            summary.textContent = bits.join(' · ') + ' — 同一张地图的多个存档会归在同一个地图文件夹里';
        }
        if (status) {
            const msg = opts.status || data.serverError || '';
            status.textContent = msg;
            status.style.display = msg ? 'block' : 'none';
        }
        if (overlay) overlay.classList.add('active', 'archive-mode');
        if (opts.highlightSignature) {
            setTimeout(() => {
                try {
                    const card = document.querySelector(`#modal-list .archive-folder[data-signature="${String(opts.highlightSignature).replace(/"/g, '\\"')}"]`);
                    if (card) {
                        card.classList.add('highlight');
                        if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest' });
                        setTimeout(() => card.classList.remove('highlight'), 2200);
                    }
                } catch (_) { /* ignore */ }
            }, 30);
        }
    }
    async function open(opts) {
        opts = opts || {};
        if (ST.opening) return;
        ST.opening = true;
        try {
            ST.account = root.AccountSession ? root.AccountSession.current() : null;
            if (ST.account && ST.account.id) ST.account.id = String(ST.account.id);
            const data = await loadArchiveData(ST.account);
            ST.data = data;
            render(data, opts);
        } catch (e) {
            // 极端情况下也用可读提示打开，避免按钮“没反应”
            ST.data = { folders: [], stats: { folders: 0, saves: 0, localMaps: 0, publicMaps: 0, sharedMaps: 0 }, serverError: '读取存档库失败: ' + (e && e.message || e) };
            render(ST.data, opts);
        } finally {
            ST.opening = false;
        }
    }
    function close() {
        const overlay = q('modal-overlay');
        const toolbar = q('archive-toolbar');
        if (overlay) overlay.classList.remove('active', 'archive-mode');
        if (toolbar) toolbar.style.display = 'none';
    }
    function init(callbacks) {
        ST.callbacks = callbacks || {};
        if (ST.toolbarWired) return;
        ST.toolbarWired = true;
        const wire = (id, fn) => { const b = q(id); if (b) b.addEventListener('click', ev => { ev.preventDefault(); if (fn) fn(); }); };
        wire('archive-import-save-btn', () => ST.callbacks.onImportSave && ST.callbacks.onImportSave());
        wire('archive-import-map-btn', () => ST.callbacks.onImportMap && ST.callbacks.onImportMap());
        wire('archive-draw-map-btn', () => ST.callbacks.onOpenMapEditor && ST.callbacks.onOpenMapEditor());
    }
    const api = { init, open, close, refresh: () => open(), _state: ST };
    root.ArchiveLibrary = api;
})(typeof window !== 'undefined' ? window : globalThis);
