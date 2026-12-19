class ApiClient {
    /** 统一带超时的 JSON 请求：超时进入存档下载兜底，错误文案保留服务端原因 */
    static async _json(url, options = {}, timeoutMs = 15000) {
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
            const res = await fetch(url, Object.assign({}, options, ctrl ? { signal: ctrl.signal } : {}));
            let body = null;
            try { body = await res.json(); } catch (_) { body = null; }
            if (!res.ok) {
                const reason = (body && (body.error || body.message)) || ('请求失败 (HTTP ' + res.status + ')');
                throw new Error(reason);
            }
            return body;
        } catch (err) {
            if (err && err.name === 'AbortError') throw new Error('请求超时，请检查网络或服务器状态');
            throw err;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    static async getNames() {
        const data = await this._json('/api/names');
        if (!data) throw new Error('获取名字列表失败');
        return data;
    }

    // 游戏存档已改为按账号保存在玩家本机浏览器（utils/local_save_store.js + SaveManager）；
    // 服务器不再提供存档上传/列表接口（旧接口已下线返回 410），因此这里不再有 listSaves/saveGame/loadSave/deleteSave。

    static async listMaps() {
        const data = await this._json('/api/maps');
        if (!Array.isArray(data)) throw new Error('获取地图列表失败');
        return data;
    }

    static async saveMap(mapData) {
        return this._json('/api/maps', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(mapData)
        }, 20000);
    }

    static async loadMap(name) {
        return this._json('/api/maps/' + encodeURIComponent(name));
    }

    static async deleteMap(name) {
        return this._json('/api/maps/' + encodeURIComponent(name), { method: 'DELETE' });
    }

    static async listCampaigns() {
        const data = await this._json('/api/campaigns');
        if (!Array.isArray(data)) throw new Error('获取关卡包列表失败');
        return data;
    }

    static async saveCampaign(name, data) {
        return this._json('/api/campaigns', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        }, 20000);
    }

    static async loadCampaign(name) {
        return this._json('/api/campaigns/' + encodeURIComponent(name));
    }

    static async deleteCampaign(name) {
        return this._json('/api/campaigns/' + encodeURIComponent(name), { method: 'DELETE' });
    }
}
