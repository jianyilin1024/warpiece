/**
 * War Piece Game Server
 * 
 * 静态文件服务器 + 地图/关卡包 API + WebSocket 联机支持
 * （游戏存档按账号保存在玩家本机浏览器，不再落服务器；/api/saves 仅返回 410 迁移提示）
 */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const { createRoomRuntime, getActiveRoomCount, canCreateAuthorityRoom } = require('./server/engine/room_runtime');
const resumeTicket = require('./server/engine/resume_ticket');
const MatchConfig = require('./utils/match_config.js');
const accounts = require('./server/accounts');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);

// 启动时执行开发者引导：数据里没有任何开发者时，把最早注册的非测试账号设为开发者。
// 生产环境首次部署后站长账号（最早账号）自动获得开发者权限；之后可在账号面板里设置其他账号。
try {
    const devs = accounts.bootstrapDevelopers();
    if (devs.length) console.log('[accounts] 当前开发者账号:', devs.join(', '));
} catch (err) {
    console.warn('[accounts] 开发者引导失败:', err.message);
}

/* ─── 开发者专属功能：阵型标注器 / 关卡编辑器 ───
 * 页面：/formation_editor*、/campaign_editor* 只允许开发者账号访问（登录后由 HttpOnly Cookie 识别）
 * API：/api/formation-ranges*、/api/campaigns* 同样只允许开发者（Bearer 或 Cookie）
 */
const DEV_ONLY_PAGE_PREFIXES = ['/formation_editor', '/campaign_editor'];

function isDevOnlyPagePath(reqPath) {
    let p = String(reqPath || '');
    try { p = decodeURIComponent(p); } catch (_) { /* 保持原样 */ }
    // Windows 文件系统大小写不敏感：门禁判断也统一小写，避免 /Formation_Editor 绕过
    p = path.posix.normalize(p).toLowerCase();
    return DEV_ONLY_PAGE_PREFIXES.some(prefix => p === prefix || p.startsWith(prefix + '/'));
}

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function developerGatePage(account, req) {
    const nextUrl = encodeURIComponent(String(req.originalUrl || '/start.html'));
    const who = account ? ('当前账号 @' + escapeHtml(account.username) + ' 没有开发者权限。') : '请先使用开发者账号登录。';
    const action = account
        ? '<a class="btn primary" href="/start.html">返回主菜单</a>'
        : `<a class="btn primary" href="/start.html?login=1&next=${nextUrl}">使用开发者账号登录</a>`;
    return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>需要开发者权限 · 列王征阵</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
    background:radial-gradient(900px 500px at 50% 0%,#3a2717 0%,#1d140d 72%);color:#f0e2c4;
    font:16px/1.7 "Noto Serif SC","Songti SC","SimSun",Georgia,serif}
  .card{width:min(560px,100%);background:linear-gradient(180deg,#efe3c6 0%,#e2d2ab 100%);color:#3a2817;
    border:2px solid #5a3a1d;border-radius:8px;padding:34px 32px;box-shadow:0 18px 48px rgba(0,0,0,.55),inset 0 0 0 1px rgba(255,255,255,.5);text-align:center}
  .lock{width:64px;height:64px;margin:0 auto 12px;border-radius:50%;display:flex;align-items:center;justify-content:center;
    font-size:30px;background:rgba(155,44,44,.12);border:2px solid #9b2c2c;color:#7a2f1a}
  h1{margin:0 0 8px;font-size:26px;letter-spacing:3px;color:#7a2f1a}
  p{margin:6px 0;color:#5c462a}
  .hint{font-size:13px;color:#7b6548;margin-top:14px}
  .actions{display:flex;gap:12px;justify-content:center;flex-wrap:wrap;margin-top:22px}
  .btn{display:inline-flex;align-items:center;justify-content:center;min-width:150px;padding:10px 18px;border-radius:5px;
    border:2px solid #5a3a1d;background:#efe3c6;color:#3a2817;text-decoration:none;font-weight:700;cursor:pointer}
  .btn.primary{background:#9b2c2c;border-color:#6d1c1c;color:#fff6e6}
  .btn:hover{filter:brightness(1.06);transform:translateY(-1px)}
</style></head><body>
  <div class="card">
    <div class="lock">🔒</div>
    <h1>需要开发者权限</h1>
    <p>${who}</p>
    <p>关卡编辑器与阵型标注器仅对开发者账号开放。</p>
    <p class="hint">开发者可在「账号面板 → 开发者管理」中把其他账号设为开发者。</p>
    <div class="actions">${action}<a class="btn" href="/start.html">返回主菜单</a></div>
  </div>
</body></html>`;
}

function requireDeveloperApi(req, res, next) {
    let account = null;
    try { account = accounts.accountFromRequest(req); } catch (_) { account = null; }
    if (!account) {
        return res.status(401).json({ ok: false, code: 'login_required', error: '请先登录开发者账号' });
    }
    if (!account.isDeveloper) {
        return res.status(403).json({ ok: false, code: 'developer_required', error: '该功能仅对开发者账号开放' });
    }
    req.account = account;
    next();
}

/* ─── 静态文件服务 ─── */
// 只暴露游戏资源：源码、依赖、录像、脚本与日志不再随静态目录外泄。
// 必须先解码 + 归一化再判断，否则 /api/x/..%2F..%2Fserver.js 会绕过检查被 express.static 送出。
// 敏感/开发/运维资源不做静态托管：
//  - data/accounts*（账号库含密码哈希/盐）、data/online-resume-secret（续玩密钥）、docs/、.deploy/、AGENTS.md 等
//  - data/saves|formation-ranges|bugs、server/、tests/、tools/ 等历史禁区
const BLOCKED = /^\/(node_modules|\.git|\.deploy|docs|server|replays|tests|tools|scripts|data\/saves|data\/formation-ranges|data\/bugs)(\/|$)|^\/data\/(accounts[^/]*|online-resume-secret)(\/|\.|$)|^\/(server\.js|package-lock\.json|package\.json|render\.yaml|\.gitignore|AGENTS\.md)$|\.(py|log|bat|vbs|pyc)$/i;
app.use((req, res, next) => {
    let normalized = req.path;
    try {
        normalized = decodeURIComponent(req.path);
    } catch { /* 非法编码：按原文判断 */ }
    normalized = path.posix.normalize(normalized);
    if (BLOCKED.test(normalized)) return res.status(403).end();
    next();
});

// 开发者专属页面（阵型标注器 / 关卡编辑器）：未登录或非开发者返回 403 引导页
app.use((req, res, next) => {
    if (!isDevOnlyPagePath(req.path)) return next();
    let account = null;
    try { account = accounts.accountFromRequest(req); } catch (_) { account = null; }
    if (account && account.isDeveloper) return next();
    res.status(403).type('html').send(developerGatePage(account, req));
});
/* ─── 根路径直接进主菜单（在线对战入口在 start.html） ─── */
app.get('/', (req, res) => res.redirect('/start.html'));

// 浏览器会自动请求 /favicon.ico：直接 204，避免各页面控制台一片 404
app.get('/favicon.ico', (req, res) => res.status(204).end());

/* ─── gzip（无构建、零新依赖）：文本类静态资源体积约 −76% ───
 * 没有构建步骤，68 个 <script> 走公网时是 1.5MB 明文；2Mbps 下可交互要 8 秒。
 * 这里在 express.static 之前拦截文本资源，用内置 zlib 预压缩并缓存到内存
 * （键含 mtime+size，改文件自动失效），按 Accept-Encoding 直接吐 gzip。
 * 图片/字体不处理；express.static 自己的静态文件逻辑不受影响（命中后直接 res.end）。
 */
const zlib = require('zlib');
const GZIP_TYPES = /\.(js|css|html|json|svg|txt|map)$/i;
const gzipCache = new Map();   // path:mtime:size → Buffer
const GZIP_CACHE_LIMIT = 500;

function serveGzip(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (!/\bgzip\b/i.test(req.headers['accept-encoding'] || '')) return next();
    if (!GZIP_TYPES.test(req.path)) return next();

    let full = null;
    try {
        full = path.join(__dirname, decodeURIComponent(req.path));
    } catch {
        return next();
    }
    if (!full.startsWith(path.resolve(__dirname) + path.sep)) return next();

    fs.stat(full, (err, stat) => {
        if (err || !stat.isFile()) return next();
        const key = full + ':' + stat.mtimeMs + ':' + stat.size;
        const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';

        res.setHeader('Last-Modified', stat.mtime.toUTCString());
        res.setHeader('ETag', etag);
        res.setHeader('Vary', 'Accept-Encoding');
        // 与 express.static 默认一致：每次都带条件请求复核（304 很便宜），避免发版后浏览器吃旧 JS
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        if (req.headers['if-none-match'] === etag) {
            res.statusCode = 304;
            return res.end();
        }

        let zipped = gzipCache.get(key);
        if (!zipped) {
            try {
                const raw = fs.readFileSync(full);
                zipped = zlib.gzipSync(raw, { level: 6 });
                // 压不动（极小文件）就不走 gzip，交给 express.static
                if (zipped.length >= raw.length) return next();
            } catch {
                return next();
            }
            if (gzipCache.size >= GZIP_CACHE_LIMIT) gzipCache.clear();
            gzipCache.set(key, zipped);
        }

        res.setHeader('Content-Encoding', 'gzip');
        res.type(path.extname(full));
        res.setHeader('Content-Length', String(zipped.length));
        if (req.method === 'HEAD') return res.end();
        res.end(zipped);
    });
}

app.use(serveGzip);
app.use(express.static(path.join(__dirname)));

/* ─── API 路由 ─── */

/** 名字列表（用于单位随机取名） — 客户端调用 response.json()，所以返回 JSON */
app.get('/api/names', (req, res) => {
    const fs = require('fs');
    // 数据在 data/names.txt；根目录那份是旧的断行副本，不再读取
    const namesPath = path.join(__dirname, 'data', 'names.txt');
    try {
        const text = fs.readFileSync(namesPath, 'utf8');
        const lines = text.split('\n');
        const result = { male: [], female: [], family: [] };
        let currentCategory = null;
        for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            const lower = line.toLowerCase();
            if (lower.startsWith('male:') || lower === 'male') {
                currentCategory = 'male';
            } else if (lower.startsWith('female:') || lower === 'female') {
                currentCategory = 'female';
            } else if (lower.includes('family')) {
                currentCategory = 'family';
            }
            // 没有任何分类头的行直接跳过：否则 result[null] 会抛 TypeError 变成 500
            if (!currentCategory) continue;
            const colonIdx = line.indexOf(':');
            const names = (colonIdx !== -1 ? line.substring(colonIdx + 1) : line)
                .split(',')
                .map(n => n.trim())
                .filter(Boolean);
            result[currentCategory].push(...names);
        }
        // 名字表是静态资源，进对局时每次都要拉：给一天缓存，省一个 RTT
        res.set('Cache-Control', 'public, max-age=86400');
        res.json(result);
    } catch {
        res.status(500).json({ error: '名字文件读取失败' });
    }
});

/* ─── 地图 / 关卡包 存储 API（游戏存档已改为按账号存玩家本机，不再落服务器） ───
 * 客户端契约（utils/api_client.js）：
 *   GET    /api/<kind>             → [{filename, name, roundNumber?, gameMode?, size, mtime}]
 *   GET    /api/<kind>/<filename>  → 文件内的 JSON（存档/地图为紧凑格式，关卡包原样）
 *   POST   /api/<kind>             → body 含 n/name 字段，返回 {success, filename}
 *   DELETE /api/<kind>/<filename>  → {success}
 * 数据落盘到 data/<kind>/，文件名做白名单清洗，杜绝路径穿越。
 */
const STORES = {
    // 允许测试/部署用独立目录（默认仍为 data/<kind>）
    maps: process.env.MAPS_DIR ? path.resolve(process.env.MAPS_DIR) : path.join(__dirname, 'data', 'maps'),
    campaigns: process.env.CAMPAIGNS_DIR ? path.resolve(process.env.CAMPAIGNS_DIR) : path.join(__dirname, 'data', 'campaigns')
};

/** 把任意名称清洗成安全的 .json 文件名 */
function safeFileName(raw) {
    let name = String(raw || '').trim()
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/^\.+/, '')
        .replace(/\.json$/i, '')
        .replace(/[. ]+$/, '');
    if (!name) name = 'untitled';
    // 先截断基名再补 .json：保证最终文件名 <=120 且始终以 .json 结尾（否则列表看不到）
    if (name.length > 115) name = name.slice(0, 115);
    return name + '.json';
}

/** 解析并校验路径，确保落在该 kind 的目录内 */
function resolveInStore(kind, filename) {
    const dir = STORES[kind];
    // Express 已对路由参数解码一次；这里不能再 decodeURIComponent（含 % 的名字会二次解码抛 500/串档）
    const safe = safeFileName(String(filename || ''));
    const full = path.resolve(dir, safe);
    if (!full.startsWith(path.resolve(dir) + path.sep)) return null;
    return { full, safe };
}

// 旧接口明确下线：游戏存档按账号保存在玩家本机浏览器（IndexedDB/localStorage），
// 服务器不再提供/占用 data/saves；旧客户端调用会得到 410 + 可读提示（不应写盘）。
app.use('/api/saves', (req, res) => {
    res.status(410).json({
        ok: false,
        success: false,
        code: 'saves_local_only',
        error: '游戏存档已改为按账号保存在玩家本机浏览器（IndexedDB/localStorage），服务器不再保存存档。'
    });
});

function listStore(kind) {
    const dir = STORES[kind];
    fs.mkdirSync(dir, { recursive: true });
    return fs.readdirSync(dir)
        .filter(f => f.toLowerCase().endsWith('.json'))
        .map(filename => {
            const full = path.join(dir, filename);
            const stat = fs.statSync(full);
            const meta = {};
            try {
                const data = JSON.parse(fs.readFileSync(full, 'utf8'));
                meta.name = data.n || data.name || filename.replace(/\.json$/i, '');
                const compact = data._v !== undefined;
                // 紧凑格式用 rn/m/gt/aip/ava（首回合/标准/热座省略时按默认值显示）
                const round = data.rn !== undefined ? data.rn : (compact ? 1 : data.roundNumber);
                if (round !== undefined) meta.roundNumber = round;
                const mode = data.m !== undefined ? data.m : (compact ? 'standard' : data.gameMode);
                if (mode) meta.gameMode = mode;
                const modeType = data.gt !== undefined ? data.gt : data.gameModeType;
                if (modeType) meta.gameModeType = modeType;
                const aiPid = data.aip !== undefined ? data.aip : data.aiPlayerId;
                if (aiPid !== undefined && aiPid !== null) meta.aiPlayerId = aiPid;
                if (data.ava !== undefined ? data.ava : data.aiVersusAi) meta.aiVersusAi = true;
                if (data.timestamp !== undefined) meta.timestamp = data.timestamp;
            } catch {
                meta.name = filename.replace(/\.json$/i, '');
            }
            return { filename, ...meta, size: stat.size, mtime: stat.mtimeMs, lastModified: stat.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
}

// 关卡包 API 属于关卡设计功能，只对开发者开放
app.use('/api/campaigns', requireDeveloperApi);

for (const kind of Object.keys(STORES)) {
    app.get(`/api/${kind}`, (req, res) => {
        try {
            res.json(listStore(kind));
        } catch (err) {
            res.status(500).json({ error: `读取${kind}列表失败: ${err.message}` });
        }
    });

    app.get(`/api/${kind}/:filename`, (req, res) => {
        const target = resolveInStore(kind, req.params.filename);
        if (!target || !fs.existsSync(target.full)) {
            return res.status(404).json({ error: '文件不存在' });
        }
        try {
            res.type('application/json').send(fs.readFileSync(target.full, 'utf8'));
        } catch (err) {
            res.status(500).json({ error: `读取失败: ${err.message}` });
        }
    });

    app.post(`/api/${kind}`, express.json({ limit: '32mb' }), (req, res) => {
        const body = req.body;
        if (!body || typeof body !== 'object') {
            return res.status(400).json({ success: false, error: '请求体不是有效的 JSON' });
        }
        const name = body.n || body.name || body.filename;
        if (!name) {
            return res.status(400).json({ success: false, error: '缺少名称字段 (n/name)' });
        }
        const target = resolveInStore(kind, name);
        if (!target) return res.status(400).json({ success: false, error: '非法文件名' });
        try {
            fs.mkdirSync(STORES[kind], { recursive: true });
            // 临时文件 + rename 原子落盘：写到一半崩溃/并发读不会留下半截 JSON
            const tmpFile = `${target.full}.tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
            try {
                fs.writeFileSync(tmpFile, JSON.stringify(body), 'utf8');
                fs.renameSync(tmpFile, target.full);
            } catch (werr) {
                try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) { /* ignore */ }
                throw werr;
            }
            console.log(`[${kind}] 已保存: ${target.safe}`);
            res.json({ success: true, filename: target.safe });
        } catch (err) {
            console.error(`[${kind}] 保存失败:`, err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });

    app.delete(`/api/${kind}/:filename`, (req, res) => {
        const target = resolveInStore(kind, req.params.filename);
        if (!target || !fs.existsSync(target.full)) {
            return res.status(404).json({ success: false, error: '文件不存在' });
        }
        try {
            fs.unlinkSync(target.full);
            res.json({ success: true });
        } catch (err) {
            res.status(500).json({ success: false, error: err.message });
        }
    });
}

/* ─── 阵型攻击范围标注：服务端存档（formation_editor 用） ───
 * 契约（formation_editor/index.html）：
 *   GET    /api/formation-ranges        → {ok, items:[{id,name,updatedAt,formations,unitCells,attackCells,size}]}
 *   GET    /api/formation-ranges/:id    → {ok, id, name, updatedAt, doc}
 *   POST   /api/formation-ranges        → body {id?, name, doc}；同名/同 id 覆盖保存 → {ok, id, name, updatedAt}
 *   DELETE /api/formation-ranges/:id    → {ok}
 * 落盘 data/formation-ranges/<id>.json，id 只允许 [A-Za-z0-9_-]，杜绝路径穿越。
 */
const FORMATION_RANGES_DIR = path.join(__dirname, 'data', 'formation-ranges');

// 阵型攻击范围存档属于阵型标注器功能，只对开发者开放
app.use('/api/formation-ranges', requireDeveloperApi);

function safeRangeId(raw) {
    const id = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    return id.slice(0, 80);
}

function rangeIdFromName(name) {
    const slug = safeRangeId(name);
    if (slug) return slug;
    // 纯中文名留不下 [A-Za-z0-9_-]：用名称哈希做稳定 id，保证同名文档再次保存是覆盖而不是新建
    let hash = 0x811c9dc5;
    for (const ch of String(name || '')) {
        hash ^= ch.codePointAt(0);
        hash = (hash * 0x01000193) >>> 0;
    }
    return 'range-' + hash.toString(36);
}

/** 统计一份标注文档的规模（给列表用） */
function rangeStats(doc) {
    const formations = Array.isArray(doc && doc.formations) ? doc.formations : [];
    let unitCells = 0, attackCells = 0;
    for (const f of formations) {
        unitCells += Array.isArray(f.unitCells) ? f.unitCells.length : 0;
        attackCells += Array.isArray(f.attackCells) ? f.attackCells.length : 0;
    }
    return { formations: formations.length, unitCells, attackCells };
}

function readFormationRange(id) {
    const safe = safeRangeId(id);
    if (!safe) return null;
    const full = path.join(FORMATION_RANGES_DIR, safe + '.json');
    if (!fs.existsSync(full)) return null;
    try {
        const data = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (!data || typeof data !== 'object' || !data.id) return null;
        return data;
    } catch {
        return null;
    }
}

app.get('/api/formation-ranges', (req, res) => {
    try {
        fs.mkdirSync(FORMATION_RANGES_DIR, { recursive: true });
        const items = fs.readdirSync(FORMATION_RANGES_DIR)
            .filter(f => f.toLowerCase().endsWith('.json'))
            .map(filename => {
                const full = path.join(FORMATION_RANGES_DIR, filename);
                try {
                    const data = JSON.parse(fs.readFileSync(full, 'utf8'));
                    const stats = rangeStats(data.doc);
                    return {
                        id: data.id || filename.replace(/\.json$/i, ''),
                        name: data.name || (data.id || filename.replace(/\.json$/i, '')),
                        updatedAt: data.updatedAt || fs.statSync(full).mtimeMs,
                        ...stats,
                        size: fs.statSync(full).size
                    };
                } catch {
                    return null;
                }
            })
            .filter(Boolean)
            .sort((a, b) => b.updatedAt - a.updatedAt);
        res.json({ ok: true, items });
    } catch (err) {
        res.status(500).json({ ok: false, error: '读取阵型标注列表失败: ' + err.message });
    }
});

app.get('/api/formation-ranges/:id', (req, res) => {
    const data = readFormationRange(req.params.id);
    if (!data) return res.status(404).json({ ok: false, error: '存档不存在' });
    res.json({ ok: true, id: data.id, name: data.name, updatedAt: data.updatedAt, doc: data.doc });
});

app.post('/api/formation-ranges', express.json({ limit: '32mb' }), (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || !body.doc || typeof body.doc !== 'object') {
        return res.status(400).json({ ok: false, error: '请求体需要 {name, doc}' });
    }
    const name = String(body.name || '').trim().slice(0, 120) || '未命名阵型标注';
    let id = safeRangeId(body.id) || rangeIdFromName(name);
    // id 已存在就覆盖（除非明确要求新建）：同名文档视为同一份存档
    const record = {
        id,
        name,
        updatedAt: new Date().toISOString(),
        doc: body.doc
    };
    try {
        fs.mkdirSync(FORMATION_RANGES_DIR, { recursive: true });
        fs.writeFileSync(path.join(FORMATION_RANGES_DIR, id + '.json'), JSON.stringify(record), 'utf8');
        console.log('[formation-ranges] 已保存:', id, '(' + rangeStats(body.doc).formations + ' 个阵型)');
        res.json({ ok: true, id, name, updatedAt: record.updatedAt });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.delete('/api/formation-ranges/:id', (req, res) => {
    const safe = safeRangeId(req.params.id);
    if (!safe) return res.status(400).json({ ok: false, error: '非法 id' });
    const full = path.join(FORMATION_RANGES_DIR, safe + '.json');
    if (!fs.existsSync(full)) return res.status(404).json({ ok: false, error: '存档不存在' });
    try {
        fs.unlinkSync(full);
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

/* ─── 账号系统：注册/登录/当前账号；本机可无限创建测试账号 ───
 *  POST /api/accounts/register {username,password,displayName?}
 *  POST /api/accounts/login    {username,password}
 *  GET  /api/accounts/me       Authorization: Bearer <token>
 *  POST /api/accounts/test-batch {count,prefix?}  仅 loopback 可用（本机压测）
 */
function isLoopbackRequest(req) {
    const ip = String((req && ((req.socket && req.socket.remoteAddress) || req.ip)) || '');
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function getClientIp(req) {
    let ip = String((req && ((req.socket && req.socket.remoteAddress) || req.ip)) || '');
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    return ip;
}
function isLoopbackIp(ip) {
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === 'localhost';
}

function setSessionCookie(res, token) {
    try { res.setHeader('Set-Cookie', accounts.authCookieHeader(token)); } catch (_) { /* ignore */ }
}
function clearSessionCookie(res) {
    try { res.setHeader('Set-Cookie', accounts.clearAuthCookieHeader()); } catch (_) { /* ignore */ }
}

app.post('/api/accounts/register', express.json({ limit: '32kb' }), (req, res) => {
    try {
        const ip = getClientIp(req);
        const result = accounts.register(Object.assign({}, req.body || {}, {
            registrationIp: ip,
            isLoopback: isLoopbackIp(ip)
        }));
        if (!result.ok) {
            const status = result.code === 'username_taken' || result.code === 'ip_registered' ? 409 : 400;
            return res.status(status).json(result);
        }
        setSessionCookie(res, result.token);
        res.status(201).json(result);
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/accounts/login', express.json({ limit: '32kb' }), (req, res) => {
    try {
        const result = accounts.login(req.body || {});
        if (!result.ok) return res.status(401).json(result);
        setSessionCookie(res, result.token);
        res.json(result);
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.get('/api/accounts/me', (req, res) => {
    try {
        const account = accounts.accountFromRequest(req);
        if (!account) return res.status(401).json({ ok: false, error: '未登录或令牌已过期' });
        // 续期：重新签一个 30 天令牌并刷新 Cookie，老会话（只有 Bearer 没有 Cookie）也能获得页面访问凭证
        const token = accounts.signToken(account.id);
        setSessionCookie(res, token);
        res.json({ ok: true, account, token });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/accounts/logout', (req, res) => {
    // 令牌是无状态的；客户端删除本地 token 即可；这里同时清掉页面访问 Cookie
    clearSessionCookie(res);
    res.json({ ok: true });
});

/* ─── 开发者管理（仅开发者账号可用） ───
 *  GET  /api/accounts/list            → {ok, accounts:[{id,username,displayName,isDeveloper,...}]}
 *  POST /api/accounts/set-developer   {id?|username?, isDeveloper} → {ok, account}
 */
app.get('/api/accounts/list', requireDeveloperApi, (req, res) => {
    try {
        res.json({ ok: true, accounts: accounts.listAccounts() });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/accounts/set-developer', express.json({ limit: '8kb' }), requireDeveloperApi, (req, res) => {
    try {
        const body = req.body || {};
        const result = accounts.setDeveloper({
            actorId: req.account.id,
            actorUsername: req.account.username,
            id: body.id,
            username: body.username,
            isDeveloper: body.isDeveloper
        });
        if (!result.ok) {
            const status = result.code === 'not_found' ? 404 : (result.code === 'forbidden' ? 403 : 400);
            return res.status(status).json(result);
        }
        res.json(result);
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/accounts/test-batch', express.json({ limit: '32kb' }), (req, res) => {
    if (!isLoopbackRequest(req)) {
        return res.status(403).json({ ok: false, error: '批量测试账号只允许本机访问' });
    }
    try {
        const body = req.body || {};
        const created = accounts.createTestAccounts(body.count, body.prefix);
        res.json({ ok: true, count: created.length, created });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.use('/api/accounts', (err, req, res, next) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: '请求体太大' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: '请求体不是合法 JSON' });
    return next(err);
});

/* ─── BUG 速记：随时在页面里记一条，落到 data/bugs/<id>.json ───
 *   GET    /api/bugs?limit=50             → {ok, items:[...]}（列表不带完整快照，只带 snapshotMeta）
 *   GET    /api/bugs/:id                  → {ok, bug}（含完整快照，用于下载/排查）
 *   POST   /api/bugs {text,page?,tags?,snapshot?} → {ok, id, bug}
 *   PATCH  /api/bugs/:id {status}         → {ok, bug}
 *   DELETE /api/bugs/:id                  → {ok}
 *
 * snapshot 是客户端「当前对局快照」（存档 + 对局信息 + 客户端报错），可选；
 * 存单个 JSON 文件里，列表接口只回 snapshotMeta，避免拉 30 条就传几 MB。
 */
const BUGS_DIR = process.env.BUGS_DIR ? path.resolve(process.env.BUGS_DIR) : path.join(__dirname, 'data', 'bugs');
const BUG_STATUSES = ['open', 'fixed', 'wontfix'];
const BUG_SNAPSHOT_MAX_BYTES = 5 * 1024 * 1024;   // 快照上限 5MB（含客户端+权威两份 save 也够）
const BUG_JSON_LIMIT = '8mb';

function readBug(id) {
    const safe = safeRangeId(id);
    if (!safe) return null;
    const full = path.join(BUGS_DIR, safe + '.json');
    if (!fs.existsSync(full)) return null;
    try {
        return JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch {
        return null;
    }
}

/** 可选账号身份：BUG 确认/上报带上登录令牌时记录操作者；未登录不强制 */
function getRequestAccountName(req) {
    try {
        const accounts = require('./server/accounts');
        const account = accounts.accountFromRequest(req);
        return account ? (account.displayName || account.username) : '';
    } catch (_) {
        return '';
    }
}

/** 计算快照摘要（列表用）：字节数、采集时间、对局关键信息 */
function summarizeSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8'); } catch { bytes = 0; }
    const game = (snapshot.game && typeof snapshot.game === 'object') ? snapshot.game : {};
    return {
        kind: String(snapshot.kind || 'warpiece-bug-snapshot').slice(0, 60),
        version: Number(snapshot.version) || 1,
        bytes,
        collectedAt: snapshot.collectedAt || null,
        hasSave: !!snapshot.save,
        hasAuthoritySnapshot: !!snapshot.authority,
        gameMode: game.gameMode || null,
        phase: game.phase || null,
        currentPlayerId: game.currentPlayerId != null ? game.currentPlayerId : null,
        round: game.round != null ? game.round : null,
        online: !!game.isOnlineMode,
        authorityMode: !!game.authorityMode,
        operations: Array.isArray(game.recentOperations) ? game.recentOperations.length : 0,
        failedOperations: (Array.isArray(game.recentFailures) ? game.recentFailures.length : 0) +
            (Array.isArray(game.recentFailedOperations) ? game.recentFailedOperations.length : 0),
        hasUiSnapshot: !!snapshot.ui,
        handCards: (game.cards && game.cards.hand)
            ? ((game.cards.hand['1'] || []).length + (game.cards.hand['2'] || []).length)
            : null,
        errors: Array.isArray(snapshot.errors) ? snapshot.errors.length : 0
    };
}

/** 列表/响应里去掉完整快照，避免一次拉几十条就把几 MB 传下来 */
function bugForList(bug) {
    if (!bug || typeof bug !== 'object') return bug;
    const out = Object.assign({}, bug);
    delete out.snapshot;
    out.hasSnapshot = !!bug.snapshot;
    return out;
}

function listBugs(limit, options) {
    const opts = options || {};
    fs.mkdirSync(BUGS_DIR, { recursive: true });
    const bugs = fs.readdirSync(BUGS_DIR)
        .filter(f => f.toLowerCase().endsWith('.json'))
        .map(filename => {
            try {
                return JSON.parse(fs.readFileSync(path.join(BUGS_DIR, filename), 'utf8'));
            } catch {
                return null;
            }
        })
        .filter(b => b && b.id && b.text)
        // 已确认修复的 BUG 归档：默认不再出现在公共列表里
        .filter(b => opts.includeArchived || b.status !== 'fixed')
        .filter(b => !opts.status || b.status === opts.status)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const sliced = typeof limit === 'number' && limit > 0 ? bugs.slice(0, limit) : bugs;
    return sliced.map(bugForList);
}

app.get('/api/bugs', (req, res) => {
    try {
        const limit = Number(req.query.limit);
        const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';
        const status = req.query.status ? String(req.query.status) : null;
        res.json({ ok: true, items: listBugs(Number.isFinite(limit) ? limit : 0, { includeArchived, status }) });
    } catch (err) {
        res.status(500).json({ ok: false, error: '读取 BUG 列表失败: ' + err.message });
    }
});

app.get('/api/bugs/:id', (req, res) => {
    const bug = readBug(req.params.id);
    if (!bug) return res.status(404).json({ ok: false, error: 'BUG 不存在' });
    res.json({ ok: true, bug });
});

app.post('/api/bugs', express.json({ limit: BUG_JSON_LIMIT }), (req, res) => {
    const body = req.body || {};
    const text = String(body.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'BUG 内容不能为空' });

    // 可选快照：体积/结构校验，别让一个坏请求把磁盘写满
    let snapshot = null;
    let snapshotMeta = null;
    if (body.snapshot != null) {
        if (typeof body.snapshot !== 'object' || Array.isArray(body.snapshot)) {
            return res.status(400).json({ ok: false, error: 'snapshot 必须是对象' });
        }
        snapshotMeta = summarizeSnapshot(body.snapshot);
        if (!snapshotMeta || snapshotMeta.bytes > BUG_SNAPSHOT_MAX_BYTES) {
            return res.status(413).json({
                ok: false,
                error: '快照太大（' + (snapshotMeta ? Math.round(snapshotMeta.bytes / 1024) : '?') + 'KB，上限 ' + Math.round(BUG_SNAPSHOT_MAX_BYTES / 1024) + 'KB）'
            });
        }
        snapshot = body.snapshot;
    }

    const now = new Date();
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
    const id = 'bug-' + stamp + '-' + Math.random().toString(36).slice(2, 6);
    const bug = {
        id,
        text: text.slice(0, 4000),
        page: String(body.page || '').slice(0, 300),
        userAgent: String(body.userAgent || '').slice(0, 300),
        tags: Array.isArray(body.tags) ? body.tags.slice(0, 8).map(t => String(t).slice(0, 40)) : [],
        status: 'open',
        reporter: getRequestAccountName(req) || String(body.reporter || '').slice(0, 40) || '匿名玩家',
        createdAt: now.toISOString(),
        snapshot,
        snapshotMeta
    };
    try {
        fs.mkdirSync(BUGS_DIR, { recursive: true });
        fs.writeFileSync(path.join(BUGS_DIR, id + '.json'), JSON.stringify(bug), 'utf8');
        console.log('[bugs] 新 BUG:', id, '-', text.slice(0, 60),
            snapshotMeta ? `（含快照 ${Math.round(snapshotMeta.bytes / 1024)}KB）` : '');
        res.json({ ok: true, id, bug: bugForList(bug) });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.patch('/api/bugs/:id', express.json({ limit: '1mb' }), (req, res) => {
    const bug = readBug(req.params.id);
    if (!bug) return res.status(404).json({ ok: false, error: 'BUG 不存在' });
    const body = req.body || {};
    let resolution = String(body.resolution || '');
    let status = String(body.status || '');
    const now = new Date().toISOString();

    // 公共确认机制：fixed=确认已修复并归档（默认列表隐藏）；unfixed=确认未修复（保留展示）；reopen=撤销确认
    if (resolution) {
        if (resolution === 'fixed') status = 'fixed';
        else if (resolution === 'unfixed') status = 'open';
        else if (resolution === 'reopen' || resolution === 'open') status = 'open';
        else return res.status(400).json({ ok: false, error: 'resolution 只能是 fixed/unfixed/reopen' });

        bug.confirmedAt = now;
        bug.confirmedBy = String(body.confirmedBy || '').slice(0, 40) || getRequestAccountName(req) || '匿名玩家';
        bug.confirmedUnfixed = resolution === 'unfixed';
        if (resolution === 'fixed') {
            bug.archivedAt = now;
        } else {
            delete bug.archivedAt;
        }
    }

    if (!BUG_STATUSES.includes(status)) {
        return res.status(400).json({ ok: false, error: 'status 只能是 ' + BUG_STATUSES.join('/') + '，或传 resolution' });
    }
    bug.status = status;
    bug.updatedAt = now;
    if (status === 'fixed' && !bug.archivedAt) bug.archivedAt = now;
    if (status !== 'fixed') {
        bug.confirmedUnfixed = !!bug.confirmedUnfixed;
        if (!bug.confirmedAt) bug.confirmedAt = now;
    }
    try {
        fs.writeFileSync(path.join(BUGS_DIR, bug.id + '.json'), JSON.stringify(bug), 'utf8');
        res.json({ ok: true, bug: bugForList(bug) });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.delete('/api/bugs/:id', (req, res) => {
    const bug = readBug(req.params.id);
    if (!bug) return res.status(404).json({ ok: false, error: 'BUG 不存在' });
    try {
        fs.unlinkSync(path.join(BUGS_DIR, bug.id + '.json'));
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

// body-parser 的错误（比如请求体超过 8MB）默认回 HTML，这里统一成 JSON，前端才能显示原因
app.use('/api/bugs', (err, req, res, next) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') {
        return res.status(413).json({
            ok: false,
            error: '请求体太大（超过 ' + BUG_JSON_LIMIT + '）；快照请控制在 ' + Math.round(BUG_SNAPSHOT_MAX_BYTES / 1024) + 'KB 以内'
        });
    }
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ ok: false, error: '请求体不是合法 JSON' });
    }
    return next(err);
});

/* ─── 录像保存 ─── */
app.post('/api/replay', express.json({ limit: '50mb' }), (req, res) => {
    const fs = require('fs');
    const replayDir = path.join(__dirname, 'replays');
    if (!fs.existsSync(replayDir)) {
        fs.mkdirSync(replayDir, { recursive: true });
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `replay_${timestamp}.json`;
    const filepath = path.join(replayDir, filename);
    try {
        const data = req.body;
        data.timestamp = timestamp;
        data.version = '3.0';
        data.type = 'replay';
        fs.writeFileSync(filepath, JSON.stringify(data, null, 2), 'utf8');
        // 同时更新 latest.json
        fs.writeFileSync(path.join(replayDir, 'latest.json'), JSON.stringify(data), 'utf8');
        console.log(`[Replay] 已保存: ${filename} (${data.actions?.length || 0} 步)`);
        res.json({ success: true, filename });
    } catch (err) {
        console.error('[Replay] 保存失败:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/* ─── AI 桥接（常驻 Python worker，避免每步 execSync 阻塞/重启） ─── */
const { AiWorker } = require('./server/ai_worker');
const aiWorker = new AiWorker({ script: path.join(__dirname, 'ai_bridge.py') });
app.post('/api/ai_action', express.json({ limit: '10mb' }), async (req, res) => {
    const stateData = req.body;
    const playerId = stateData.player_id || 2;
    try {
        const action = await aiWorker.request(stateData);
        delete action._id;   // worker 协议字段，不返回给客户端
        console.log(`[AI] P${playerId} action: ${action.action_type} (${aiWorker.stats.lastLatencyMs}ms)`);
        res.json(action);
    } catch (err) {
        console.error('[AI] 桥接失败:', err.message);
        res.json({ action_type: 'END_TURN' });
    }
});

/* ─── WebSocket — 联机对战 ───
 * 协议两端约定（客户端见 managers/online_battle.js / game.js）：
 *   大厅   request_room_list → room_list；create_room → room_created；
 *          join_room → room_joined，并给双方各发一份 game_start（带 mapData）
 *   对局   game_op → opponent_op；game_state_sync → game_state_update；
 *          game_action → opponent_action；prep_place；prep_skip；game_over；
 *          turn_ack；reconnect → reconnect_ok
 * 一方断线后房间保留 ROOM_GRACE_MS，期间刷新页面可用 reconnect 坐回原位。
 */
const MAPS_DIR = path.join(__dirname, 'data', 'maps');
const ROOM_GRACE_MS = 120000;
const HEARTBEAT_MS = 30000;
// 从大厅跳进对局页会换一条 WebSocket（旧连接随之断开）。掉线通知压后一会儿再发，
// 让这条「换连接」的空档不至于被当成对手掉线。
const DISCONNECT_NOTIFY_MS = 2500;
// 断线续玩：本机密封检查点 TTL / 双方在大厅配对等待时长 / 每账号本地保留条数（前端 store）
const ONLINE_RESUME_TTL_MS = Number(process.env.ONLINE_RESUME_TTL_MS || 24 * 60 * 60 * 1000);
const RESUME_CLAIM_WAIT_MS = Number(process.env.RESUME_CLAIM_WAIT_MS || 60000);

// 联机快照单帧 130KB（grid+fog 占 82%），开 perMessageDeflate 后降到几 KB；
// 阈值设 1KB，小报文（心跳/意图）不压，避免 2 核上白烧 CPU
const wss = new WebSocketServer({ server, perMessageDeflate: { threshold: 1024 } });

const rooms = new Map();    // roomId → { id, mapName, mode, slots:{1,2}, lastState, graceTimer, finished }
const clients = new Map();  // ws → { roomId, playerId }
// 断线续玩配对：resumeId → { resumeId, seats:{1?,2?}, timer, createdAt, expiresAt }
const pendingResumes = new Map();
// 已结束/主动放弃的 resumeId：同进程内拒绝再续玩（防止旧本地档重放已结束局）
const retiredResumeIds = new Set();
function retireResumeId(resumeId) {
    if (!resumeId) return;
    retiredResumeIds.add(resumeId);
    if (retiredResumeIds.size > 300) {
        const first = retiredResumeIds.values().next().value;
        retiredResumeIds.delete(first);
    }
}

function listMapFiles() {
    try {
        return fs.readdirSync(MAPS_DIR).filter(f => f.toLowerCase().endsWith('.json'));
    } catch {
        return [];
    }
}

/** 只允许 data/maps 下的 .json，杜绝路径穿越 */
function resolveMapPath(name) {
    const file = path.basename(String(name || ''));
    if (!/\.json$/i.test(file)) return null;
    const dir = path.resolve(MAPS_DIR);
    const full = path.resolve(dir, file);
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) return null;
    return full;
}

function readMapData(name) {
    const full = resolveMapPath(name);
    if (!full) return null;
    try {
        return JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch (err) {
        console.error(`[WS] 地图解析失败 ${name}: ${err.message}`);
        return null;
    }
}

function send(ws, type, data) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, data }));
}

/** 旧转发协议：房间进入权威模式后，客户端自算结果一律不再转发（防作弊 + 避免双份结算） */
function relayLegacyOp(ws, outType, data) {
    const info = clients.get(ws);
    const room = info && rooms.get(info.roomId);
    if (room && room.runtime && room.runtime.enabled) return true;
    relayToOpponent(ws, outType, data);
    return true;
}

function roomPlayers(room) {
    return (room.slots[1] ? 1 : 0) + (room.slots[2] ? 1 : 0);
}

function opponentOf(room, playerId) {
    return room.slots[playerId === 1 ? 2 : 1] || null;
}

/** 大厅列表只展示「房主在等对手、还没开局」的房间 */
function roomListSnapshot() {
    const list = [];
    for (const room of rooms.values()) {
        if (room.finished || room.started || room.hotseatTest) continue;
        const count = roomPlayers(room);
        if (count === 0 || room.slots[2]) continue;
        list.push({
            roomId: room.id,
            mapName: room.mapName,
            mode: room.mode,
            playerCount: count,
            maxPlayers: 2
        });
    }
    return list;
}

function broadcastRoomList() {
    const payload = JSON.stringify({ type: 'room_list', data: { rooms: roomListSnapshot() } });
    for (const ws of wss.clients) {
        const info = clients.get(ws);
        if (!info || rooms.has(info.roomId)) continue;   // 已在房间里的不推大厅列表
        if (ws.readyState === 1) ws.send(payload);
    }
}

function generateRoomId() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 50; attempt++) {
        let id = '';
        for (let i = 0; i < 6; i++) id += chars[Math.floor(Math.random() * chars.length)];
        if (!rooms.has(id)) return id;
    }
    return 'R' + Date.now().toString(36).toUpperCase();
}

/** 房间关闭时释放权威对局（沙箱 + 整局状态） */
function disposeRoomRuntime(room) {
    if (!room || !room.runtime) return;
    try {
        if (typeof room.runtime.dispose === 'function') room.runtime.dispose();
    } catch (err) {
        console.error('[authority] 释放对局失败:', err.message);
    }
    room.runtime = null;
    room.match = null;
}

function destroyRoom(room, reason) {
    if (!rooms.has(room.id)) return;
    disposeRoomRuntime(room);
    if (room.graceTimer) {
        clearTimeout(room.graceTimer);
        room.graceTimer = null;
    }
    for (const pid of [1, 2]) {
        if (room.notifyTimers[pid]) {
            clearTimeout(room.notifyTimers[pid]);
            delete room.notifyTimers[pid];
        }
    }
    for (const pid of [1, 2]) {
        const ws = room.slots[pid];
        if (!ws) continue;
        clients.delete(ws);
        send(ws, 'room_closed', { roomId: room.id, reason: reason || 'closed' });
        room.slots[pid] = null;
    }
    disposeRoomRuntime(room);
    rooms.delete(room.id);
    console.log(`[WS] 房间 ${room.id} 已关闭${reason ? `（${reason}）` : ''}`);
    broadcastRoomList();
}

/** 房间回收策略：
 *  - 双方都在：不设限时
 *  - 开局前房主在等人：不设限时（等多久都行）
 *  - 已开局但有人不在（页面刷新/掉线）：给 ROOM_GRACE_MS 宽限
 *  - 一个人都没有：给 ROOM_GRACE_MS 宽限（跳页/刷新时会短暂清空，不能立刻删房）
 */
function scheduleRoomCleanup(room) {
    if (room.graceTimer) {
        clearTimeout(room.graceTimer);
        room.graceTimer = null;
    }
    const count = roomPlayers(room);
    if (count === 2) return;
    if (count === 1 && !room.started) return;
    room.graceTimer = setTimeout(() => {
        if (rooms.get(room.id) !== room) return;
        if (roomPlayers(room) === 2) return;
        if (roomPlayers(room) === 0) {
            disposeRoomRuntime(room);
            rooms.delete(room.id);
            console.log(`[WS] 房间 ${room.id} 已清理（超时无人）`);
            broadcastRoomList();
        } else {
            destroyRoom(room, 'reconnect_timeout');
        }
    }, ROOM_GRACE_MS);
    if (room.graceTimer.unref) room.graceTimer.unref();
}

/** 把连接从房间里摘掉；reason: 'disconnect' | 'leave' */
function detachClient(ws, reason) {
    const info = clients.get(ws);
    if (!info) {
        removeWsFromPendingResumes(ws, 'partner_disconnected');
        return;
    }
    clients.delete(ws);
    removeWsFromPendingResumes(ws, reason === 'leave' ? 'partner_left' : 'partner_disconnected');
    const room = rooms.get(info.roomId);
    if (!room) return;
    // 座位已经被新连接接管（刷新页面/换设备）：这条旧连接退出不影响房间
    if (room.slots[info.playerId] !== ws) return;

    room.slots[info.playerId] = null;
    const isLeave = reason === 'leave';
    if (isLeave && room.started && room.resumeId) retireResumeId(room.resumeId);
    // 对局中有人掉线：暂停该局（拒绝另一方继续意图），等重连；双方都掉线也保留 120s 宽限
    if (!isLeave && room.started && room.runtime && room.runtime.enabled && roomPlayers(room) < 2) {
        room.pausedAt = Date.now();
    }

    if (isLeave && info.playerId === 1) {
        // 房主主动退出：房间解散，对手回大厅
        destroyRoom(room, 'host_left');
        return;
    }

    const other = opponentOf(room, info.playerId);
    if (other) {
        if (isLeave) {
            send(other, 'opponent_left', { playerId: info.playerId, fromPlayer: info.playerId });
        } else if (room.notifyTimers[info.playerId]) {
            // 已经排着一次掉线通知，等它自己判断
        } else {
            const timer = setTimeout(() => {
                delete room.notifyTimers[info.playerId];
                if (rooms.get(room.id) !== room) return;
                if (room.slots[info.playerId]) return;   // 期间重连回来了
                send(opponentOf(room, info.playerId), 'opponent_disconnected', {
                    playerId: info.playerId,
                    fromPlayer: info.playerId
                });
            }, DISCONNECT_NOTIFY_MS);
            if (timer.unref) timer.unref();
            room.notifyTimers[info.playerId] = timer;
        }
    }

    if (roomPlayers(room) === 0 && !room.started) {
        disposeRoomRuntime(room);
        rooms.delete(room.id);
        console.log(`[WS] 房间 ${room.id} 已清理（未开局且无人）`);
        broadcastRoomList();
        return;
    }
    scheduleRoomCleanup(room);
    broadcastRoomList();
}

/** 把对局消息转给对手，并补上 fromPlayer */
function relayToOpponent(ws, outType, data) {
    const info = clients.get(ws);
    if (!info) {
        send(ws, 'error', { message: '尚未加入房间' });
        return;
    }
    const room = rooms.get(info.roomId);
    if (!room) {
        send(ws, 'error', { message: '房间已解散' });
        return;
    }
    const target = opponentOf(room, info.playerId);
    if (!target) return;   // 对手不在线：丢包即可，重连后靠整状态同步补齐
    send(target, outType, { ...(data || {}), fromPlayer: info.playerId });
}

/* ─── 断线续玩配对（resume_claim / resume_cancel） ─── */
function clearPendingResume(resumeId) {
    const p = pendingResumes.get(resumeId);
    if (!p) return;
    if (p.timer) { clearTimeout(p.timer); p.timer = null; }
    pendingResumes.delete(resumeId);
}

function sendResumeError(ws, code, message, resumeId) {
    send(ws, 'resume_error', { code, message, resumeId: resumeId || null });
}

/** 某连接退出等待/掉线：移除它占的 pending 座位，并通知另一位等待者 */
function removeWsFromPendingResumes(ws, reason) {
    for (const [resumeId, p] of Array.from(pendingResumes.entries())) {
        let removed = false;
        for (const pid of [1, 2]) {
            const seat = p.seats[pid];
            if (seat && seat.ws === ws) {
                delete p.seats[pid];
                removed = true;
            }
        }
        if (!removed) continue;
        const otherPid = p.seats[1] ? 1 : (p.seats[2] ? 2 : null);
        if (otherPid) {
            send(p.seats[otherPid].ws, 'resume_cancelled', { resumeId, reason: reason || 'partner_left', message: '对方已取消续玩' });
        } else {
            clearPendingResume(resumeId);
        }
    }
}

function handleResumeClaim(ws, data, account) {
    const now = Date.now();
    const resumeId = String((data && data.resumeId) || '');
    const playerId = Number(data && data.playerId) === 2 ? 2 : 1;
    const resumeToken = String((data && data.resumeToken) || '');
    const sealedCheckpoint = String((data && data.sealedCheckpoint) || '');
    const fail = (code, message) => sendResumeError(ws, code, message, resumeId);

    if (!resumeId || !sealedCheckpoint || !resumeToken) return fail('resume_invalid', '续玩存档信息不完整');
    const existing = clients.get(ws);
    if (existing && rooms.has(existing.roomId)) return fail('already_in_room', '你已在房间中，请先离开当前房间再续玩');
    if (retiredResumeIds.has(resumeId)) return fail('match_finished', '这局对局已经结束，无法续玩');

    let payload;
    try {
        payload = resumeTicket.openCheckpoint(sealedCheckpoint);
    } catch (_) {
        return fail('resume_invalid', '续玩存档已损坏或服务器密钥已更换，无法恢复');
    }
    const v = resumeTicket.validateClaimPayload(payload, { resumeId, playerId, resumeToken }, account.id, now);
    if (!v.ok) {
        const labels = {
            resume_version: '续玩存档版本不兼容，请开始新对局',
            resume_mismatch: '续玩存档与房间不匹配',
            resume_not_participant: '这份续玩存档不属于当前账号或座位',
            resume_expired: '续玩存档已过期（超过 24 小时），请开始新对局',
            match_finished: '这局对局已经结束，无法续玩',
            resume_invalid: '续玩存档无效'
        };
        return fail(v.code, labels[v.code] || '无法恢复该续玩存档');
    }
    if (!resolveMapPath(payload.mapName)) return fail('resume_invalid', '续玩所需地图已不存在');

    let pending = pendingResumes.get(resumeId);
    if (!pending) {
        pending = { resumeId, seats: {}, createdAt: now, timer: null };
        pendingResumes.set(resumeId, pending);
    }
    // 同座位重复点击/重试：覆盖为该座位最新一次合法 claim（不和自己配对）
    pending.seats[playerId] = {
        ws,
        accountId: String(account.id),
        accountName: account.displayName || account.username || ('玩家' + playerId),
        payload,
        sealedCheckpoint,
        claimedAt: now
    };
    if (!pending.timer) {
        pending.timer = setTimeout(() => {
            const p = pendingResumes.get(resumeId);
            if (!p) return;
            pendingResumes.delete(resumeId);
            for (const pid of [1, 2]) {
                if (p.seats[pid]) send(p.seats[pid].ws, 'resume_error', {
                    resumeId,
                    code: 'resume_wait_timeout',
                    message: '等待对方确认超时；本机续玩存档仍保留，可稍后再次一起续玩'
                });
            }
        }, RESUME_CLAIM_WAIT_MS);
        if (pending.timer.unref) pending.timer.unref();
    }

    const s1 = pending.seats[1], s2 = pending.seats[2];
    if (!s1 || !s2) {
        send(ws, 'resume_waiting', {
            resumeId,
            playerId,
            mapName: payload.mapName,
            mode: payload.mode,
            round: payload.state.meta.round,
            currentPlayerId: payload.state.meta.currentPlayerId,
            seq: payload.state.meta.seq,
            expiresAt: payload.expiresAt,
            waitMs: RESUME_CLAIM_WAIT_MS,
            message: '已登记续玩，等待对方在大厅点击同一局的「继续上局」'
        });
        return;
    }

    // 双方都选了同一局：校验两份封包属于同一场对局且玩家/票据一致
    const p1 = s1.payload, p2 = s2.payload;
    const samePlayers = [1, 2].every(pid =>
        p1.players && p2.players && p1.players[pid] && p2.players[pid] &&
        String(p1.players[pid].accountId) === String(p2.players[pid].accountId));
    const sameTokens = [1, 2].every(pid => p1.tokens && p2.tokens && String(p1.tokens[pid]) === String(p2.tokens[pid]));
    if (p1.resumeId !== p2.resumeId || p1.mapName !== p2.mapName || p1.mode !== p2.mode || !samePlayers || !sameTokens) {
        clearPendingResume(resumeId);
        for (const seat of [s1, s2]) sendResumeError(seat.ws, 'resume_mismatch', '双方的续玩存档不是同一局，请重新选择同一份续玩记录', resumeId);
        return;
    }
    if (Number(p1.expiresAt) <= now || Number(p2.expiresAt) <= now) {
        clearPendingResume(resumeId);
        for (const seat of [s1, s2]) sendResumeError(seat.ws, 'resume_expired', '续玩存档已过期，请开始新对局', resumeId);
        return;
    }
    if (s1.ws === s2.ws) {
        clearPendingResume(resumeId);
        sendResumeError(s1.ws, 'resume_invalid', '同一连接不能同时占据两个座位', resumeId);
        return;
    }

    // 选择恢复源：旧房间仍活着则用其最新全量状态（最新权威进度）；否则取双方封包中 seq 较高者
    let oldRoom = null;
    for (const room of rooms.values()) {
        if (room.resumeId === resumeId && room.started && !room.finished && room.runtime &&
            room.runtime.enabled && room.match && !room.match.finished) {
            oldRoom = room;
            break;
        }
    }
    let chosen = null;
    try {
        if (oldRoom) {
            chosen = oldRoom.match.snapshot(true);
        } else {
            const a = p1.state, b = p2.state;
            chosen = (Number(a.meta.seq) || 0) >= (Number(b.meta.seq) || 0) ? a : b;
        }
    } catch (_) {
        clearPendingResume(resumeId);
        for (const seat of [s1, s2]) sendResumeError(seat.ws, 'resume_invalid', '恢复权威对局状态失败，请开始新对局', resumeId);
        return;
    }
    if (!chosen || !chosen.save || !chosen.meta || chosen.meta.finished) {
        clearPendingResume(resumeId);
        for (const seat of [s1, s2]) sendResumeError(seat.ws, 'match_finished', '这局对局已经结束，无法续玩', resumeId);
        return;
    }
    // 深拷贝快照，随后销毁旧房（销毁会释放旧 runtime）
    chosen = JSON.parse(JSON.stringify(chosen));
    const oldRoomId = oldRoom ? oldRoom.id : null;
    if (oldRoom) {
        try { destroyRoom(oldRoom, 'resumed'); } catch (err) { console.error('[resume] 清理旧房失败:', err.message); }
    }
    if (!canCreateAuthorityRoom()) {
        clearPendingResume(resumeId);
        for (const seat of [s1, s2]) sendResumeError(seat.ws, 'server_busy', '服务器繁忙（权威对局已满），请稍后再续玩', resumeId);
        return;
    }

    const newRoomId = generateRoomId();
    const resumePlayers = {
        1: { accountId: String(p1.players[1].accountId), username: p1.players[1].username || '', displayName: p1.players[1].displayName || p1.players[1].username || '玩家1' },
        2: { accountId: String(p1.players[2].accountId), username: p1.players[2].username || '', displayName: p1.players[2].displayName || p1.players[2].username || '玩家2' }
    };
    const room = {
        id: newRoomId,
        mapName: p1.mapName,
        mode: p1.mode === 'deployment' ? 'deployment' : 'standard',
        initialGold: (chosen.save && chosen.save.deploymentConfig && chosen.save.deploymentConfig.initialGold != null) ? chosen.save.deploymentConfig.initialGold : undefined,
        slots: { 1: s1.ws, 2: s2.ws },
        accounts: {
            1: { accountId: resumePlayers[1].accountId, accountName: resumePlayers[1].displayName },
            2: { accountId: resumePlayers[2].accountId, accountName: resumePlayers[2].displayName }
        },
        createdAt: Date.now(),
        lastState: null,
        graceTimer: null,
        notifyTimers: {},
        started: true,
        finished: false,
        resumed: true,
        pausedAt: null,
        resumeId,
        originRoomId: p1.originRoomId || oldRoomId || p1.roomId || null,
        resumeTokens: { 1: String(p1.tokens[1]), 2: String(p1.tokens[2]) },
        resumePlayers,
        resumeCreatedAt: Number(p1.createdAt) || Date.now(),
        resumeExpiresAt: Number(p1.expiresAt) || (Date.now() + ONLINE_RESUME_TTL_MS)
    };
    clearPendingResume(resumeId);
    rooms.set(room.id, room);
    clients.set(s1.ws, { roomId: room.id, playerId: 1, accountId: resumePlayers[1].accountId, accountName: resumePlayers[1].displayName });
    clients.set(s2.ws, { roomId: room.id, playerId: 2, accountId: resumePlayers[2].accountId, accountName: resumePlayers[2].displayName });

    room.runtime = createRoomRuntime(room, {
        send,
        log: (msg) => console.log(msg),
        onFinished: (r) => retireResumeId(r && r.resumeId)
    }, { resumeState: chosen });
    if (!room.runtime.enabled) {
        rooms.delete(room.id);
        clients.delete(s1.ws);
        clients.delete(s2.ws);
        for (const seat of [s1, s2]) sendResumeError(seat.ws, 'server_busy', '恢复权威对局失败（服务器繁忙），请稍后再试', resumeId);
        return;
    }

    const mapData = readMapData(room.mapName);
    const base = {
        roomId: room.id,
        mapName: room.mapName,
        mode: room.mode,
        initialGold: room.initialGold,
        mapData,
        resumed: true,
        resumeId,
        resumeMeta: {
            round: chosen.meta.round,
            currentPlayerId: chosen.meta.currentPlayerId,
            phase: chosen.meta.phase,
            seq: chosen.meta.seq
        },
        previousRoomId: oldRoomId || chosen.meta.roomId || null
    };
    send(s1.ws, 'game_start', Object.assign({}, base, { playerId: 1 }));
    send(s2.ws, 'game_start', Object.assign({}, base, { playerId: 2 }));
    room.runtime.start();
    broadcastRoomList();
    console.log(`[resume] 房间 ${room.id} 从续玩存档 ${resumeId} 恢复（seq=${chosen.meta.seq}, round=${chosen.meta.round}, ${room.mapName}/${room.mode}）`);
}

function handleResumeCancel(ws, data, account) {
    const resumeId = String((data && data.resumeId) || '');
    if (!resumeId) return;
    const p = pendingResumes.get(resumeId);
    if (!p) return;
    let removedPid = null;
    for (const pid of [1, 2]) {
        if (p.seats[pid] && p.seats[pid].ws === ws) {
            delete p.seats[pid];
            removedPid = pid;
        }
    }
    if (!removedPid) return;
    const otherPid = p.seats[1] ? 1 : (p.seats[2] ? 2 : null);
    if (otherPid) {
        send(p.seats[otherPid].ws, 'resume_cancelled', { resumeId, reason: 'partner_cancelled', message: '对方已取消续玩，本机存档已保留' });
    } else {
        clearPendingResume(resumeId);
    }
    send(ws, 'resume_cancelled', { resumeId, reason: 'self_cancelled', message: '已取消续玩等待' });
}

wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    console.log('[WS] 新连接');

    /** 从 WS 消息里取账号（客户端 _send 会自动在 payload.token 带令牌） */
    function messageAccount(msg, data) {
        try {
            const token = String(
                (msg && (msg.token || msg.accountToken)) ||
                (data && (data.token || data.accountToken)) || ''
            ).replace(/^Bearer\s+/i, '').trim();
            return token ? accounts.accountFromToken(token) : null;
        } catch (_) {
            return null;
        }
    }

    ws.on('message', (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            return;
        }

        // 客户端两种写法都有：{type,data:{...}} 与 {type, ...payload}（joinRoom/createRoom 走后者）
        const type = msg.type;
        const data = (msg.data && typeof msg.data === 'object') ? msg.data : msg;

        switch (type) {
            /* ── 大厅 ── */
            case 'request_room_list': {
                send(ws, 'room_list', { rooms: roomListSnapshot() });
                break;
            }

            case 'create_room': {
                const account = messageAccount(msg, data);
                if (!account) {
                    send(ws, 'error', { code: 'login_required', message: '请先登录账号后再进行在线对战' });
                    break;
                }
                const existing = clients.get(ws);
                if (existing && rooms.has(existing.roomId)) {
                    send(ws, 'error', { message: '你已在房间中' });
                    break;
                }
                const requested = data && data.mapName;
                const mode = data && data.mode === 'deployment' ? 'deployment' : 'standard';
                // 热座·在线测试：单账号双内部连接，仅排兵布阵；房间不进入公共大厅列表。
                // 热座随机地图不在服务器地图目录：客户端上传当前已生成地图（只用于该私有测试房）。
                const hotseatTest = !!(data && data.hotseatTest === true && mode === 'deployment');
                const rulesVersion = data && data.rulesVersion === '3.2' ? '3.2' : null;
                let developerPreset = null;
                if (account && account.isDeveloper === true && data && data.developerPreset && typeof data.developerPreset === 'object') {
                    const dc=['battle_armor','battle_medic','quick_action','charge_forward','japanese_apology','armor_piercing_edge','voodoo_doll','fire_attack','transcendent_awakening','war_spoils','astrology'];
                    const de=['rolling_connection','global_view','eternal_night','sunshine','light_possession','day_night_reversal','reinforcements','pray_for_rain','strong_wind','scorching_sun','duel_of_generals'];
                    const cards=Array.from(new Set((Array.isArray(data.developerPreset.cards)?data.developerPreset.cards:[]).filter(x=>dc.includes(x)))).slice(0,3);
                    const event=de.includes(data.developerPreset.event)?data.developerPreset.event:null;
                    if(cards.length||event) developerPreset={cards,event};
                }
                let hotseatMapData = null;
                if (hotseatTest) {
                    const md = data && data.hotseatMapData;
                    if (!md || typeof md !== 'object' || !Number.isInteger(md.width) || !Number.isInteger(md.height) || !Array.isArray(md.cells) || md.width < 1 || md.height < 1 || md.cells.length !== md.height || md.cells.some(row => !Array.isArray(row) || row.length !== md.width) || md.width * md.height > 20000) {
                        send(ws, 'error', { message: '热座在线测试地图数据无效' });
                        break;
                    }
                    hotseatMapData = md;
                }
                let mapName = hotseatTest ? String(requested || '热座测试地图') : (resolveMapPath(requested) ? path.basename(String(requested)) : null);
                if (!mapName) mapName = listMapFiles()[0] || null;
                if (!mapName) {
                    send(ws, 'error', { message: '服务器上没有可用地图' });
                    break;
                }
                // v3.1：只有房主建房时可设初始金币；服务端只认 512/1024（部署模式，默认512），不信任任意值。
                const initialGold = MatchConfig.normalizeRoomGold(mode, data && data.initialGold);
                removeWsFromPendingResumes(ws, 'self_switched');
                const displayName = account.displayName || account.username || '玩家1';
                const room = {
                    id: generateRoomId(),
                    mapName,
                    mode,
                    initialGold,
                    hotseatTest,
                    rulesVersion,
                    mercenaries: data.mercenaries === true && mode === "deployment",
                    developerPreset,
                    hotseatMapData,
                    slots: { 1: ws, 2: null },
                    accounts: { 1: { accountId: String(account.id), accountName: displayName }, 2: null },
                    createdAt: Date.now(),
                    lastState: null,
                    graceTimer: null,
                    notifyTimers: {},
                    started: false,
                    finished: false,
                    pausedAt: null,
                    resumeId: null,
                    originRoomId: null,
                    resumeTokens: null,
                    resumePlayers: null,
                    resumeCreatedAt: 0,
                    resumeExpiresAt: 0
                };
                rooms.set(room.id, room);
                clients.set(ws, { roomId: room.id, playerId: 1, accountId: account.id, accountName: displayName });
                send(ws, 'room_created', { roomId: room.id, playerId: 1, mapName, mode, initialGold, hotseatTest });
                broadcastRoomList();
                console.log(`[WS] 创建房间 ${room.id}（${mapName} / ${mode}）`);
                break;
            }

            case 'join_room': {
                const account = messageAccount(msg, data);
                if (!account) {
                    send(ws, 'error', { code: 'login_required', message: '请先登录账号后再进行在线对战' });
                    break;
                }
                const roomId = String((data && data.roomId) || '').trim().toUpperCase();
                const room = rooms.get(roomId);
                if (!room) {
                    send(ws, 'error', { message: '房间不存在或已解散' });
                    break;
                }
                if (room.slots[1] === ws) {
                    send(ws, 'error', { message: '不能加入自己创建的房间' });
                    break;
                }
                if (room.slots[2] && room.slots[2] !== ws && room.slots[2].readyState === 1) {
                    send(ws, 'error', { message: '房间已满' });
                    break;
                }
                if (room.finished) {
                    send(ws, 'error', { message: '该房间的对局已结束' });
                    break;
                }
                if (room.started) {
                    // 已开局房间不能再 join（否则会覆盖旧 runtime 并凭空重开一局）；
                    // 掉线/刷新走 reconnect，整局重开走大厅「继续上局」。
                    send(ws, 'error', { message: '该房间的对局已开始，请使用重连或大厅「继续上局」' });
                    break;
                }
                const prev = clients.get(ws);
                if (prev) detachClient(ws, 'leave');
                removeWsFromPendingResumes(ws, 'self_switched');

                // 联机防作弊：必须能建立服务端权威对局，不能退回客户端互信的转发模式
                if (!canCreateAuthorityRoom()) {
                    send(ws, 'error', { message: '服务器繁忙（权威对局已满），请稍后再试' });
                    break;
                }

                room.slots[2] = ws;
                const guestName = account.displayName || account.username || '玩家2';
                room.accounts[2] = { accountId: String(account.id), accountName: guestName };
                clients.set(ws, { roomId: room.id, playerId: 2, accountId: account.id, accountName: guestName });
                room.started = true;   // 开局后房间不再出现在大厅列表
                // 断线续玩身份：同一局稳定 resumeId + 每个座位独立 token；每次开局/续玩保持
                room.resumeId = resumeTicket.makeResumeId();
                room.originRoomId = room.id;
                room.resumeTokens = resumeTicket.makeResumeTokens();
                room.resumePlayers = {
                    1: {
                        accountId: String(room.accounts[1].accountId),
                        username: room.accounts[1].accountName || '',
                        displayName: room.accounts[1].accountName || '玩家1'
                    },
                    2: {
                        accountId: String(room.accounts[2].accountId),
                        username: room.accounts[2].accountName || '',
                        displayName: room.accounts[2].accountName || '玩家2'
                    }
                };
                room.resumeCreatedAt = Date.now();
                room.resumeExpiresAt = room.resumeCreatedAt + ONLINE_RESUME_TTL_MS;
                if (room.graceTimer) {
                    clearTimeout(room.graceTimer);
                    room.graceTimer = null;
                }

                send(ws, 'room_joined', { roomId: room.id, playerId: 2, mapName: room.mapName, mode: room.mode, initialGold: room.initialGold, hotseatTest: !!room.hotseatTest });

                // 先建权威对局，成功后才发 game_start；失败就拒绝加入，避免退回转发模式
                room.runtime = createRoomRuntime(room, {
                    send,
                    log: (msg) => console.log(msg),
                    onFinished: (r) => retireResumeId(r && r.resumeId)
                }, { initialGold: room.initialGold, hotseatTest: !!room.hotseatTest, rulesVersion: room.rulesVersion || null, developerPreset: room.developerPreset || null });
                if (!room.runtime.enabled) {
                    send(ws, 'error', { message: '该地图暂时无法建立权威对局，请稍后再试' });
                    send(room.slots[1], 'error', { message: '对手加入失败（权威对局创建失败），请重新等待' });
                    clients.delete(ws);
                    room.slots[2] = null;
                    room.started = false;
                    room.runtime = null;
                    broadcastRoomList();
                    break;
                }

                // [测试支持] 仅当测试显式设置 ONLINE_TEST_FORCE_HANDS 时，在开局快照前固定双方手牌
                // （供真实浏览器 E2E 稳定验证各类卡牌；正常运行环境不会设置该变量）
                if (process.env.ONLINE_TEST_FORCE_HANDS) {
                    try {
                        const hands = JSON.parse(process.env.ONLINE_TEST_FORCE_HANDS);
                        const cm = room.runtime.match && room.runtime.match.game && room.runtime.match.game.cardManager;
                        if (cm) {
                            if (Array.isArray(hands['1'])) cm.playerCards[1] = hands['1'].slice();
                            if (Array.isArray(hands['2'])) cm.playerCards[2] = hands['2'].slice();
                            if (process.env.ONLINE_TEST_FORCE_TEMP === '1') {
                                if (!cm.temporaryCards) cm.temporaryCards = { 1: [], 2: [] };
                                cm.temporaryCards[1] = ['light_possession_temp'];
                            }
                        }
                    } catch (err) {
                        console.warn('[test] ONLINE_TEST_FORCE_HANDS 解析失败:', err.message);
                    }
                }

                const mapData = room.hotseatTest ? room.hotseatMapData : readMapData(room.mapName);
                const base = { roomId: room.id, mapName: room.mapName, mode: room.mode, initialGold: room.initialGold, mapData, hotseatTest: !!room.hotseatTest };
                send(room.slots[1], 'game_start', { ...base, playerId: 1 });
                send(room.slots[2], 'game_start', { ...base, playerId: 2 });
                room.runtime.start();

                broadcastRoomList();
                console.log(`[WS] 玩家 2 加入房间 ${room.id} → 开局（${room.mapName} / ${room.mode}）［权威模式］`);
                break;
            }

            case 'leave_room': {
                detachClient(ws, 'leave');
                break;
            }

            /* ── 热座在线测试：双座位 loadout 注入后请云端回传完整权威快照 ── */
            case 'hotseat_test_resync': {
                const info = clients.get(ws);
                const room = info && rooms.get(info.roomId);
                if (!room || !room.hotseatTest || info.playerId !== 1 || !room.runtime || !room.runtime.enabled) { send(ws, 'error', { message: '仅热座在线测试房可请求同步' }); break; }
                room.runtime.sendSnapshot('hotseat_seed');
                break;
            }

            /* ── 服务端权威：客户端只发意图 ── */
            case 'loadout_preview': {
                const info = clients.get(ws);
                const room = info && rooms.get(info.roomId);
                if (room && room.slots[info.playerId] === ws) room.runtime?.previewLoadout?.(info.playerId, data.loadout);
                break;
            }
            case 'intent': {
                const info = clients.get(ws);
                const room = info && rooms.get(info.roomId);
                if (!room || !room.slots[info.playerId]) {
                    send(ws, 'error', { message: '尚未加入房间' });
                    break;
                }
                if (!room.runtime || !room.runtime.enabled) {
                    send(ws, 'intent_rejected', { code: 'no_authority', error: '该房间未启用权威模式' });
                    break;
                }
                if (room.finished) {
                    send(ws, 'intent_rejected', { code: 'game_finished', error: '对局已结束' });
                    break;
                }
                // 对局中一方掉线：暂停该局，拒绝另一方继续操作（静默回滚），等重连后恢复；
                // 这样断线检查点与恢复时的状态停在掉线附近，不会出现“对手离线时继续推进”的不一致。
                if (room.started && roomPlayers(room) < 2) {
                    let snap = null;
                    try { snap = room.runtime.match ? room.runtime.match.snapshotFor(info.playerId) : null; } catch (_) { snap = null; }
                    send(ws, 'intent_rejected', {
                        seq: room.runtime.match ? room.runtime.match.seq : 0,
                        code: 'opponent_disconnected',
                        error: '对手已断开连接，等待重连或回大厅续玩',
                        snapshot: snap
                    });
                    break;
                }
                const intent = (data && data.intent) || data;
                room.runtime.enqueue(info.playerId, intent);
                break;
            }

            /* ── 对局（旧协议：权威模式下不再转发客户端自算结果） ── */
            case 'game_op': {
                if (relayLegacyOp(ws, 'opponent_op', { op: data && data.op, opData: data && data.opData })) break;
                break;
            }

            case 'game_action': {
                relayLegacyOp(ws, 'opponent_action', { action: data && data.action });
                break;
            }

            case 'game_state_sync': {
                const info = clients.get(ws);
                const room = info && rooms.get(info.roomId);
                if (room && data && data.stateData) room.lastState = data.stateData;
                relayLegacyOp(ws, 'game_state_update', { stateData: data && data.stateData });
                break;
            }

            case 'prep_place': {
                relayLegacyOp(ws, 'prep_place', { unitData: data && data.unitData });
                break;
            }

            case 'prep_skip': {
                relayLegacyOp(ws, 'prep_skip', { stateData: data && data.stateData });
                break;
            }

            case 'turn_ack': {
                relayLegacyOp(ws, 'turn_ack', {});
                break;
            }

            case 'game_over': {
                const info = clients.get(ws);
                const room = info && rooms.get(info.roomId);
                if (room && room.runtime && room.runtime.enabled && info) {
                    // 权威房间：不信任客户端给的 winner，按“当前玩家投降”交给权威对局结算
                    room.runtime.enqueue(info.playerId, { type: 'surrender' });
                    break;
                }
                if (room) room.finished = true;
                relayLegacyOp(ws, 'game_over', { winner: data && data.winner });
                broadcastRoomList();
                break;
            }

            case 'reconnect': {
                const account = messageAccount(msg, data);
                if (!account) {
                    send(ws, 'error', { code: 'login_required', message: '请先登录账号后再进行在线对战' });
                    break;
                }
                const roomId = String((data && data.roomId) || '').trim().toUpperCase();
                const playerId = Number(data && data.playerId) === 2 ? 2 : 1;
                const room = rooms.get(roomId);
                if (!room) {
                    send(ws, 'error', { message: '房间不存在或已解散' });
                    break;
                }
                if (!room.started) {
                    send(ws, 'error', { message: '房间尚未开局，无法重连' });
                    break;
                }
                if (room.finished) {
                    send(ws, 'error', { message: '房间对局已结束，无法重连' });
                    break;
                }
                const seatAccount = room.accounts && room.accounts[playerId];
                if (seatAccount && String(seatAccount.accountId) !== String(account.id)) {
                    send(ws, 'error', { code: 'not_seat_owner', message: '无法重连：当前账号不是该座位的玩家' });
                    break;
                }
                const slot = room.slots[playerId];
                const prev = clients.get(ws);
                if (prev && prev.roomId !== room.id) detachClient(ws, 'leave');
                removeWsFromPendingResumes(ws, 'partner_disconnected');

                if (slot && slot !== ws) {
                    // 刷新/换设备：座位被新连接接管，旧连接直接踢掉
                    clients.delete(slot);
                    try { slot.terminate(); } catch { /* already closed */ }
                }
                room.slots[playerId] = ws;
                const seatName = account.displayName || account.username || ('玩家' + playerId);
                if (!room.accounts) room.accounts = { 1: null, 2: null };
                if (!room.accounts[playerId]) room.accounts[playerId] = { accountId: String(account.id), accountName: seatName };
                clients.set(ws, { roomId: room.id, playerId, accountId: account.id, accountName: seatName });
                room.pausedAt = null;
                if (room.graceTimer) {
                    clearTimeout(room.graceTimer);
                    room.graceTimer = null;
                }
                if (room.notifyTimers[playerId]) {
                    clearTimeout(room.notifyTimers[playerId]);
                    delete room.notifyTimers[playerId];
                }
                send(ws, 'reconnect_ok', { roomId: room.id, playerId, mapName: room.mapName, mode: room.mode });
                if (room.runtime && room.runtime.enabled) {
                    room.runtime.sendSnapshot('reconnect');
                    room.runtime.sendResumeCheckpoint('reconnect');
                }
                send(opponentOf(room, playerId), 'opponent_reconnected', { playerId, fromPlayer: playerId });
                if (room.lastState) {
                    send(ws, 'game_state_update', {
                        stateData: room.lastState,
                        fromPlayer: playerId === 1 ? 2 : 1
                    });
                }
                console.log(`[WS] 玩家 ${playerId} 重连房间 ${room.id}`);
                break;
            }

            /* ── 断线续玩：双方在大厅各自选择本机同一局续玩存档 → 配对恢复权威对局 ── */
            case 'resume_claim': {
                const account = messageAccount(msg, data);
                if (!account) {
                    send(ws, 'error', { code: 'login_required', message: '请先登录账号后再续玩在线对局' });
                    break;
                }
                handleResumeClaim(ws, data || {}, account);
                break;
            }

            case 'resume_cancel': {
                const account = messageAccount(msg, data);
                if (!account) break;
                handleResumeCancel(ws, data || {}, account);
                break;
            }

            /* ── 旧协议兼容 ── */
            case 'state_update': {
                const info = clients.get(ws);
                const room = info && rooms.get(info.roomId);
                if (room && data) room.lastState = data;
                relayToOpponent(ws, 'game_state_update', { stateData: data });
                break;
            }

            case 'player_action': {
                relayToOpponent(ws, 'opponent_action', { action: data });
                break;
            }

            case 'operation': {
                relayToOpponent(ws, 'opponent_op', { op: data && data.op, opData: data && data.opData });
                break;
            }

            default:
                console.log('[WS] 未知消息类型:', type);
        }
    });

    ws.on('close', () => {
        const info = clients.get(ws);
        if (info) console.log(`[WS] 玩家 ${info.playerId} 断开（房间 ${info.roomId}）`);
        detachClient(ws, 'disconnect');
    });

    ws.on('error', (err) => {
        console.error('[WS] 连接错误:', err.message);
    });
});

/* 心跳：清掉半开连接，避免房间被僵尸连接占着 */
const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
        if (ws.isAlive === false) {
            try { ws.terminate(); } catch { /* 忽略 */ }
            continue;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch { /* 忽略 */ }
    }
}, HEARTBEAT_MS);
if (heartbeat.unref) heartbeat.unref();
wss.on('close', () => clearInterval(heartbeat));

/* ─── 健康检查（部署与运维探活） ─── */
// 统一 API 请求体错误（非法 JSON/超过限额）：默认会回 HTML，前端拿不到原因
app.use((err, req, res, next) => {
    if (!err) return next();
    if (res.headersSent) return next(err);
    const isJsonError = err.type === 'entity.too.large' || err.type === 'entity.parse.failed';
    if (!isJsonError) return next(err);
    const status = err.type === 'entity.too.large' ? 413 : 400;
    const message = err.type === 'entity.too.large' ? '请求体太大（存档上限约 32MB）' : '请求体不是合法 JSON';
    if (String(req.path || '').startsWith('/api/')) {
        return res.status(status).json({ success: false, ok: false, error: message });
    }
    return res.status(status).type('text/plain').send(message);
});

app.get('/api/health', (req, res) => {
    let players = 0;
    for (const room of rooms.values()) players += roomPlayers(room);
    res.json({
        ok: true,
        uptime: Math.round(process.uptime()),
        rooms: rooms.size,
        players,
        maps: listMapFiles().length,
        authorityRooms: getActiveRoomCount(),
        ai: aiWorker.getStats()
    });
});

/* ─── 启动 ─── */
server.listen(PORT, () => {
    console.log('========================================');
    console.log('  War Piece Game Server');
    console.log('========================================');
    console.log();
    console.log(`  Server URL: http://localhost:${PORT}/start.html`);
    console.log(`  联机大厅  : http://localhost:${PORT}/start.html → 在线对战`);
    console.log(`  健康检查  : http://localhost:${PORT}/api/health`);
    console.log();
    console.log('  Press Ctrl+C to stop the server');
    console.log('========================================');
    // 预热常驻 AI worker：把 Python 导入成本放到启动阶段，AI 每一步只剩决策
    aiWorker.warmup().then(ok => console.log(ok ? '[AI] 常驻 worker 已预热' : '[AI] 常驻 worker 预热失败（将在首次请求回退）'));
});

for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
        try { aiWorker.close(); } catch (_) {}
        process.exit(0);
    });
}
