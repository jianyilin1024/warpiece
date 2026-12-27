#!/usr/bin/env node
/**
 * audio_debug_visible_test.js — 真实 Edge：开发者本地音频调试 UI/播放/事件/持久化/游客隔离
 * 使用临时账号库 + 真实本地 server + Edge。用 Audio 包装 spy 观察创建的音频对象，不改生产代码。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path'); const net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort(){ return new Promise((res,rej)=>{ const s=net.createServer(); s.on('error',rej); s.listen(0,'127.0.0.1',()=>{ const {port}=s.address(); s.close(()=>res(port)); }); }); }
function findEdge(){ return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p=>fs.existsSync(p)); }
async function waitFor(fn,timeout=25000,label=''){ const end=Date.now()+timeout; let last; while(Date.now()<end){ try{const v=await fn(); if(v)return v;}catch(e){last=e;} await sleep(150);} throw new Error('等待超时：'+label+(last?' / '+last.message:'')); }
class CDP { constructor(ws){ this.ws=ws; this.id=0; this.pending=new Map(); this.listeners=new Map(); ws.on('message',raw=>{ const m=JSON.parse(String(raw)); if(m.id&&this.pending.has(m.id)){ const p=this.pending.get(m.id); this.pending.delete(m.id); m.error?p.reject(new Error(m.error.message)):p.resolve(m.result); } else if(m.method) for(const fn of this.listeners.get(m.method)||[]) fn(m.params); }); } static async connect(url){ const ws=new WebSocket(url,{perMessageDeflate:false}); await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);}); return new CDP(ws); } send(method,params={}){ const id=++this.id; return new Promise((resolve,reject)=>{ this.pending.set(id,{resolve,reject}); this.ws.send(JSON.stringify({id,method,params})); }); } on(m,f){ if(!this.listeners.has(m))this.listeners.set(m,[]); this.listeners.get(m).push(f); } close(){ try{this.ws.close();}catch(_){} } }
let passed=0, failed=0; const results=[];
async function check(name,fn){ try{ const d=await fn(); passed++; results.push({name,ok:true}); console.log('  OK    '+name+(d?' — '+d:'')); }catch(e){ failed++; results.push({name,ok:false,error:e.message}); console.log('  FAIL  '+name+' — '+e.message); } }
function assert(c,m){ if(!c) throw new Error(m||'断言失败'); } function q(v){ try{return JSON.stringify(v)}catch(_){return String(v)} }

(async()=>{
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wp-audio-debug-')); const edgePath=findEdge(); if(!edgePath) throw new Error('找不到 Edge');
    const port=await freePort(), debugPort=await freePort(), base='http://127.0.0.1:'+port; let server=null,edge=null,cdp=null; const pageErrors=[];
    try{
        server=spawn(process.execPath,['server.js'],{cwd:ROOT,env:{...process.env,PORT:String(port),ACCOUNTS_DIR:path.join(tmp,'accounts'),BUGS_DIR:path.join(tmp,'bugs')},stdio:['ignore','ignore','ignore']});
        await waitFor(async()=>{try{return (await fetch(base+'/api/health')).ok}catch(_){return false}},20000,'server health');
        const suffix=Date.now().toString(36); const register=async(username,display)=>{ const res=await fetch(base+'/api/accounts/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:'pass-123456',displayName:display})}); return await res.json(); };
        const dev=await register('audio_dev_'+suffix,'音频调试开发'); assert(dev.ok&&dev.token,'注册开发者账号失败: '+q(dev)); assert(dev.account.isDeveloper===true,'临时库首个账号应为开发者: '+q(dev.account));
        const guest=await register('audio_guest_'+suffix,'普通听众'); assert(guest.ok&&guest.token&&guest.account.isDeveloper===false,'应注册普通账号: '+q(guest));
        edge=spawn(edgePath,['--headless=new','--disable-gpu','--no-first-run','--disable-extensions','--autoplay-policy=no-user-gesture-required','--user-data-dir='+path.join(tmp,'edge'),'--remote-debugging-port='+debugPort,'--window-size=1400,1100','about:blank'],{stdio:'ignore'});
        const target=await waitFor(async()=>{try{const l=await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json(); return l.find(t=>t.type==='page'&&t.webSocketDebuggerUrl)||null;}catch(_){return null}},20000,'edge target');
        cdp=await CDP.connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown',p=>pageErrors.push(String(p.exceptionDetails&&(p.exceptionDetails.exception&&p.exceptionDetails.exception.description||p.exceptionDetails.text))));
        await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`window.__audioCreated=[];(()=>{const Orig=window.Audio;function SpyAudio(src){const a=new Orig(src);window.__audioCreated.push(a);return a;}SpyAudio.prototype=Orig.prototype;window.Audio=SpyAudio;})();`});
        const evalJS=async expression=>{ const r=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails)throw new Error('页面异常: '+(r.exceptionDetails.exception&&r.exceptionDetails.exception.description||r.exceptionDetails.text)); return r.result.value; };
        const goto=async url=>{ await cdp.send('Page.navigate',{url}); await waitFor(async()=>{try{return await evalJS('document.readyState')==='complete'}catch(_){return false}},25000,'load'); await sleep(500); };
        const injectAccount=async data=>{ await goto(base+'/start.html'); await evalJS(`localStorage.setItem('warpiece.account.token', ${q(data.token)}); localStorage.setItem('warpiece.account.profile', JSON.stringify(${q(data.account)})); true`); };
        const waitDevReady=async()=>await waitFor(async()=>await evalJS(`typeof AudioDebug!=='undefined' && !!window.AccountPanel && AccountPanel.isVerified() && !!AccountPanel.getAccount() && AccountPanel.getAccount().isDeveloper===true && !!document.getElementById('audio-debug-section') && !document.getElementById('audio-debug-section').hidden`),25000,'AudioDebug developer ready');
        const audioSnap=async()=>await evalJS(`window.__audioCreated.map(a=>({src:a.src,paused:a.paused,ended:a.ended,loop:a.loop,volume:a.volume}))`);

        console.log('\n开发者本地音频调试（真实 Edge）\n'+'='.repeat(68));

        await check('D1 资源真实服务/目录：32个OGG（抽查200）；开发者设置区可见，6曲+off与26试听按钮',async()=>{
            const urls=['audio/bard_vol1/music/01_war_piece_theme_loop.ogg','audio/bard_vol1/sfx/sfx_swords_clash.ogg']; for(const u of urls){ const r=await fetch(base+'/'+u); assert(r.ok && Number(r.headers.get('content-length')||1)>0,'静态音频不可用: '+u+' '+r.status); }
            await injectAccount(dev); await goto(base+'/index.html'); await waitDevReady();
            await evalJS(`UISettings.open(); document.getElementById('audio-debug-section').scrollIntoView({block:'start'}); true`); await sleep(350);
            assert(await evalJS(`document.getElementById('ui-settings-panel').classList.contains('open') && document.getElementById('audio-debug-section').getBoundingClientRect().width>100`),'设置面板未打开或音频调试区不可见');
            try { const shot=await cdp.send('Page.captureScreenshot',{format:'png'}); fs.mkdirSync(path.join(ROOT,'.out/qa/v31-turn110'),{recursive:true}); fs.writeFileSync(path.join(ROOT,'.out/qa/v31-turn110/audio-debug-settings.png'),Buffer.from(shot.data,'base64')); } catch(_) {}
            const ui=await evalJS(`(() => { const s=document.getElementById('audio-debug-section'); return { title:(s.querySelector('.settings-section-title')||{}).textContent||'', badge:(s.querySelector('.audio-debug-badge')||{}).textContent||'', opts:[...s.querySelectorAll('#audio-debug-bgm option')].map(o=>o.value), btns:[...s.querySelectorAll('.audio-debug-sfx-btn')].map(b=>b.getAttribute('data-sfx-id')), hidden:s.hidden, text:s.textContent.includes('不发送给对手') }; })()`);
            assert(ui.hidden===false && /音频调试/.test(ui.title) && /开发者/.test(ui.badge) && ui.text,'设置音频调试区块文案/显隐不对: '+q(ui));
            assert(ui.opts.length===7 && ui.opts[0]==='off' && ui.opts.includes('theme_loop') && ui.opts.includes('night_master'),'BGM选项不对: '+q(ui.opts)); assert(ui.btns.length===26 && ui.btns.includes('unit_select') && ui.btns.includes('arrow_hit') && ui.btns.includes('ballista_pierce') && ui.btns.includes('meteor_impact') && ui.btns.includes('fire_burn') && ui.btns.includes('gold_coins') && !ui.btns.includes('fire_spell'),'26音效试听按钮不齐/旧火攻仍在: '+q(ui.btns));
            return '2个OGG HTTP200；音频调试/开发者·仅本机；7 BGM选项+26试听（含新战斗音效，旧火攻已移除）';
        });

        await check('D2 默认本地播放：开发者进入后自动 theme_loop ×0.45，真实Audio src/loop/音量/未暂停',async()=>{
            await waitFor(async()=>await evalJS(`AudioDebug.getState().playingBgm==='theme_loop' && window.__audioCreated.length>=1 && window.__audioCreated[0].paused===false`),10000,'default audio playing');
            const a=(await audioSnap())[0]; assert(/\/audio\/bard_vol1\/music\/01_war_piece_theme_loop\.ogg$/.test(a.src),'默认src不对: '+a.src); assert(a.loop===true && Math.abs(a.volume-0.45)<1e-6 && a.paused===false&&!a.ended,'默认BGM参数不对: '+q(a));
            return 'theme_loop loop=true vol=.45 已真实播放 '+path.basename(a.src);
        });

        await check('D3 实时换BGM/音量/重播：night_master 停旧开新 loop=false；音量50→.5，SFX 60→.6；off停',async()=>{
            await evalJS(`(() => { const s=document.getElementById('audio-debug-bgm'); s.value='night_master'; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`); await sleep(350);
            let st=await evalJS(`AudioDebug.getState()`); let arr=await audioSnap(); assert(st.playingBgm==='night_master' && arr.length===2 && arr[0].paused===true && arr[1].paused===false && arr[1].loop===false && arr[1].src.includes('02_night_watch_master.ogg'),'切主版失败: '+q({st:st.playingBgm,a:arr.map(x=>({p:x.paused,l:x.loop,src:x.src.split('/').pop()}))}));
            await evalJS(`(() => { for(const [id,v] of [['audio-debug-music-volume','50'],['audio-debug-sfx-volume','60']]) { const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); } return true; })()`); await sleep(100);
            st=await evalJS(`AudioDebug.getState()`); arr=await audioSnap(); assert(st.state.bgmVolume===0.5 && st.state.sfxVolume===0.6,'滑杆state不对: '+q(st.state)); assert(Math.abs(arr[arr.length-1].volume-0.5)<1e-6,'音乐实时音量不对 '+arr[arr.length-1].volume); assert(await evalJS(`document.getElementById('audio-debug-music-output').textContent==='50%' && document.getElementById('audio-debug-sfx-output').textContent==='60%'`),'output文字未同步');
            await evalJS(`(() => { const s=document.getElementById('audio-debug-bgm'); s.value='off'; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`); await sleep(250); st=await evalJS(`AudioDebug.getState()`); arr=await audioSnap(); assert(st.playingBgm===null && arr[arr.length-1].paused===true,'off未停音: '+q(st));
            return '切 night_master→旧暂停/新main loop=false；实时音量 .5/.6；off立即停';
        });

        await check('D4 26枚试听可点：点击「求雨」创建对应SFX并按sfxVolume播放，不loop',async()=>{
            assert(await evalJS(`(() => { const b=document.querySelector('.audio-debug-sfx-btn[data-sfx-id="rain_spell"]'); if(!b)return false; b.click(); return true; })()`),'找不到求雨试听按钮'); await sleep(200);
            const st=await evalJS(`AudioDebug.getState()`); const arr=await audioSnap(); const a=arr[arr.length-1]; assert(st.lastSfx==='rain_spell','lastSfx不对 '+st.lastSfx); assert(a.src.endsWith('/audio/bard_vol1/sfx/sfx_rain_spell.ogg') && a.paused===false && a.loop===false && Math.abs(a.volume-.6)<1e-6,'SFX真实Audio参数不对: '+q(a));
            return '求雨OGG 真实播放 loop=false vol=.6 lastSfx=rain_spell';
        });

        await check('D5 局内事件接线：eventBus piece:death→swords_clash（缩放.6）；关事件后不再响，手动试听仍可',async()=>{
            const before=(await audioSnap()).length; await evalJS(`eventBus.emit('piece:death',{type:'spearman'}); true`); await sleep(200); let st=await evalJS(`AudioDebug.getState()`); let arr=await audioSnap(); assert(st.lastSfx==='swords_clash' && arr.length===before+1 && arr[arr.length-1].paused===false && Math.abs(arr[arr.length-1].volume-.6*.6)<1e-6,'死亡事件音效不对: '+q({last:st.lastSfx,lastA:arr[arr.length-1]}));
            await evalJS(`(() => { const c=document.getElementById('audio-debug-event-sfx'); c.click(); return true; })()`); await sleep(100); assert(await evalJS(`AudioDebug.getState().state.eventSfx===false`),'事件音效开关未关闭');
            const n=await evalJS(`window.__audioCreated.length`); await evalJS(`eventBus.emit('piece:death',{type:'spearman'}); true`); await sleep(200); assert(await evalJS(`window.__audioCreated.length`)===n,'关闭事件音效后仍触发Audio');
            assert(await evalJS(`(() => { const b=document.querySelector('.audio-debug-sfx-btn[data-sfx-id="sun_blessing"]'); if(!b)return false; b.click(); return true; })()`),'手动试听失败'); await sleep(150); assert(await evalJS(`window.__audioCreated.length`)===n+1,'关闭事件后手动试听应仍可创建Audio');
            await evalJS(`document.getElementById('audio-debug-event-sfx').click(); true`);
            return 'piece:death真实事件→swords_clash(.36)；关事件0 Audio；手动日光仍可';
        });

        await check('D6 停用/重启用：关闭「启用调试音频」暂停BGM并禁用试听按钮；重开恢复声音',async()=>{
            await evalJS(`(() => { const s=document.getElementById('audio-debug-bgm'); s.value='dawn_loop'; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`); await sleep(250);
            await evalJS(`(() => { const c=document.getElementById('audio-debug-enabled'); c.click(); return true; })()`); await sleep(200); let st=await evalJS(`AudioDebug.getState()`); let arr=await audioSnap(); assert(st.state.enabled===false && arr.every(a=>a.src.includes('/music/')?a.paused===true:true),'停用后BGM未暂停（含dawn_loop）'); assert(await evalJS(`document.querySelector('.audio-debug-sfx-btn').disabled===true && document.getElementById('audio-debug-bgm').disabled===true`),'停用后控件未禁用');
            await evalJS(`document.getElementById('audio-debug-enabled').click(); true`); await sleep(400); st=await evalJS(`AudioDebug.getState()`); arr=await audioSnap(); assert(st.state.enabled===true && st.playingBgm==='dawn_loop' && arr[arr.length-1].paused===false,'重启用未恢复先前选择的BGM: '+q({playing:st.playingBgm,last:arr[arr.length-1]})); assert(await evalJS(`document.querySelector('.audio-debug-sfx-btn').disabled===false`),'重启用按钮未解除禁用');
            return '停用→BGM pause+控件禁用；重启用→恢复此前所选 dawn_loop 并播放+按钮可用';
        });

        await check('D7 刷新持久化：night_loop/.4/.7/事件开 写local；Page.reload自动恢复本机选择并再次播放',async()=>{
            await evalJS(`(() => { const s=document.getElementById('audio-debug-bgm'); s.value='night_loop'; s.dispatchEvent(new Event('change',{bubbles:true})); for(const [id,v] of [['audio-debug-music-volume','40'],['audio-debug-sfx-volume','70']]) { const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); } return true; })()`); await sleep(300);
            const stored=await evalJS(`JSON.parse(localStorage.getItem('wp.audioDebug.v1'))`); assert(stored.bgm==='night_loop'&&stored.bgmVolume===0.4&&stored.sfxVolume===0.7&&stored.enabled===true&&stored.eventSfx===true,'localStorage不对: '+q(stored));
            await cdp.send('Page.reload'); await waitFor(async()=>{try{return await evalJS('document.readyState')==='complete'}catch(_){return false}},25000,'reload'); await waitDevReady(); await waitFor(async()=>await evalJS(`AudioDebug.getState().playingBgm==='night_loop' && window.__audioCreated.length>=1 && window.__audioCreated[0].paused===false`),12000,'persisted bgm playing');
            const st=await evalJS(`AudioDebug.getState()`); const arr=await audioSnap(); assert(st.state.bgmVolume===.4&&st.state.sfxVolume===.7&&st.state.eventSfx===true,'reload后state丢失: '+q(st.state)); assert(arr[0].src.endsWith('02_night_watch_loop.ogg') && arr[0].loop===true && Math.abs(arr[0].volume-.4)<1e-6,'reload后Audio参数不对: '+q(arr[0]));
            return 'localStorage=night_loop/.4/.7；reload后UIDOM恢复且真实播放同一曲';
        });

        await check('D10 新动作音效真实路由：wpAudioCue→arrow_hit/meteor_impact/fire_burn 真Audio；26按钮含新音效', async()=>{
            const before=await evalJS(`window.__audioCreated.length`); assert(await evalJS(`typeof wpAudioCue==='function'`),'缺少全局wpAudioCue');
            assert(await evalJS(`wpAudioCue('arrow_hit')===true`),'arrow_hit cue 未接受'); await sleep(180); let arr=await audioSnap(); let st=await evalJS(`AudioDebug.getState()`); let a=arr[arr.length-1]; assert(st.lastSfx==='arrow_hit' && a.src.endsWith('/audio/bard_vol1/sfx/sfx_arrow_hit.ogg') && a.paused===false && Math.abs(a.volume-.7*.82)<1e-6,'箭矢命中cue参数不对: '+q({last:st.lastSfx,a}));
            assert(await evalJS(`wpAudioCue('meteor_impact')===true`),'meteor cue 未接受'); await sleep(180); arr=await audioSnap(); a=arr[arr.length-1]; st=await evalJS(`AudioDebug.getState()`); assert(st.lastSfx==='meteor_impact' && a.src.endsWith('/audio/bard_vol1/sfx/sfx_meteor_impact.ogg') && Math.abs(a.volume-.7*.72)<1e-6,'陨石cue参数不对: '+q(a));
            assert(await evalJS(`wpAudioCue('fire_burn')===true`),'fire_burn cue 未接受'); await sleep(180); arr=await audioSnap(); a=arr[arr.length-1]; assert(a.src.endsWith('/audio/bard_vol1/sfx/sfx_fire_burning.ogg'),'燃烧cue未播新文件: '+a.src);
            assert(await evalJS(`(() => { const old=document.querySelector('.audio-debug-sfx-btn[data-sfx-id="fire_spell"]'); const nw=document.querySelector('.audio-debug-sfx-btn[data-sfx-id="fire_burn"]'); const cd=document.querySelector('.audio-debug-sfx-btn[data-sfx-id="card_draw"]'); if(old||!nw||!cd)return false; cd.click(); return true; })()`),'新试听按钮缺失/旧火攻仍在'); await sleep(200); st=await evalJS(`AudioDebug.getState()`); assert(st.lastSfx==='card_draw','manual card_draw failed');
            await evalJS(`document.getElementById('audio-debug-event-sfx').click(); true`); const n=await evalJS(`window.__audioCreated.length`); assert(await evalJS(`wpAudioCue('arrow_hit')===false && window.__audioCreated.length===${n}`),'关事件后wpAudioCue仍播'); await evalJS(`document.getElementById('audio-debug-event-sfx').click(); true`);
            assert((await audioSnap()).length>before,'应新增真实Audio'); return 'wpAudioCue→arrow_hit/meteor_impact/fire_burn全部真实OGG；新试听按钮可点；关事件后no-op';
        });

        await check('D8 普通玩家隔离：非开发者账号 index 设置区 hidden、无Audio创建、API不可改声；退出开发同',async()=>{
            await injectAccount(guest); await goto(base+'/index.html'); await waitFor(async()=>await evalJS(`typeof AudioDebug!=='undefined' && !!window.AccountPanel && AccountPanel.isVerified() && !!AccountPanel.getAccount() && AccountPanel.getAccount().isDeveloper===false`),20000,'guest verified'); await sleep(700);
            const r=await evalJS(`({dev:AudioDebug.isDeveloper(),hidden:document.getElementById('audio-debug-section').hidden,created:window.__audioCreated.length,playing:AudioDebug.getState().playingBgm,preview:AudioDebug.previewSfx('card_draw'),setBgm:AudioDebug.setBgm('theme_master')})`); assert(r.dev===false&&r.hidden===true&&r.created===0&&r.playing===null&&r.preview===false&&r.setBgm===false,'普通玩家隔离失败: '+q(r));
            await evalJS(`(async()=>{ const t=localStorage.getItem('warpiece.account.token'); try{await fetch('/api/accounts/logout',{method:'POST',headers:{'Authorization':'Bearer '+t}});}catch(_){} localStorage.removeItem('warpiece.account.token'); localStorage.removeItem('warpiece.account.profile'); return true; })()`); await goto(base+'/index.html'); await waitFor(async()=>await evalJS(`typeof AudioDebug!=='undefined' && !!window.AccountPanel && AccountPanel.isVerified() && !AccountPanel.getAccount()`),15000,'logged out'); await sleep(400); assert(await evalJS(`window.__audioCreated.length===0 && AudioDebug.getState().playingBgm===null && document.getElementById('audio-debug-section').hidden===true`),'退出后仍有Audio/可见');
            return '普通账号：hidden、0 Audio、API全false；未登录同样 hidden/0 Audio';
        });

        await check('D9 全程 console 无异常：本套脚本/页面没有未捕获异常',async()=>{ assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,3).join(' | ')); return '0 page exceptions'; });
    } finally {
        try{ if(cdp)cdp.close(); }catch(_){}
        try{ if(edge&&!edge.killed)edge.kill(); }catch(_){}
        try{ if(server&&!server.killed)server.kill(); }catch(_){}
        try{ fs.rmSync(tmp,{recursive:true,force:true}); }catch(_){}
    }
    console.log(`\n开发者本地音频调试 Edge 结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed?1:0);
})().catch(e=>{ console.error(e&&e.stack||e); process.exit(1); });
