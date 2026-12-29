#!/usr/bin/env node
/**
 * v33_bug_batch_visible_test.js — 2026-12-28 BUG 批次真实 Edge 验收（非 headless）
 *
 * 真实浏览器里走完整页面（临时服务器 + 临时 Edge 用户目录，不读真实账号/存档）：
 *  1) 真箭塔 2×2 + 2 弓手：真实键盘 x 批量登塔 → 高度+2、flexible_shot、DOM/选中保留；
 *  2) 塔上 2 弓手多选 + 真实空格：各自按朝向射线命中；离向最近敌人不受伤；
 *     实际 fireArrow 目标 = 命中目标（不再飞向全图最近敌人）；
 *  3) 全程无未捕获页面异常。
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
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wp-v33-edge-'));const edgePath=findEdge();if(!edgePath)throw new Error('找不到Edge');const port=await freePort(),debugPort=await freePort(),base='http://127.0.0.1:'+port;let server=null,edge=null,cdp=null;const pageErrors=[];
 try{
  server=spawn(process.execPath,['server.js'],{cwd:ROOT,env:{...process.env,PORT:String(port),ACCOUNTS_DIR:path.join(tmp,'accounts'),BUGS_DIR:path.join(tmp,'bugs')},stdio:['ignore','ignore','ignore']});
  await waitFor(async()=>{try{return (await fetch(base+'/api/health')).ok}catch(_){return false}},20000,'server health');
  // 按项目约定使用真实（非 headless）Edge 窗口；独立临时用户目录，避免影响现有浏览器。
  edge=spawn(edgePath,['--no-first-run','--disable-extensions','--user-data-dir='+path.join(tmp,'edge'),'--remote-debugging-port='+debugPort,'--window-size=1400,1100','about:blank'],{stdio:'ignore'});
  const target=await waitFor(async()=>{try{const l=await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();return l.find(t=>t.type==='page'&&t.webSocketDebuggerUrl)||null;}catch(_){return null}},20000,'edge target');
  cdp=await CDP.connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');cdp.on('Runtime.exceptionThrown',p=>pageErrors.push(String(p.exceptionDetails&&(p.exceptionDetails.exception&&p.exceptionDetails.exception.description||p.exceptionDetails.text))));
  const evalJS=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('页面异常: '+(r.exceptionDetails.exception&&r.exceptionDetails.exception.description||r.exceptionDetails.text));return r.result.value;};
  const goto=async url=>{await cdp.send('Page.navigate',{url});await waitFor(async()=>{try{return await evalJS('document.readyState')==='complete'}catch(_){return false}},25000,'load');await sleep(500);};
  const clickText=async text=>{const ok=await evalJS(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes(${q(text)}));if(!b)return false;b.click();return true;})()`);assert(ok,'找不到按钮 '+text);await sleep(350);};
  async function waitGame(cond,label){await waitFor(async()=>await evalJS(`(() => { try{return typeof game!=='undefined' && !!(${cond});}catch(e){return false;} })()`),25000,label);await sleep(450);}
  async function passLoadoutHotseat(){
   const isOpen=async()=>await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`);
   if(!(await isOpen())){try{await waitFor(isOpen,3000,'选卡界面');}catch(_){await evalJS(`(() => {const b=document.getElementById('deployment-mode-btn');if(b)b.click();return true;})()`);await waitFor(isOpen,15000,'选卡界面');}}
   await sleep(200);await evalJS(`(() => {LoadoutSelection.applyRecommend();LoadoutSelection.confirmCurrent();return true;})()`);
   await waitFor(async()=>await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`),15000,'交接后P2选卡');await sleep(250);
   await evalJS(`(() => {const b=document.getElementById('loadout-handoff-next');if(b)b.click();return true;})()`);await sleep(400);
   await waitFor(async()=>await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`),10000,'P2选卡界面');await sleep(200);
   await evalJS(`(() => {LoadoutSelection.applyRecommend();LoadoutSelection.confirmCurrent();return true;})()`);
   await waitFor(async()=>await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`),15000,'选卡关闭');await sleep(450);
  }
  const pressKey=async(key,code,vk)=>{await evalJS(`(() => {const ev=new KeyboardEvent('keydown',{key:${q(key)},code:${q(code)},keyCode:${vk},which:${vk},bubbles:true,cancelable:true});document.dispatchEvent(ev);return true;})()`);};
  console.log('\nv3.3 2026-12-28 BUG 批次 · 真实 Edge（非 headless）\n'+'='.repeat(64));
  await goto(base+'/start.html');await clickText('热座对战');await sleep(250);await clickText('开始新游戏');
  await waitFor(async()=>await evalJS('location.pathname')==='/index.html',25000,'index');
  await waitGame('typeof game!=="undefined" && !!game.aimedAttackManager && !!game.cardManager','game init');
  await passLoadoutHotseat();
  await waitGame('game.gameMode==="deployment" && game.isPreparationPhase','热座布阵');await sleep(400);

  const setup=await evalJS(`(() => {
   const g=game,H=g.gridSizeY,W=g.gridSizeX,mid=Math.floor(W/2),fm=g.fortificationManager;
   const empty=(r,c)=>r>0&&r<H-1&&c>0&&c<W-1&&g.grid[r][c]==null&&!g.structureManager.getLocationBase(r,c)&&!g.structureManager.getTrainingCampAt(r,c)&&!fm.isCellBlockedForPlacement(r,c);
   let made=null;
   for(let r=5;r<H-9&&!made;r++)for(let c=4;c<mid-8&&!made;c++){
    const v=fm._validatePlacement('arrow_tower',1,r,c,'right');if(!v||!v.ok)continue;
    const need=[[r-1,c],[r-1,c+1],[r+1,c],[r+1,c+1],[r+2,c+2],[r+3,c+2],[r+4,c+2],[r+2,c+3],[r+2,c+4],[r+2,c+5],[r+2,c+6]];
    for(let k=1;k<=5;k++)need.push([r+k,c]);
    for(let k=1;k<=5;k++)need.push([r,c+k]);
    if(!need.every(([rr,cc])=>empty(rr,cc)))continue;
    const tower=fm.placeArrowTower(1,r,c);if(!tower)continue;
    const a=g.placePiece(r-1,c,1,'archer','right');const b=g.placePiece(r-1,c+1,1,'archer','right');
    if(!a||!b)continue;
    made={r,c,tower,a,b};
   }
   if(!made)return {error:'找不到合法箭塔/弓手布景位置'};
   g.isPreparationPhase=false;g.preparationPhasePlayer=null;g.gameActive=true;g.playerManager.currentPlayerId=1;g.playerManager.setActionPoints(1,30);g.turnManager.roundNumber=2;
   g.fogOfWarManager.fogEnabled=false;if(typeof g.fogOfWarManager.updateFog==='function')g.fogOfWarManager.updateFog();
   const {r,c}=made;
   const off=g.placePiece(r+2,c+2,2,'civilian','left');   // 离向最近（距a/b都约2.x）
   const ta=g.placePiece(r+5,c,2,'civilian','left');      // a 正下方射线
   const tb=g.placePiece(r,c+5,2,'civilian','left');      // b 正右方射线
   if(!off||!ta||!tb)return {error:'目标放置失败'};
   g.reloadAllPieces();
   window.__v33={r,c,a:made.a.id,b:made.b.id,off:off.id,ta:ta.id,tb:tb.id,hpOff:off.health,hpTa:ta.health,hpTb:tb.health,towerId:made.tower.id};
   return {ok:true,r,c,a:[made.a.row,made.a.col],b:[made.b.row,made.b.col],off:[off.row,off.col],ta:[ta.row,ta.col],tb:[tb.row,tb.col],tower:!!g.getPieceElement(r,c)};
  })()`);
  assert(setup.ok,'真实布景失败 '+q(setup));
  const T=await evalJS('window.__v33');

  await check('E1 真实键盘 x 多选登塔：2弓手整组上塔、高度+2、flexible_shot、DOM/选中保留',async()=>{
   await evalJS(`(() => {const g=game,t=window.__v33,a=g.unitRegistry.getById(t.a),b=g.unitRegistry.getById(t.b);g.selectionManager.batchSelect([a,b]);return g.selectedPieces.map(p=>p.id);})()`);
   await pressKey('x','KeyX',88,'x');
   const r=await waitFor(async()=>{const z=await evalJS(`(() => {const g=game,t=window.__v33,a=g.unitRegistry.getById(t.a),b=g.unitRegistry.getById(t.b);return {a:{row:a.row,col:a.col,h:a.height,flex:g.statusManager.hasStatus(a,'flexible_shot')},b:{row:b.row,col:b.col,h:b.height,flex:g.statusManager.hasStatus(b,'flexible_shot')},sel:(g.selectedPieces||[]).map(p=>p.id),selSingle:g.selectedPiece&&g.selectedPiece.id||null,domA:!!g.getPieceElement(a.row,a.col),domB:!!g.getPieceElement(b.row,b.col),unitOnA:!!g.fortificationManager.unitOn.get(a.id),unitOnB:!!g.fortificationManager.unitOn.get(b.id)};})()`);return (z.a.row===T.r&&z.b.row===T.r)?z:null;},8000,'批量登塔生效');
   assert(r.a.row===T.r&&r.a.col===T.c&&r.b.row===T.r&&r.b.col===T.c+1,'2弓手未落到塔顶两格 '+q(r));
   assert(r.a.h===2&&r.b.h===2&&r.a.flex&&r.b.flex,'登塔后高度/灵活射击不对 '+q(r));
   assert(r.sel.length===2&&r.sel.includes(T.a)&&r.sel.includes(T.b),'批量登塔后多选状态丢失 '+q(r.sel));
   assert(r.domA&&r.domB&&r.unitOnA&&r.unitOnB,'塔上单位 DOM/unitOn 未建立 '+q(r));
   // 单位信息面板应显示塔上派生状态
   const status=await evalJS(`(() => {const g=game,t=window.__v33,a=g.unitRegistry.getById(t.a);g.displayManager.updateUnitInfo(a);return (document.getElementById('status-container')||{}).textContent||'';})()`);
   assert(/灵活射击/.test(status),'单位信息面板未显示灵活射击状态: '+status.slice(0,200));
   return `真实按键 x：(${T.r-1},${T.c})→(${T.r},${T.c})、(${T.r-1},${T.c+1})→(${T.r},${T.c+1})；h=2/flex；面板=灵活射击`;
  });

  await check('E2 塔上2弓手多选+真实空格：各按朝向命中射线目标，箭矢实际飞向命中格，离向最近敌人不掉血',async()=>{
   const pre=await evalJS(`(() => {const g=game,t=window.__v33,a=g.unitRegistry.getById(t.a),b=g.unitRegistry.getById(t.b);a.direction='down';b.direction='right';delete a.aimAngle;delete a.aimTarget;delete b.aimAngle;delete b.aimTarget;window.__fireTargets=[];if(!window.__fireHooked){const om=g.archerManager.fireArrow.bind(g.archerManager);g.archerManager.fireArrow=function(att,to,cb,aimed){window.__fireTargets.push({id:att.id,row:to.row,col:to.col});return om(att,to,cb,aimed);};window.__fireHooked=true;}// 跳过4帧弓闪（非本 BUG），保留真实箭矢抛射与命中；避免后台窗口定时器节流拖慢验收
    g.archerManager.constructor.ATTACK_FRAMES=null;g.selectionManager.batchSelect([a,b]);delete a.aimAngle;delete a.aimTarget;delete b.aimAngle;delete b.aimTarget;const RA=g.archerManager.getAttackRange(a).map(t=>[t.row,t.col]),RB=g.archerManager.getAttackRange(b).map(t=>[t.row,t.col]);return {sel:(g.selectedPieces||[]).map(p=>p.id),selSingle:g.selectedPiece&&g.selectedPiece.id||null,targetsA:RA,targetsB:RB};})()`);
   assert(pre.sel.length===2&&pre.selSingle==null,'真实空格前多选不是2单位 '+q(pre));
   assert(q(pre.targetsA)===q([[T.r+5,T.c]]),'a 的默认方向目标应为正下方 ('+ (T.r+5)+','+T.c+')，实际 '+q(pre.targetsA));
   assert(q(pre.targetsB)===q([[T.r,T.c+5]]),'b 的默认方向目标应为正右方 ('+T.r+','+(T.c+5)+')，实际 '+q(pre.targetsB));
   await pressKey(' ','Space',32,' ');
   const readState=()=>evalJS(`(() => {const g=game,t=window.__v33,a=g.unitRegistry.getById(t.a),b=g.unitRegistry.getById(t.b),off=g.unitRegistry.getById(t.off),ta=g.unitRegistry.getById(t.ta),tb=g.unitRegistry.getById(t.tb);return {fire:window.__fireTargets.slice(),off:off.health,ta:ta.health,tb:tb.health,sel:(g.selectedPieces||[]).map(p=>p.id),ap:g.playerManager.getActionPoints(1),selSingle:g.selectedPiece&&g.selectedPiece.id||null,aUsed:g.archerManager.isUsed(a),bUsed:g.archerManager.isUsed(b),arrowsInDom:document.querySelectorAll('.arrow-projectile').length};})()`);
   let r=null;
   try{await waitFor(async()=>{const z=await readState();return (z.fire.length>=2&&z.ta<T.hpTa&&z.tb<T.hpTb)?z:null;},18000,'2支实箭发射且命中');r=await readState();}catch(e){r=await readState();throw new Error(e.message+' diag='+q({fire:r.fire,ap:r.ap,aUsed:r.aUsed,bUsed:r.bUsed,arrowsInDom:r.arrowsInDom,hp:[r.ta,r.tb,r.off]}));}
   const after={off:r.off,ta:r.ta,tb:r.tb,ap:r.ap};
   const byId=new Map(r.fire.map(s=>[s.id,s]));
   assert(r.fire.length===2,'应恰好2支箭，实际 fire='+q(r.fire)+' diag='+q({ap:r.ap,sel:r.sel,selSingle:r.selSingle,aUsed:r.aUsed,bUsed:r.bUsed,arrowsInDom:r.arrowsInDom,hp:[r.ta,r.tb,r.off]}));
   assert(byId.get(T.a).row===T.r+5&&byId.get(T.a).col===T.c,'a 的箭矢目标错 '+q(byId.get(T.a)));
   assert(byId.get(T.b).row===T.r&&byId.get(T.b).col===T.c+5,'b 的箭矢目标错 '+q(byId.get(T.b)));
   assert(after.ta<T.hpTa&&after.tb<T.hpTb,'各自射线目标未掉血 '+q({before:[T.hpTa,T.hpTb],after}));
   assert(after.off===T.hpOff,'离向最近目标被误伤 '+q({before:T.hpOff,after:after.off}));
   return `空格后2箭：a→(${T.r+5},${T.c})、b→(${T.r},${T.c+5})；射线目标掉血，离向目标HP${after.off}不变`;
  });

  await check('E3 全程无未捕获页面异常',async()=>{assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,4).join(' | '));return '0 page exceptions';});
  await evalJS('window.__v33 ? true : true');
 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\nv3.3 2026-12-28 BUG 批次 Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
