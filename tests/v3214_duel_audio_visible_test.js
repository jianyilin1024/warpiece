#!/usr/bin/env node
/**
 * v3214_duel_audio_visible_test.js — v3.2.1.4 斗将标记/名字/误伤与拖框音效真实 Edge 验收
 * 真实热座布阵后模拟权威快照整层重绘：⚔斗将角标+带名字名牌保留、HUD完整可读、单位信息显示斗将状态；
 * 第三方攻击绑定目标0伤害、绑定双方互伤正常；CDP真实长按拖框多段移动后只播一次unit_select。
 * 临时服务器与临时 Edge 用户目录，不读真实账号/存档。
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
  console.log('\nv3.2.1.4 斗将标记/引导/误伤与拖框音效 · 真实 Edge\n'+'='.repeat(60));
  await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`window.__unitSelectPlays=0;(()=>{const orig=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(){try{if(String(this.src).includes('sfx_unit_select.ogg'))window.__unitSelectPlays++;}catch(_){}return orig.apply(this,arguments);};})();`});
  await goto(base+'/start.html');await clickText('热座对战');await sleep(250);await clickText('开始新游戏');
  await waitFor(async()=>await evalJS('location.pathname')==='/index.html',25000,'index');
  await waitGame('typeof game!=="undefined" && !!game.aimedAttackManager && !!game.cardManager','game init');
  await passLoadoutHotseat();
  await waitGame('game.gameMode==="deployment" && game.isPreparationPhase','热座布阵');await sleep(400);

  const setup=await evalJS(`(() => {
   const g=game;g._onlineUnlockTest=true;
   g.playerManager.currentPlayerId=1;g.turnManager.roundNumber=2;
   g.isPreparationPhase=false;g.preparationPhasePlayer=null;g.fogOfWarManager.fogEnabled=false;
   // 找连续4个左侧空格放P1单位（1名骑士 + 3名斧兵，第1名骑士参与斗将；斧兵用作第三方与拖框）
   let row=-1,col=-1;
   for(let r=3;r<g.gridSizeY-2&&row<0;r++)for(let c=2;c<g.gridSizeX/2-6;c++){
    let ok=true;for(let i=0;i<4;i++){if(g.grid[r][c+i]||g.structureManager.getLocationBase(r,c+i)||g.structureManager.getTrainingCampAt(r,c+i)||g.fortificationManager.isCellBlockedForPlacement(r,c+i)){ok=false;break;}}
    if(ok){row=r;col=c;break;}
   }
   if(row<0)return {error:'no row'};
   const units=[];for(const [i,type] of ['knight','axe_warrior','axe_warrior','axe_warrior'].entries()){const p=g.placePiece(row,col+i,1,type,'right');if(!p)return {error:'place fail '+type};units.push(p);}
   let bx=-1,by=-1;
   for(let r=3;r<g.gridSizeY-2&&bx<0;r++)for(let c=Math.floor(g.gridSizeX/2)+2;c<g.gridSizeX-2;c++){if(g.grid[r][c]||g.structureManager.getLocationBase(r,c)||g.structureManager.getTrainingCampAt(r,c)||g.fortificationManager.isCellBlockedForPlacement(r,c))continue;const p=g.placePiece(r,c,2,'axe_warrior','left');if(p){bx=c;by=r;break;}}
   if(bx<0)return {error:'no p2 spot'};
   const a=units[0],b=g.grid[by][bx],thirdParty=units[1];
   a.name='Janet Anderson';b.name='Jack Roberts';
   if(!g.persistentEffectManager.startDuel([a.id,b.id],1))return {error:'duel fail'};
   g.reloadAllPieces();
   window.__duelTest={a:a.id,b:b.id,third:thirdParty.id,drag:units.slice(0,3).map(p=>p.id),row,col,bx,by};
   AudioManager.singleton.unlock();
   window.__batchCount=0;if(!window.__batchHooked){window.__batchHookOff=eventBus.on('batch:select',()=>window.__batchCount++);window.__batchHooked=true;}
   return {ok:true,row,col,bx,by,ids:window.__duelTest,audio:AudioManager.singleton.getState()};
  })()`);
  assert(setup.ok,'布景失败 '+q(setup));

  await check('D4 真实斗将：重绘/读档后双方仍有⚔斗将角标+带名字名牌；HUD显示双方具体名字并完整可见；单位信息有斗将状态',async()=>{
   const r=await evalJS(`(() => {
    const g=game,t=window.__duelTest,pm=g.persistentEffectManager;
    // 模拟权威快照：先应用一份完整存档，再整层重绘（曾在此处丢失 duel-bound）
    g.saveManager.applySaveData(g.saveManager.createSaveData('e2e-duel'));g.reloadAllPieces();
    const a=g.unitRegistry.getById(t.a),b=g.unitRegistry.getById(t.b),elA=g.getPieceElement(a.row,a.col),elB=g.getPieceElement(b.row,b.col);
    const hud=document.getElementById('duel-guidance-hud'),hr=hud&&hud.getBoundingClientRect();
    g.displayManager.updateUnitInfo(a);
    const status=document.querySelector('#status-container .status-item.duel .status-name');
    return {active:pm.isDuelActive(),aName:a.name,bName:b.name,marks:document.querySelectorAll('.piece.duel-bound').length,
      clsA:elA.classList.contains('duel-bound'),clsB:elB.classList.contains('duel-bound'),labA:elA.dataset.duelLabel,labB:elB.dataset.duelLabel,stateA:elA.dataset.duelState,
      before:Aed(elA,'::before'),after:Aed(elB,'::after'),afterA:Aed(elA,'::after'),
      hud:hud&&hud.textContent,hudDisplay:hud&&getComputedStyle(hud).display,hudRect:hr&&{l:hr.left,r:hr.right,t:hr.top,w:hr.width,h:hr.height},hudClient:hud&&{w:hud.clientWidth,sw:hud.scrollWidth,h:hud.clientHeight,sh:hud.scrollHeight},inner:{w:innerWidth,h:innerHeight},
      status:status&&status.textContent,statusEffect:(document.querySelector('#status-container .status-item.duel .status-effect')||{}).textContent||''};
    function Aed(el,pseudo){try{return getComputedStyle(el,pseudo).content}catch(_){return ''}}
   })()`);
   assert(r.active===true&&r.marks===2&&r.clsA&&r.clsB&&r.stateA==='斗将','快照重绘后斗将专属标记丢失 '+q(r));
   assert(r.labA==='玩家1 骑士「Janet Anderson」'&&r.labB==='玩家2 战斧兵「Jack Roberts」','重绘后名牌名字不完整 '+q([r.labA,r.labB]));
   assert(r.before.includes('斗将')&&r.after.includes('Jack Roberts')&&r.afterA.includes('Janet Anderson'),'伪元素未显示斗将角标/真实名字 '+q({b:r.before,a:r.after,aA:r.afterA}));
   assert(r.hudDisplay==='block'&&r.hud.includes('玩家1 骑士「Janet Anderson」')&&r.hud.includes('玩家2 战斧兵「Jack Roberts」')&&r.hud.includes('只可彼此')&&r.hud.includes('还剩 '+4+' 大轮'),'斗将HUD引导不完整 '+q(r.hud));
   assert(r.hudRect.l>=-1&&r.hudRect.r<=r.inner.w+1&&r.hudRect.t>=0&&r.hudRect.h<r.inner.h&&r.hudClient.sw<=r.hudClient.w+1,'斗将HUD被裁切/溢出 '+q({rect:r.hudRect,client:r.hudClient,inner:r.inner}));
   assert(r.status==='斗将'&&/仅参与斗将的双方/.test(r.statusEffect),'单位信息未显示斗将派生状态 '+q({s:r.status,e:r.statusEffect}));
   return `重绘后2标记+名牌（${r.labA} / ${r.labB}）；HUD ${Math.round(r.hudRect.w)}×${Math.round(r.hudRect.h)} 完整可见；状态=斗将`;
  });

  await check('D5 真实战斗：第三方单位攻击斗将绑定目标掉血=0且不破甲；绑定双方彼此攻击仍正常扣血',async()=>{
   const r=await evalJS(`(() => {const g=game,t=window.__duelTest,a=g.unitRegistry.getById(t.a),b=g.unitRegistry.getById(t.b),x=g.unitRegistry.getById(t.third);const hp=b.health,ar=b.armor.durability;const before={hp,ar};const bad=g.attackManager.executeAttack(x,[{row:b.row,col:b.col}],{baseDamage:12,showVisualEffect:false});const middle={hp:b.health,ar:b.armor.durability};const good=g.attackManager.executeAttack(a,[{row:b.row,col:b.col}],{baseDamage:12,showVisualEffect:false});return {before,middle,after:{hp:b.health,ar:b.armor.durability},bad:{total:bad.totalDamage,hit:bad.hits[0]},good:{total:good.totalDamage,hit:good.hits[0]}};})()`);
   assert(r.middle.hp===r.before.hp&&r.middle.ar===r.before.ar&&r.bad.total===0&&r.bad.hit.blocked===true&&r.bad.hit.reason==='duel_bound','真实第三方攻击仍伤到斗将目标 '+q(r));
   assert(r.good.total>0&&r.after.hp<r.before.hp&&r.good.hit.blocked!==true,'绑定双方互伤被误拦 '+q(r));
   return `第三方12伤→0 blocked duel_bound（HP${r.before.hp}→${r.middle.hp} 护甲${r.before.ar}→${r.middle.ar}）；绑定对手→HP${r.after.hp}，total=${r.good.total}`;
  });

  await check('A2 真实长按拖框：按下→多段移动400ms+→松手，3名单位只选中一次、batch:select=1、unit_select实际播放=1次',async()=>{
   const box=await evalJS(`(() => {const g=game,t=window.__duelTest;const rs=t.drag.map(id=>{const p=g.unitRegistry.getById(id),el=g.getPieceElement(p.row,p.col);return el.getBoundingClientRect();});const left=Math.min(...rs.map(r=>r.left)),right=Math.max(...rs.map(r=>r.right)),top=Math.min(...rs.map(r=>r.top)),bottom=Math.max(...rs.map(r=>r.bottom));window.__batchCount=0;window.__unitSelectPlays=0;return {x1:left-4,y1:top-4,x2:right+4,y2:bottom+4,view:{w:innerWidth,h:innerHeight}};})()`);
   assert(box.x1>0&&box.y1>0&&box.x2<box.view.w&&box.y2<box.view.h,'拖框坐标不在视口 '+q(box));
   await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:box.x1,y:box.y1,button:'none'});
   await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x:box.x1,y:box.y1,button:'left',buttons:1,clickCount:1});
   const steps=16;
   for(let i=1;i<=steps;i++){const x=box.x1+(box.x2-box.x1)*i/steps,y=box.y1+(box.y2-box.y1)*i/steps;await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,button:'left',buttons:1});await sleep(32);}
   // 末尾同点继续长按/抖动，模拟用户按住不动但仍产生 mousemove
   for(let i=0;i<8;i++){await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:box.x2-1+(i%2),y:box.y2-1+(i%2),button:'left',buttons:1});await sleep(82);}
   await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:box.x2,y:box.y2,button:'left',buttons:0,clickCount:1});
   await sleep(260);
   const r=await evalJS(`(() => {const g=game,t=window.__duelTest;return {selected:(g.selectedPieces||[]).map(p=>p.id),want:t.drag,selectedDom:document.querySelectorAll('.piece.selected').length,batch:window.__batchCount,plays:window.__unitSelectPlays,pending:g.mouseHandler._pendingBatchSelectSound,isSelecting:g.mouseHandler.isSelecting};})()`);
   assert(r.selected.length===3&&r.want.every(id=>r.selected.includes(id)),'真实拖框未准确选中3个单位 '+q(r));
   assert(r.batch===1,'长按拖框batch:select应恰好1次，实际 '+r.batch+' '+q(r));
   assert(r.plays===1,'长按拖框unit_select实际应播放1次，实际 '+r.plays+' '+q(r));
   assert(r.pending===false&&r.isSelecting===false,'松手后框选状态未收尾 '+q(r));
   return `16段移动+8次长按抖动共约1.2s：选中3单位；batch:select=${r.batch}；Audio.play(unit_select)=${r.plays}`;
  });

  await check('D6 全程无未捕获页面异常',async()=>{assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,4).join(' | '));return '0 page exceptions';});
 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\nv3.2.1.4 斗将/框选音效 Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
