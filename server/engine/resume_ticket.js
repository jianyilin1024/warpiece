/**
 * server/engine/resume_ticket.js — 在线断线续玩：服务端密封检查点（2026-12-19）
 *
 * 设计：
 *  - 服务端在每次成功意图/开局/重连生成**完整权威状态**（match.snapshot()，绝不是 snapshotFor 的过滤视图），
 *    用 AES-256-GCM + gzip 密封后随 resume_checkpoint 发给双方。
 *  - 客户端只把密文与续玩票据同步存到本机 localStorage；客户端读不到也改不了内容。
 *  - 双方再次开局时各自上传同一局密封包，服务端解封、校验账号/座位/token/TTL/规则版本后恢复。
 *  - 密钥：ONLINE_RESUME_SECRET 环境变量，否则在 accounts 数据目录生成/读取 online-resume-secret；
 *    重启/多实例需保持同一 data 目录（或配置同一 env）。
 */
'use strict';

const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = process.env.ACCOUNTS_DIR
    ? path.resolve(process.env.ACCOUNTS_DIR)
    : path.join(ROOT, 'data');
const SECRET_FILE = path.join(DATA_DIR, 'online-resume-secret');
const AAD = Buffer.from('warpiece.online-resume.v1', 'utf8');
const RULES_VERSION = '2026-12-19';
const TTL_MS = Number(process.env.ONLINE_RESUME_TTL_MS || 24 * 60 * 60 * 1000);
const MAX_SEALED_CHARS = 400000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;

let cachedKey = null;

function getKey() {
    if (cachedKey) return cachedKey;
    let secret = '';
    if (process.env.ONLINE_RESUME_SECRET) {
        secret = String(process.env.ONLINE_RESUME_SECRET);
    } else {
        try {
            if (fs.existsSync(SECRET_FILE)) secret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
            if (!secret) {
                secret = crypto.randomBytes(32).toString('hex');
                try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) { /* ignore */ }
                fs.writeFileSync(SECRET_FILE, secret, { encoding: 'utf8', mode: 0o600 });
            }
        } catch (err) {
            // 极端情况下退回进程内随机密钥：本次进程内可续玩，重启后旧包失效（会友好报 resume_invalid）
            secret = crypto.randomBytes(32).toString('hex');
        }
    }
    cachedKey = crypto.createHash('sha256').update('warpiece.online-resume.v1:' + secret).digest();
    return cachedKey;
}

function makeResumeId() {
    return 'rs_' + crypto.randomBytes(12).toString('base64url');
}

function makeResumeTokens() {
    return {
        1: crypto.randomBytes(24).toString('base64url'),
        2: crypto.randomBytes(24).toString('base64url')
    };
}

function sha256Hex(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
}

function checkpointHash(sealed) {
    return sha256Hex(String(sealed || ''));
}

/** 规范化状态哈希：只对 {save,meta} 的 JSON 字符串做 sha256（同一 state 对象比较） */
function stateHashOf(state) {
    return sha256Hex(JSON.stringify({ save: state.save, meta: state.meta }));
}

function sealCheckpoint(obj) {
    const text = JSON.stringify(obj);
    const gz = zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 6 });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(gz), cipher.final()]);
    const tag = cipher.getAuthTag();
    return 'v1.' + iv.toString('base64url') + '.' + tag.toString('base64url') + '.' + ciphertext.toString('base64url');
}

function openCheckpoint(sealed) {
    if (typeof sealed !== 'string' || sealed.length < 20 || sealed.length > MAX_SEALED_CHARS) {
        throw new Error('resume_invalid');
    }
    const parts = sealed.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('resume_invalid');
    try {
        const iv = Buffer.from(parts[1], 'base64url');
        const tag = Buffer.from(parts[2], 'base64url');
        const ciphertext = Buffer.from(parts[3], 'base64url');
        if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) throw new Error('resume_invalid');
        const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), iv);
        decipher.setAAD(AAD);
        decipher.setAuthTag(tag);
        const gz = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const raw = zlib.gunzipSync(gz, { maxOutputLength: MAX_JSON_BYTES });
        const obj = JSON.parse(raw.toString('utf8'));
        if (!obj || typeof obj !== 'object' || obj.v !== 1 || !obj.resumeId || !obj.tokens || !obj.players || !obj.state || !obj.state.save || !obj.state.meta) {
            throw new Error('resume_invalid');
        }
        if (obj.stateHash && obj.stateHash !== stateHashOf(obj.state)) throw new Error('resume_invalid');
        return obj;
    } catch (err) {
        if (err && err.message === 'resume_invalid') throw err;
        throw new Error('resume_invalid');
    }
}

/** 生成服务端检查点 payload（明文；仅服务端内存/封包内部，不直接下发） */
function buildPayload(opts) {
    const state = { save: opts.save, meta: opts.meta };
    return {
        v: 1,
        rulesVersion: RULES_VERSION,
        resumeId: opts.resumeId,
        roomId: opts.roomId,
        originRoomId: opts.originRoomId || opts.roomId,
        createdAt: opts.createdAt || Date.now(),
        issuedAt: Date.now(),
        expiresAt: opts.expiresAt || (Date.now() + TTL_MS),
        players: opts.players || {},
        tokens: opts.tokens || {},
        mapName: opts.mapName,
        mode: opts.mode,
        state,
        stateHash: stateHashOf(state)
    };
}

/** 校验解封后的续玩包是否可用于该账号/座位 */
function validateClaimPayload(payload, claim, accountId, now) {
    const t = Number.isFinite(now) ? now : Date.now();
    if (!payload || payload.rulesVersion !== RULES_VERSION) return { ok: false, code: 'resume_version' };
    if (!claim || payload.resumeId !== claim.resumeId) return { ok: false, code: 'resume_mismatch' };
    const pid = Number(claim.playerId) === 2 ? 2 : 1;
    const token = String(claim.resumeToken || '');
    const expected = payload.tokens && payload.tokens[pid];
    if (!expected || !token || token.length !== String(expected).length
        || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(String(expected)))) {
        return { ok: false, code: 'resume_not_participant' };
    }
    const player = payload.players && payload.players[pid];
    if (!player || String(player.accountId) !== String(accountId)) return { ok: false, code: 'resume_not_participant' };
    if (Number(payload.expiresAt) <= t) return { ok: false, code: 'resume_expired' };
    if (!payload.state || !payload.state.save || !payload.state.meta || payload.state.meta.finished) {
        return { ok: false, code: 'match_finished' };
    }
    if (!payload.stateHash || payload.stateHash !== stateHashOf(payload.state)) return { ok: false, code: 'resume_invalid' };
    return { ok: true, payload, playerId: pid };
}

module.exports = {
    RULES_VERSION,
    TTL_MS,
    makeResumeId,
    makeResumeTokens,
    sealCheckpoint,
    openCheckpoint,
    checkpointHash,
    stateHashOf,
    buildPayload,
    validateClaimPayload
};
