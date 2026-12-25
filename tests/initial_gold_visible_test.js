#!/usr/bin/env node
/**
 * initial_gold_visible_test.js — 真实 Edge：v3.1 本地初始金币 512/1024 两档 UI→布阵→P2只读→旧档回显
 * 不需登录；临时服务器与临时 Edge 用户目录。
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
  console.log('\n初始金币两档 · 真实 Edge\n'+'='.repeat(60));
  await check('G1 本地战前页默认512两档分段按钮可见、样式隔离、点击1024写sessionStorage',async()=>{
   await goto(base+'/start.html');await clickText('热座对战');await sleep(250);await clickText('开始新游戏');await waitFor(async()=>await evalJS('location.pathname')==='/index.html',25000,'index');await waitGame('typeof MatchConfig!=="undefined" && typeof game!=="undefined"','game load');await waitFor(async()=>await evalJS(`getComputedStyle(document.getElementById('mode-selection-screen')).display!=='none'`),10000,'mode screen');
   const ui=await evalJS(`(() => {const p=document.getElementById('deployment-gold-choice'),bs=[...p.querySelectorAll('button[data-initial-gold]')];return {shown:getComputedStyle(p).display!=='none',labels:bs.map(b=>b.textContent.trim()),active:bs.filter(b=>b.classList.contains('is-active')).map(b=>Number(b.dataset.initialGold)),pressed:bs.map(b=>b.getAttribute('aria-pressed')),height:Math.min(...bs.map(b=>b.getBoundingClientRect().height)),width:Math.min(...bs.map(b=>b.getBoundingClientRect().width)),bg:getComputedStyle(bs[0]).backgroundImage,oldNumber:!!document.querySelector('input[type=number]#deployment-initial-gold'),hint:document.getElementById('deployment-gold-hint').textContent};})()`);
   assert(ui.shown&&q(ui.labels)==='["512","1024"]'&&q(ui.active)==='[512]'&&q(ui.pressed)==='["true","false"]'&&ui.height>=28&&ui.width>=60&&ui.bg!=='none'&&!ui.oldNumber&&/默认 512/.test(ui.hint),'模式页金币两档展示不对: '+q(ui));
   assert(await evalJS(`document.querySelector('#deployment-gold-choice button[data-initial-gold="1024"]').click();true`),'点击1024失败');await sleep(120);const after=await evalJS(`({stored:sessionStorage.getItem('wp.initial_gold_choice'),active:[...document.querySelectorAll('#deployment-gold-choice button')].filter(b=>b.classList.contains('is-active')).map(b=>Number(b.dataset.initialGold)),hint:document.getElementById('deployment-gold-hint').textContent})`);assert(after.stored==='1024'&&q(after.active)==='[1024]'&&/1024/.test(after.hint),'选1024未生效: '+q(after));
   try{const s=await cdp.send('Page.captureScreenshot',{format:'png'});fs.mkdirSync(path.join(ROOT,'.out/qa/gold-tier'),{recursive:true});fs.writeFileSync(path.join(ROOT,'.out/qa/gold-tier/01-mode-gold-1024.png'),Buffer.from(s.data,'base64'));}catch(_){}
   return '默认高亮512；1024点击→storage/高亮/hint同步；触控高'+Math.round(ui.height)+'px；旧number输入不存在';
  });
  await check('G2 选1024进入热座布阵：双方初始金币/配置同档1024；准备面板两档真实可点、只读旧输入已移除',async()=>{
   await clickText('进入选卡');await passLoadoutHotseat();await waitGame('game.gameMode==="deployment" && game.isPreparationPhase','本地布阵');
   const st=await evalJS(`(() => {const bs=[...document.querySelectorAll('#deployment-initial-gold button[data-gold]')];return {cfg:game.deploymentConfig.initialGold,g1:game.playerManager.getGold(1),g2:game.playerManager.getGold(2),active:bs.filter(b=>b.classList.contains('is-active')).map(b=>Number(b.dataset.gold)),disabled:bs.map(b=>b.disabled),choiceLeft:sessionStorage.getItem('wp.initial_gold_choice'),oldNumber:!!document.querySelector('input[type=number]#deployment-initial-gold')};})()`);
   assert(st.cfg===1024&&st.g1===1024&&st.g2===1024&&q(st.active)==='[1024]'&&st.disabled.every(x=>!x)&&st.choiceLeft===null&&!st.oldNumber,'P1选1024布阵态不对: '+q(st));try{const s=await cdp.send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(ROOT,'.out/qa/gold-tier/02-prep-gold-1024.png'),Buffer.from(s.data,'base64'));}catch(_){}return 'config/P1/P2全1024；准备面板高亮1024可操作；选择已消费不串下一局';
  });
  await check('G3 P1切回512再切1024实时生效；已放单位扣费正确；P2交接后两档只读且值保持',async()=>{
   await evalJS(`document.querySelector('#deployment-initial-gold button[data-gold="512"]').click();true`);await sleep(120);let a=await evalJS(`({cfg:game.deploymentConfig.initialGold,g1:game.playerManager.getGold(1),g2:game.playerManager.getGold(2)})`);assert(a.cfg===512&&a.g1===512&&a.g2===512,'切512未同步: '+q(a));
   await evalJS(`document.querySelector('#deployment-initial-gold button[data-gold="1024"]').click();true`);await sleep(120);a=await evalJS(`({cfg:game.deploymentConfig.initialGold,g1:game.playerManager.getGold(1),g2:game.playerManager.getGold(2)})`);assert(a.cfg===1024&&a.g1===1024&&a.g2===1024,'切1024未同步: '+q(a));
   const placed=await evalJS(`(() => {const g=game;const p=g.buildingManager.placeDeploymentUnit(14,8,'sword_warrior',1);const spent=g.buildingManager.placementHistory.reduce((s,h)=>s+(Number(h.cost)||0),0);return {ok:!!p,g1:g.playerManager.getGold(1),g2:g.playerManager.getGold(2),spent};})()`);assert(placed.ok&&placed.spent>0&&placed.g1===1024-placed.spent&&placed.g2===1024,'1024档放兵扣费不对: '+q(placed));
   const banner=await evalJS(`(() => {const g=game,fm=g.fortificationManager;for(let r=1;r<g.gridSizeY-2;r++){for(let c=1;c<Math.floor(g.gridSizeX/2)-2;c++){if(g.grid[r]&&g.grid[r][c])continue;const res=fm.placeDeploymentBuilding('banner',r,c,1,'horizontal');if(res&&res.ok)return {r,c};}}return null;})()`);assert(banner,'P1军旗放置失败');await sleep(180);
   await evalJS(`(() => {const b=document.getElementById('preparation-skip-button');if(!b)return false;b.click();return true;})()`);await waitFor(async()=>await evalJS(`game.isPreparationPhase && game.playerManager.currentPlayerId===2`),10000,'切P2');
   const p2=await evalJS(`(() => {const bs=[...document.querySelectorAll('#deployment-initial-gold button[data-gold]')];return {label:document.getElementById('preparation-phase-player').textContent,active:bs.filter(b=>b.classList.contains('is-active')).map(b=>Number(b.dataset.gold)),disabled:bs.map(b=>b.disabled),g1:game.playerManager.getGold(1),g2:game.playerManager.getGold(2)};})()`);assert(p2.label==='玩家2'&&q(p2.active)==='[1024]'&&p2.disabled.every(x=>x)&&p2.g1===placed.g1&&p2.g2===1024,'P2交接后两档只读态不对: '+q(p2));
   return 'P1 512→1024双方实时512→1024；放剑士扣'+placed.spent+'余'+placed.g1+'；P2见1024且两按钮均disabled';
  });
  await check('G4 旧存档兼容回显：恢复2048旧值不被改写成512/1024；两档禁用并标「旧档 2048」',async()=>{
   const old=await evalJS(`(() => {const g=game;g.loadedFromSave=true;g.deploymentConfig.initialGold=2048;g.playerManager.players[1].gold=2000;g.playerManager.players[2].gold=2048;g.gameInitManager.showPreparationPhaseUI(1);const bs=[...document.querySelectorAll('#deployment-initial-gold button[data-gold]')],lg=document.getElementById('deployment-gold-legacy');return {cfg:g.deploymentConfig.initialGold,g1:g.playerManager.getGold(1),g2:g.playerManager.getGold(2),anyActive:bs.some(b=>b.classList.contains('is-active')),allDisabled:bs.every(b=>b.disabled),legacyHidden:lg.hidden,legacyText:lg.textContent};})()`);
   assert(old.cfg===2048&&old.g1===2000&&old.g2===2048&&!old.anyActive&&old.allDisabled&&!old.legacyHidden&&/旧档 2048/.test(old.legacyText),'旧档2048显示/兼容不对: '+q(old));return '旧值/余额保留2048/2000；无档高亮、两按钮禁用、显示旧档2048';
  });
  await check('G5 全程无未捕获页面异常',async()=>{assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,3).join(' | '));return '0 page exceptions';});
 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\n初始金币两档 Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
