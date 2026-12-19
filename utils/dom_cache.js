class DomCache {
    constructor() {
        this._cache = new Map();
        this._observer = null;
    }

    get(id) {
        let el = this._cache.get(id);
        if (!el || !document.contains(el)) {
            el = document.getElementById(id);
            if (el) {
                this._cache.set(id, el);
            }
        }
        return el;
    }

    getOrCreate(id, createFn) {
        let el = this._cache.get(id);
        if (!el || !document.contains(el)) {
            el = document.getElementById(id);
            if (!el && createFn) {
                el = createFn();
                if (el && el.id) {
                    this._cache.set(el.id, el);
                }
            } else if (el) {
                this._cache.set(id, el);
            }
        }
        return el;
    }

    query(selector) {
        const key = `__q_${selector}`;
        let el = this._cache.get(key);
        if (!el || !document.contains(el)) {
            el = document.querySelector(selector);
            if (el) {
                this._cache.set(key, el);
            }
        }
        return el;
    }

    queryAll(selector) {
        const key = `__qa_${selector}`;
        let cached = this._cache.get(key);
        if (!cached) {
            const nodes = document.querySelectorAll(selector);
            cached = nodes;
            this._cache.set(key, cached);
        }
        return cached;
    }

    /** 替换缓存条目（用于将 #pieces-layer 重定向到投影 0 的 piecesEl 等场景） */
    set(id, element) {
        if (element) {
            this._cache.set(id, element);
            // 让 query('#id') 也返回同一个元素
            this._cache.set(`__q_#${id}`, element);
        }
    }

    invalidate(id) {
        // query() 的缓存键是 __q_<selector>，按 id 失效时要把 '#id' 形式也删掉
        this._cache.delete(id);
        this._cache.delete(`__q_${id}`);
        this._cache.delete(`__q_#${id}`);
        this._cache.delete(`__qa_${id}`);
    }

    invalidateAll() {
        this._cache.clear();
    }
}

const domCache = new DomCache();
window.domCache = domCache;
