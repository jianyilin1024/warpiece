'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AuthoritativeMatch } = require('../server/engine/match');
const { skipPrep } = require('./_prep_helpers');
const PublicEventManager = require('../managers/public_event_manager');

async function setup(t, units, flag = false) {
    const m = new AuthoritativeMatch({ mode: 'deployment', mapName: '完全平原.json' });
    t.after(() => m.dispose());
    for (const [pid, row, col, unitType] of [[1, 5, 4, 'civilian'], [2, 5, 41, 'civilian'], ...units]) {
        const r = await m.applyIntent(pid, { type: 'prepPlace', row, col, unitType, direction: pid === 1 ? 'right' : 'left' });
        assert.ok(r.ok, unitType + ' ' + r.code);
    }
    if (flag) assert.ok(m.game.fortificationManager.placeDeploymentBuilding('banner', 13, 24, 1, 'vertical').ok);
    for (const pid of [1, 2]) assert.ok((await skipPrep(m, pid)).ok);
    m.game.fogOfWarManager.fogEnabled = false;
    return m;
}
const go = async (m, p, intent) => {
    const r = await m.applyIntent(p, intent);
    assert.ok(r.ok, intent.type + ' ' + r.code);
    return r.accepted;
};

for (const type of ['move', 'moveGroup']) {
    test(type + ' 进入长矛阵被击杀也须确认本次移动，空格重发不能再次扣点', async t => {
        const m = await setup(t, [[1,13,21,'spearman'], [1,14,20,'spearman'], [1,15,21,'spearman'],
            [1,14,22,'shield_bearer'], [2,14,29,'cavalry']]);
        await go(m, 1, {type:'toggleShield',from:{row:14,col:22},mode:'erected'});
        await go(m, 1, {type:'endTurn'});
        const rider = m.game.grid[14][29];
        for (let col = 29; col > 24; col--) {
            const step = {from:{row:14,col},to:{row:14,col:col-1}};
            const intent = type === 'move' ? {type,...step} : {type,moves:[step]};
            const seq = m.seq;
            const a = await go(m, 2, intent);
            assert.equal(m.seq, seq + 1);
            if (col === 25) {
                assert.ok(rider.health <= 0);
                assert.equal(m.unitById(rider.id), null);
                const last = a.moves ? a.moves[0] : a;
                assert.equal(last.fallen, true);
                assert.equal(last.pieceId, rider.id);
                assert.equal(last.to.col, 24);
                const ap = m.game.playerManager.getActionPoints(2);
                assert.equal((await m.applyIntent(2, intent)).ok, false);
                assert.equal(m.game.playerManager.getActionPoints(2), ap);
                assert.equal(m.seq, seq + 1);
            }
        }
    });
}

test('轻骑切换骑射再切回近战，攻击力与初始近战一致', async t => {
    const m = await setup(t, [[1,14,20,'cavalry']]);
    const p = m.game.grid[14][20], initial = p.attackPower;
    p.cavalryMode = 'archer';
    m.game.cavalryManager.updatePieceStats(p);
    assert.equal(p.attackPower, 6);
    p.cavalryMode = 'melee';
    m.game.cavalryManager.updatePieceStats(p);
    assert.equal(initial, p.attackPower);
    assert.equal(p.attackPower, 8);
});

for (const flag of [true, false]) {
    test(flag ? '轻骑扇形扫到同一军旗的三格只结算一次' : '同一扇形内三个不同目标都要受击', async t => {
        const m = await setup(t, [[2,14,25,'cavalry'], ...(flag ? [] : [13,14,15].map(r => [1,r,24,'spearman']))], flag);
        await go(m, 1, {type:'endTurn'});
        const g = m.game, victims = [13,14,15].map(r => g.grid[r][24]);
        const hp = victims.map(p => p.health);
        const ap = g.playerManager.getActionPoints(2);
        await go(m, 2, {type:'attack',from:{row:14,col:25},target:{row:14,col:24}});
        assert.equal(g.playerManager.getActionPoints(2), ap - 1);
        if (flag) assert.equal(hp[0] - victims[0].health, 8);
        else victims.forEach((p, i) => assert.ok(p.health < hp[i]));
    });
}

function publicGame() {
    return new PublicEventManager({
        rulesVersion:'3.2', aiPlayerId:2,
        playerManager:{ currentPlayerId:1, getActionPoints:()=>20, consumeActionPoints:()=>true },
        cardManager:{ cardTypes:{ sunshine:{ name:'阳光普照', cost:4, apply:()=>true } } }
    });
}
test('公共事件轮换五轮，牌堆保持原始权重和总数', () => {
    const e = publicGame();
    const deck = e._makeDeck().sort();
    for (let i = 0; i < 5; i++) {
        e._ensureDeck();
        assert.deepEqual(e.state.eventDeck.slice().sort(), deck);
        e.state.eventDiscard = e.state.eventDeck.splice(0);
    }
});
test('待表决存档重复恢复后，AI 继续支付且只结算一次', async () => {
    const e = publicGame();
    e.startEvent({cardId:'sunshine'});
    assert.ok(e.submitBid(1, 'half').ok);
    const save = e.getSaveData();
    e.resetForTest();
    const resumed = publicGame();
    resumed.applySaveData(save);
    resumed.applySaveData(save);
    await new Promise(r => setTimeout(r, 350));
    assert.equal(resumed.state.history.length, 1);
    assert.equal(resumed.state.lastResult.status, 'effective');
    assert.equal(resumed.state.pending, null);
});

test('治疗师权威结算就近三人，各加 6，冷却中重试不扣点', async t => {
    const m = await setup(t, [[1,14,15,'healer'], [1,14,16,'sword_warrior'], [1,15,15,'sword_warrior'],
        [1,13,15,'sword_warrior'], [1,14,18,'sword_warrior']]);
    const g = m.game, targets = [g.grid[14][16],g.grid[15][15],g.grid[13][15],g.grid[14][18]];
    targets.forEach(p => { p.health = 1; });
    const ap = g.playerManager.getActionPoints(1);
    const intent = {type:'attack',from:{row:14,col:15},target:{row:14,col:16}};
    await go(m,1,intent);
    assert.deepEqual(targets.map(p => p.health), [7,7,7,1]);
    assert.equal((await m.applyIntent(1,intent)).ok,false);
    assert.equal(g.playerManager.getActionPoints(1),ap-1);
});

test('在线治疗只发送一次指令，以服务端快照为准', async t => {
    const m = await setup(t, [[1,13,15,'healer'],[1,13,16,'sword_warrior']]);
    const g = m.game, h = g.grid[13][15], p = g.grid[13][16], sent = [];
    const ap = g.playerManager.getActionPoints(1);
    g.isServerMode=false; g.isOnlineMode=true; g.authorityMode=true;
    g.onlineBattle={connected:true,sendIntent(i){sent.push(i);return true;}};
    p.health=1;
    g.healerManager.playHealerAttackAnimation=()=>{};
    g.healerManager.executeSpace(h);
    assert.equal(sent.length,1);
    assert.equal(sent[0].type,'attack');
    assert.equal(sent[0].target.col,16);
    assert.equal(p.health,1);
    assert.equal(g.playerManager.getActionPoints(1),ap);
});

test('公共事件 11 种映射齐全，表决未通过不播放，联机重复快照只播一次', t => {
    const audio = require('../managers/audio_debug_manager');
    const e = publicGame(), played = [];
    for (const cardId of e._publicIds()) {
        const rule = audio.resolveEventSfx('public:event',{cardId,effective:true});
        assert.ok(rule && audio.SFX.some(x=>x.id===rule.id),cardId);
        assert.equal(audio.resolveEventSfx('public:event',{cardId,effective:false}),null);
    }
    assert.equal(e._publicIds().length,11);
    const old = global.eventBus;
    global.eventBus={emit(name,d){played.push([name,d.cardId]);}};
    t.after(()=>{global.eventBus=old;});
    const r = {serial:1,cardId:'sunshine',effective:true};
    e.game.isOnlineMode=true;
    e.applySaveData({serial:1,lastResult:r});
    assert.equal(played.length,0);
    e.applySaveData({serial:2,pending:{serial:2,cardId:'sunshine',bids:{1:null,2:null}}});
    const end = {serial:2,lastResult:{...r,serial:2}};
    e.applySaveData(end);
    e.applySaveData(end);
    assert.deepEqual(played,[['public:event','sunshine']]);
});

test('标准房即使带 3.2 标记也能用共享牌池抽牌，双方快照仍隔离', async t => {
    const m = new AuthoritativeMatch({mode:'standard',mapName:'完全平原.json',rulesVersion:'3.2'});
    t.after(()=>m.dispose());
    const cm=m.game.cardManager;
    cm.playerCards[1]=[];
    const n=cm.cardPool.length;
    await go(m,1,{type:'drawCard'});
    assert.equal(cm.cardPool.length,n-1);
    assert.equal(cm.playerCards[1].length,1);
    assert.equal(m.snapshotFor(2).save.cards[1].length,0);
});

test('公共事件支付量与退款对 9 种组合逐一核对，生效失败退全款', () => {
    for(const a of ['half','over','none']) for(const b of ['half','over','none']) for(const works of [true,false]) {
        const e=publicGame(), ap={1:20,2:20};
        e.game.aiPlayerId=null;
        e.game.cardManager.cardTypes.sunshine.apply=()=>works;
        e.game.playerManager.getActionPoints=p=>ap[p];
        e.game.playerManager.consumeActionPoints=(p,n)=>{ap[p]-=n;return true;};
        e.game.playerManager.refundActionPoints=(p,n)=>{ap[p]+=n;};
        assert.ok(e.startEvent({cardId:'sunshine'}));
        assert.equal(e.submitBid(3,a).ok,false);
        assert.ok(e.submitBid(1,a).ok);
        assert.equal(e.submitBid(1,a).ok,false);
        assert.ok(e.submitBid(2,b).ok);
        const effect=works&&(a==='over'||b==='over'||(a==='half'&&b==='half'));
        const cost={none:0,half:2,over:6};
        assert.equal(e.state.lastResult.effective,effect);
        assert.deepEqual(ap,{1:20-(effect?cost[a]:0),2:20-(effect?cost[b]:0)});
    }
});
