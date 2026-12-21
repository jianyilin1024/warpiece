/**
 * save_file.js — 存档文件下载/导出的浏览器工具
 * 文件名清洗：保留中文/字母/数字/常见符号，把路径与 Windows 非法字符替换为 _；
 * 最终名始终以 .warpiece.json 结尾。延迟 revokeObjectURL，避免异步下载被取消。
 */
(function (root) {
    'use strict';
    function safeBase(raw) {
        let name = String(raw || '').trim()
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
            .replace(/^\.+/, '')
            .replace(/\.warpiece\.json$/i, '')
            .replace(/\.json$/i, '')
            .replace(/[. ]+$/, '');
        if (!name) name = '存档';
        return name.slice(0, 100);
    }
    function downloadCompact(compact, saveName) {
        if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
            throw new Error('当前环境不支持文件下载');
        }
        const json = JSON.stringify(compact, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const filename = safeBase(saveName) + '.warpiece.json';
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ } }, 60000);
        return filename;
    }
    /** 地图文件下载：.warpiecemap.json（与存档的 .warpiece.json 区分；两者内容都是紧凑 JSON，可互相导入识别） */
    function downloadMap(compact, mapName) {
        if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
            throw new Error('当前环境不支持文件下载');
        }
        const json = JSON.stringify(compact, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const filename = safeBase(mapName || '地图') + '.warpiecemap.json';
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ } }, 60000);
        return filename;
    }
    root.SaveFile = { safeBase, downloadCompact, downloadMap };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.SaveFile;
})(typeof window !== 'undefined' ? window : globalThis);
