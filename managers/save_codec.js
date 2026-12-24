class SaveCodec {
    static CELL_TYPE_MAP = [
        { terrain: 'water', height: -2 },
        { terrain: 'water', height: -1 },
        { terrain: 'plains', height: -1 },
        { terrain: 'plains', height: 0 },
        { terrain: 'plains', height: 1 },
        { terrain: 'plains', height: 2 },
        { terrain: 'mountain', height: 1 },
        { terrain: 'mountain', height: 2 },
        { terrain: 'mountain', height: 3 }
    ];

    static CELL_TYPE_LETTERS = 'abcdefghi';

    static encode(saveData, format = 'compact') {
        try {
            if (saveData.type === 'map_editor_save') {
                const compact = this.mapToCompact(saveData);
                return JSON.stringify(compact);
            }
            const compact = this.toCompact(saveData);
            return JSON.stringify(compact);
        } catch (e) {
            console.error('编码存档失败:', e);
            throw e;
        }
    }

    static decode(encodedData, format = 'latest') {
        try {
            // 内容优先：看起来是 JSON 就按 JSON 解，不看扩展名提示（.txt 里也可能是 JSON）
            if (typeof encodedData === 'string' && /^\s*[\{\[]/.test(encodedData)) {
                format = 'latest';
            }
            if (format === 'latest') {
                const parsed = JSON.parse(encodedData);
                if (!parsed || typeof parsed !== 'object') {
                    throw new Error('无效的存档格式');
                }
                const _v = String(parsed._v || '');
                if (_v === '2.0' || _v === '3.0') {
                    if (parsed.type === 'map_editor_save') {
                        if (!this.validate(parsed, 'map_editor_save')) throw new Error('无效的地图存档内容（网格数据不完整）');
                        return this.mapFromCompact(parsed);
                    }
                    if (!this.validate(parsed, 'game_save')) throw new Error('无效的存档内容（网格数据不完整）');
                    return this.fromCompact(parsed);
                }
                // 兜底：有 type 字段且有效结构则视为 3.0
                if (parsed.type === 'map_editor_save' && parsed.w && parsed.h && parsed.g) {
                    console.warn('SaveCodec: _v 字段缺失/异常(%s)，按 v3.0 处理', _v);
                    return this.mapFromCompact(parsed);
                }
                // 展开格式（旧导出/手改文件）：validate 同时识别完整结构与地图结构
                if (this.validate(parsed, parsed.type === 'map_editor_save' ? 'map_editor_save' : 'game_save')) {
                    return parsed;
                }
                throw new Error('不支持的存档版本，请使用最新版本的游戏存档');
            }
            if (format === 'base64') {
                const binaryString = atob(encodedData);
                const bytes = new Uint8Array(binaryString.length);
                for (let i = 0; i < binaryString.length; i++) {
                    bytes[i] = binaryString.charCodeAt(i);
                }
                const asciiString = new TextDecoder().decode(bytes);
                const parsed = JSON.parse(asciiString);
                if (!parsed || typeof parsed !== 'object') {
                    throw new Error('无效的base64存档');
                }
                const _bv = String(parsed._v);
                if (_bv !== '2.0' && _bv !== '3.0') {
                    throw new Error('base64存档格式过旧，请使用最新版本重新保存');
                }
                if (parsed.type === 'map_editor_save') {
                    if (!this.validate(parsed, 'map_editor_save')) throw new Error('无效的地图存档内容（网格数据不完整）');
                    return this.mapFromCompact(parsed);
                }
                if (!this.validate(parsed, 'game_save')) throw new Error('无效的存档内容（网格数据不完整）');
                return this.fromCompact(parsed);
            }
            throw new Error('不支持的存档格式');
        } catch (e) {
            console.error('解码存档失败:', e);
            throw e;
        }
    }

    static detectFormat(data) {
        if (!data || typeof data !== 'string') return 'latest';
        const trimmed = data.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                const _dv = parsed && String(parsed._v);
                if (_dv === '2.0' || _dv === '3.0') {
                    return 'latest';
                }
            } catch (e) {}
        }
        if (trimmed.match(/^[A-Za-z0-9+/=\s]+$/)) return 'base64';
        return 'latest';
    }

    /**
     * 校验存档/地图数据。
     * 既能校验紧凑格式（带 _v），也能校验 fromCompact 展开后的对象
     * （此前只认 _v，导致 loadFromFile 解码后校验必然失败）
     */
    static validate(saveData, expectedType = null) {
        if (!saveData || typeof saveData !== 'object' || Array.isArray(saveData)) return false;
        const rawType = saveData.type;
        const compact = saveData._v !== undefined;
        if (compact) {
            const v = String(saveData._v || '');
            if (v !== '2.0' && v !== '3.0') return false;
            const w = Number(saveData.w), h = Number(saveData.h);
            if (!(w > 0 && h > 0) || typeof saveData.g !== 'string' || !saveData.g) return false;
            // RLE 解码后的格子数必须与宽高一致：截断/伪造的紧凑档不能靠 decodeGrid 静默补平原
            let rawGrid = '';
            try { rawGrid = v === '2.0' ? this.rleV2Decode(saveData.g) : this.rleDecode(saveData.g); } catch (_) { return false; }
            if (rawGrid.length !== w * h) return false;
            const type = rawType || 'game_save';
            if (type === 'map_editor_save') {
                if (expectedType && expectedType !== 'map_editor_save') return false;
                return true;
            }
            if (type !== 'game_save') return false;
            if (expectedType && expectedType !== 'game_save') return false;
            // 紧凑游戏档至少要有完整网格；{"_v":"3.0"} 这类残缺档不再放行
            return true;
        }
        const type = rawType || 'game_save';
        if (type === 'map_editor_save') {
            if (expectedType && expectedType !== 'map_editor_save') return false;
            return Array.isArray(saveData.cells);
        }
        if (type !== 'game_save') return false;
        if (expectedType && expectedType !== 'game_save') return false;
        return Array.isArray(saveData.pieces) && Array.isArray(saveData.grid);
    }

    static detectFormatFromFilename(filename) {
        // 不再按扩展名判定 base64：decode 会按内容自动识别
        return 'latest';
    }

    /**
     * 计算“同一张地图”的指纹（2026-12-21）：宽高 + 地形/高度序列的 FNV-1a 哈希。
     * 存档（game_save）与地图（map_editor_save）只要格子地形/高度一致即得到同一 signature；
     * 用于存档库按地图文件夹分组（多个存档共用同一张地图）、去重与匹配公共/本机地图。
     * 无法解析时返回 ''（调用方应跳过或单独归档）。
     */
    static mapSignature(compact) {
        if (!compact || typeof compact !== 'object' || typeof compact.g !== 'string') return '';
        const w = Number(compact.w), h = Number(compact.h);
        if (!(w > 0 && h > 0) || w * h > 250000) return '';
        let raw;
        try {
            raw = String(compact._v) === '2.0' ? this.rleV2Decode(compact.g) : this.rleDecode(compact.g);
        } catch (_) { return ''; }
        if (!raw || raw.length !== w * h) return '';
        let hash = 0x811c9dc5;
        for (let i = 0; i < raw.length; i++) {
            hash ^= (raw.charCodeAt(i) - 48) & 0xff;
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return 'm_' + w + 'x' + h + '_' + hash.toString(16).padStart(8, '0');
    }

    /**
     * 从存档/地图紧凑对象提取“可独立使用/导出”的地图紧凑对象（map_editor_save）。
     * 存档 → 只取地形/高度（不带单位，避免把对局单位当成地图预置单位）；
     * 地图 → 保留预置单位；可选 name 覆盖显示名。
     */
    static extractMapCompact(compact, name) {
        if (!compact || typeof compact !== 'object' || typeof compact.g !== 'string') return null;
        const w = Number(compact.w), h = Number(compact.h);
        if (!(w > 0 && h > 0)) return null;
        const out = {
            _v: String(compact._v || '3.0'),
            type: 'map_editor_save',
            n: String(name || compact.n || '地图'),
            w, h, g: compact.g
        };
        if (compact.type === 'map_editor_save' && Array.isArray(compact.u) && compact.u.length) {
            try { out.u = JSON.parse(JSON.stringify(compact.u)); } catch (_) { /* ignore */ }
        }
        return out;
    }

    /* ──────── 混合 RLE ────────
     * 自描述编码：第一个字母决定模式
     *   a-i (0-8): 字母=地形类型，后续数字=重复次数（v3.0风格）
     *     d     → 1个平原     d5    → 5个平原     d1500 → 1500个平原
     *   j-z (10-26): 字母=重复次数，后续1个数字=地形类型（v2.0风格）
     *     j3    → 10个3类地   t3    → 20个3类地   z3    → 26个3类地
     * 编码器对每段自动选择最短方案
     */
    static _TYPE_LETTERS = 'abcdefghi';
    static _COUNT_LETTERS = 'jklmnopqrstuvwxyz';

    static _typeToLetter(idx) { return this._TYPE_LETTERS[idx] || 'd'; }
    static _letterToType(letter) {
        const i = this._TYPE_LETTERS.indexOf(letter);
        return i >= 0 ? i : 3;
    }
    static _countToLetter(n) { return this._COUNT_LETTERS[n - 10]; }
    static _letterToCount(letter) { return 10 + this._COUNT_LETTERS.indexOf(letter); }

    static rleEncode(indicesStr) {
        if (!indicesStr) return '';
        let result = '';
        let i = 0;
        while (i < indicesStr.length) {
            const digit = indicesStr[i];
            const type = parseInt(digit);
            let count = 1;
            while (i + count < indicesStr.length && indicesStr[i + count] === digit) count++;

            // 对每个连续段选择最短编码
            if (count === 1) {
                // 1个：直接输出类型字母
                result += this._typeToLetter(type);
            } else if (count <= 9) {
                // 2-9个：类型字母+数字 (2字)
                result += this._typeToLetter(type) + count;
            } else if (count <= 26) {
                // 10-26个：比较两种方案
                const v2way = this._countToLetter(count) + digit;    // 2字
                const v3way = this._typeToLetter(type) + count;      // 3字
                result += v2way.length <= v3way.length ? v2way : v3way;
            } else {
                // >26个：只能用类型字母+数字
                result += this._typeToLetter(type) + count;
            }
            i += count;
        }
        return result;
    }

    static rleDecode(str) {
        if (!str) return '';
        let result = '';
        let i = 0;
        while (i < str.length) {
            const c = str[i];
            // 判断是类型字母(a-i)还是计数字母(j-z)
            const typeIdx = this._TYPE_LETTERS.indexOf(c);
            if (typeIdx >= 0) {
                // 类型字母模式：后面跟可选数字表示重复次数
                i++;
                let countStr = '';
                while (i < str.length && str[i] >= '0' && str[i] <= '9') {
                    countStr += str[i];
                    i++;
                }
                const count = countStr ? parseInt(countStr) : 1;
                result += typeIdx.toString().repeat(count);
            } else {
                // 计数字母模式(j-z)：后面跟1个数字表示地形类型
                const count = this._letterToCount(c);
                i++;
                const typeDigit = str[i];
                if (typeDigit && typeDigit >= '0' && typeDigit <= '8') {
                    result += typeDigit.repeat(count);
                }
                i++;
            }
        }
        return result;
    }

    /* ──────── v2.0 RLE (旧版，仅用于解码旧存档) ──────── */
    static rleV2Decode(str) {
        let result = '';
        let i = 0;
        while (i < str.length) {
            const code = str.charCodeAt(i);
            if (code >= 97 && code <= 122) {
                const count = code - 96;
                const ch = str[i + 1];
                if (ch !== undefined) {
                    result += ch.repeat(count);
                    i += 2;
                    continue;
                }
            }
            result += str[i];
            i++;
        }
        return result;
    }

    static encodeGrid(gridData, width, height) {
        const indices = [];
        for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
                const cell = gridData[row] && gridData[row][col];
                if (!cell || cell.terrainType === undefined) {
                    indices.push(3);
                    continue;
                }
                const idx = this.CELL_TYPE_MAP.findIndex(
                    c => c.terrain === cell.terrainType && c.height === cell.height
                );
                indices.push(idx >= 0 ? idx : 3);
            }
        }
        return this.rleEncode(indices.join(''));
    }

    static decodeGrid(encoded, width, height, version = '3.0') {
        const raw = version === '2.0' ? this.rleV2Decode(encoded) : this.rleDecode(encoded);
        const grid = [];
        let pos = 0;
        for (let row = 0; row < height; row++) {
            grid[row] = [];
            for (let col = 0; col < width; col++) {
                const ci = parseInt(raw[pos++] || '3');
                const ct = this.CELL_TYPE_MAP[ci] || this.CELL_TYPE_MAP[3];
                grid[row][col] = {
                    terrainType: ct.terrain,
                    height: ct.height,
                    states: []
                };
            }
        }
        return grid;
    }

    /* ──────── 单位序列化（短键名） ──────── */

    static PIECE_SHORT_KEYS = {
        i: 'id', n: 'name', p: 'player', r: 'row', c: 'col', t: 'type',
        h: 'health', m: 'maxHealth', s: 'moveSpeed', a: 'attackPower',
        g: 'attackRange', d: 'direction', e: 'height',
        mt: 'movesThisTurn', at: 'attacksThisTurn',
        lm: 'lastTurnMoves', la: 'lastTurnAttacks',
        tm: 'totalMoves', ta: 'totalAttacks',
        dd: 'damageDealt', dt: 'damageTaken',
        fs: 'formationStatus', pf: 'proficiency',
        ar: 'armor', th: 'tempHealth', sm: 'shieldMode',
        st: 'statuses', oc: 'occupiedCells', id: 'isDead',
        fm: 'formations',
        tfs: 'turnStartFormationStatus', tfm: 'turnStartFormations',
        al: 'autoAttackRangeLock',
        cm: 'cavalryMode',
        bm: 'ballistaHasMovedThisTurn', ba: 'ballistaHasAttackedThisTurn',
        bf: 'ballistaAnimationFrame', bc: 'ballistaAttackCooldown',
        bd: 'ballistaCurrentCooldown', cr: 'crossbowRotation',
        bp: 'ballistaSpacePressedThisTurn', bs: 'ballistaState',
        lc: 'lastCombatRound',
        em: 'extraMoves', ta2: 'tempHealthArmor',
        sh: 'shield',
        ea: 'elephantHasAttackedThisTurn', er: 'elephantHasRangedAttackedThisTurn',
        pen: 'armorPenetration', am: 'attackMode', sb: 'shieldBroken', ha: 'hasAttacked', ast: 'attackedShieldThisTurn',
        cb: 'crossbowmanState', cp: 'crossbowmanSpacePressedThisTurn',
        hc: 'healerCurrentCooldown', mc: 'mageCurrentCooldown'
    };

    static PIECE_LONG_KEYS = {};
    static {
        for (const [short, long] of Object.entries(this.PIECE_SHORT_KEYS)) {
            this.PIECE_LONG_KEYS[long] = short;
        }
    }

    static serializePieceCompact(piece) {
        // PIECE_SHORT_KEYS 是「短键 → 长键」映射；写入时用长键名，读取端也用长键名
        const pk = this.PIECE_SHORT_KEYS;
        const d = {};
        d[pk.i] = piece.id;
        d[pk.p] = piece.player;
        d[pk.r] = piece.row;
        d[pk.c] = piece.col;
        d[pk.t] = piece.type;

        if (piece.name) d[pk.n] = piece.name;
        if (piece.health !== undefined && piece.health !== piece.maxHealth) d[pk.h] = piece.health;
        if (piece.maxHealth !== undefined) d[pk.m] = piece.maxHealth;
        if (piece.moveSpeed !== undefined) d[pk.s] = piece.moveSpeed;
        if (piece.attackPower !== undefined) d[pk.a] = piece.attackPower;
        if (piece.attackRange !== undefined) d[pk.g] = piece.attackRange;
        if (piece.direction && piece.direction !== 'right') d[pk.d] = piece.direction;
        if (piece.height) d[pk.e] = piece.height;
        if (piece.movesThisTurn) d[pk.mt] = piece.movesThisTurn;
        if (piece.attacksThisTurn) d[pk.at] = piece.attacksThisTurn;
        if (piece.lastTurnMoves) d[pk.lm] = piece.lastTurnMoves;
        if (piece.lastTurnAttacks) d[pk.la] = piece.lastTurnAttacks;
        if (piece.totalMoves) d[pk.tm] = piece.totalMoves;
        if (piece.totalAttacks) d[pk.ta] = piece.totalAttacks;
        if (piece.damageDealt) d[pk.dd] = piece.damageDealt;
        if (piece.damageTaken) d[pk.dt] = piece.damageTaken;
        if (piece.formationStatus) d[pk.fs] = piece.formationStatus;
        if (piece.turnStartFormationStatus) d[pk.tfs] = piece.turnStartFormationStatus;
        const turnStartFormations = piece.turnStartFormations instanceof Map
            ? Array.from(piece.turnStartFormations.entries())
            : (Array.isArray(piece.turnStartFormations) ? piece.turnStartFormations : []);
        if (turnStartFormations.length > 0) d[pk.tfm] = turnStartFormations;
        if (piece.autoAttackRangeLock) d[pk.al] = piece.autoAttackRangeLock;
        if (piece.proficiency) d[pk.pf] = piece.proficiency;
        if (piece.armor) d[pk.ar] = { v: piece.armor.value, d: piece.armor.durability, md: piece.maxArmorDurability != null ? piece.maxArmorDurability : piece.armor.durability };
        if (piece.tempHealth) d[pk.th] = piece.tempHealth;
        if (piece.tempHealthArmor) d[pk.ta2] = piece.tempHealthArmor;
        if (piece.extraMoves) d[pk.em] = piece.extraMoves;
        if (piece.shield && piece.shield.health !== undefined) {
            const sh = { h: piece.shield.health };
            if (piece.shield.maxHealth != null) sh.mh = piece.shield.maxHealth;
            if (piece.shield.armor != null) sh.ar = piece.shield.armor;
            if (piece.shield.durability != null && Number.isFinite(piece.shield.durability)) sh.d = piece.shield.durability;
            d[pk.sh] = sh;
        }
        if (piece.shieldMode && piece.shieldMode !== 'raised') d[pk.sm] = piece.shieldMode;
        if (piece.shieldBroken) d[pk.sb] = true;
        if (piece.armorPenetration !== undefined) d[pk.pen] = piece.armorPenetration;
        if (piece.attackMode && piece.attackMode !== 'normal') d[pk.am] = piece.attackMode;
        if (piece.hasAttacked) d[pk.ha] = true;
        if (piece.attackedShieldThisTurn) d[pk.ast] = true;
        // 入参既可能是 Unit（Map），也可能是 SaveManager.serializePiece 产出的普通对象（Array）
        const statuses = piece.statuses instanceof Map
            ? Array.from(piece.statuses.entries())
            : (Array.isArray(piece.statuses) ? piece.statuses : []);
        // 空状态也要写：否则新 Unit() 构造器会重新注入兵种默认状态（读档后状态“复活”）
        if (piece.statuses instanceof Map || Array.isArray(piece.statuses)) d[pk.st] = statuses;
        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            d[pk.oc] = piece.occupiedCells.map(c => ({ r: c.row, c: c.col }));
        }
        if (piece.isDead) d[pk.id] = true;
        const formations = piece.formations instanceof Map
            ? Array.from(piece.formations.entries())
            : (Array.isArray(piece.formations) ? piece.formations : []);
        if (formations.length > 0) d[pk.fm] = formations;

        if (piece.type === 'cavalry' && piece.cavalryMode === 'archer') d[pk.cm] = 'archer';

        if (piece.type === 'ballista') {
            if (piece.ballistaHasMovedThisTurn) d[pk.bm] = true;
            if (piece.ballistaHasAttackedThisTurn) d[pk.ba] = true;
            if (piece.ballistaSpacePressedThisTurn) d[pk.bp] = true;
            if (piece.ballistaState !== undefined && piece.ballistaState !== 0) d[pk.bs] = piece.ballistaState;
            if (piece.ballistaAnimationFrame) d[pk.bf] = piece.ballistaAnimationFrame;
            if (piece.ballistaAttackCooldown && piece.ballistaAttackCooldown !== 3) d[pk.bc] = piece.ballistaAttackCooldown;
            if (piece.ballistaCurrentCooldown) d[pk.bd] = piece.ballistaCurrentCooldown;
            if (piece.crossbowRotation) d[pk.cr] = piece.crossbowRotation;
        }

        if ((piece.type === 'mage' || piece.type === 'healer') && piece.lastCombatRound) {
            d[pk.lc] = piece.lastCombatRound;
        }
        if (piece.type === 'mage' && piece.mageCurrentCooldown) d[pk.mc] = piece.mageCurrentCooldown;
        if (piece.type === 'healer' && piece.healerCurrentCooldown) d[pk.hc] = piece.healerCurrentCooldown;
        if (piece.type === 'crossbowman') {
            if (piece.crossbowmanState) d[pk.cb] = piece.crossbowmanState;
            if (piece.crossbowmanSpacePressedThisTurn) d[pk.cp] = true;
        }

        if (piece.type === 'elephant_warrior') {
            if (piece.elephantHasAttackedThisTurn) d[pk.ea] = true;
            if (piece.elephantHasRangedAttackedThisTurn) d[pk.er] = true;
        }

        return d;
    }

    static deserializePieceCompact(d) {
        const lk = this.PIECE_SHORT_KEYS;
        const piece = new Unit(d[lk.p], d[lk.r], d[lk.c], d[lk.t]);
        piece.id = d[lk.i];
        if (d[lk.n] !== undefined) piece.name = d[lk.n];
        if (d[lk.h] !== undefined) piece.health = d[lk.h];
        if (d[lk.m] !== undefined) piece.maxHealth = d[lk.m];
        if (d[lk.s] !== undefined) piece.moveSpeed = d[lk.s];
        if (d[lk.a] !== undefined) piece.attackPower = d[lk.a];
        if (d[lk.g] !== undefined) piece.attackRange = d[lk.g];
        if (d[lk.d] !== undefined) piece.direction = d[lk.d];
        if (d[lk.e] !== undefined) piece.height = d[lk.e];
        if (d[lk.mt] !== undefined) piece.movesThisTurn = d[lk.mt];
        if (d[lk.at] !== undefined) piece.attacksThisTurn = d[lk.at];
        if (d[lk.lm] !== undefined) piece.lastTurnMoves = d[lk.lm];
        if (d[lk.la] !== undefined) piece.lastTurnAttacks = d[lk.la];
        if (d[lk.tm] !== undefined) piece.totalMoves = d[lk.tm];
        if (d[lk.ta] !== undefined) piece.totalAttacks = d[lk.ta];
        if (d[lk.dd] !== undefined) piece.damageDealt = d[lk.dd];
        if (d[lk.dt] !== undefined) piece.damageTaken = d[lk.dt];
        if (d[lk.fs] !== undefined) piece.formationStatus = d[lk.fs];
        if (d[lk.tfs] !== undefined) piece.turnStartFormationStatus = d[lk.tfs];
        if (d[lk.tfm] !== undefined) piece.turnStartFormations = new Map(d[lk.tfm]);
        if (d[lk.al] !== undefined) piece.autoAttackRangeLock = JSON.parse(JSON.stringify(d[lk.al]));
        if (d[lk.pf] !== undefined) piece.proficiency = d[lk.pf];
        if (d[lk.ar] !== undefined) {
            piece.armor = { value: d[lk.ar].v, durability: d[lk.ar].d };
            piece.maxArmorDurability = d[lk.ar].md != null ? d[lk.ar].md : d[lk.ar].d;
        }
        if (d[lk.th] !== undefined) piece.tempHealth = d[lk.th];
        if (d[lk.ta2] !== undefined) piece.tempHealthArmor = d[lk.ta2];
        if (d[lk.em] !== undefined) piece.extraMoves = d[lk.em];
        if (d[lk.sh] !== undefined) {
            piece.shield = {
                health: d[lk.sh].h,
                maxHealth: d[lk.sh].mh != null ? d[lk.sh].mh : 16,
                armor: d[lk.sh].ar != null ? d[lk.sh].ar : 6,
                durability: d[lk.sh].d != null ? d[lk.sh].d : Infinity
            };
        }
        if (d[lk.sm] !== undefined) piece.shieldMode = d[lk.sm];
        if (d[lk.sb]) piece.shieldBroken = true;
        if (d[lk.pen] !== undefined) piece.armorPenetration = d[lk.pen];
        if (d[lk.am] !== undefined) piece.attackMode = d[lk.am];
        if (d[lk.ha]) piece.hasAttacked = true;
        if (d[lk.ast]) piece.attackedShieldThisTurn = true;
        if (d[lk.st] !== undefined) piece.statuses = new Map(d[lk.st]);
        if (d[lk.oc] !== undefined) piece.occupiedCells = d[lk.oc].map(c => ({ row: c.r, col: c.c }));
        // 象兵两格兜底：紧凑存档未写 oc（旧档/只剩 1 格）时按朝向补全
        if (piece.type === 'elephant_warrior' && (!piece.occupiedCells || piece.occupiedCells.length < 2)) {
            const dir = piece.direction || (piece.player === 2 ? 'left' : 'right');
            const off = { right: [0, 1], left: [0, -1], up: [-1, 0], down: [1, 0],
                'up-left': [-1, -1], 'up-right': [-1, 1], 'down-left': [1, -1], 'down-right': [1, 1] }[dir] || [0, 1];
            piece.occupiedCells = [{ row: piece.row, col: piece.col },
                { row: piece.row + off[0], col: piece.col + off[1] }];
            piece.direction = dir;
        }
        if (d[lk.id] !== undefined) piece.isDead = d[lk.id];
        if (d[lk.fm] !== undefined) piece.formations = new Map(d[lk.fm]);

        if (piece.type === 'cavalry' && d[lk.cm] === 'archer') piece.cavalryMode = 'archer';

        if (piece.type === 'ballista') {
            if (d[lk.bm]) piece.ballistaHasMovedThisTurn = true;
            if (d[lk.ba]) piece.ballistaHasAttackedThisTurn = true;
            if (d[lk.bp]) piece.ballistaSpacePressedThisTurn = true;
            if (d[lk.bs] !== undefined) piece.ballistaState = d[lk.bs];
            if (d[lk.bf]) piece.ballistaAnimationFrame = d[lk.bf];
            if (d[lk.bc]) piece.ballistaAttackCooldown = d[lk.bc];
            if (d[lk.bd]) piece.ballistaCurrentCooldown = d[lk.bd];
            if (d[lk.cr]) piece.crossbowRotation = d[lk.cr];
        }

        if ((piece.type === 'mage' || piece.type === 'healer') && d[lk.lc] !== undefined) {
            piece.lastCombatRound = d[lk.lc];
        }
        if (piece.type === 'mage' && d[lk.mc] !== undefined) piece.mageCurrentCooldown = d[lk.mc];
        if (piece.type === 'healer' && d[lk.hc] !== undefined) piece.healerCurrentCooldown = d[lk.hc];
        if (piece.type === 'crossbowman') {
            if (d[lk.cb] !== undefined) piece.crossbowmanState = d[lk.cb];
            if (d[lk.cp]) piece.crossbowmanSpacePressedThisTurn = true;
        }

        if (piece.type === 'elephant_warrior') {
            if (d[lk.ea]) piece.elephantHasAttackedThisTurn = true;
            if (d[lk.er]) piece.elephantHasRangedAttackedThisTurn = true;
        }

        return piece;
    }

    /* ──────── 完整存档转换 ──────── */

    static toCompact(saveData) {
        const c = { _v: '3.0', type: saveData.type || 'game_save' };

        c.g = this.encodeGrid(saveData.grid || [], saveData.gridSizeX || 50, saveData.gridSizeY || 30);
        c.w = saveData.gridSizeX || 50;
        c.h = saveData.gridSizeY || 30;

        if (saveData.name) c.n = saveData.name;
        // 2026-12-21：记录存档所用地图名称（mn = map name），存档库文件夹可按地图名展示/归档；
        // 旧存档没有该字段时仍可正常读取（按内嵌地形指纹分组）。
        if (saveData.mapName) c.mn = String(saveData.mapName).slice(0, 120);
        if (saveData.gameMode && saveData.gameMode !== 'standard') c.m = saveData.gameMode;
        if (saveData.gameModeType) c.gt = saveData.gameModeType;
        if (saveData.aiPlayerId != null) c.aip = saveData.aiPlayerId;
        if (saveData.aiVersusAi) c.ava = true;
        if (saveData.currentPlayer && saveData.currentPlayer !== 1) c.cp = saveData.currentPlayer;
        if (saveData.roundNumber && saveData.roundNumber !== 1) c.rn = saveData.roundNumber;
        if (saveData.isDaytime === false) c.dt = false;
        if (saveData.isPreparationPhase) c.pp = true;
        if (saveData.preparationPhasePlayer && saveData.preparationPhasePlayer !== 1) c.ppp = saveData.preparationPhasePlayer;
        if (saveData.player1PreparationComplete) c.p1c = true;
        if (saveData.player2PreparationComplete) c.p2c = true;

        if (saveData.pieces && saveData.pieces.length > 0) {
            c.p = saveData.pieces.map(p => this.serializePieceCompact(p));
        }

        if (saveData.playerStats) {
            c.ps = {};
            for (const pid of [1, 2]) {
                const st = saveData.playerStats[pid];
                if (st) {
                    const ps = {};
                    // 0 也是合法且关键的值（P1 花光 AP 后读档不能凭空回到 8）
                    if (st.actionPoints !== undefined) ps.ap = st.actionPoints;
                    if (st.gold !== undefined && st.gold !== 32) ps.g = st.gold;
                    if (st.trainingPoints !== undefined && st.trainingPoints !== 0) ps.tp = st.trainingPoints;
                    if (st.restAndRecoverTurns) ps.rr = st.restAndRecoverTurns;
                    if (Object.keys(ps).length > 0) c.ps[pid] = ps;
                }
            }
            if (Object.keys(c.ps).length === 0) delete c.ps;
        }

        if (saveData.bases) {
            c.b = {};
            for (const pid of [1, 2]) {
                const base = saveData.bases[pid];
                if (base) {
                    const b = {
                        h: base.health, l: base.level,
                        cr: base.centerRow, cc: base.centerCol
                    };
                    if (base.maxHealth) b.mh = base.maxHealth;
                    if (base.maxLevel != null) b.ml = base.maxLevel;
                    if (base.isUpgrading) b.iu = true;
                    if (base.upgradeTurnsRemaining) b.ur = base.upgradeTurnsRemaining;
                    if (base.unitLimit != null && base.unitLimit !== 32) b.ul = base.unitLimit;
                    if (base.flattenedHeight != null) b.fh = base.flattenedHeight;
                    if (base.armor) b.ar = { v: base.armor.value, d: base.armor.durability };
                    // 升级加成必须一起存，否则读档后大营等级还在、加成却丢了
                    if (base.actionPointBonus) b.ab = base.actionPointBonus;
                    // 真实字段 trainingCampBonus；旧键 tb 继续读取以兼容旧存档
                    if (base.trainingCampBonus || base.trainingPointBonus) b.tb = base.trainingCampBonus || base.trainingPointBonus;
                    if (base.unitLimitBonus) b.ub = base.unitLimitBonus;
                    c.b[pid] = b;
                }
            }
        }

        if (saveData.trainingCamps && Object.keys(saveData.trainingCamps).length > 0) {
            c.tc = {};
            for (const [key, camp] of Object.entries(saveData.trainingCamps)) {
                c.tc[key] = {
                    id: camp.id, p: camp.player, cr: camp.centerRow, cc: camp.centerCol,
                    h: camp.health, mh: camp.maxHealth
                };
            }
        }

        if (saveData.campfires && Object.keys(saveData.campfires).length > 0) {
            c.cf = {};
            for (const [key, cf] of Object.entries(saveData.campfires)) {
                c.cf[key] = {
                    id: cf.id, p: cf.player, r: cf.row, col: cf.col,
                    h: cf.health, mh: cf.maxHealth, vr: cf.visionRange
                };
            }
        }

        if (saveData.cards) {
            c.cd = {};
            for (const pid of [1, 2]) {
                const cards = saveData.cards[pid];
                if (cards && cards.length > 0) c.cd[pid] = cards;
            }
            if (Object.keys(c.cd).length === 0) delete c.cd;
        }

        if (saveData.cardPool && saveData.cardPool.length > 0) c.cp2 = saveData.cardPool;

        if (saveData.cardStates) {
            c.cs = {};
            if (saveData.cardStates.hasDrawnCard) c.cs.hd = true;
            if (saveData.cardStates.temporaryCards) {
                const tc = {};
                for (const pid of [1, 2]) {
                    const cards = saveData.cardStates.temporaryCards[pid];
                    if (cards && cards.length > 0) tc[pid] = cards;
                }
                if (Object.keys(tc).length > 0) c.cs.tc = tc;
            }
            if (saveData.cardStates.tacticPools) {
                c.cs.tp = {
                    1: Array.isArray(saveData.cardStates.tacticPools[1]) ? saveData.cardStates.tacticPools[1] : [],
                    2: Array.isArray(saveData.cardStates.tacticPools[2]) ? saveData.cardStates.tacticPools[2] : []
                };
            }
            if (Object.keys(c.cs).length === 0) delete c.cs;
        }

        if (saveData.usedNames && saveData.usedNames.length > 0) c.un = saveData.usedNames;

        if (saveData.fogOfWar) c.fw = saveData.fogOfWar;
        if (saveData.formationStates) c.fs = saveData.formationStates;

        // 天气/夜战卡造成的强制昼夜（原先存在 TurnManager.getSaveData 里但从未被写入存档）
        if (saveData.forcedNightUntilRound) c.fn = saveData.forcedNightUntilRound;
        if (saveData.forcedDayUntilRound) c.fd = saveData.forcedDayUntilRound;

        if (saveData.actionPointIncrement) c.ai = saveData.actionPointIncrement;
        if (saveData.deploymentConfig) c.dc = saveData.deploymentConfig;
        if (saveData.pieceMoves && Object.keys(saveData.pieceMoves).length > 0) c.pm = saveData.pieceMoves;
        if (saveData.movedPieces && saveData.movedPieces.length > 0) c.mp = saveData.movedPieces;
        if (saveData.hasMovedPiece) c.hm = true;
        // 运行态（回合限次、卡牌持续效果、管理器集合）：纯 JSON，直接随紧凑档保存
        if (saveData.runtime) c.rt = saveData.runtime;

        return c;
    }

    static fromCompact(c) {
        if (!c || (c._v !== '2.0' && c._v !== '3.0')) return c;

        const gridVersion = c._v || '3.0';
        const saveData = {
            type: c.type || 'game_save',
            version: '1.0',
            timestamp: Date.now(),
            name: c.n || '',
            mapName: c.mn || '',
            gameMode: c.m || 'standard',
            gameModeType: c.gt || null,
            aiPlayerId: c.aip !== undefined ? c.aip : null,
            aiVersusAi: !!c.ava,
            gridSizeX: c.w || 50,
            gridSizeY: c.h || 30,
            currentPlayer: c.cp || 1,
            roundNumber: c.rn || 1,
            isDaytime: c.dt !== false,
            isPreparationPhase: c.pp || false,
            preparationPhasePlayer: c.ppp || 1,
            player1PreparationComplete: c.p1c || false,
            player2PreparationComplete: c.p2c || false,
            grid: this.decodeGrid(c.g, c.w || 50, c.h || 30, gridVersion),
            pieces: (c.p || []).map(d => this.deserializePieceCompact(d)),
            bases: {},
            trainingCamps: {},
            campfires: {},
            playerStats: {},
            cards: c.cd || { 1: [], 2: [] },
            cardPool: c.cp2 || [],
            cardStates: {},
            fogOfWar: c.fw || null,
            formationStates: c.fs || null,
            usedNames: c.un || [],
            runtime: c.rt || null
        };

        for (const pid of [1, 2]) {
            const st = c.ps && c.ps[pid] ? c.ps[pid] : {};
            saveData.playerStats[pid] = {
                actionPoints: st.ap !== undefined ? st.ap : (pid === 1 ? 8 : 0),
                gold: st.g !== undefined ? st.g : 32,
                trainingPoints: st.tp !== undefined ? st.tp : 0,
                restAndRecoverTurns: st.rr || 0
            };
        }

        if (c.b) {
            for (const pid of [1, 2]) {
                const b = c.b[pid];
                if (b) {
                    // 从存档读取基地位置；fallback 按当前网格比例计算
                    const cRow = b.cr != null ? b.cr : (pid === 1
                        ? Math.floor((c.h || 30) / 2)
                        : Math.floor((c.h || 30) / 2));
                    const cCol = b.cc != null ? b.cc : (pid === 1
                        ? Math.max(3, Math.floor((c.w || 50) * 0.1))
                        : Math.min((c.w || 50) - 4, Math.floor((c.w || 50) * 0.9)));
                    const base = {
                        id: `base_${pid}`, type: 'base', player: parseInt(pid),
                        health: b.h, level: b.l || 1,
                        centerRow: cRow,
                        centerCol: cCol,
                        armor: b.ar ? { value: b.ar.v, durability: b.ar.d } : null
                    };
                    // maxHealth 必须恢复：healBase 依赖它，缺失会让 base.health 变成 NaN
                    const baseLevel = b.l || 1;
                    const baseHealth = b.h != null ? Number(b.h) : 128;
                    base.maxHealth = b.mh != null ? b.mh : Math.max(baseLevel >= 2 ? 160 : 128, baseHealth);
                    base.maxLevel = b.ml != null ? b.ml : 2;
                    base.isUpgrading = !!b.iu;
                    base.upgradeTurnsRemaining = b.ur || 0;
                    base.unitLimit = b.ul != null ? b.ul : (baseLevel >= 2 ? 64 : 32);
                    base.startRow = cRow - 2; base.startCol = cCol - 2;
                    base.endRow = cRow + 2; base.endCol = cCol + 2;
                    if (b.fh != null) base.flattenedHeight = b.fh;
                    base.actionPointBonus = b.ab != null ? b.ab : (baseLevel >= 2 ? 4 : 0);
                    // 旧存档只有 tb（原 trainingPointBonus）；统一映射到真实字段 trainingCampBonus
                    base.trainingCampBonus = b.tb != null ? b.tb : (baseLevel >= 2 ? 2 : 0);
                    base.trainingPointBonus = base.trainingCampBonus;
                    base.unitLimitBonus = b.ub || 0;
                    saveData.bases[pid] = base;
                }
            }
        }

        // 训练营/营火要还原成完整结构体：applySaveData 直接用它们渲染与判定，
        // 这里若只回传 {p,cr,cc,h,mh} 会缺 id/startRow/endRow。旧存档缺的字段按中心点补齐。
        for (const [key, camp] of Object.entries(c.tc || {})) {
            const cr = camp.cr != null ? camp.cr : camp.centerRow;
            const cc = camp.cc != null ? camp.cc : camp.centerCol;
            if (cr == null || cc == null) continue;
            saveData.trainingCamps[key] = {
                id: camp.id || key,
                type: 'training_camp',
                player: camp.p != null ? camp.p : camp.player,
                centerRow: cr, centerCol: cc,
                startRow: cr - 1, startCol: cc - 1,
                endRow: cr + 1, endCol: cc + 1,
                health: camp.h != null ? camp.h : (camp.health != null ? camp.health : 40),
                maxHealth: camp.mh != null ? camp.mh : (camp.maxHealth != null ? camp.maxHealth : 40)
            };
        }

        for (const [key, cf] of Object.entries(c.cf || {})) {
            const row = cf.r != null ? cf.r : cf.row;
            const col = cf.col != null ? cf.col : cf.c;
            if (row == null || col == null) continue;
            saveData.campfires[key] = {
                id: cf.id || key,
                type: 'campfire',
                player: cf.p != null ? cf.p : cf.player,
                row, col,
                health: cf.h != null ? cf.h : (cf.health != null ? cf.health : 12),
                maxHealth: cf.mh != null ? cf.mh : 12,
                visionRange: cf.vr != null ? cf.vr : 7
            };
        }

        saveData.forcedNightUntilRound = c.fn || 0;
        saveData.forcedDayUntilRound = c.fd || 0;

        if (c.cs) {
            saveData.cardStates.hasDrawnCard = c.cs.hd || false;
            saveData.cardStates.temporaryCards = c.cs.tc || { 1: [], 2: [] };
            if (c.cs.tp) saveData.cardStates.tacticPools = { 1: Array.isArray(c.cs.tp[1]) ? c.cs.tp[1].slice() : [], 2: Array.isArray(c.cs.tp[2]) ? c.cs.tp[2].slice() : [] };
        }

        if (c.ai) saveData.actionPointIncrement = c.ai;
        if (c.dc) saveData.deploymentConfig = c.dc;
        if (c.pm) saveData.pieceMoves = c.pm;
        if (c.mp) saveData.movedPieces = c.mp;
        if (c.hm) saveData.hasMovedPiece = true;

        return saveData;
    }

    /* ──────── 地图单位序列化 ──────── */

    static serializeMapUnit(unit) {
        const d = { t: unit.type, p: unit.player, r: unit.row, c: unit.col };
        if (unit.direction && unit.direction !== (unit.player === 1 ? 'right' : 'left')) {
            d.d = unit.direction;
        }
        return d;
    }

    static deserializeMapUnit(d) {
        return {
            type: d.t,
            player: d.p,
            row: d.r,
            col: d.c,
            direction: d.d || (d.p === 1 ? 'right' : 'left')
        };
    }

    static mapToCompact(saveData) {
        const c = { _v: '3.0', type: 'map_editor_save', n: saveData.name };
        c.w = saveData.width;
        c.h = saveData.height;
        const cells = saveData.cells || [];
        c.g = this.encodeGrid(cells, saveData.width || 50, saveData.height || 30);
        if (saveData.units && saveData.units.length > 0) {
            c.u = saveData.units.map(u => this.serializeMapUnit(u));
        }
        return c;
    }

    static mapFromCompact(c) {
        const gridVersion = c._v || '3.0';
        const result = {
            name: c.n || '',
            timestamp: Date.now(),
            version: '1.0',
            type: 'map_editor_save',
            width: c.w,
            height: c.h,
            cells: this.decodeGrid(c.g, c.w, c.h, gridVersion)
        };
        if (c.u && c.u.length > 0) {
            result.units = c.u.map(u => this.deserializeMapUnit(u));
        }
        return result;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = SaveCodec;
}
