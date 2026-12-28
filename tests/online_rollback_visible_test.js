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
   const r=await evalJS(`(() => {const ids=${q(units)};LoadoutSelection.clearSelection();for(const id of ids)LoadoutSelection.toggle('unit',id);LoadoutSelection.toggle('building','campfire');for(const id of ['battle_medic','quick_action','battle_armor','transcendent_awakening'])LoadoutSelection.toggle('card',id);const st=LoadoutSelection.getState();return {order:st.order.slice(),handoff:st.handoff};})()`);
   assert(r.order.length===10&&units.every(id=>r.order.some(x=>x.kind==='unit'&&x.id===id)),'选卡未填满/缺单位 '+q(r));
   await evalJS(`(() => {LoadoutSelection.confirmCurrent();return true;})()`);
  }
  async function passRollbackLoadout() {
   const isOpen=async()=>await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`);
   if(!(await isOpen())){try{await waitFor(isOpen,3000,'选卡界面');}catch(_){await evalJS(`(() => {const b=document.getElementById('deployment-mode-btn');if(b)b.click();return true;})()`);await waitFor(isOpen,15000,'选卡界面');}}
   await sleep(250);
   await fillLoadout(['crossbowman','elephant_warrior','cavalry','knight','ballista']);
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

  console.log('\n在线回退 / 新报BUG · 真实 Edge 热座云端\n'+'='.repeat(58));
  const suffix=Date.now().toString(36);
  const reg=await (await fetch(base+'/api/accounts/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'rollback_'+suffix,password:'pass-123456',displayName:'回退复现测试'})})).json();
  assert(reg.ok&&reg.token,'注册测试账号失败 '+q(reg));
  await goto(base+'/start.html');
  await evalJS(`localStorage.setItem('warpiece.account.token',${q(reg.token)});localStorage.setItem('warpiece.account.profile',JSON.stringify(${q(reg.account)}));true`);
  await goto(base+'/start.html');await clickText('热座对战');await sleep(250);
  await evalJS(`document.getElementById('hotseat-online-test-toggle').click();true`);
  await clickText('开始新游戏');
  await waitFor(async()=>await evalJS(`location.pathname==='/index.html' && !!game && !!game.cardManager && !!document.querySelector('.mode-button')`),30000,'index');
  await clickText('进入选卡');await passRollbackLoadout();
  await waitGame('game.gameMode==="deployment" && game.isPreparationPhase','热座布阵');
  await waitFor(async()=>await evalJS(`(() => {try{const c=game.hotseatAuthorityClient;return !!(game.hotseatOnlineTestReady&&game.authorityMode&&c&&c.ready&&c.connected&&c._seedDone&&c._pendingIntents.length===0);}catch(_){return false;}})()`),20000,'云端权威就绪');
  await sleep(500);
  await check('E1 真实开一局热座云端：选卡含象兵/轻骑/骑士/床弩，双方选卡自动上云并进入战斗',async()=>{
   const r=await evalJS(`(() => {const g=game,lo=g.deploymentConfig&&g.deploymentConfig.loadouts||{};return {p1:lo[1]&&lo[1].units,p2:lo[2]&&lo[2].units,ready:g.hotseatOnlineTestReady,prep:g.isPreparationPhase,op:g.onlinePlayerId};})()`);
   assert(r.ready&&r.prep&&r.op===1&&r.p1.includes('elephant_warrior')&&r.p1.includes('cavalry')&&r.p1.includes('knight')&&r.p1.includes('ballista')&&r.p2.includes('armor_destroyer'),'选卡/云端状态不对 '+q(r));
   return 'P1='+q(r.p1)+' · P2='+q(r.p2);
  });
  const plan=await evalJS(`(() => {
   const g=game,H=g.gridSizeY,mid=Math.floor(g.gridSizeX/2),used=new Set();
   const free=(r,c)=>r>=0&&r<H&&c>=0&&c<g.gridSizeX&&!used.has(r+','+c)&&g.grid[r][c]==null&&!g.structureManager.getLocationBase(r,c)&&!g.structureManager.getTrainingCampAt(r,c)&&(()=>{const cd=g.gridManager.getCellData(r,c);return cd&&cd.terrainType!=='water'&&cd.terrainType!=='mountain';})();
   const take=cells=>{if(!cells.every(([r,c])=>free(r,c)))return false;cells.forEach(([r,c])=>used.add(r+','+c));return true;};
   const p={mid};
   for(let r=1;r<H-1&&!p.ele;r++){const c=mid-4;if(take([[r,c],[r,c+1],[r,c+2]]))p.ele={r,c};}
   for(let r=1;r<H-1&&!p.cav;r++){const c=mid-1,cells=[[r,c],[r-1,mid],[r,mid],[r+1,mid]];if(take(cells)){p.cav={r,c};p.cavTargets=[{r:r-1,c:mid},{r,c:mid},{r:r+1,c:mid}];}}
   for(let r=1;r<H-1&&!p.knight;r++){const c=mid-2;if(take([[r,c],[r,c+1],[r,c+2]])){p.knight={r,c};p.knightTarget={r,c:mid};}}
   for(let r=1;r<H-1&&!p.ball;r++){const c=mid-6,cells=[];for(let dr=-1;dr<=1;dr++)for(let dc=-1;dc<=2;dc++)cells.push([r+dr,c+dc]);if(take(cells))p.ball={r,c};}
   for(let r=1;r<H-1&&!p.xb;r++)for(let c=1;c<mid&&!p.xb;c++){if(take([[r,c]]))p.xb={r,c};}
   if(!p.ele||!p.cav||!p.knight||!p.ball||!p.xb)return {error:'找不到合法布阵点',p,used:[...used]};
   window.__plan=p;return p;})()`);
  assert(!plan.error,'布阵坐标扫描失败 '+q(plan));

  await check('E2 P1 通过正式布阵入口放置象兵/轻骑/骑士/床弩与军旗，均上传并经云端确认',async()=>{
   const placed=await evalJS(`(() => {const g=game,p=window.__plan,out={};
    for(const [k,type] of [['ele','elephant_warrior'],['cav','cavalry'],['knight','knight'],['ball','ballista'],['xb','crossbowman']]){
     const u=g.buildingManager.placeDeploymentUnit(p[k].r,p[k].c,type,1);out[k]=u?{id:u.id,row:u.row,col:u.col,dir:u.direction,occ:(u.occupiedCells||[]).map(c=>c.row+','+c.col)}:null;
    }
    const fm=g.fortificationManager;let ban=null;
    for(let r=1;r<g.gridSizeY-1&&!ban;r++)for(let c=1;c<p.mid-3&&!ban;c++){const v=fm._validatePlacement('banner',1,r,c,'horizontal');if(v&&v.ok){const res=g.buildingManager.placeDeploymentBuilding('banner',r,c,1,'horizontal');if(res&&res.ok)ban={id:res.structure.id,row:r,col:c};}}
    window.__p1ban=ban;return {out,ban};})()`);
   assert(placed.out.ele&&placed.out.cav&&placed.out.knight&&placed.out.ball&&placed.out.xb&&placed.ban,'P1 布阵失败 '+q(placed));
   await waitFor(async()=>await evalJS(`game.hotseatAuthorityClient._pendingIntents.length===0`),8000,'P1布阵ack');
   const diag=await evalJS(`(() => {const c=game.hotseatAuthorityClient;return {fails:c.recentFailures.slice(-3),intents:c.recentIntents.map(x=>x.type),ban:!!game.fortificationManager.getBanner(1)};})()`);
   assert(diag.ban&&diag.fails.length===0&&diag.intents.filter(t=>t==='prepPlace').length>=4,'P1布阵未全部上云/有拒绝 '+q(diag));
   return '5 单位+军旗本地与云端一致；prepPlace×'+diag.intents.filter(t=>t==='prepPlace').length+'；0 拒绝';
  });

  await evalJS(`document.getElementById('preparation-skip-button').click();true`);
  await waitFor(async()=>await evalJS(`game.preparationPhasePlayer===2 && game.onlinePlayerId===2 && game.hotseatAuthorityClient.playerId===2 && game.hotseatAuthorityClient._pendingIntents.length===0`),12000,'P2 布阵');
  await check('E3 P2 通过正式入口放置军旗与 4 个靶子单位（轻骑三目标 + 骑士单体目标）',async()=>{
   const placed=await evalJS(`(() => {const g=game,p=window.__plan,fm=g.fortificationManager,out={};
    let ban=null;for(let r=1;r<g.gridSizeY-1&&!ban;r++)for(let c=p.mid+1;c<g.gridSizeX-1&&!ban;c++){const v=fm._validatePlacement('banner',2,r,c,'horizontal');if(v&&v.ok){const res=g.buildingManager.placeDeploymentBuilding('banner',r,c,2,'horizontal');if(res&&res.ok)ban={id:res.structure.id,row:r,col:c};}}
    out.targets=p.cavTargets.map(t=>{const u=g.buildingManager.placeDeploymentUnit(t.r,t.c,'armor_destroyer',2);return u?{r:t.r,c:t.c,id:u.id,hp:u.health}:null;});
    const kt=g.buildingManager.placeDeploymentUnit(p.knightTarget.r,p.knightTarget.c,'armor_destroyer',2);out.knightTarget=kt?{r:p.knightTarget.r,c:p.knightTarget.c,id:kt.id,hp:kt.health}:null;
    return {ban,out};})()`);
   assert(placed.ban&&placed.out.targets.every(Boolean)&&placed.out.targets.length===3&&placed.out.knightTarget,'P2 布阵失败 '+q(placed));
   await waitFor(async()=>await evalJS(`game.hotseatAuthorityClient._pendingIntents.length===0`),8000,'P2布阵ack');
   await sleep(300);
   return 'P2 军旗+4 破甲锥手上云（3 个扇形靶 + 1 个骑士靶）';
  });

  await evalJS(`document.getElementById('preparation-skip-button').click();true`);
  await waitFor(async()=>await evalJS(`!game.isPreparationPhase && game.playerManager.currentPlayerId===1 && game.onlinePlayerId===1 && game.authorityMeta&&game.authorityMeta.phase==='battle' && game.hotseatAuthorityClient._pendingIntents.length===0`),12000,'进入战斗');
  await sleep(500);

  await finishCloudAuction();

  await check('E4 战斗回放：象兵移一格 + 轻骑扇形三杀 + 骑士移动自动攻击 + 床弩平移；权威快照后全部保持、0 拒绝',async()=>{
   const a=await evalJS(`(() => {const g=game,c=g.hotseatAuthorityClient,p=window.__plan;c.recentIntents.length=0;const fail0=c.recentFailures.length;const out={fail0,t0:c.authoritySeq,s0:c.lastSnapshotSeq};
    const ele=g.grid[p.ele.r][p.ele.c];out.ele0={row:ele.row,col:ele.col,dir:ele.direction,occ:(ele.occupiedCells||[]).map(x=>x.row+','+x.col)};
    g.movementManager.movePiece(p.ele.r,p.ele.c+1,p.ele.r,p.ele.c+2);
    out.ele1={row:ele.row,col:ele.col,dir:ele.direction,occ:(ele.occupiedCells||[]).map(x=>x.row+','+x.col)};
    const cav=g.grid[p.cav.r][p.cav.c];out.cavAttack=g.cavalryManager.attack(cav);
    out.cavTargets=p.cavTargets.map(t=>{const u=g.grid[t.r][t.c];return u?{hp:u.health,dead:!!u.isDead}:null;});
    const kn=g.grid[p.knight.r][p.knight.c];g.movementManager.movePiece(p.knight.r,p.knight.c,p.knight.r,p.knight.c+1);out.knight1={row:kn.row,col:kn.col};
    const kt=g.grid[p.knightTarget.r][p.knightTarget.c];out.knightTarget=kt?{hp:kt.health,dead:!!kt.isDead}:null;
    const bal=g.grid[p.ball.r][p.ball.c];out.bal0={row:bal.row,col:bal.col};g.movementManager.movePiece(p.ball.r,p.ball.c,p.ball.r,p.ball.c+1);out.bal1={row:bal.row,col:bal.col};
    out.ap=g.playerManager.getActionPoints(1);return out;})()`);
   assert(a.cavAttack===true,'轻骑近战未发动');
   assert(a.ele1.row===a.ele0.row&&a.ele1.col===a.ele0.col+1&&a.ele1.occ.join(' ')===[a.ele0.row+','+(a.ele0.col+1),a.ele0.row+','+(a.ele0.col+2)].join(' '),'象兵本地未右移一格 '+q(a));
   assert(a.cavTargets.length===3&&a.cavTargets.every(x=>!x||x.dead),'轻骑未扇杀三目标（应全部死亡/移出grid） '+q(a.cavTargets));
   assert(a.knight1.col===plan.knight.c+1&&a.knightTarget&&a.knightTarget.hp===1&&!a.knightTarget.dead,'骑士移动自动攻击本地结果错 '+q(a));
   assert(a.bal1.col===plan.ball.c+1,'床弩本地未右移 '+q(a));
   await waitFor(async()=>await evalJS(`game.hotseatAuthorityClient._pendingIntents.length===0`),10000,'四项动作 ack');
   const i=await evalJS(`(() => {const c=game.hotseatAuthorityClient;return {types:c.recentIntents.map(x=>x.type),intents:c.recentIntents.map(x=>x.intent),fails:c.recentFailures.slice(${a.fail0})};})()`);
   assert(q(i.types)===q(['move','attack','move','move']),'意图序列不对（可能重复攻击/漏移动）: '+q(i.types)+' '+q(i.intents));
   assert(i.fails.length===0,'出现云端拒绝: '+q(i.fails));
   const sentEle=i.intents[0];assert(sentEle.type==='move'&&sentEle.from.row===plan.ele.r&&sentEle.from.col===plan.ele.c&&sentEle.to.col===plan.ele.c+1,'象兵意图不是 anchor→newAnchor: '+q(sentEle));
   // 让下一次边界结算：未动过的弩手原地转向（合法 rotate 边界意图）→ 服务端立刻发权威快照
   await evalJS(`(() => {const g=game,p=window.__plan,xb=g.grid[p.xb.r][p.xb.c];g.movementManager.changeDirection(xb,'left');return true;})()`);
   await waitFor(async()=>await evalJS(`(() => {const c=game.hotseatAuthorityClient;return c._pendingIntents.length===0 && c.lastSnapshotSeq>=c.authoritySeq && c.authoritySeq>${a.t0};})()`),12000,'权威快照到期');
   await sleep(250);
   const s=await evalJS(`(() => {const g=game,c=g.hotseatAuthorityClient,p=window.__plan,ele=g.grid[p.ele.r][p.ele.c+1],kn=g.grid[p.knight.r][p.knight.c+1],bal=g.grid[p.ball.r][p.ball.c+1];return {seq:c.authoritySeq,snap:c.lastSnapshotSeq,fails:c.recentFailures.slice(${a.fail0}),ele:ele?{type:ele.type,row:ele.row,col:ele.col,occ:(ele.occupiedCells||[]).map(x=>x.row+','+x.col)}:null,cavGone:[p.cavTargets[0],p.cavTargets[1],p.cavTargets[2]].every(t=>!g.grid[t.r][t.c]),kn:kn?{type:kn.type,row:kn.row,col:kn.col}:null,kt:g.grid[p.knightTarget.r][p.knightTarget.c]&&g.grid[p.knightTarget.r][p.knightTarget.c].health,bal:bal?{type:bal.type,row:bal.row,col:bal.col,state:bal.ballistaState}:null,ap:g.playerManager.getActionPoints(1),meta:g.authorityMeta&&{seq:g.authorityMeta.seq,ap:g.authorityMeta.actionPoints&&g.authorityMeta.actionPoints[1]}};})()`);
   assert(s.fails.length===0,'最终快照前出现拒绝: '+q(s.fails));
   assert(s.snap>=s.seq&&s.seq>a.t0,'权威快照未真正下发 '+q(s));
   assert(s.ele&&s.ele.type==='elephant_warrior'&&s.ele.row===a.ele1.row&&s.ele.col===a.ele1.col&&s.ele.occ.join(' ')===a.ele1.occ.join(' '),'象兵在权威快照后回退: '+q({want:a.ele1,got:s.ele}));
   assert(s.cavGone===true,'轻骑三杀在权威快照后回退（靶子仍在场）');
   assert(s.kn&&s.kn.row===a.knight1.row&&s.kn.col===a.knight1.col&&s.kt===1,'骑士移动/自动攻击伤害在权威快照后回退: '+q({kn:s.kn,kt:s.kt}));
   assert(s.bal&&s.bal.type==='ballista'&&s.bal.row===a.bal1.row&&s.bal.col===a.bal1.col,'床弩在权威快照后回退: '+q(s.bal));
   assert(a.ap===4&&s.ap===3&&s.meta.ap===3,'AP 在权威快照后不一致: '+q({localAp:a.ap,ap:s.ap,meta:s.meta}));
   return '意图=['+i.types.join(',')+',rotate]；快照seq '+s.snap+'后：象兵@'+s.ele.row+','+s.ele.col+'、轻骑三靶已亡、骑士@'+s.kn.row+','+s.kn.col+'、目标HP1、床弩@'+s.bal.row+','+s.bal.col+'、AP3；0拒绝0回退';
  });

  await check('E5 整个实测过程页面无未捕获异常',async()=>{assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,4).join(' | '));return '0 page exceptions';});
 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\n在线回退/新报BUG Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
