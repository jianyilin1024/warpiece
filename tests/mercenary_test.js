'use strict';
const assert = require('node:assert/strict');
const { AuthoritativeMatch } = require('../server/engine/match');
const {skipPrep} = require('./_prep_helpers');
const options = {mode:'deployment',mapName:'完全平原.json',mercenaries:true,rulesVersion:'3.2'};
function verify(lots, game, apprentice) {
    const total = lots.reduce((sum,l)=>sum+l.price,0);
    assert.ok(total>=20 && total<=100 && lots.length<=16);
    const count = type => lots.filter(l=>l.type===type).length;
    assert.ok(!count('spearman') || count('spearman')>=3);
    assert.ok(!count('sword_warrior') || count('sword_warrior')>=2);
    if (!apprentice) assert.equal(count('knight_apprentice'),0);
    const used=new Set();
    for (const lot of lots) {
        assert.equal(lot.price,game.buildingManager.deploymentUnits.find(u=>u.id===lot.type).basePrice);
        assert.ok(game.mercenaryManager.fits(lot,used));
        for(const c of game.getUnitOccupiedCells(lot.type,lot.row,lot.col,'right')) used.add(c.row*game.gridSizeX+c.col);
    }
}
(async()=>{
    const m = new AuthoritativeMatch(options);
    const g=m.game, auction=g.mercenaryManager;
    let seed=20;
    const rng=()=>((seed=seed*16807%2147483647)-1)/2147483646;
    for (let pid=1;pid<=2;pid++) {
        const r=await m.applyIntent(pid,{type:'prepPlace',row:4,col:pid===1?3:42,unitType:'knight'});
        assert.ok(r.ok,r.error);
        let apprentice=false;
        for (let i=0;i<200;i++) {
            const lots=auction.generate(rng);
            verify(lots,g,pid===2);
            if(lots.some(l=>l.type==='knight_apprentice')) apprentice=true;
        }
        assert.equal(apprentice,pid===2);
    }
    console.log('PASS 400 batches, prices, footprints, value, groups and knights');
    for (const pid of [1,2]) assert.ok((await skipPrep(m,pid)).ok);
    assert.ok(auction.pending);
    const lots=auction.state.lots;
    verify(lots,g,true);
    const bid=amounts=>({type:'mercenaryBid',amounts});
    const amounts=Array(lots.length).fill(0);
    for (const x of [lots[0].price/2, -1, 0.01, '100', null, 9999]) {
        amounts[0]=x;
        assert.equal((await m.applyIntent(1,bid(amounts))).code,'invalid_mercenary_bid');
    }
    assert.equal((await m.applyIntent(1,{type:'endTurn'})).code,'auction_pending');
    const gold=g.playerManager.getGold(1);
    amounts[0]=87;
    assert.ok((await m.applyIntent(1,bid(amounts))).ok);
    assert.equal(g.playerManager.getGold(1),gold);
    assert.equal((await m.applyIntent(1,bid(amounts))).code,'invalid_mercenary_bid');
    for (const snap of [m.snapshot(),m.snapshotFor(1),m.snapshotFor(2)]) {
        const data=snap.save.runtime.mercenaries;
        assert.equal(data.sealedBids,undefined);
        assert.equal(data.state.results,undefined);
        assert.equal(snap.save.playerStats[1].gold,gold);
    }
    const sealed=m.snapshot(true);
    const resumed=new AuthoritativeMatch(options);
    resumed.restoreState(sealed);
    const second=amounts.slice();
    second[0]=62;
    const result=await resumed.applyIntent(2,bid(second));
    assert.ok(result.ok,result.error);
    const after=resumed.snapshotFor(2).save;
    assert.equal(after.runtime.mercenaries.state.results[0].winner,1);
    assert.equal(after.playerStats[1].gold,gold-87);
    assert.equal((await resumed.applyIntent(2,bid(second))).code,'no_auction');
    assert.equal(resumed.game.playerManager.getGold(1),gold-87);
    assert.equal(resumed.game.grid[lots[0].row][lots[0].col].player,1);
    assert.ok((await m.applyIntent(2,bid(amounts))).ok);
    assert.equal(auction.state.results[0].winner,0);
    assert.equal(g.playerManager.getGold(1),gold);
    console.log('PASS strict, funds, no early gold deduction, secret, duplicate, pending gate, sealed resume, award once, tied/no bids');
    resumed.dispose();m.dispose();
})().catch(e=>{console.error(e);process.exitCode=1});
