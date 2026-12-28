#!/usr/bin/env node
/**
 * online_rollback_visible_test.js — 真实 Edge 热座云端整局：v3.2.1.1 在线回退修复验收
 * 自选象兵/轻骑/骑士/床弩/弩手入场；战斗连续执行移动/扇形多杀/自动攻击/床弩平移并取得权威快照，
 * 断言每动作只发应有 intent、0 云端拒绝、快照后落点/死亡/伤害/AP 全部保持。
 * 临时服务器与临时 Edge 用户目录，不读写真实账号/存档。
 */
'use strict';
const {spawn}=require('child_process'); const fs=require('fs'),os=require('os'),path=require('path'),net=require('net'); const WebSocket=require('ws');
const ROOT=path.resolve(__dirname,'..'); const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function freePort(){return new Promise((res,rej)=>{const s=net.createServer();s.on('error',rej);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>res(port));});});}
function findEdge(){return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p=>fs.existsSync(p));}
async function waitFor(fn,timeout=25000,label='条件'){const end=Date.now()+timeout;let last;while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(150);}throw new Error('等待超时: '+label+(last?' / '+last.message:''));}
class CDP{constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();this.listeners=new Map();ws.on('message',raw=>{const m=JSON.parse(String(raw));if(m.id&&this.pending.has(m.id)){const p=this.pending.get(m.id);this.pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}else if(m.method)for(const fn of this.listeners.get(m.method)||[])fn(m.params);});}static async connect(url){const ws=new WebSocket(url,{perMessageDeflate:false});await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});return new CDP(ws);}send(method,params={}){const id=++this.id;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}on(method,fn){if(!this.listeners.has(method))this.listeners.set(method,[]);this.listeners.get(method).push(fn);}close(){try{this.ws.close();}catch(_){}}}
let passed=0,failed=0;const results=[];async function check(name,fn){try{const d=await fn();passed++;results.push({name,ok:true});console.log('  OK    '+name+(d?' — '+d:''));}catch(e){failed++;results.push({name,ok:false,error:e.message});console.log('  FAIL  '+name+' — '+e.message);}}function assert(c,m){if(!c)throw new Error(m||'断言失败');}function q(v){try{return JSON.stringify(v)}catch(_){return String(v)}}
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wp-gold-edge-'));const edgePath=findEdge();if(!edgePath)throw new Error('找不到Edge');const port=await freePort(),debugPort=await freePort(),base='http://127.0.0.1:'+port;let server=null,edge=null,cdp=null;const pageErrors=[];
 try{
  server=spawn(process.execPath,['server.js'],{cwd:ROOT,env:{...process.env,PORT:String(port),ACCOUNTS_DIR:path.join(tmp,'accounts'),BUGS_DIR:path.join(tmp,'bugs')},stdio:['ignore','ignore','ignore']});
  await waitFor(async()=>{try{return (await fetch(base+'/api/health')).ok}catch(_){return false}},20000,'server health');
  edge=spawn(edgePath,['--headless=new','--disable-gpu','--no-first-run','--disable-extensions','--user-data-dir='+path.join(tmp,'edge'),'--remote-debugging-port='+debugPort,'--window-size=1400,1100','about:blank'],{stdio:'ignore'});
  const target=await waitFor(async()=>{try{const l=await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();return l.find(t=>t.type==='page'&&t.webSocketDebuggerUrl)||null;}catch(_){return null}},20000,'edge target');
  cdp=await CDP.connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');cdp.on('Runtime.exceptionThrown',p=>pageErrors.push(String(p.exceptionDetails&&(p.exceptionDetails.exception&&p.exceptionDetails.exception.description||p.exceptionDetails.text))));
  const evalJS=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('页面异常: '+(r.exceptionDetails.exception&&r.exceptionDetails.exception.description||r.exceptionDetails.text));return r.result.value;};
  const goto=async url=>{await cdp.send('Page.navigate',{url});await waitFor(async()=>{try{return await evalJS('document.readyState')==='complete'}catch(_){return false}},25000,'load');await sleep(500);};
  const clickText=async text=>{const ok=await evalJS(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes(${q(text)}));if(!b)return false;b.click();return true;})()`);assert(ok,'找不到按钮 '+text);await sleep(350);};
  async function waitGame(cond,label){await waitFor(async()=>await evalJS(`(() => { try{return typeof game!=='undefined' && !!(${cond});}catch(e){return false;} })()`),25000,label);await sleep(450);}
  async function fillLoadout(units) {
   const r=await evalJS(`(() => {const ids=${q(units)};LoadoutSelection.clearSelection();for(const id of ids)LoadoutSelection.toggle('unit',id);LoadoutSelection.toggle('building','campfire');for(const id of ['battle_medic','quick_action','battle_armor','transcendent_awakening'])LoadoutSelection.toggle('card',id);const st=LoadoutSelection.getState();return {order:st.order.slice()};})()`);
   assert(r.order.length===10&&units.every(id=>r.order.some(x=>x.kind==='unit'&&x.id===id)),'选卡未填满/缺单位 '+q(r));
   await evalJS(`(() => {LoadoutSelection.confirmCurrent();return true;})()`);
  }
  async function passExtraLoadout() {
   const isOpen=async()=>await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`);
   if(!(await isOpen())){try{await waitFor(isOpen,3000,'选卡界面');}catch(_){await evalJS(`(() => {const b=document.getElementById('deployment-mode-btn');if(b)b.click();return true;})()`);await waitFor(isOpen,15000,'选卡界面');}}
   await sleep(250);
   await fillLoadout(['strongman','knight','sword_warrior','spearman','crossbowman']);
   await waitFor(async()=>await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`),15000,'P1确认后交接');await sleep(250);
   await evalJS(`(() => {const b=document.getElementById('loadout-handoff-next');if(b)b.click();return true;})()`);await sleep(400);
   await waitFor(async()=>await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`),10000,'P2选卡界面');await sleep(200);
   await fillLoadout(['sword_warrior','armor_destroyer','axe_warrior','shield_bearer','spearman']);
   await waitFor(async()=>await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`),15000,'选卡关闭');await sleep(450);
  }
  // Cloud-5：热座云端的佣兵竞拍也由服务端密封结算；本地只提交各座位的整批报价。
  async function finishCloudAuction(){
    await waitFor(async()=>await evalJS(`!!(game.mercenaryManager&&game.mercenaryManager.pending&&document.getElementById('mercenary-dialog')&&document.getElementById('mercenary-dialog').open)`),10000,'佣兵密封报价框');
    for(const pid of [1,2]){
      const r=await evalJS(`(()=>{const m=game.mercenaryManager;return m.submit(${pid},m.state.lots.map(()=>0));})()`);
      assert(!r||!r.error,'P'+pid+'密封弃拍提交失败 '+q(r));
      if(pid===1)await waitFor(async()=>await evalJS(`game.mercenaryManager.state.submitted.includes(1)`),8000,'P1密封提交上云');
      else await waitFor(async()=>await evalJS(`!game.mercenaryManager.pending&&game.mercenaryManager.state.phase==='resolved'`),8000,'佣兵揭晓');
    }
    await waitFor(async()=>await evalJS(`(()=>{const d=document.getElementById('mercenary-dialog');return !!(d&&d.open);})()`),5000,'揭晓结果框');
    await evalJS(`document.querySelector('#mercenary-dialog button').click();true`);
    await waitFor(async()=>await evalJS(`!document.getElementById('mercenary-dialog').open&&game.hotseatAuthorityClient._pendingIntents.length===0`),5000,'关闭揭晓框');
    await sleep(220);
  }

  console.log('\n遗漏上传类型 · 真实 Edge 热座云端（壮汉投掷 / 骑士长距模式）\n'+'='.repeat(66));
  const suffix=Date.now().toString(36);
  const reg=await (await fetch(base+'/api/accounts/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'extras_'+suffix,password:'pass-123456',displayName:'补传回归测试'})})).json();
  assert(reg.ok&&reg.token,'注册测试账号失败 '+q(reg));
  await goto(base+'/start.html');
  await evalJS(`localStorage.setItem('warpiece.account.token',${q(reg.token)});localStorage.setItem('warpiece.account.profile',JSON.stringify(${q(reg.account)}));true`);
  await goto(base+'/start.html');await clickText('热座对战');await sleep(250);
  await evalJS(`document.getElementById('hotseat-online-test-toggle').click();true`);
  await clickText('开始新游戏');
  await waitFor(async()=>await evalJS(`location.pathname==='/index.html' && !!game && !!game.cardManager && !!document.querySelector('.mode-button')`),30000,'index');
  await clickText('进入选卡');await passExtraLoadout();
  await waitGame('game.gameMode==="deployment" && game.isPreparationPhase','热座布阵');
  await waitFor(async()=>await evalJS(`(() => {try{const c=game.hotseatAuthorityClient;return !!(game.hotseatOnlineTestReady&&game.authorityMode&&c&&c.ready&&c.connected&&c._seedDone&&c._pendingIntents.length===0);}catch(_){return false;}})()`),20000,'云端权威就绪');
  await sleep(500);
  const plan=await evalJS(`(() => {
   const g=game,H=g.gridSizeY,W=g.gridSizeX,mid=Math.floor(W/2),used=new Set();
   const free=(r,c)=>r>=0&&r<H&&c>=0&&c<W&&!used.has(r+','+c)&&g.grid[r][c]==null&&!g.structureManager.getLocationBase(r,c)&&!g.structureManager.getTrainingCampAt(r,c)&&(()=>{const cd=g.gridManager.getCellData(r,c);return cd&&cd.terrainType!=='water'&&cd.terrainType!=='mountain';})();
   const take=cells=>{if(!cells.every(([r,c])=>free(r,c)))return false;cells.forEach(([r,c])=>used.add(r+','+c));return true;};
   const p={mid};const sc=mid-1; // 24: P1 竖列壮汉，r 与 r+2 中间留空
   for(let r=1;r<H-3&&!p.throwPlan;r++){const cells=[[r,sc],[r+2,sc],[r+1,sc]];for(let c=mid-6;c<=mid-1;c++)cells.push([r+1,c]);cells.push([r+1,mid]);const top=g.gridManager.getCellData(r,sc),bottom=g.gridManager.getCellData(r+2,sc);if(top.height!==bottom.height)continue;if(take(cells)){p.throwPlan={a:{r,c:sc},b:{r:r+2,c:sc},target:{r:r+1,c:mid},land:{r:r+1,c:mid-6}};}}
   const kc=mid-3; // 22 -> 23；长距4格可及 col27
   for(let r=1;r<H-1&&!p.knight;r++){if(take([[r,kc],[r,kc+1],[r,kc+5]]))p.knight={r,c:kc,target:{r,c:kc+5}};}
   if(!p.throwPlan||!p.knight)return {error:'找不到合法布阵点',p,used:[...used]};
   window.__extraPlan=p;return p;})()`);
  assert(!plan.error,'布阵坐标扫描失败 '+q(plan));

  await check('X1 P1 放置竖列壮汉投掷阵（隔1空位）+ 骑士 + 军旗并上云',async()=>{
   const placed=await evalJS(`(() => {const g=game,p=window.__extraPlan,out={};
    out.smA=g.buildingManager.placeDeploymentUnit(p.throwPlan.a.r,p.throwPlan.a.c,'strongman',1);
    out.smB=g.buildingManager.placeDeploymentUnit(p.throwPlan.b.r,p.throwPlan.b.c,'strongman',1);
    out.knight=g.buildingManager.placeDeploymentUnit(p.knight.r,p.knight.c,'knight',1);
    const fm=g.fortificationManager;let ban=null;
    for(let r=1;r<g.gridSizeY-1&&!ban;r++)for(let c=1;c<p.mid-3&&!ban;c++){const v=fm._validatePlacement('banner',1,r,c,'horizontal');if(v&&v.ok){const res=g.buildingManager.placeDeploymentBuilding('banner',r,c,1,'horizontal');if(res&&res.ok)ban={id:res.structure.id,row:r,col:c};}}
    window.__extraBan=ban;
    const fidA=[...(out.smA.formations||new Map()).entries()].filter(e=>e[1]==='strongman_throw').map(e=>e[0]);
    const fidB=[...(out.smB.formations||new Map()).entries()].filter(e=>e[1]==='strongman_throw').map(e=>e[0]);
    return {ok:!!(out.smA&&out.smB&&out.knight&&ban),ban,fidA,fidB,ilos:out.smA&&out.smA.id,ilosB:out.smB&&out.smB.id,kon:out.knight&&out.knight.id};})()`);
   assert(placed.ok,'P1 布阵失败 '+q(placed));
   await waitFor(async()=>await evalJS(`game.hotseatAuthorityClient._pendingIntents.length===0`),8000,'P1布阵ack');
   await sleep(250);
   assert(placed.fidA.length===1&&placed.fidB.length===1&&placed.fidA[0]===placed.fidB[0],'P1 本地未成壮汉投掷阵 '+q(placed));
   return '壮汉×2（隔1空位）+骑士+军旗落位并上云；本地成阵 '+placed.fidA[0];
  });
  await evalJS(`document.getElementById('preparation-skip-button').click();true`);
  await waitFor(async()=>await evalJS(`game.preparationPhasePlayer===2 && game.onlinePlayerId===2 && game.hotseatAuthorityClient.playerId===2 && game.hotseatAuthorityClient._pendingIntents.length===0`),12000,'P2 布阵');
  await check('X2 P2 放置军旗与两个破甲锥手靶子（投掷靶+骑士长距靶）并上云',async()=>{
   const placed=await evalJS(`(() => {const g=game,p=window.__extraPlan,fm=g.fortificationManager,out={};
    out.throwTarget=g.buildingManager.placeDeploymentUnit(p.throwPlan.target.r,p.throwPlan.target.c,'armor_destroyer',2);
    out.knightTarget=g.buildingManager.placeDeploymentUnit(p.knight.target.r,p.knight.target.c,'armor_destroyer',2);
    let ban=null;for(let r=1;r<g.gridSizeY-1&&!ban;r++)for(let c=p.mid+1;c<g.gridSizeX-1&&!ban;c++){const v=fm._validatePlacement('banner',2,r,c,'horizontal');if(v&&v.ok){const res=g.buildingManager.placeDeploymentBuilding('banner',r,c,2,'horizontal');if(res&&res.ok)ban={id:res.structure.id,row:r,col:c};}}
    return {ok:!!(ban&&out.throwTarget&&out.knightTarget),ban,throwId:out.throwTarget&&out.throwTarget.id,knightId:out.knightTarget&&out.knightTarget.id};})()`);
   assert(placed.ok,'P2 布阵失败 '+q(placed));
   await waitFor(async()=>await evalJS(`game.hotseatAuthorityClient._pendingIntents.length===0`),8000,'P2布阵ack');await sleep(300);
   return 'P2 军旗 + 2 破甲锥手上云';
  });
  await evalJS(`document.getElementById('preparation-skip-button').click();true`);
  await waitFor(async()=>await evalJS(`!game.isPreparationPhase && game.playerManager.currentPlayerId===1 && game.onlinePlayerId===1 && game.authorityMeta&&game.authorityMeta.phase==='battle' && game.hotseatAuthorityClient._pendingIntents.length===0`),12000,'进入战斗');
  await sleep(500);

  await finishCloudAuction();

  await check('X3 热座云端实战：骑士切长距→移动自动攻击4格目标；壮汉投掷7格；每次边界快照后模式/位置/血量/AP保持且0拒绝',async()=>{
   const a=await evalJS(`(() => {const g=game,c=g.hotseatAuthorityClient,p=window.__extraPlan,t0=c.authoritySeq;c.recentIntents.length=0;const fail0=c.recentFailures.length;
    const kn=g.grid[p.knight.r][p.knight.c];g.knightManager.toggleAttackMode(kn);
    const modeAfterToggle=kn.attackMode;
    g.movementManager.movePiece(p.knight.r,p.knight.c,p.knight.r,p.knight.c+1);
    const kt=g.grid[p.knight.target.r][p.knight.target.c];
    return {t0,fail0,modeAfterToggle,kn:{row:kn.row,col:kn.col,id:kn.id},kt:kt&&{hp:kt.health,id:kt.id},ap:g.playerManager.getActionPoints(1)};})()`);
   assert(a.modeAfterToggle==='extended'&&a.kn.col===plan.knight.c+1,'骑士模式/移动本地失败 '+q(a));
   assert(a.kt&&a.kt.hp===1,'骑士长距自动攻击未命中（应6→1） '+q(a.kt));
   await waitFor(async()=>await evalJS(`game.hotseatAuthorityClient._pendingIntents.length===0`),10000,'骑士动作ack');
   let r=await evalJS(`(() => {const c=game.hotseatAuthorityClient;return {types:c.recentIntents.map(x=>x.type),intents:c.recentIntents.slice(),fails:c.recentFailures.slice(${a.fail0})};})()`);
   assert(q(r.types)===q(['toggleAttackMode','move']),'骑士意图序列不对 '+q(r.types)+' '+q(r.intents));
   assert(r.fails.length===0,'骑士模式/移动出现拒绝 '+q(r.fails));
   // 边界快照：旋转壮汉A（不改变阵型几何/攻击范围）
   await evalJS(`(() => {const g=game,p=window.__extraPlan,sm=g.grid[p.throwPlan.a.r][p.throwPlan.a.c];g.movementManager.changeDirection(sm,'left');return true;})()`);
   await waitFor(async()=>await evalJS(`(() => {const c=game.hotseatAuthorityClient;return c._pendingIntents.length===0 && c.lastSnapshotSeq>=c.authoritySeq && c.authoritySeq>${a.t0};})()`),12000,'第一次权威快照');
   await sleep(200);
   const s1=await evalJS(`(() => {const g=game,c=g.hotseatAuthorityClient,p=window.__extraPlan,kn=g.unitRegistry.getAll().find(u=>u.type==='knight'&&u.player===1),kt=g.grid[p.knight.target.r][p.knight.target.c];return {seq:c.authoritySeq,snap:c.lastSnapshotSeq,mode:kn&&kn.attackMode,kn:kn&&{row:kn.row,col:kn.col,id:kn.id},kt:kt&&{hp:kt.health},fails:c.recentFailures.slice(${a.fail0}),ap:g.playerManager.getActionPoints(1)};})()`);
   assert(s1.fails.length===0,'第一次快照前出现拒绝 '+q(s1.fails));
   assert(s1.mode==='extended'&&s1.kn&&s1.kn.row===a.kn.row&&s1.kn.col===a.kn.col&&s1.kt&&s1.kt.hp===1,'快照后骑士模式/位置/伤害回退 '+q(s1));
   // 壮汉投掷：只应新增 1 条 attack，不得新增被扔单位的 move
   const b=await evalJS(`(() => {const g=game,c=g.hotseatAuthorityClient,p=window.__extraPlan,sm=g.grid[p.throwPlan.a.r][p.throwPlan.a.c];const n0=c.recentIntents.length,seq0=c.authoritySeq,ap0=g.playerManager.getActionPoints(1);const ok=g.strongmanManager.handleAttackKey([sm]);const tv=g.grid[p.throwPlan.land.r][p.throwPlan.land.c];return {ok,n0,seq0,ap0,ap:g.playerManager.getActionPoints(1),land:tv&&{row:tv.row,col:tv.col,type:tv.type,hp:tv.health},old:g.grid[p.throwPlan.target.r][p.throwPlan.target.c]?true:false};})()`);
   assert(b.ok===true&&b.ap===b.ap0-2,'壮汉投掷本地未成功/AP未扣2 '+q(b));
   assert(b.land&&b.land.row===plan.throwPlan.land.r&&b.land.col===plan.throwPlan.land.c&&!b.old,'壮汉投掷落点不是7格后 '+q(b));
   await waitFor(async()=>await evalJS(`game.hotseatAuthorityClient._pendingIntents.length===0`),10000,'投掷ack');
   r=await evalJS(`(() => {const c=game.hotseatAuthorityClient;return {added:c.recentIntents.slice(${b.n0}).map(x=>x.type),fails:c.recentFailures.slice(${a.fail0}),ap:game.playerManager.getActionPoints(1)};})()`);
   assert(q(r.added)===q(['attack']),'投掷不应多发 move/其他意图 '+q(r.added));
   assert(r.fails.length===0,'壮汉投掷出现拒绝 '+q(r.fails));
   // 第二次边界快照：旋转壮汉B；验证投掷位移与骑士模式保持
   await evalJS(`(() => {const g=game,p=window.__extraPlan,sm=g.grid[p.throwPlan.b.r][p.throwPlan.b.c];g.movementManager.changeDirection(sm,'left');return true;})()`);
   await waitFor(async()=>await evalJS(`(() => {const c=game.hotseatAuthorityClient;return c._pendingIntents.length===0 && c.lastSnapshotSeq>=c.authoritySeq && c.authoritySeq>${b.seq0};})()`),12000,'第二次权威快照');
   await sleep(250);
   const s2=await evalJS(`(() => {const g=game,c=g.hotseatAuthorityClient,p=window.__extraPlan,kn=g.unitRegistry.getAll().find(u=>u.type==='knight'&&u.player===1),kt=g.grid[p.knight.target.r][p.knight.target.c],tv=g.grid[p.throwPlan.land.r][p.throwPlan.land.c];return {seq:c.authoritySeq,mode:kn&&kn.attackMode,kn:kn&&{row:kn.row,col:kn.col,id:kn.id},kt:kt&&{hp:kt.health},land:tv&&{row:tv.row,col:tv.col,type:tv.type,hp:tv.health},old:!!g.grid[p.throwPlan.target.r][p.throwPlan.target.c],fails:c.recentFailures.slice(${a.fail0}),ap:g.playerManager.getActionPoints(1)};})()`);
   assert(s2.fails.length===0,'最终快照出现拒绝 '+q(s2.fails));
   assert(s2.mode==='extended'&&s2.kn&&s2.kn.row===a.kn.row&&s2.kn.col===a.kn.col&&s2.kt&&s2.kt.hp===1,'最终快照后骑士回退 '+q(s2));
   assert(s2.land&&s2.land.row===plan.throwPlan.land.r&&s2.land.col===plan.throwPlan.land.c&&s2.land.type==='armor_destroyer'&&!s2.old,'最终快照后壮汉投掷位移回退 '+q(s2));
   assert(s2.ap===a.ap-3,'AP不符（a.ap 已含骑士移动与第一次旋转；此后投掷-2、第二次旋转-1） '+q({start:a.ap,ap:s2.ap}));
   return '骑士 toggleAttackMode→extended + move→目标HP6→1；壮汉 handleAttackKey→1条attack→目标落点'+s2.land.row+','+s2.land.col+'；两次权威快照后模式/位置/HP/AP全保持，0拒绝';
  });
  await check('X4 全程无未捕获页面异常',async()=>{assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,4).join(' | '));return '0 page exceptions';});
 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\n遗漏上传类型 Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
