/**
 * archive_model.js — 存档库的统一模型（2026-12-21）
 *
 * 存档（game_save）与地图（map_editor_save）在底层都是 SaveCodec 紧凑 JSON：
 *  - 存档 = 地图（地形/高度）+ 对局状态；地图 = 纯地图（可带预置单位）。
 *  - 本模块把“存档 + 本机地图 + 公共地图”统一整理成 **地图文件夹**：
 *      文件夹标识 = 地图指纹 SaveCodec.mapSignature（宽高 + 地形/高度序列哈希）；
 *      一个文件夹 = 一张共用地图（显式本机/公共地图，或从存档内嵌网格自动整理）+ 共用它的存档。
 *  - 同名/同地形的地图只保留一个文件夹；本机地图 > 公共地图 > 存档自带地图。
 *  - 兼容旧存档（没有 mn 地图名）：按波形指纹分组，文件夹名取“共用地图 · 首个存档名”。
 *
 * 浏览器：window.ArchiveModel；Node：module.exports。纯数据逻辑，不触碰 DOM/存储。
 */
(function (root) {
    'use strict';
    let NodeCodec = null;
    try { if (typeof module !== 'undefined' && module.exports) NodeCodec = require('../managers/save_codec.js'); } catch (_) { /* browser */ }
    function getCodec() {
        try { if (typeof SaveCodec !== 'undefined' && SaveCodec && typeof SaveCodec.mapSignature === 'function') return SaveCodec; } catch (_) { /* ignore */ }
        if (root && root.SaveCodec && typeof root.SaveCodec.mapSignature === 'function') return root.SaveCodec;
        return NodeCodec;
    }
    function cleanName(raw, fallback) {
        let n = String(raw == null ? '' : raw).trim()
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
            .replace(/\.warpiece\.json$/i, '')
            .replace(/\.warpiecemap\.json$/i, '')
            .replace(/\.json$/i, '')
            .replace(/[. ]+$/, '')
            .slice(0, 120);
        return n || fallback || '未命名';
    }
    function stripExt(filename) {
        return cleanName(String(filename || '').replace(/^.*[\\/]/, ''));
    }
    /** 给导入的存档生成不覆盖原档的名称：已有同名 → 追加（导入 2/3…），总长 ≤120。 */
    function uniqueSaveName(existingNames, rawBase) {
        const names = new Set((existingNames || []).map(x => String(x == null ? '' : x)));
        const base = cleanName(rawBase, '导入存档');
        if (!names.has(base)) return base;
        for (let i = 2; i < 1000; i++) {
            const suffix = '（导入 ' + i + '）';
            const stem = base.length + suffix.length > 120 ? base.slice(0, 120 - suffix.length).replace(/[. ]+$/, '') : base;
            const candidate = stem + suffix;
            if (!names.has(candidate)) return candidate;
        }
        return (base.slice(0, 100) + '（导入 ' + Date.now().toString(36).slice(-4) + '）');
    }
    /**
     * 解析用户选中的存档/地图文件文本（紧凑/展开地图、紧凑/base64/展开旧存档）。
     * @returns {{kind:'map'|'save', compact:Object|null, loadText:string|null, name:string, roundNumber?:number, signature:string, expanded?:boolean}}
     */
    function parseArchiveText(text, filename) {
        const codec = getCodec();
        if (!codec) throw new Error('存档编解码模块未加载');
        const raw = String(text == null ? '' : text).trim();
        if (!raw) throw new Error('文件是空的');
        const fileBase = stripExt(filename);
        let parsed = null;
        let isBase64 = false;
        if (raw.startsWith('{') || raw.startsWith('[')) {
            try { parsed = JSON.parse(raw); } catch (_) { throw new Error('JSON 解析失败'); }
        } else if (/^[A-Za-z0-9+/=\s]+$/.test(raw)) {
            isBase64 = true;
            try {
                const bin = atob(raw.replace(/\s+/g, ''));
                const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
                parsed = JSON.parse(new TextDecoder().decode(bytes));
            } catch (_) { throw new Error('base64 内容损坏或不是合法 JSON'); }
        } else {
            throw new Error('不是有效的存档或地图文件');
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('不是有效的存档或地图文件');

        // ── 地图 ──
        if (parsed.type === 'map_editor_save') {
            let compact = null;
            const v = String(parsed._v || '');
            if ((v === '3.0' || v === '2.0') && typeof parsed.g === 'string') {
                if (!codec.validate(parsed, 'map_editor_save')) throw new Error('地图内容不完整（缺少网格或尺寸）');
                compact = parsed;
            } else if (Array.isArray(parsed.cells)) {
                const w = Number(parsed.width) || (Array.isArray(parsed.cells[0]) ? parsed.cells[0].length : 0);
                const h = Number(parsed.height) || parsed.cells.length;
                compact = codec.mapToCompact({
                    name: cleanName(parsed.name || parsed.n || fileBase, '导入地图'),
                    width: w, height: h, cells: parsed.cells, units: parsed.units || []
                });
                if (!codec.validate(compact, 'map_editor_save')) throw new Error('地图内容不完整（缺少网格或尺寸）');
            } else {
                throw new Error('地图内容不完整（缺少网格或尺寸）');
            }
            const nm = cleanName(compact.n || fileBase, '导入地图');
            return { kind: 'map', compact, loadText: JSON.stringify(compact), name: nm, width: Number(compact.w) || 0, height: Number(compact.h) || 0, signature: codec.mapSignature(compact) };
        }

        // ── 存档 ──
        const v = String(parsed._v || '');
        if ((v === '3.0' || v === '2.0') && typeof parsed.g === 'string') {
            if (parsed.type && parsed.type !== 'game_save') throw new Error('不是有效的存档文件');
            if (!codec.validate(parsed, 'game_save')) throw new Error('存档内容不完整（缺少网格或尺寸）');
            return {
                kind: 'save', compact: parsed,
                loadText: isBase64 ? JSON.stringify(parsed) : raw,
                name: cleanName(parsed.n || fileBase, '导入存档'),
                roundNumber: Number(parsed.rn) || 1,
                signature: codec.mapSignature(parsed)
            };
        }
        // 旧展开存档：开始页没有 Unit 类，不能重新编码；返回原文交给 index 的解码器处理（不写入本机库）
        if (parsed && parsed.type !== 'map_editor_save' && Array.isArray(parsed.pieces) && Array.isArray(parsed.grid)) {
            return { kind: 'save', compact: null, loadText: raw, raw: parsed, expanded: true, name: cleanName(parsed.name || parsed.n || fileBase, '导入存档'), signature: '' };
        }
        throw new Error('不是有效的存档或地图文件');
    }

    const SOURCE_LABEL = { local: '本机地图', server: '公共地图', extracted: '存档共用地图' };
    function sourceLabel(source) { return SOURCE_LABEL[source] || '地图'; }
    function shortHash(str) {
        let h = 0x811c9dc5;
        const t = String(str == null ? '' : str);
        for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i) & 0xff; h = Math.imul(h, 0x01000193) >>> 0; }
        return (h >>> 0).toString(16).padStart(8, '0');
    }
    /**
     * 显式地图的“完整内容签名”：地形指纹 + 预置单位。
     * - 存档只按地形指纹匹配 + mn 地图名（旧存档无 mn 时只匹配无预置单位的唯一地图）；
     * - 显式地图（本机/公共）按“完整内容 + 名称”区分：经典山地1（无单位）与数据集0（同地形、14 个预置单位）
     *   是两张不同的地图，都会出现在存档库；玩家自绘的同地形不同名地图也各自保留。
     */
    function fullSignature(compact) {
        const sig = getCodec().mapSignature(compact);
        if (!sig) return '';
        const units = (compact && Array.isArray(compact.u) && compact.u.length) ? shortHash(JSON.stringify(compact.u)) : '0';
        return sig + '|u:' + units;
    }

    /**
     * 把地图与存档整理为地图文件夹。
     * @param {{localMaps?:Array, serverMaps?:Array, saves?:Array}} input
     *   localMaps: [{id,name,updatedAt,compact,signature?}]
     *   serverMaps: [{filename,name,lastModified,mtime,compact}]
     *   saves: [{meta:{id,name,roundNumber,gameMode,gameModeType,aiPlayerId,updatedAt,createdAt,size}, compact}]
     */
    function buildFolders(input) {
        const codec = getCodec();
        const localMaps = Array.isArray(input && input.localMaps) ? input.localMaps : [];
        const serverMaps = Array.isArray(input && input.serverMaps) ? input.serverMaps : [];
        const saves = Array.isArray(input && input.saves) ? input.saves : [];
        const folders = [];
        const explicitByKey = new Map();
        const syntheticByKey = new Map();

        function addExplicit(m, source) {
            if (!m || !m.compact) return;
            const sig = codec.mapSignature(m.compact);
            if (!sig) return;
            const name = cleanName(m.name || m.compact.n || (source === 'server' ? String(m.filename || '').replace(/\.json$/i, '') : ''), source === 'local' ? '本机地图' : '公共地图');
            const key = 'map:' + fullSignature(m.compact) + '|n:' + name;
            let f = explicitByKey.get(key);
            if (f) {
                // 同名同内容的本机/公共地图视为同一张（本机优先；记录公共文件名便于展示）
                if (source === 'server' && !f.serverFilename && m.filename) f.serverFilename = m.filename;
                return;
            }
            f = {
                folderKey: key, signature: sig, name, source,
                compact: m.compact,
                mapRecordId: source === 'local' ? (m.id || null) : null,
                serverFilename: source === 'server' ? (m.filename || null) : null,
                mapUpdatedAt: Number(source === 'local' ? m.updatedAt : (m.lastModified || m.mtime)) || 0,
                saves: [], saveUpdatedAt: 0, synthetic: false, width: Number(m.compact.w) || 0, height: Number(m.compact.h) || 0
            };
            explicitByKey.set(key, f);
            folders.push(f);
        }
        function addSynthetic(key, name, sig, save) {
            let f = syntheticByKey.get(key);
            if (!f) {
                f = {
                    folderKey: key, signature: sig, name: name || '', source: 'extracted', compact: null,
                    mapRecordId: null, serverFilename: null, mapUpdatedAt: 0,
                    saves: [], saveUpdatedAt: 0, synthetic: true, width: 0, height: 0
                };
                syntheticByKey.set(key, f);
                folders.push(f);
            }
            return f;
        }
        // 1) 本机地图 → 2) 公共地图：各自按（完整内容 + 名称）成文件夹；同 key 的本机优先
        for (const m of localMaps) addExplicit(m, 'local');
        for (const m of serverMaps) addExplicit(m, 'server');

        // 3) 存档归档
        for (const s of saves) {
            if (!s || !s.compact) continue;
            const meta = s.meta || {};
            const sig = codec.mapSignature(s.compact);
            if (!sig) continue;
            const row = Object.assign({}, meta, { compact: s.compact });
            const mn = s.compact.mn ? cleanName(s.compact.mn, '') : '';
            let target = null;
            if (mn) {
                // 有地图名（mn）：按地图名归入显式地图；经营模式会在大营/基地范围压平地形，
                // 存档内网格与原始地图文件可能不再逐格一致，因此名字优先、同地形优先于跨地图，本机优先于公共。
                const sameName = folders.filter(f => !f.synthetic && f.name === mn);
                target = sameName.find(f => f.signature === sig && f.source === 'local')
                    || sameName.find(f => f.signature === sig)
                    || sameName.find(f => f.source === 'local')
                    || sameName[0] || null;
                if (!target) {
                    // 这张地图没有显式条目（例如随机地图 / 已删除的本机地图 / 玩家改造过地形）：
                    // 同一 mn 的存档共用地图 → 归为一个“存档共用地图”文件夹
                    target = addSynthetic('extracted:mn:' + mn, mn, sig, row);
                }
            } else {
                // 旧存档没有地图名：只有“无预置单位的显式地图”且地形唯一匹配时才归入；否则单独按地形归为共用地图
                const cands = folders.filter(f => !f.synthetic && f.signature === sig && !(f.compact && Array.isArray(f.compact.u) && f.compact.u.length));
                if (cands.length === 1) target = cands[0];
                else target = addSynthetic('extracted:' + sig + '|legacy', '', sig, row);
            }
            target.saves.push(row);
            const updated = Number(meta.updatedAt || meta.lastModified || meta.createdAt) || 0;
            if (updated > target.saveUpdatedAt) target.saveUpdatedAt = updated;
        }
        // 4) 定稿
        for (const f of folders) {
            f.saves.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
            if (f.synthetic) {
                if (f.saves.length) {
                    const first = f.saves[0];
                    if (!f.name) f.name = '共用地图 · ' + (first.name || '存档') + (f.saves.length > 1 ? ' 等 ' + f.saves.length + ' 个存档' : '');
                    f.compact = codec.extractMapCompact(first.compact, f.name);
                    if (f.compact) { f.width = Number(f.compact.w) || 0; f.height = Number(f.compact.h) || 0; }
                }
            }
            f.saveCount = f.saves.length;
            f.updatedAt = Math.max(f.saveUpdatedAt || 0, f.mapUpdatedAt || 0);
        }
        const rank = f => f.saves.length ? 3 : (f.source === 'local' ? 2 : (f.source === 'server' ? 1 : 0));
        folders.sort((a, b) => {
            const rd = rank(b) - rank(a);
            if (rd) return rd;
            if (rank(a) === 3) { const d = (b.saveUpdatedAt || 0) - (a.saveUpdatedAt || 0); if (d) return d; }
            else if (rank(a) === 2) { const d = (b.mapUpdatedAt || 0) - (a.mapUpdatedAt || 0); if (d) return d; }
            return String(a.name).localeCompare(String(b.name), 'zh-CN');
        });
        return {
            folders,
            stats: {
                folders: folders.length,
                saves: folders.reduce((n, f) => n + f.saves.length, 0),
                localMaps: folders.filter(f => f.source === 'local').length,
                publicMaps: folders.filter(f => f.source === 'server').length,
                sharedMaps: folders.filter(f => f.source === 'extracted').length
            }
        };
    }

    const api = { cleanName, stripExt, uniqueSaveName, parseArchiveText, buildFolders, sourceLabel, fullSignature, shortHash, getCodec };
    root.ArchiveModel = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
