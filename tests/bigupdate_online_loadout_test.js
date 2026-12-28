#!/usr/bin/env node
/**
 * bigupdate_online_loadout_test.js — v3.1 在线权威：6+4 v2选卡 / 公共共享池+独立锦囊池 / 快照脱敏 / 建筑 intent
 * 覆盖：setLoadout v2校验与幂等、选卡公开但个人锦囊池不下发、prepPlace只准已选单位、prepPlaceBuilding只准已选建筑、
 *       公共卡共享库存/个人锦囊池/初始手牌合法、loadout提交后锁定、已布阵后拒绝更换。
 */
'use strict';
const { AuthoritativeMatch } = require('../server/engine/match');
const DL = require('../deployment_loadout.js');
let passed=0, failed=0;
async function check(name,fn){ try{const d=await fn();passed++;console.log('  OK    '+name+(d?' — '+d:''));}catch(e){failed++;console.log('  FAIL  '+name+' — '+(e&&e.message?e.message:e));} }
function assert(c,m){if(!c)throw new Error(m||'断言失败');}
function q(v){try{return JSON.stringify(v);}catch(_){return String(v);}}
function makeMatch(){ const m=new AuthoritativeMatch({mapName:'完全平原.json',mode:'deployment',enforceLoadout:true}); const g=m.game; g.fogOfWarManager.fogEnabled=false; return m; }
const LO1 = DL.validateLoadout({ version:2, units:['spearman','sword_warrior','axe_warrior','archer'], buildings:['wall','arrow_tower'], tactics:['quick_action','battle_medic','battle_armor','fire_attack'] }).loadout;
const LO2_OK = DL.validateLoadout({ version:2, units:['crossbowman','strongman','healer','ballista'], buildings:['campfire','wall'], tactics:['quick_action','battle_medic','armor_piercing_edge','voodoo_doll'] }).loadout;
assert(LO1 && LO1.version===2 && LO2_OK && LO2_OK.version===2, '测试loadout必须为合法v2');
const PUBLIC = new Set(DL.PUBLIC_CARD_IDS);
const count=(arr,id)=>(arr||[]).filter(x=>x===id).length;

(async()=>{
    await check('O1 setLoadout：非法/旧v1/公共卡入锦囊拒绝；合法6+4接受并锁定；对手选卡公开，个人锦囊池不下发', async()=>{
        const m=makeMatch();
        const bad=await m.applyIntent(1,{type:'setLoadout',loadout:{version:2,units:['spearman'],buildings:[],tactics:[]}});
        assert(!bad.ok,'缺槽/无单位应拒：'+q(bad).slice(0,180));
        const unknown=await m.applyIntent(1,{type:'setLoadout',loadout:Object.assign({},LO1,{units:LO1.units.slice(0,3).concat(['not_a_unit'])})});
        assert(!unknown.ok,'未知单位应拒');
        const oldv1=await m.applyIntent(1,{type:'setLoadout',loadout:{units:['spearman','archer'],cards:['quick_action'],buildings:['wall','campfire']}});
        assert(!oldv1.ok,'旧v1形状不得作为新局提交：'+q(oldv1).slice(0,160));
        const pub=await m.applyIntent(1,{type:'setLoadout',loadout:Object.assign({},LO1,{tactics:LO1.tactics.slice(0,3).concat(['sunshine'])})});
        assert(!pub.ok,'公共卡不能占锦囊槽：'+q(pub).slice(0,160));
        const ok1=await m.applyIntent(1,{type:'setLoadout',loadout:LO1}); assert(ok1.ok,'P1合法v2应接受：'+q(ok1).slice(0,220));
        const ok2=await m.applyIntent(2,{type:'setLoadout',loadout:LO2_OK}); assert(ok2.ok,'P2合法v2应接受：'+q(ok2).slice(0,220));
        const s1=m.snapshotFor(1).save, s2=m.snapshotFor(2).save;
        assert(s1.deploymentConfig&&s1.deploymentConfig.loadouts,'snapshot应含loadouts');
        assert(!!s1.deploymentConfig.loadouts[1]&&q(s1.deploymentConfig.loadouts[2])===q(LO2_OK),'P1应看到P2已确认卡组');
        assert(!!s2.deploymentConfig.loadouts[2]&&q(s2.deploymentConfig.loadouts[1])===q(LO1),'P2应看到P1已确认卡组');
        assert(s1.cardStates&&Array.isArray(s1.cardStates.tacticPools[2])&&s1.cardStates.tacticPools[2].length===0,'P1快照不应含P2锦囊剩余池');
        assert(s2.cardStates&&Array.isArray(s2.cardStates.tacticPools[1])&&s2.cardStates.tacticPools[1].length===0,'P2快照不应含P1锦囊剩余池');
        assert((s1.cards[2]||[]).length===0&&(s2.cards[1]||[]).length===0,'对手手牌仍应隐藏');
        const again=await m.applyIntent(1,{type:'setLoadout',loadout:LO1}); assert(again.ok,'相同loadout重复提交应幂等');
        const changed=await m.applyIntent(1,{type:'setLoadout',loadout:DL.generateRandomLoadout()});
        assert(!changed.ok&&changed.code==='loadout_locked','已提交后换选卡应loadout_locked：'+q(changed).slice(0,160));
        m.dispose(); return '非法/旧v1/公共入锦囊拒；合法收；快照脱敏含tacticPools；幂等+锁定';
    });
    await check('O2 prepPlace：未选单位拒且不扣金；已选单位可放；已布阵后换loadout拒；无loadout拒', async()=>{
        const m=makeMatch(); await m.applyIntent(1,{type:'setLoadout',loadout:LO1}); await m.applyIntent(2,{type:'setLoadout',loadout:LO2_OK});
        const g=m.game, gold0=g.playerManager.getGold(1);
        const rej=await m.applyIntent(1,{type:'prepPlace',row:2,col:2,unitType:'knight'});
        assert(!rej.ok,'未选knight应拒：'+q(rej).slice(0,160)); assert(g.playerManager.getGold(1)===gold0,'拒放不应扣金');
        let pos=null; for(let r=1;r<g.gridSizeY-1&&!pos;r++)for(let c=1;c<Math.floor(g.gridSizeX/2)-1;c++){if(!g.grid[r][c]){pos={r,c};break;}}
        assert(pos,'找不到空位');
        const ok=await m.applyIntent(1,{type:'prepPlace',row:pos.r,col:pos.c,unitType:'spearman'});
        assert(ok.ok,'已选spearman应可放：'+q(ok).slice(0,180)); assert(g.playerManager.getGold(1)===gold0-7,'应扣7金');
        const chg=await m.applyIntent(1,{type:'setLoadout',loadout:DL.generateRandomLoadout()});
        assert(!chg.ok&&chg.code==='already_placed','已布阵后换选卡应already_placed');
        const m2=makeMatch(); await m2.applyIntent(1,{type:'setLoadout',loadout:LO1});
        const noLo=await m2.applyIntent(2,{type:'prepPlace',row:2,col:30,unitType:'spearman'});
        assert(!noLo.ok&&noLo.code==='no_loadout','未提交loadout方应no_loadout');
        m.dispose(); m2.dispose(); return '未选拒/已选可放/已布阵锁定/无loadout拒';
    });
    await check('O3 公共池共享 + 个人锦囊独立：初始手牌合法、共享公共33−手牌=剩余、各池只含所选4锦囊；可抽', async()=>{
        const m=makeMatch(); await m.applyIntent(1,{type:'setLoadout',loadout:LO1}); await m.applyIntent(2,{type:'setLoadout',loadout:LO2_OK});
        const cm=m.game.cardManager, h1=cm.playerCards[1]||[], h2=cm.playerCards[2]||[];
        assert(h1.length===3&&h2.length===3,'双方初始手牌应各3张：'+q({h1,h2}));
        assert(h1.every(id=>PUBLIC.has(id)||LO1.tactics.includes(id)),'P1手牌含未选锦囊: '+q(h1));
        assert(h2.every(id=>PUBLIC.has(id)||LO2_OK.tactics.includes(id)),'P2手牌含未选锦囊: '+q(h2));
        const pubInHands=h1.concat(h2).filter(id=>PUBLIC.has(id)).length;
        assert(cm.cardPool.length===33-pubInHands,'共享公共池应=33−共同手牌公共数：'+q({pub:cm.cardPool.length,pubInHands}));
        for(const [pid,lo,hand] of [[1,LO1,h1],[2,LO2_OK,h2]]){
            const stock=lo.tactics.reduce((n,id)=>n+cm.baseCardPoolConfig[id],0), used=hand.filter(id=>!PUBLIC.has(id)).length;
            assert(cm.playerCardPools[pid].length===stock-used,'P'+pid+'锦囊剩余池数量不对');
            assert(cm.playerCardPools[pid].every(id=>lo.tactics.includes(id)),'P'+pid+'锦囊池混入未选牌');
        }
        cm.playerCards[1].pop(); cm.hasDrawnCard=false; const before=cm.cardPool.length+cm.playerCardPools[1].length;
        assert(cm.drawCard(1)===true,'清1张手牌后应可抽1张');
        assert(cm.playerCards[1].every(id=>PUBLIC.has(id)||LO1.tactics.includes(id)),'抽后P1手牌应仍合法');
        assert(cm.cardPool.length+cm.playerCardPools[1].length===before-1,'抽牌应使P1可见共享+个人池总数−1');
        const m0=makeMatch(); const bad=await m0.applyIntent(1,{type:'setLoadout',loadout:Object.assign({},LO1,{tactics:[]})});
        assert(!bad.ok,'v2不选满4锦囊应拒，不能出现0卡池');
        m.dispose(); m0.dispose(); return `P1=[${h1}] P2=[${h2}] 公共剩${cm.cardPool.length}/扣手牌${pubInHands}；共享+独立池抽取正确`;
    });
    await check('O4 prepPlaceBuilding：未选建筑拒；已选城墙/箭塔可放并广播；P2各自campfire', async()=>{
        const m=makeMatch(); await m.applyIntent(1,{type:'setLoadout',loadout:LO1}); await m.applyIntent(2,{type:'setLoadout',loadout:LO2_OK});
        const g=m.game, gold0=g.playerManager.getGold(1);
        const campRes=await m.applyIntent(1,{type:'prepPlaceBuilding',buildingId:'campfire',row:2,col:2,direction:'right'});
        assert(!campRes.ok,'P1未选campfire应拒'); assert(g.playerManager.getGold(1)===gold0,'拒绝不扣金');
        let pos=null; for(let r=1;r<g.gridSizeY-6&&!pos;r++)for(let c=1;c<Math.floor(g.gridSizeX/2)-4;c++){if(!g.grid[r][c]&&!g.grid[r][c+1]&&!g.grid[r][c+2]){pos={r,c};break;}}
        assert(pos,'找不到城墙空位');
        const wallRes=await m.applyIntent(1,{type:'prepPlaceBuilding',buildingId:'wall',row:pos.r,col:pos.c,direction:'right'});
        assert(wallRes.ok,'P1已选wall应可放：'+q(wallRes).slice(0,180)); assert(g.playerManager.getGold(1)===gold0-8,'应扣8金');
        const ev=(m.events||[]).find(e=>e.op==='prep_place_building'); assert(ev&&ev.data&&ev.data.structure&&ev.data.structure.type==='wall','应广播prep_place_building');
        assert(g.fortificationManager.getAllStructures().some(s=>s.type==='wall'&&s.player===1),'服务端应创建城墙');
        let pos2=null; for(let r=1;r<g.gridSizeY-3&&!pos2;r++)for(let c=Math.floor(g.gridSizeX/2)+2;c<g.gridSizeX-2;c++){if(!g.grid[r][c]){pos2={r,c};break;}}
        const camp2=await m.applyIntent(2,{type:'prepPlaceBuilding',buildingId:'campfire',row:pos2.r,col:pos2.c,direction:'right'});
        assert(camp2.ok,'P2已选campfire应可放：'+q(camp2).slice(0,180));
        m.dispose(); return '未选拒/已选收并扣金/广播事件/P2 campfire成功';
    });
    await check('O5 军旗放置：不受loadout槽限制（每方1面）；不扣金；重复拒绝', async()=>{
        const m=makeMatch(); await m.applyIntent(1,{type:'setLoadout',loadout:LO1}); await m.applyIntent(2,{type:'setLoadout',loadout:LO2_OK});
        const g=m.game, gold=g.playerManager.getGold(1);
        const b=await m.applyIntent(1,{type:'prepPlaceBuilding',buildingId:'banner',row:2,col:2,direction:'horizontal'});
        assert(b.ok,'军旗应可放：'+q(b).slice(0,160)); assert(g.playerManager.getGold(1)===gold,'军旗不扣金');
        const again=await m.applyIntent(1,{type:'prepPlaceBuilding',buildingId:'banner',row:5,col:2,direction:'horizontal'});
        assert(!again.ok,'同方第二面军旗应拒'); m.dispose(); return '免费/不占槽/每方一面';
    });
    console.log(`\n在线公开选卡/建筑 intent 测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed?1:0);
})();
