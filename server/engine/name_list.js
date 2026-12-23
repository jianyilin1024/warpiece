'use strict';
/**
 * 服务端名字表加载（与 /api/names 同一份 data/names.txt 格式）。
 * 在线权威端布阵创建单位时 NameManager 需要 nameList，否则会退回 `Unit-<时间戳>` 编号名。
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_NAMES = {
    male: ['John', 'James', 'William', 'Thomas', 'Charles'],
    female: ['Mary', 'Elizabeth', 'Sarah', 'Anne', 'Jane'],
    family: ['Smith', 'Johnson', 'Williams', 'Brown', 'Jones']
};

function parseNameList(text) {
    const result = { male: [], female: [], family: [] };
    let currentCategory = null;
    for (const raw of String(text || '').split('\n')) {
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
        if (!currentCategory) continue;
        const colonIdx = line.indexOf(':');
        const names = (colonIdx !== -1 ? line.substring(colonIdx + 1) : line)
            .split(',').map(n => n.trim()).filter(Boolean);
        result[currentCategory].push(...names);
    }
    return result;
}

function loadNameList(root) {
    const base = root || path.resolve(__dirname, '..', '..');
    try {
        const text = fs.readFileSync(path.join(base, 'data', 'names.txt'), 'utf8');
        const parsed = parseNameList(text);
        if (parsed.male.length && parsed.female.length && parsed.family.length) return parsed;
    } catch (_) { /* 使用默认表 */ }
    return JSON.parse(JSON.stringify(DEFAULT_NAMES));
}

module.exports = { loadNameList, parseNameList, DEFAULT_NAMES };
