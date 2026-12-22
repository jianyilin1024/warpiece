#!/usr/bin/env node
/**
 * bugfix_shield_test.js — 盾兵保护范围 / 破盾同步 / 保护空格可攻击 回归（bug-20261220-084341-69mf）
 *
 * 覆盖：
 *  1. 立盾 → 3 格逻辑范围 + 可视指示器；连续斧击破盾后：shieldMode=broken、shield=null、
 *     shieldBroken、impact_resistance 移除、logic range=[]、指示器立即清空、本体只吃穿盾余伤；
 *  2. 斧兵在保护范围空格上能选到目标并命中盾（盾掉血、本体不掉血、不误伤旁格）；
 *  3. 保护范围空格被直接攻击击碎盾：走 _processShieldHit 时同样收尾（状态/范围/提示同步），
 *     不把盾兵记入 killedUnits，破盾后该格不再是合法目标；
 *  4. 普通空位 / 盾范围外 / 来向不被挡（从盾背后攻击）仍不可攻击，不会打到无关目标；
 *  5. 上向盾：北侧来击有效、南侧来击无效（验证 _validateTarget 使用真实攻击者方向）；
 *  6. 多盾兵：破盾/收盾一个只清自己的范围，另一个盾的范围与保护仍保留；
 *  7. 立盾保护减伤（单位在保护格后不掉血）与收盾后恢复受伤；
 *  8. 阵型自动攻击（健壮民夫传统阵）把保护范围空格算作敌方目标并命中盾。
 *
 * 用法：node tests/bugfix_shield_test.js
 * 说明：本文件为定向回归，不加入 npm test chain。
 */
'use strict';

const H = require('./headless_smoke');
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const Unit = g('Unit');
const doc = g('document');

let passed = 0;
let failed = 0;
const pending = [];

function check(name, fn) {
    const task = (async () => {
        try {
            const detail = await fn();
            passed++;
            console.log(`  OK    ${name}${detail ? ' — ' + detail : ''}`);
        } catch (e) {
            failed++;
            console.log(`  FAIL  ${name} — ${e.message}`);
        }
    })();
    pending.push(task);
    return task;
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
}
function q(v) {
    try { return JSON.stringify(v); } catch (_) { return String(v); }
}
function keys(cells) {
    return (cells || []).map(c => `${c.row},${c.col}`).sort();
}

/* ─── 测试用真实管理器组合（其余表现层用 headless_smoke 桩） ─── */
function makeGame() {
    const game = H.makeBattleGame(sandbox);
    game.statusManager = new (g('StatusManager'))(game);
    game.shieldBearerManager = new (g('ShieldBearerManager'))(game);
    game.axeWarriorManager = new (g('AxeWarriorManager'))(game);
    game.scrollingMap = false;
    game.selectedPiece = null;
    game.selectedPieces = [];
    game.formationManager = null;
    game.playerManager = {
        currentPlayerId: 1,
        players: { 1: { gold: 0, units: [] }, 2: { gold: 0, units: [] } },
        getActionPoints: () => 10,
        consumeActionPoints: () => true,
        refundActionPoints() {},
        consumeGold: () => true,
        addGold() {},
        getGold: () => 0,
        hasUnitAttacked: () => false,
        recordUnitAttack() {},
        getDamageToTarget: () => 0,
        recordDamageToTarget() {},
        recordFormationGroup() {},
        hasUsedStrongCivilianAttack: () => false,
        recordStrongCivilianAttack() {}
    };
    game.checkForAttacks = () => {};
    game.updateGameInfo = () => {};
    game.updateUnitInfo = () => {};
    game.checkGameEnd = () => false;
    game.emitOperation = () => {};
    game.handleUnitDeath = p => { p.isDead = true; };
    game.checkAndHandleDeath = () => {};
    // 每个用例使用干净的指示器容器
    doc.getElementById('map-container').children = [];
    return game;
}

function place(game, piece) {
    game.grid[piece.row][piece.col] = piece;
    game.unitRegistry.add(piece);
    return piece;
}

function mk(game, type, player, row, col, extra = {}) {
    const p = new Unit(player, row, col, type);
    p.id = `${type}_${player}_${row}_${col}`;
    Object.assign(p, extra);
    return place(game, p);
}

function erect(game, sb) {
    const prev = game.playerManager.currentPlayerId;
    game.playerManager.currentPlayerId = sb.player;
    sb.movesThisTurn = 0;
    sb.shieldBroken = false;
    game.shieldBearerManager.usedThisTurn.clear();
    const ok = game.shieldBearerManager.toggleShieldMode(sb, { skipDom: true });
    assert(ok === true, '立盾失败');
    game.playerManager.currentPlayerId = prev;
    game.shieldBearerManager.updateAllShieldBearersProtectionRange();
    return sb;
}

function indicators() {
    const map = doc.getElementById('map-container');
    return (map.children || []).filter(el => String(el.className || '').includes('shield-protection-indicator'));
}
function indicatorKeys() {
    return indicators().map(el => `${el.dataset.row},${el.dataset.col}`).sort();
}

async function main() {
    console.log('\n盾兵保护范围 / 破盾同步 / 保护空格可攻击 回归（无头）');
    console.log('='.repeat(66));

    await check('01 斧击破盾：模式/盾体/护甲状态/逻辑范围/可视指示器同步清空，不误算单位击杀', () => {
        const game = makeGame();
        const sb = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'right' });
        erect(game, sb);
        assert(q(keys(game.shieldBearerManager.getProtectionRange(sb))) === q(['4,5', '5,5', '6,5']),
            '立盾范围应自身+上下2格：' + q(keys(game.shieldBearerManager.getProtectionRange(sb))));
        assert(indicators().length === 3, `立盾后指示器应 3 个，实际 ${indicators().length}`);
        assert(game.statusManager.hasStatus(sb, g('StatusManager').STATUS_TYPES.IMPACT_RESISTANCE), '立盾后应带 impact_resistance');

        const axe = mk(game, 'axe_warrior', 2, 5, 6, { direction: 'left' });
        game.playerManager.currentPlayerId = 2;
        game.axeWarriorManager.playAttackAnimation = () => {};

        const r1 = game.axeWarriorManager.executeAttack(axe);
        assert(r1 === true, '第1次斧击应执行');
        assert(sb.shield.health === 10 && sb.health === 16, `第1击后盾血/本体血异常：${q({ sh: sb.shield && sb.shield.health, hp: sb.health })}`);
        assert(sb.shieldMode === 'erected' && indicators().length === 3, '第1击后仍应立盾并保留 3 个指示器');

        for (let i = 0; i < 2; i++) {
            game.axeWarriorManager.usedThisTurn.clear();
            const hit = game.axeWarriorManager.executeAttack(axe);
            assert(hit === true, `第${i + 2}次斧击应执行`);
        }
        assert(sb.shieldMode === 'broken', '破盾后 shieldMode 应为 broken：' + sb.shieldMode);
        assert(sb.shield === null, '破盾后 shield 应为 null：' + q(sb.shield));
        assert(sb.shieldBroken === true, '破盾后 shieldBroken 应为 true');
        assert(sb.health === 14, '前两击全被盾吸收，第3击 2 点穿盾伤害后本体血应为 14，实际 ' + sb.health);
        assert(!game.statusManager.hasStatus(sb, g('StatusManager').STATUS_TYPES.IMPACT_RESISTANCE), '破盾后 impact_resistance 未移除');
        assert(q(keys(game.shieldBearerManager.getProtectionRange(sb))) === q([]),
            '破盾后逻辑保护范围应清空：' + q(keys(game.shieldBearerManager.getProtectionRange(sb))));
        assert(indicators().length === 0, `破盾后保护范围指示器应清空，实际 ${indicators().length}`);
        assert(game.battleManager.checkShieldProtectionAtPosition(5, 5, axe) === null, '破盾后仍能检查到保护');
        assert(q(game.shieldBearerManager.getShieldBlockInfo(axe, 5, 5)) === q([]), '破盾后 getShieldBlockInfo 仍返回盾');
        return `3 击：盾16→10→4→破，本体 16→14；mode=broken/shield=null/status 移除/范围 0 格/指示器 0 个`;
    });

    await check('02 保护范围空格可被斧兵选为目标并命中盾（不伤本体、不波及旁格）', () => {
        const game = makeGame();
        const sb = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'right' });
        erect(game, sb);
        const bystander = mk(game, 'civilian', 1, 4, 4, { health: 10 });
        const axe = mk(game, 'axe_warrior', 2, 4, 6, { direction: 'left' }); // 攻击格 (4,5)：保护范围内空格
        game.playerManager.currentPlayerId = 2;
        game.axeWarriorManager.playAttackAnimation = () => {};

        const targets = game.axeWarriorManager.getAttackTargets(axe);
        assert(targets.length === 1 && targets[0].row === 4 && targets[0].col === 5 && targets[0].type === 'shield',
            '斧兵应把保护范围空格 (4,5) 列为盾牌目标：' + q(targets.map(t => ({ r: t.row, c: t.col, type: t.type }))));
        assert(targets[0].shieldBearer === sb, '目标 shieldBearer 应是该盾兵');
        assert(game.axeWarriorManager.canAttack(axe) === true, 'canAttack 应为 true');

        const ok = game.axeWarriorManager.executeAttack(axe);
        assert(ok === true, '空格盾目标攻击应执行成功');
        assert(sb.shield.health === 10, '盾应受 8+4-6=6 伤害：剩余 ' + sb.shield.health);
        assert(sb.health === 16, '空格盾目标不应伤到盾兵本体：' + sb.health);
        assert(bystander.health === 10, '不应波及无关单位：' + bystander.health);
        assert(game.axeWarriorManager.usedThisTurn.has(axe.id), '斧兵应被标记本回合已攻击');
        assert(indicators().length === 3, '未破盾时指示器仍应 3 个');
        return `getAttackTargets → (4,5)/shield；盾 16→10，本体 16、旁格 10 不变；斧兵已用`;
    });

    await check('03 直接攻击保护空格击碎盾：_processShieldHit 收尾一致，不误报单位击杀，破盾后不可再选', () => {
        const game = makeGame();
        const sb = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'right' });
        erect(game, sb);
        const axe = mk(game, 'axe_warrior', 2, 4, 6, { direction: 'left' });
        game.playerManager.currentPlayerId = 2;

        const r1 = game.attackManager.executeAttack(axe, [{ row: 4, col: 5 }], {
            baseDamage: 12, axeWarriorAttack: true, skipArmor: true
        });
        assert(r1.totalDamage === 10 && sb.shield.health === 6, `第1击应 10 盾伤（12+4-6）：${q({ d: r1.totalDamage, sh: sb.shield && sb.shield.health })}`);
        assert(r1.killedUnits.length === 0 && r1.damagedShields.length === 1, '第1击结果统计异常：' + q(r1));

        const r2 = game.attackManager.executeAttack(axe, [{ row: 4, col: 5 }], {
            baseDamage: 12, axeWarriorAttack: true, skipArmor: true
        });
        assert(r2.totalDamage === 6, '第2击只应吸收剩余 6 点盾血，实际 ' + r2.totalDamage);
        assert(r2.killedUnits.length === 0, '盾破不应进入 killedUnits：' + q(r2.killedUnits.map(p => p && p.type)));
        assert(r2.hits[0].entityType === 'shield' && r2.hits[0].killed === true, '命中结果应标记 shield 破碎');
        assert(r2.damagedShields.length === 1 && r2.damagedShields[0].destroyed === true, 'damagedShields 应记录破盾');
        assert(sb.shieldMode === 'broken' && sb.shield === null && sb.shieldBroken === true,
            '空格破盾后状态不对：' + q({ m: sb.shieldMode, s: sb.shield, b: sb.shieldBroken }));
        assert(sb.health === 16, '空格盾目标破盾不应伤到盾兵本体：' + sb.health);
        assert(!game.statusManager.hasStatus(sb, g('StatusManager').STATUS_TYPES.IMPACT_RESISTANCE), '破盾后 impact_resistance 未移除');
        assert(keys(game.shieldBearerManager.getProtectionRange(sb)).length === 0, '破盾后逻辑保护范围未清空');
        assert(indicators().length === 0, '破盾后保护范围指示器未清空：' + indicators().length);
        assert(game.battleManager.checkShieldProtectionAtPosition(4, 5, axe) === null, '破盾后保护检查仍返回盾');

        // 破盾后同格是普通空地：不可再被选/命中
        assert(game.axeWarriorManager.getAttackTargets(axe).length === 0, '破盾后该格不应再是斧兵目标');
        const r3 = game.attackManager.executeAttack(axe, [{ row: 4, col: 5 }], { baseDamage: 12, axeWarriorAttack: true });
        assert(r3.totalDamage === 0 && r3.hits[0].blocked === true && r3.hits[0].reason === 'no_valid_target',
            '破盾后同格应返回 no_valid_target：' + q(r3.hits[0]));
        return `2 击破盾：盾16→6→0；killedUnits=0、damagedShields 记 2 次；状态/范围/指示器同步；再击 → no_valid_target`;
    });

    await check('04 普通空位 / 盾范围外 / 来向不被挡：仍不可攻击，不误伤', () => {
        const game = makeGame();
        const sb = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'right' });
        erect(game, sb);
        game.playerManager.currentPlayerId = 2;

        // (a) 射程内的普通空地（不在保护范围）
        const axePlain = mk(game, 'axe_warrior', 2, 5, 3, { direction: 'right' }); // 目标 (5,4) 普通空地
        assert(game.axeWarriorManager.getAttackTargets(axePlain).length === 0, '普通空地不应成为斧兵目标');
        assert(game.axeWarriorManager.executeAttack(axePlain) === false, '普通空地不应消耗斧兵攻击');
        const plainRes = game.attackManager.executeAttack(axePlain, [{ row: 5, col: 4 }], { baseDamage: 8 });
        assert(plainRes.totalDamage === 0 && plainRes.hits[0].blocked === true, '普通空地 executeAttack 应被挡下：' + q(plainRes.hits[0]));

        // (b) 保护范围格 (4,5)，但斧兵在西侧 (4,4) 向东打 → 攻击来向 'right'，右向盾不挡
        const axeBack = mk(game, 'axe_warrior', 2, 4, 4, { direction: 'right' });
        assert(game.axeWarriorManager.getAttackTargets(axeBack).length === 0, '从盾背后攻击保护格不应被盾吸收为目标');
        assert(game.attackManager._validateTarget(4, 5, 2, axeBack).valid === false, '_validateTarget 不应把背后攻击判为盾目标');
        const backRes = game.attackManager.executeAttack(axeBack, [{ row: 4, col: 5 }], { baseDamage: 8 });
        assert(backRes.totalDamage === 0 && backRes.hits[0].blocked === true, '背后攻击保护格应无有效目标：' + q(backRes.hits[0]));

        // (c) 盾兵本体/保护格/指示器完全未被上述操作影响
        assert(sb.shield.health === 16 && sb.health === 16 && sb.shieldMode === 'erected', '无效攻击不应改变盾状态');
        assert(indicators().length === 3, '无效攻击不应改变保护指示器');
        return '普通空地/背后来向均 blocked；盾 16/16、erected、3 指示器不变';
    });

    await check('05 上向盾：北侧来击保护格有效，南侧（背后）来击无效（_validateTarget 用真实攻击者）', () => {
        const game = makeGame();
        const sb = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'up' });
        erect(game, sb);
        // 朝上（北）立盾：护住 (5,4),(5,5),(5,6)，挡住从北侧向南打来的攻击
        assert(q(keys(game.shieldBearerManager.getProtectionRange(sb))) === q(['5,4', '5,5', '5,6']),
            '上向盾保护范围应为自身+左右 2 格：' + q(keys(game.shieldBearerManager.getProtectionRange(sb))));
        game.playerManager.currentPlayerId = 2;
        const axeNorth = mk(game, 'axe_warrior', 2, 4, 4, { direction: 'down' }); // 目标 (5,4)，来向 down
        const vNorth = game.attackManager._validateTarget(5, 4, 2, axeNorth);
        assert(vNorth.valid === true && vNorth.entityType === 'shield' && vNorth.entity === sb,
            '北侧 axe 攻击 (5,4) 应命中盾：' + q({ valid: vNorth.valid, type: vNorth.entityType }));
        const targetsNorth = game.axeWarriorManager.getAttackTargets(axeNorth);
        assert(targetsNorth.length === 1 && targetsNorth[0].row === 5 && targetsNorth[0].col === 4 && targetsNorth[0].type === 'shield',
            '上向盾的北侧保护空格应为斧兵目标：' + q(targetsNorth.map(t => ({ r: t.row, c: t.col, type: t.type }))));

        const axeSouth = mk(game, 'axe_warrior', 2, 6, 4, { direction: 'up' }); // 目标 (5,4)，来向 up
        const vSouth = game.attackManager._validateTarget(5, 4, 2, axeSouth);
        assert(vSouth.valid === false && vSouth.reason === 'no_valid_target',
            '南侧（盾背后）攻击保护格不应命中盾：' + q(vSouth));
        assert(game.axeWarriorManager.getAttackTargets(axeSouth).length === 0, '南侧斧兵不应把上向盾保护格当目标');

        const before = sb.shield.health;
        const resN = game.axeWarriorManager.executeAttack(axeNorth);
        assert(resN === true && sb.shield.health === before - 6, `北侧攻击应命中盾（-6）：${q({ resN, sh: sb.shield.health })}`);
        assert(sb.health === 16 && sb.shieldMode === 'erected', '命中盾不应伤及本体/立盾状态');
        return `上向盾 range=${keys(game.shieldBearerManager.getProtectionRange(sb)).join('/')}；北侧 valid+命中(盾 ${before}→${sb.shield.health})；南侧 invalid`;
    });

    await check('06 多盾兵：破盾/收盾一个只清自己的范围，另一个盾的逻辑保护与指示器保留', () => {
        const game = makeGame();
        const sb1 = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'right' });
        const sb2 = mk(game, 'shield_bearer', 1, 2, 2, { direction: 'right' });
        erect(game, sb1);
        erect(game, sb2);
        assert(indicators().length === 6, '两个盾兵应有 6 个指示器，实际 ' + indicators().length);
        assert(q(indicatorKeys()) === q(['1,2', '2,2', '3,2', '4,5', '5,5', '6,5']), '指示器位置不对：' + q(indicatorKeys()));

        // 通过攻击管线的空格破盾路径击碎 sb1
        const axe = mk(game, 'axe_warrior', 2, 4, 6, { direction: 'left' });
        game.playerManager.currentPlayerId = 2;
        game.attackManager.executeAttack(axe, [{ row: 4, col: 5 }], { baseDamage: 12, axeWarriorAttack: true, skipArmor: true });
        game.attackManager.executeAttack(axe, [{ row: 4, col: 5 }], { baseDamage: 12, axeWarriorAttack: true, skipArmor: true });
        assert(sb1.shieldMode === 'broken', 'sb1 应已破盾');
        assert(keys(game.shieldBearerManager.getProtectionRange(sb1)).length === 0, 'sb1 逻辑范围应为空');
        assert(q(indicatorKeys()) === q(['1,2', '2,2', '3,2']), 'sb1 破盾不应误删 sb2 的指示器：' + q(indicatorKeys()));
        assert(keys(game.shieldBearerManager.getProtectionRange(sb2)).length === 3, 'sb2 逻辑保护范围应仍为 3 格');
        assert(game.battleManager.checkShieldProtectionAtPosition(3, 2, { row: 3, col: 3, player: 2 }) === sb2, 'sb2 应仍能挡下东侧来击');
        assert(indicators().length === 3, '应只剩 sb2 的 3 个指示器，实际 ' + indicators().length);

        // 收盾 sb2（同回合一次；skipDom 后按 game.updateGameInfo 的刷新路径重算）
        const prev = game.playerManager.currentPlayerId;
        game.playerManager.currentPlayerId = 1;
        sb2.movesThisTurn = 0;
        game.shieldBearerManager.usedThisTurn.clear();
        assert(game.shieldBearerManager.toggleShieldMode(sb2, { skipDom: true }) === true, 'sb2 收盾失败');
        assert(sb2.shieldMode === 'raised' && sb2.shield === null, 'sb2 收盾后状态不对');
        game.shieldBearerManager.updateAllShieldBearersProtectionRange();
        game.playerManager.currentPlayerId = prev;
        assert(keys(game.shieldBearerManager.getProtectionRange(sb2)).length === 0, '收盾后 sb2 逻辑范围应为空');
        assert(indicators().length === 0, '收盾后指示器应为 0，实际 ' + indicators().length);
        assert(!game.statusManager.hasStatus(sb2, g('StatusManager').STATUS_TYPES.IMPACT_RESISTANCE), '收盾后 impact_resistance 未移除');
        return '2 盾 6 指示器 → sb1 破盾剩 sb2 3 个/逻辑有效；sb2 收盾后 0 个/范围清空';
    });

    await check('07 保护减伤保持：立盾时保护格内单位先扣盾不掉血；收盾后恢复受伤', () => {
        const game = makeGame();
        const sb = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'right' });
        erect(game, sb);
        const ally = mk(game, 'civilian', 1, 4, 5, { health: 10, maxHealth: 10 }); // 站在保护格 (4,5)
        const axe = mk(game, 'axe_warrior', 2, 4, 6, { direction: 'left' });
        game.playerManager.currentPlayerId = 2;
        game.axeWarriorManager.playAttackAnimation = () => {};

        let ok = game.axeWarriorManager.executeAttack(axe);
        assert(ok === true, '立盾时斧击保护格内单位应执行');
        assert(ally.health === 10, '立盾时保护格内单位不应掉血：' + ally.health);
        assert(sb.shield.health === 10, '盾应吸收 6 点（8+4-6）：' + sb.shield.health);
        assert(sb.health === 16 && sb.shieldMode === 'erected', '盾兵本体/立盾状态应不变');

        // 收盾：同一名斧兵再次攻击（不移动），保护格不再减伤
        game.playerManager.currentPlayerId = 1;
        sb.movesThisTurn = 0;
        game.shieldBearerManager.usedThisTurn.clear();
        assert(game.shieldBearerManager.toggleShieldMode(sb, { skipDom: true }) === true, '收盾失败');
        game.shieldBearerManager.updateAllShieldBearersProtectionRange();
        game.playerManager.currentPlayerId = 2;
        game.axeWarriorManager.usedThisTurn.clear();
        ok = game.axeWarriorManager.executeAttack(axe);
        assert(ok === true, '收盾后斧击应执行');
        assert(ally.health === 2, '收盾后保护格内单位应受 8 点伤害（10→2）：' + ally.health);
        assert(indicators().length === 0, '收盾后不应有保护指示器');
        return '立盾：单位 10 不变、盾 16→10；收盾：单位 10→2、指示器 0';
    });

    await check('08 阵型自动攻击（健壮民夫传统阵）可把保护范围空格当作敌方目标并命中盾', () => {
        const { AuthoritativeMatch } = require('../server/engine/match');
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        try {
            const game = m.game;
            // 清空默认棋子，搭一个可控小局面
            for (let r = 0; r < game.gridSizeY; r++) for (let c = 0; c < game.gridSizeX; c++) game.grid[r][c] = null;
            if (game.unitRegistry) game.unitRegistry.clear();
            if (Array.isArray(game.pieces)) game.pieces.length = 0;
            game.playerManager.players[1].units.length = 0;
            game.playerManager.players[2].units.length = 0;
            game.fogOfWarManager.fogEnabled = false;

            // P1 盾兵 (3,5) 朝左：保护 (2,5),(3,5),(4,5)
            game.playerManager.currentPlayerId = 1;
            assert(game.placePiece(3, 5, 1, 'shield_bearer'), '放置盾兵失败');
            const sb = game.grid[3][5];
            sb.direction = 'left';
            sb.movesThisTurn = 0;
            game.shieldBearerManager.usedThisTurn.clear();
            assert(game.shieldBearerManager.toggleShieldMode(sb, { skipDom: true }) === true, '盾兵立盾失败');
            assert(q(keys(game.shieldBearerManager.getProtectionRange(sb))) === q(['2,5', '3,5', '4,5']), '盾保护范围不对：' + q(keys(game.shieldBearerManager.getProtectionRange(sb))));

            // P2 两名健壮民夫对角 (4,4),(5,5) 组成传统阵；攻击格 (4,5) 是保护范围内的空格
            assert(game.placePiece(4, 4, 2, 'strong_civilian'), '放置民夫A失败');
            assert(game.placePiece(5, 5, 2, 'strong_civilian'), '放置民夫B失败');
            const fm = game.formationManager;
            fm.refreshRegistry();
            const candidates = fm.getFormations().filter(f => f.kind === 'strong_civilian_traditional');
            assert(candidates.length > 0, '应先注册到健壮民夫传统阵候选：' + q(fm.getFormations().map(f => f.kind)));

            // 放置第二名成员时 game.placePiece → checkAllFormations(2) 已自动触发；
            // autoFormation 的 hasEnemy 门禁必须把 (4,5) 的盾牌算作目标才会发动。
            assert(q(keys(game.shieldBearerManager.getProtectionRange(sb))) === q(['2,5', '3,5', '4,5']), '放置后保护范围不对');
            assert(sb.health === 16, '空格盾目标不应伤及盾兵本体：' + sb.health);
            assert(sb.shield && sb.shield.health === 12, '强民夫阵 10 伤 - 盾甲 6 = 4 应打在盾上（16→12）：' + q(sb.shield && sb.shield.health));
            assert(sb.shieldMode === 'erected' && keys(game.shieldBearerManager.getProtectionRange(sb)).length === 3, '未破盾时应保持 erected/3 格保护');
            // 同一回合再次检测阵型不得重复攻击
            fm.checkAllFormations(2);
            assert(sb.shield && sb.shield.health === 12, '同一回合再次检测不应重复命中：' + q(sb.shield && sb.shield.health));
            return `阵型自动攻击命中空格盾：盾 16→12，本体 16/erected 不变`;
        } finally {
            m.dispose();
        }
    });

    await check('09 权威路径一致：P2 斧兵攻击保护范围空格被接受并扣盾；普通空地仍被拒', async () => {
        const { AuthoritativeMatch } = require('../server/engine/match');
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        try {
            const game = m.game;
            for (let r = 0; r < game.gridSizeY; r++) for (let c = 0; c < game.gridSizeX; c++) game.grid[r][c] = null;
            if (game.unitRegistry) game.unitRegistry.clear();
            if (Array.isArray(game.pieces)) game.pieces.length = 0;
            game.playerManager.players[1].units.length = 0;
            game.playerManager.players[2].units.length = 0;
            game.fogOfWarManager.fogEnabled = false;
            game.playerManager.currentPlayerId = 1;

            assert(game.placePiece(5, 5, 1, 'shield_bearer'), '放置盾兵失败');
            const sb = game.grid[5][5];
            sb.direction = 'right';
            sb.movesThisTurn = 0;
            game.shieldBearerManager.usedThisTurn.clear();
            assert(game.shieldBearerManager.toggleShieldMode(sb, { skipDom: true }) === true, '盾兵立盾失败');
            assert(game.placePiece(4, 6, 2, 'axe_warrior'), '放置斧兵失败');
            const axe = game.grid[4][6];
            axe.direction = 'left';
            assert(game.placePiece(5, 6, 2, 'axe_warrior'), '放置第二斧兵失败');
            const axe2 = game.grid[5][6];
            axe2.direction = 'left';

            const end = await m.applyIntent(1, { type: 'endTurn' });
            assert(end.ok === true && m.currentPlayerId === 2, 'P1 结束回合失败：' + q({ ok: end.ok, code: end.code, cur: m.currentPlayerId }));

            // 保护范围里的空格 (4,5)：服务器按真实攻击者位置应判为合法盾目标
            const atkEmpty = await m.applyIntent(2, {
                type: 'attack', from: { row: 4, col: 6 }, target: { row: 4, col: 5 }
            });
            assert(atkEmpty.ok === true && atkEmpty.accepted && atkEmpty.accepted.shieldDamaged === true,
                '权威端未接受保护空格攻击：' + q({ ok: atkEmpty.ok, code: atkEmpty.code, err: atkEmpty.error, acc: atkEmpty.accepted }));
            assert(sb.shield && sb.shield.health === 10, '权威端攻空格后盾应 16→10：' + q(sb.shield && sb.shield.health));
            assert(sb.health === 16 && sb.shieldMode === 'erected', '权威端空格攻击不应伤本体/收盾');

            // 盾兵本体格 (5,5)：直接攻击盾兵同样应被权威接受（伤害全进盾）
            const atkBody = await m.applyIntent(2, {
                type: 'attack', from: { row: 5, col: 6 }, target: { row: 5, col: 5 }
            });
            assert(atkBody.ok === true && atkBody.accepted && atkBody.accepted.shieldDamaged === true,
                '权威端未接受对盾兵本体的攻击：' + q({ ok: atkBody.ok, code: atkBody.code, err: atkBody.error }));
            assert(sb.shield && sb.shield.health === 4, '权威端再击盾兵本体后盾应 10→4：' + q(sb.shield && sb.shield.health));
            assert(sb.health === 16, '盾未破时本体不应掉血：' + sb.health);

            // 普通空地仍被拒绝（不因盾功能放行所有空格）
            const plain = await m.applyIntent(2, {
                type: 'attack', from: { row: 4, col: 6 }, target: { row: 3, col: 5 }
            });
            assert(plain.ok === false && plain.code === 'no_target', '权威端普通空地攻击应被拒 no_target：' + q({ ok: plain.ok, code: plain.code }));
            return '权威端：空格盾目标 accepted/sheld 16→10；盾兵本体 accepted/盾 10→4；普通空地 no_target';
        } finally {
            m.dispose();
        }
    });

    await check('10 远程弩手攻击保护范围空格：按扫描到的盾兵命中并走同一套破盾/范围清理', () => {
        const game = makeGame();
        const sb = mk(game, 'shield_bearer', 1, 5, 5, { direction: 'right' });
        erect(game, sb);
        sb.shield.health = 4; // 便于验证破盾收尾
        const mgr = new (g('CrossbowmanManager'))(game);
        mgr.fireArrow = (attacker, target, callback) => { if (callback) callback(); };
        const cb = mk(game, 'crossbowman', 2, 4, 8, { direction: 'left', attackPower: 10 });
        mgr.setCrossbowmanState(cb, 1);
        game.playerManager.currentPlayerId = 2;

        const range = mgr.getAttackRange(cb);
        const shieldTarget = range.find(t => t.row === 4 && t.col === 5);
        assert(shieldTarget && shieldTarget.type === 'shield' && shieldTarget.shieldBearer === sb,
            '弩手射线应把保护范围空格 (4,5) 识别为盾目标：' + q(range.map(t => ({ r: t.row, c: t.col, type: t.type }))));

        mgr.executeAttack(cb, shieldTarget);
        assert(sb.shieldMode === 'broken' && sb.shield === null && sb.shieldBroken === true,
            '弩手击碎盾后状态不对：' + q({ m: sb.shieldMode, s: sb.shield, b: sb.shieldBroken }));
        assert(sb.health === 16, '空格盾目标破盾不应伤到盾兵本体：' + sb.health);
        assert(indicators().length === 0, '弩手破盾后保护范围指示器应清空：' + indicators().length);
        assert(keys(game.shieldBearerManager.getProtectionRange(sb)).length === 0, '弩手破盾后逻辑范围应清空');
        assert(game.battleManager.checkShieldProtectionAtPosition(4, 5, cb) === null, '弩手破盾后保护检查仍返回盾');
        return '弩手射线目标 (4,5)/shield；10 伤破 4 血盾；本体 16 不变；指示器/逻辑范围清空';
    });

    await Promise.all(pending);
    console.log('\n' + '─'.repeat(66));
    console.log(`盾兵修复回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
}

main().catch(e => {
    console.error(e);
    process.exit(1);
});
