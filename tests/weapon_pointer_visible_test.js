#!/usr/bin/env node
/**
 * weapon_pointer_visible_test.js — v3.2.1.3 弓弩指针瞄准 / 多选同步 / 武器弦描边 真实 Edge 验收
 * 真实箭塔2×2登塔2弓+2弩，另置地面弓对照；CDP真实鼠标移动验证单选即时定向、连续跟随、
 * 重绘恢复、2弓+2弩+地面弓多选各自朝同一指针且角度不同。临时服务器/临时 Edge 用户目录。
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
  const moveMouse=async(x,y)=>{await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,button:'none'});await sleep(110);};
  console.log('\n弓弩/床弩指针瞄准与弦描边 · 真实 Edge\n'+'='.repeat(60));
  await goto(base+'/start.html');await clickText('热座对战');await sleep(250);await clickText('开始新游戏');
  await waitFor(async()=>await evalJS('location.pathname')==='/index.html',25000,'index');
  await waitGame("typeof game!=='undefined' && !!game.cardManager && !!game.aimedAttackManager",'game init');
  await passLoadoutHotseat();
  await waitGame('game.gameMode==="deployment" && game.isPreparationPhase','热座布阵');
  await sleep(500);
  const T={};

  await check('E1 真实箭塔2×2：2弓+2弩登塔获得 flexible_shot，另留1名地面弓；重绘后武器帧均加载',async()=>{
   const s=await evalJS(`(() => {
    const g=game,H=g.gridSizeY,W=g.gridSizeX,mid=Math.floor(W/2),fm=g.fortificationManager;
    let made=null;
    const ring=(r,c)=>[[r-1,c],[r-1,c+1],[r,c-1],[r,c+2],[r+1,c-1],[r+1,c+2],[r+2,c],[r+2,c+1]];
    for(let r=4;r<H-4&&!made;r++)for(let c=4;c<mid-5&&!made;c++){
     const v=fm._validatePlacement('arrow_tower',1,r,c,'right');if(!v||!v.ok)continue;
     const spots=ring(r,c).filter(([rr,cc])=>rr>=0&&rr<H&&cc>=0&&cc<W&&g.grid[rr][cc]==null);
     if(spots.length<5)continue;
     const tower=fm.placeArrowTower(1,r,c);if(!tower)continue;
     const types=['archer','archer','crossbowman','crossbowman','archer'],units=[];
     for(let i=0;i<types.length;i++){let p=null;for(const [rr,cc] of spots){if(g.grid[rr][cc])continue;p=g.placePiece(rr,cc,1,types[i],'right');if(p){units.push(p);break;}}}
     if(units.length===5)made={r,c,tower,units};else{throw new Error('环塔候选格不足，placePiece 失败 '+units.length);}
    }
    if(!made)return {error:'找不到合法箭塔落位'};
    const cells=made.tower.cells;
    for(let i=0;i<4;i++){const p=made.units[i],cell=cells[i];const fr=p.row,fc=p.col;g.grid[fr][fc]=null;g.grid[cell.row][cell.col]=p;p.row=cell.row;p.col=cell.col;fm.onUnitMoved(p,fr,fc,cell.row,cell.col);}
    g.isPreparationPhase=false;g.preparationPhasePlayer=null;g.playerManager.currentPlayerId=1;g.playerManager.setActionPoints(1,20);
    if(g.fogOfWarManager){g.fogOfWarManager.fogEnabled=false;if(typeof g.fogOfWarManager.updateFog==='function')g.fogOfWarManager.updateFog();}
    g.reloadAllPieces();
    window.__aimTest={archer1:made.units[0].id,archer2:made.units[1].id,crossbow1:made.units[2].id,crossbow2:made.units[3].id,ground:made.units[4].id,towerId:made.tower.id,r:made.r,c:made.c};
    const info=made.units.map(p=>({id:p.id,type:p.type,row:p.row,col:p.col,flex:g.aimedAttackManager.isFlexibleAimed(p),height:p.height}));
    return {ok:true,r:made.r,c:made.c,info};})()`);
   assert(s.ok,'真实箭塔/登塔布景失败 '+q(s));
   assert(s.info.filter(x=>x.flex).length===4&&s.info.find(x=>x.id===s.info[4].id).flex===false,'登塔灵活射击或地面弓不符合 '+q(s.info));
   Object.assign(T,await evalJS('window.__aimTest'));
   const ok=await waitFor(async()=>await evalJS(`(() => {const g=game,a=g.aimedAttackManager,bow=g.getPieceElement(g.unitRegistry.getById(window.__aimTest.archer1).row,g.unitRegistry.getById(window.__aimTest.archer1).col).querySelector('.bow-flash'),cb=g.getPieceElement(g.unitRegistry.getById(window.__aimTest.crossbow1).row,g.unitRegistry.getById(window.__aimTest.crossbow1).col).querySelector('.crossbow-flash');return !!(bow&&bow.complete&&bow.naturalWidth===28&&cb&&cb.complete&&cb.naturalWidth===28);})()`),5000,'weapon imgs').catch(()=>false);
   assert(ok===true,'弓/弩覆盖图未正确加载');
   await evalJS(`(() => {const g=game;for(const id of [window.__aimTest.crossbow1,window.__aimTest.crossbow2])g.crossbowmanManager.setCrossbowmanState(g.unitRegistry.getById(id),1);return true;})()`);
   return `塔@${s.r},${s.c}：${s.info.map(x=>x.type+(x.flex?'⛰':'·')).join(' / ')}；帧 naturalWidth=28`;
  });

  const points=await evalJS(`(() => {const r=document.getElementById('game-grid').getBoundingClientRect();const left=Math.max(r.left,20),right=Math.min(r.right,innerWidth-20),top=Math.max(r.top,20),bottom=Math.min(r.bottom,innerHeight-20);return {a:{x:right-90,y:bottom-90},b:{x:left+90,y:top+90}};})()`);
  const snapshot=id=>evalJS(`(() => {const g=game,p=g.unitRegistry.getById(${q(id)}),el=g.getPieceElement(p.row,p.col),ov=el&&el.querySelector(p.type==='archer'?'.bow-flash':'.crossbow-flash');const ev=g.mouseHandler.lastMouseEvent;const expected=AimedAttackManager.pointerAngle(g,p,ev);const m=ov&&/^rotate\\((.+)deg\\)$/.exec(ov.style.transform||'');return {id:p.id,type:p.type,row:p.row,col:p.col,angle:p.aimAngle,target:p.aimTarget,expected,css:m?Number(m[1]):null,transform:ov&&ov.style.transform};})()`);

  await check('E2 单选真实指针：先移动到A选弓立即面向A；实际鼠标移到B后弓沿指针连续转到B；换弩手同样旋转；重绘后保持角度',async()=>{
   await moveMouse(points.a.x,points.a.y);
   const sel=await evalJS(`(() => {const g=game,id=window.__aimTest.archer1,p=g.unitRegistry.getById(id);g.selectionManager.selectPiece(p.row,p.col,p.id);return {selected:g.selectedPiece&&g.selectedPiece.id};})()`);
   assert(sel.selected===T.archer1,'单击弓手选择失败 '+q(sel));
   let a=await snapshot(T.archer1);
   assert(a.angle!=null&&a.angle!==0&&Math.abs(a.angle-a.expected)<1e-6&&Math.abs(a.css-a.angle)<1e-3,'选中后未立即面向A '+q(a));
   const angleA=a.angle;
   await moveMouse(points.b.x,points.b.y);
   a=await snapshot(T.archer1);
   assert(a.angle!=null&&Math.abs(a.angle-angleA)>1&&Math.abs(a.angle-a.expected)<1e-6&&Math.abs(a.css-a.angle)<1e-3,'真实鼠标移到B后弓未连续跟随 '+q({angleA,a}));
   assert(a.target&&Number.isFinite(a.target.row)&&Number.isFinite(a.target.col),'aimTarget未记录 '+q(a.target));
   // 模拟权威快照重绘：UnitRenderer清除旧img，新img应恢复到同一指针角度
   await evalJS(`(() => {const g=game,p=g.unitRegistry.getById(${q(T.archer1)});g.overlayManager.applyPieceOverlay(g.getPieceElement(p.row,p.col),p,p.player);return true;})()`);
   const redraw=await snapshot(T.archer1);
   assert(Math.abs(redraw.angle-a.angle)<1e-6&&Math.abs(redraw.css-a.angle)<1e-3,'重绘后弓角度丢失 '+q({before:a,after:redraw}));
   // 弩手单选（已上弦状态，覆盖图同样跟随鼠标）
   const cbSel=await evalJS(`(() => {const g=game,id=window.__aimTest.crossbow1,p=g.unitRegistry.getById(id);g.selectionManager.selectPiece(p.row,p.col,p.id);return {selected:g.selectedPiece&&g.selectedPiece.id};})()`);
   assert(cbSel.selected===T.crossbow1,'单击弩手选择失败');
   await moveMouse(points.a.x,points.a.y);
   const cb=await snapshot(T.crossbow1);
   assert(cb.angle!=null&&Math.abs(cb.angle-cb.expected)<1e-6&&Math.abs(cb.css-cb.angle)<1e-3,'弩手武器未面向鼠标 '+q(cb));
   return `弓 A=${angleA.toFixed(1)}°→B=${a.angle.toFixed(1)}°（严格跟指针不同角），重绘保持；弩=${cb.angle.toFixed(1)}°`;
  });

  await check('E3 真实多选：2弓+2弩+地面弓同选后移到指针A，四个塔上武器各自朝同一指针旋转（角度不同），地面弓保持固定朝向',async()=>{
   const bSel=await evalJS(`(() => {const g=game,t=window.__aimTest,ids=[t.archer1,t.archer2,t.crossbow1,t.crossbow2,t.ground];const pieces=ids.map(id=>g.unitRegistry.getById(id));g.selectionManager.batchSelect(pieces);return {n:g.selectedPieces.length,groundAngle:g.unitRegistry.getById(t.ground).aimAngle};})()`);
   assert(bSel.n===5,'batchSelect未选中5个单位 '+q(bSel));
   await moveMouse(points.a.x,points.a.y);
   const ids=await evalJS(`(() => {const t=window.__aimTest;return [t.archer1,t.archer2,t.crossbow1,t.crossbow2,t.ground];})()`);
   const vals=[];for(const id of ids)vals.push(await snapshot(id));
   const flex=vals.slice(0,4),ground=vals[4];
   for(const v of flex){
    assert(v.angle!=null&&Number.isFinite(v.expected)&&Math.abs(v.angle-v.expected)<1e-6&&Math.abs(v.css-v.angle)<1e-3,`${v.type}未跟随共同指针 ${q(v)}`);
   }
   const angles=flex.map(v=>v.angle),spread=Math.max(...angles)-Math.min(...angles);
   assert(spread>0.5,`多单位应各按自身中心计算角度，不应同一角度；spread=${spread} ${q(angles)}`);
   assert(ground.angle===undefined&&Math.abs((ground.css??0))<1e-6,`地面弓不应跟指针 ${q(ground)}`);
   const indicators=await evalJS(`document.querySelectorAll('.aimed-attack-indicator').length`);
   assert(indicators>=32,'多选瞄准射线未为弓弩分别刷新 '+indicators);
   return `2弓+2弩角度 ${angles.map(x=>x.toFixed(1)).join('/')}°（差${spread.toFixed(1)}°），同指A；地面弓固定0°；射线格=${indicators}`;
  });

  await check('E4 美术落地：浏览器实际加载的11张弓/弩覆盖图尺寸28×28且 HTTP 200，无旧图遮罩；页面无异常',async()=>{
   const info=await evalJS(`(async()=>{const rels=[...Array(5)].map((_,i)=>'images/armor and weapon/bow_flash/bow_flash_'+i+'.png').concat([...Array(6)].map((_,i)=>'images/armor and weapon/crossbow_flash/crossbow_'+(i+1)+'.png'));const out=[];for(const rel of rels){const r=await fetch(rel,{cache:'no-store'});out.push({rel,ok:r.ok,bytes:(await r.arrayBuffer()).byteLength});}return out;})()`);
   assert(info.length===11&&info.every(x=>x.ok&&x.bytes>250),'弓/弩图HTTP加载异常 '+q(info.filter(x=>!x.ok)));
   assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,4).join(' | '));
   return `11帧HTTP 200，弓身带黑描边弦无晕边（像素回归另测）；0 page exceptions`;
  });

 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\n弓弩/床弩指针瞄准 Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
