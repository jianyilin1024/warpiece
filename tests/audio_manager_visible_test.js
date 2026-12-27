#!/usr/bin/env node
/**
 * audio_manager_visible_test.js — 正式音频与 26 个本地资源的浏览器实测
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
  async function waitUntilAudio(){await waitFor(async()=>{try{return await evalJS(`typeof game!=='undefined' && !!window.AudioManager && !!AudioManager.singleton && !!game.cardManager && getComputedStyle(document.getElementById('mode-selection-screen')).display!=='none'`)}catch(_){return false}},25000,'audio ready');await sleep(250);}
  await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`window.__audioCreated=[];(()=>{const Orig=window.Audio;function SpyAudio(src){const a=new Orig(src);window.__audioCreated.push(a);return a;}SpyAudio.prototype=Orig.prototype;window.Audio=SpyAudio;})();`});
  console.log('\n正式玩家音频 · 真实 Edge\n'+'='.repeat(56));
  await goto(base+'/start.html');await clickText('热座对战');await sleep(250);await clickText('开始新游戏');await waitFor(async()=>await evalJS('location.pathname')==='/index.html',25000,'index');await waitUntilAudio();
  await check('A1 普通玩家未登录：加载后0 Audio、设置区显示普通音频控件，默认启用但待手势',async()=>{const r=await evalJS(`({created:window.__audioCreated.length,st:AudioManager.singleton.getState(),section:!!document.getElementById('audio-settings-section'),checked:document.getElementById('audio-formal-enabled').checked,bgm:document.getElementById('audio-formal-bgm').value,sfx:document.getElementById('audio-formal-sfx').value})`);assert(r.created===0&&r.st.unlocked===false&&r.st.settings.enabled===true&&r.section&&r.checked&&r.bgm==='35'&&r.sfx==='60','加载态错(自动播/控件缺): '+q(r));return '0 Audio；普通音频区存在；默认启用/音乐35%/音效60%待手势';});
  await check('A2 首次真实鼠标手势解锁：创建并播放循环 dawn_loop，正式 wpAudioCue→melee_hit 真实池播',async()=>{const p=await evalJS(`(() => {const b=document.getElementById('deployment-mode-btn').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};})()`);await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',buttons:1,clickCount:1});await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x,y:p.y,button:'left',buttons:0,clickCount:1});await waitFor(async()=>await evalJS(`AudioManager.singleton.getState().unlocked && window.__audioCreated.length>=1`),5000,'unlock');const r=await evalJS(`(() => {const s=AudioManager.singleton.getState(),a=window.__audioCreated[0];const cue=window.wpAudioCue('melee_hit');const last=window.__audioCreated[window.__audioCreated.length-1];return {s,a:{src:a.src,paused:a.paused,loop:a.loop,vol:a.volume},cue,n:window.__audioCreated.length,last:{src:last.src,paused:last.paused,vol:last.volume}};})()`);assert(r.s.unlocked&&r.s.bgm==='dawn_loop'&&r.a.paused===false&&r.a.loop===true&&/03_dawn_muster_loop\.ogg$/.test(r.a.src)&&Math.abs(r.a.vol-.35)<1e-6,'BGM解锁错: '+q(r));assert(r.cue===true&&r.last.paused===false&&/sfx_melee_hit\.ogg$/.test(r.last.src)&&Math.abs(r.last.vol-.6*.8)<1e-6,'正式cue播放错: '+q(r));return '真实手势→dawn_loop循环×35%；wpAudioCue→melee_hit真实Audio×48%';});
  await check('A2a 全部 26 个音效均能从服务器按新字节读取并在浏览器解码', async()=>{
   const audioDir=path.join(ROOT,'audio','bard_vol1');
   const manifest=JSON.parse(fs.readFileSync(path.join(audioDir,'catalog.json'),'utf8')).sfx;
   const hashes=manifest.map(s=>require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(audioDir,s.file))).digest('hex'));
   assert(manifest.length===26 && new Set(hashes).size===26,'资源数量或重复文件错误');
   const out=await evalJS(`(async()=>{
    const ac=new AudioContext({sampleRate:44100}), out=[];
    try {
     for(const s of AudioDebug.SFX){
      const res=await fetch('audio/bard_vol1/'+s.file);
      if(!res.ok)throw new Error('音频不可读 '+s.id);
      const data=await res.arrayBuffer();
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
      const decoded=await ac.decodeAudioData(data);
      let peak=0;
      for(const v of decoded.getChannelData(0))peak=Math.max(peak,Math.abs(v));
      out.push({id:s.id,hash,duration:decoded.duration,peak});
     }
    } finally {await ac.close();}
    return out;
   })()`);
   assert(out.length===manifest.length,'浏览器目录长度不符');
   for (const [i,x] of out.entries()) {
    assert(x.id===manifest[i].id && x.hash===hashes[i],'读到旧音频或路径错误 '+x.id);
    assert(Math.abs(x.duration-manifest[i].duration)<0.03 && x.peak>0.05 && x.peak<1,'静音、削波或时长异常 '+q(x));
   }
   return out.length+' 个不同文件，浏览器 SHA-256、解码、峰值及长度正常';
  });
  await check('A2b 事件缩放、节流、零音量、长音实时静音',async()=>{
   const r=await evalJS(`(() => {
    const m=AudioManager.singleton;
    const skipped=m.handleEvent('public:event',{cardId:'pray_for_rain',effective:false});
    const zero=m.playSfx('rain_spell',0);
    eventBus.emit('public:event',{cardId:'pray_for_rain',effective:true});
    const rain=window.__audioCreated.find(a=>a.src.includes('sfx_rain_spell.ogg'));
    if(!rain)return {missing:true};
    const first=rain.volume;
    const repeated=m.handleEvent('public:event',{cardId:'pray_for_rain',effective:true});
    m.setVolumes(null,.25);const second=rain.volume;
    const en=document.getElementById('audio-formal-enabled');en.click();
    const muted=rain.paused;
    en.click();m.setVolumes(null,.6);
    return {skipped,zero,first,second,muted,repeated};
   })()`);
   assert(!r.skipped&&!r.zero&&!r.repeated&&r.muted&&Math.abs(r.first-.42)<.001&&Math.abs(r.second-.175)<.001,'混音异常 '+q(r));
   return '雨声 .42→.175，静音立即暂停，未通过的表决和同帧重复事件不出声';
  });
  await check('A2c 单击与框选单位使用短促 unit_select，放置仍是 unit_deploy，点击不再播甲靴踏石',async()=>{
   const r=await evalJS(`(async()=>{
    const created=window.__audioCreated;
    const pickNew=src=>{const a=created.filter(x=>x.src.includes(src)).at(-1);return a&&{src:a.src,vol:a.volume,paused:a.paused};};
    eventBus.emit('piece:select',{type:'knight'});
    const single=pickNew('sfx_unit_select.ogg');
    await new Promise(r=>setTimeout(r,90));
    eventBus.emit('batch:select',{pieces:[{type:'cavalry'},{type:'knight'}]});
    const batch=pickNew('sfx_unit_select.ogg');
    eventBus.emit('piece:place',{type:'knight'});
    const place=pickNew('sfx_unit_deploy.ogg');
    const armor=created.filter(x=>x.src.includes('sfx_armor_step.ogg')).length;
    return {single,batch,place,armor,sfxVol:AudioManager.singleton.getState().settings.sfxVolume};
   })()`);
   assert(r.single&&/sfx_unit_select\.ogg$/.test(r.single.src)&&Math.abs(r.single.vol-r.sfxVol*.46)<1e-6,'单击未播 unit_select: '+q(r));
   assert(r.batch&&/sfx_unit_select\.ogg$/.test(r.batch.src)&&Math.abs(r.batch.vol-r.sfxVol*.46)<1e-6,'框选未播 unit_select: '+q(r));
   assert(r.place&&/sfx_unit_deploy\.ogg$/.test(r.place.src)&&Math.abs(r.place.vol-r.sfxVol*.8)<1e-6,'放置不再是 unit_deploy: '+q(r));
   assert(r.armor===0,'点击仍在播放甲靴踏石: '+q(r));
   return '单击/框选→0.09s unit_select；放置→unit_deploy；0 次 armor_step';
  });
  await check('A3 静音/音量/持久化：调50%/80%实时写local；静音暂停且不播声，取消静音恢复；reload后设置保留仍待手势',async()=>{await evalJS(`(() => {for(const [id,v] of [['audio-formal-bgm','50'],['audio-formal-sfx','80']]){const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));}return true;})()`);await sleep(80);let r=await evalJS(`(() => {const s=AudioManager.singleton.getState(),a=window.__audioCreated[0],st=JSON.parse(localStorage.getItem(AudioManager.STORAGE_KEY));return {s,a:a.volume,st};})()`);assert(r.s.settings.bgmVolume===.5&&r.s.settings.sfxVolume===.8&&Math.abs(r.a-.5)<1e-6&&r.st.bgmVolume===.5&&r.st.sfxVolume===.8,'音量实时/持久化错: '+q(r));await evalJS(`document.getElementById('audio-formal-enabled').click();true`);await sleep(100);r=await evalJS(`({s:AudioManager.singleton.getState(),paused:window.__audioCreated[0].paused,cue:window.wpAudioCue('melee_hit')})`);assert(r.s.settings.enabled===false&&r.paused===true&&r.cue===false,'静音未停BGM/未拦cue: '+q(r));await evalJS(`document.getElementById('audio-formal-enabled').click();true`);await sleep(130);assert(await evalJS(`AudioManager.singleton.getState().settings.enabled===true && window.__audioCreated[0].paused===false`),'取消静音未恢复');await cdp.send('Page.reload');await waitFor(async()=>{try{return await evalJS(`document.readyState==='complete' && !!AudioManager.singleton && AudioManager.singleton.getState().settings.sfxVolume===0.8`)}catch(_){return false}},25000,'reload audio');await sleep(300);const after=await evalJS(`({created:window.__audioCreated.length,st:AudioManager.singleton.getState(),b:document.getElementById('audio-formal-bgm').value,s:document.getElementById('audio-formal-sfx').value})`);assert(after.created===0&&after.st.unlocked===false&&after.st.settings.bgmVolume===.5&&after.st.settings.sfxVolume===.8&&after.b==='50'&&after.s==='80','reload持久化/仍待手势错: '+q(after));return '50%/80%实时+localStorage；静音pause/拦声，恢复播放；刷新保留且0 Audio等手势';});
  await check('A4 全程无未捕获页面异常',async()=>{assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,3).join(' | '));return '0 page exceptions';});
 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\n正式玩家音频 Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
