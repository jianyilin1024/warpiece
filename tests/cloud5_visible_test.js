#!/usr/bin/env node
/**
 * cloud5_visible_test.js — 真实 Edge 验收 Cloud-5 新入口（Node/CDP 版）。
 *
 * 上游 tests/cloud_entry_test.py 依赖 Python Playwright+Chromium；本机没有该依赖。
 * 这里用同一套公开可观察行为覆盖：公开选卡与 P1 只读、随机地图/个人库、状态角标、
 * 受击回合聚焦、热座佣兵密封竞拍与揭晓。只使用临时服务器/数据，不读取真实账号。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.out', 'cloud5_e2e');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort(){ return new Promise((res,rej)=>{ const s=net.createServer(); s.on('error',rej); s.listen(0,'127.0.0.1',()=>{ const {port}=s.address(); s.close(()=>res(port)); }); }); }
function findEdge(){ return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p=>fs.existsSync(p)); }
async function waitFor(fn,timeout=25000,label='条件'){ const end=Date.now()+timeout; let last; while(Date.now()<end){ try{ const v=await fn(); if(v)return v; }catch(e){ last=e; } await sleep(120); } throw new Error('等待超时: '+label+(last?' / '+last.message:'')); }
class CDP{
    constructor(ws){ this.ws=ws; this.id=0; this.pending=new Map(); this.listeners=new Map(); ws.on('message',raw=>{ const m=JSON.parse(String(raw)); if(m.id&&this.pending.has(m.id)){ const p=this.pending.get(m.id); this.pending.delete(m.id); m.error?p.reject(new Error(m.error.message)):p.resolve(m.result); } else if(m.method){ for(const fn of this.listeners.get(m.method)||[])fn(m.params); } }); }
    static async connect(url){ const ws=new WebSocket(url,{perMessageDeflate:false}); await new Promise((r,j)=>{ ws.once('open',r); ws.once('error',j); }); return new CDP(ws); }
    send(method,params={}){ return new Promise((resolve,reject)=>{ const id=++this.id; this.pending.set(id,{resolve,reject}); this.ws.send(JSON.stringify({id,method,params})); }); }
    on(method,fn){ if(!this.listeners.has(method))this.listeners.set(method,[]); this.listeners.get(method).push(fn); }
    close(){ try{ this.ws.close(); }catch(_){} }
}
let passed=0,failed=0;
async function check(name,fn){ try{ const d=await fn(); passed++; console.log('  OK    '+name+(d?' — '+d:'')); }catch(e){ failed++; console.log('  FAIL  '+name+' — '+e.message); } }
function assert(c,m){ if(!c)throw new Error(m||'断言失败'); }
function q(v){ try{ return JSON.stringify(v); }catch(_){ return String(v); } }

(async()=>{
    fs.mkdirSync(OUT,{recursive:true});
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wp-cloud5-edge-'));
    const edgePath=findEdge(); if(!edgePath)throw new Error('找不到 Edge');
    const port=await freePort(), debugPort=await freePort(), base='http://127.0.0.1:'+port;
    let server=null,edge=null,cdp=null; const pageErrors=[];
    try{
        server=spawn(process.execPath,['server.js'],{cwd:ROOT,env:{...process.env,PORT:String(port),ACCOUNTS_DIR:path.join(tmp,'accounts'),BUGS_DIR:path.join(tmp,'bugs'),SAVES_DIR:path.join(tmp,'saves')},stdio:['ignore','ignore','ignore']});
        await waitFor(async()=>{ try{ return (await fetch(base+'/api/health')).ok; }catch(_){ return false; } },20000,'server health');
        edge=spawn(edgePath,['--disable-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding','--no-first-run','--disable-extensions','--user-data-dir='+path.join(tmp,'edge'),'--remote-debugging-port='+debugPort,'--window-size=1440,1000','about:blank'],{stdio:'ignore'});
        const target=await waitFor(async()=>{ try{ const l=await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json(); return l.find(t=>t.type==='page'&&t.webSocketDebuggerUrl)||null; }catch(_){ return null; } },20000,'edge target');
        cdp=await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown',p=>pageErrors.push(String(p.exceptionDetails&&(p.exceptionDetails.exception&&p.exceptionDetails.exception.description||p.exceptionDetails.text))));
        const evalJS=async expression=>{ const r=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails)throw new Error('页面异常: '+(r.exceptionDetails.exception&&r.exceptionDetails.exception.description||r.exceptionDetails.text)); return r.result.value; };
        const goto=async url=>{ await cdp.send('Page.navigate',{url}); await waitFor(async()=>{ try{ return await evalJS('document.readyState')==='complete'; }catch(_){ return false; } },25000,'load'); await sleep(400); };
        const clickSel=async sel=>{ const ok=await evalJS(`(() => { const e=document.querySelector(${q(sel)}); if(!e)return false; e.click(); return true; })()`); assert(ok,'找不到元素 '+sel); await sleep(140); };
        let shotSeq=0;
        const shot=async name=>{ try{ const r=await cdp.send('Page.captureScreenshot',{format:'png'}); fs.writeFileSync(path.join(OUT,String(++shotSeq).padStart(2,'0')+'-'+name+'.png'),Buffer.from(r.data,'base64')); }catch(_){} };

        console.log('\nCloud-5 新入口/公开选卡/状态/焦距/个人库/佣兵 · 真实 Edge\n'+'='.repeat(70));

        async function enterHotseat(){
            await goto(base+'/start.html');
            const startInfo=await evalJS(`(() => ({ random: !!document.getElementById('random-map-panel'), gold: [...document.querySelectorAll('#opening-gold option')].map(o=>o.textContent), library: !!document.getElementById('library-list') }))()`);
            assert(startInfo.random&&q(startInfo.gold)===q(['512','1024'])&&startInfo.library,'新局主页缺随机地图/两档金币/个人库: '+q(startInfo));
            await clickSel('#hotseat-btn'); await sleep(220);
            await evalJS(`RandomMapOptions.setSize(44,28); true`);
            await clickSel('#new-game-btn');
            await waitFor(async()=>await evalJS(`location.pathname==='/index.html'`),25000,'index');
            await waitFor(async()=>await evalJS(`typeof game!=='undefined' && !!window.LoadoutSelection && LoadoutSelection.isOpen()`),25000,'loadout open');
            await sleep(300);
            const proof={ seats:await evalJS(`document.querySelectorAll('.public-army').length`), groups:await evalJS(`[...document.querySelectorAll('.public-army[data-seat="1"] [data-slot-group]')].map(x=>x.dataset.slotGroup)`) };
            assert(proof.seats===2&&q(proof.groups)===q(['deployment','card']),'公开选卡双席/分组不对: '+q(proof));
            for(const seat of [1,2]){
                await clickSel('#loadout-recommend'); await sleep(220);
                const counts=await evalJS(`(() => { const s=document.querySelector('.public-army[data-seat="${seat}"]'); return { dep:s.querySelectorAll('[data-slot-group="deployment"] .is-filled').length, card:s.querySelectorAll('[data-slot-group="card"] .is-filled').length }; })()`);
                assert(counts.dep===6&&counts.card===4,'P'+seat+' 推荐选卡不是6单位/建筑+4锦囊: '+q(counts));
                if(seat===2){
                    const pub=await evalJS(`(() => { const s1=document.querySelector('.public-army[data-seat="1"]'); const s2=document.querySelector('.public-army[data-seat="2"]'); const h=document.getElementById('loadout-handoff'); return { p1Disabled:s1.querySelectorAll('.is-filled:disabled').length, p1Active:s1.dataset.active, p2Active:s2.dataset.active, handoffShown:!!h&&!h.hidden, gridVisible:!!document.querySelector('#loadout-grid .loadout-card')&&document.querySelector('#loadout-grid .loadout-card').getBoundingClientRect().width>0 }; })()`);
                    assert(pub.p1Disabled===10&&pub.p1Active==='false'&&pub.p2Active==='true'&&!pub.handoffShown&&pub.gridVisible,'P2 选卡时 P1 十槽未公开只读/仍弹交接遮罩: '+q(pub));
                    await sleep(750); await shot('public-loadout');
                    proof.p1Locked=pub.p1Disabled;
                }
                await clickSel('#loadout-confirm');
                if(seat===1)await waitFor(async()=>await evalJS(`!!document.querySelector('.public-army[data-seat="2"][data-active="true"]')`),8000,'P2 公开选卡');
            }
            await waitFor(async()=>await evalJS(`game.isPreparationPhase && !LoadoutSelection.isOpen()`),15000,'准备阶段');
            await sleep(500);
            const dims=await evalJS(`[game.gridSizeX,game.gridSizeY]`);
            assert(q(dims)===q([44,28]),'随机地图尺寸不对: '+q(dims));
            return { dims, proof };
        }

        await check('C1 新局主页→公开选卡：P1 六+四槽锁定对 P2 可见、无交接遮罩、44×28 地图',async()=>{
            const r=await enterHotseat();
            return '两席 '+r.proof.seats+'；P1 '+r.proof.p1Locked+' 槽只读；地图 '+r.dims.join('×');
        });

        await check('C2 状态角标：默认不显示，火/灼/毒/晕/固有覆盖、快照与相容棋局恢复、雾与点击穿透',async()=>{
            const r=await evalJS(`(() => {
                const g=game, sm=g.statusManager;
                g._onlineUnlockTest=true; g.isPreparationPhase=false; g.preparationPhasePlayer=null;
                g.fogOfWarManager.fogEnabled=false; g.playerManager.currentPlayerId=1;
                const row=8,col=6;
                const a=g.placePiece(row,col,1,'crossbowman','right');
                const b=g.placePiece(row+3,col+6,2,'axe_warrior','left');
                const c=g.placePiece(row+2,col,1,'mage','right');
                const el=p=>g.displayManager._getPieceElementsForFog(p)[0];
                const badges=p=>{const e=el(p);return e&&e.querySelector('.status-ribbon')?e.querySelector('.status-ribbon').textContent:'';};
                const check=(ok,label)=>{if(!ok)throw Error(label);};
                check(!badges(a)&&!badges(b)&&!badges(c),'initial');
                const card=g.cardManager.cardTypes.fire_attack;
                check(card.applyFireAttack(g,g.cardManager,row,col),'fire card');
                check(badges(a)==='火3'&&!card.applyFireAttack(g,g.cardManager,row,col),'fire repeat');
                if(g.selectedPiece)throw Error('must be unselected');
                g.attackManager._applyFireAttackOnHit(b,a);
                check(badges(a)==='火2'&&badges(b)==='灼3','hit');
                sm.addStatus(a,'poisoned',1); sm.addStatus(a,'stunned',2);
                check(badges(a)==='火2毒1+1','multiple');
                sm.addStatus(c,'flexible_shot',12); check(badges(c)==='射12','changed intrinsic');
                sm.addStatus(c,'flexible_shot',20); check(!badges(c),'default restored');
                check(g.persistentEffectManager.startDuel([a.id,b.id],1),'duel');
                const save=SaveCodec.decode(JSON.stringify(SaveCodec.toCompact(g.saveManager.createSaveData('badge'))),'latest');
                g.applyAuthoritySnapshot({snapshot:{save}});
                const restored=g.grid[row][col], target=g.grid[row+3][col+6];
                check(restored!==a&&badges(restored)==='火2毒1+1'&&badges(target)==='灼3','save and snapshot');
                check(el(restored).classList.contains('duel-bound')&&el(restored).dataset.duelLabel,'duel rebuild');
                g.displayManager.hidePieceForFog(el(target)); sm.addStatus(target,'burning',2);
                check(!el(target).querySelector('.status-ribbon').getClientRects().length,'fog');
                g.displayManager.revealPieceFromFog(target); check(badges(target)==='灼2','reveal');
                el(restored).classList.add('selected');
                check(getComputedStyle(el(restored).querySelector('.status-ribbon')).pointerEvents==='none','pointer');
                window.badgeTest={restored,target};
                g.mapWindowManager.setMapTransform({scale:1.6,x:-85,y:-95});
                return 'initial/fire/hit/multiple/innate/compact+snapshot/duel/fog/pointer';
            })()`);
            await sleep(350); await shot('status-badges');
            return r;
        });

        await check('C3 状态消退与选择/斗将并存：火2→火1→消失，仍保留 selected player1 duel-bound',async()=>{
            const r=await evalJS(`(() => {
                const {restored,target}=window.badgeTest;
                const el=game.displayManager._getPieceElementsForFog(restored)[0];
                game.statusManager.removeStatus(restored,'poisoned'); game.statusManager.removeStatus(restored,'stunned');
                game.attackManager._applyFireAttackOnHit(target,restored);
                if(el.querySelector('.status-ribbon')?.textContent!=='火1')throw Error('second hit');
                game.attackManager._applyFireAttackOnHit(target,restored);
                if(el.querySelector('.status-ribbon')||!el.matches('.duel-bound.selected.player1'))throw Error('remove');
                return '火1→0；selected/player1/duel-bound 保留';
            })()`);
            await shot('status-cleared');
            return r;
        });

        await check('C4 回合切换聚焦：斗将受击双方加权，endTurn 镜头跟随新行动方并保持缩放/边界',async()=>{
            const r=await evalJS(`(() => {
                const g=game, tm=g.turnManager, camera=g.mapWindowManager;
                const {restored,target}=window.badgeTest;
                g.fogOfWarManager.fogEnabled=false; g.isOnlineMode=false; g.isPreparationPhase=false;
                g.persistentEffectManager.reset?.(); tm.restoreFocus();
                const view=document.getElementById('game-container');
                camera.setMapTransform({scale:2.5,x:0,y:0});
                const old=tm.focusSerial;
                tm.markDamage(restored,target); tm.markDamage(target,restored);
                g.endTurn();
                if(tm.focusSerial!==old+1)throw Error('turn not advanced');
                const point=tm.turnCentroid(g.playerManager.currentPlayerId);
                const {x,y,scale}=camera.getMapTransform();
                const expected=(v,size,p)=>Math.round(Math.max(Math.min(v-size*32*scale,0),Math.min(0,v/2-(p+.5)*32*scale)));
                if(scale!==2.5||x!==expected(view.clientWidth,g.gridSizeX,point.col)||y!==expected(view.clientHeight,g.gridSizeY,point.row))throw Error('wrong camera transform '+JSON.stringify({point,x,y,scale,w:view.clientWidth,h:view.clientHeight,ex:expected(view.clientWidth,g.gridSizeX,point.col),ey:expected(view.clientHeight,g.gridSizeY,point.row)}));
                return 'turn+1 / scale '+scale+' / point ('+point.row+','+point.col+')';
            })()`);
            await sleep(300); await shot('turn-focus');
            return r;
        });

        await check('C5 个人库：本机存档读取、坏文件跳过且原文件不变；空白地图/AI地图+1024金币进入AI公开选卡',async()=>{
            const saved=await evalJS(`JSON.stringify(SaveCodec.toCompact(game.saveManager.createSaveData('测试档')))`);
            const folder=path.join(tmp,'sample-files'); fs.mkdirSync(folder);
            const oldLegacy={type:'map_editor_save',width:10,height:10,cells:Array.from({length:10},()=>Array.from({length:10},()=>({})))};
            const sample={
                'snapshot.warpiece':saved,
                'broken.json':'{',
                'map.warpiecemap':'{"type":"map_editor_save","_v":"3.0","w":20,"h":15,"g":"d300","n":"平原"}',
                'old.json':JSON.stringify(oldLegacy),
                'truncated.json':'{"type":"game_save","_v":"3.0","w":50,"h":30,"g":"d12"}'
            };
            for(const [name,text] of Object.entries(sample))fs.writeFileSync(path.join(folder,name),text,'utf8');
            const upload=async()=>{
                // 浏览器不允许网页通过原生文件框自动选中本机目录；CDP 的目录选择也由系统对话框掌控。
                // 这里把同一批实际文件内容注入 FileList（真实 File/get text()/change 路径），并保留磁盘原件供最后比对。
                const injected=await evalJS(`(() => {
                    const entries=${q(Object.entries(sample))};
                    const dt=new DataTransfer();
                    for(const [name,text] of entries)dt.items.add(new File([text],name,{type:'application/json'}));
                    const i=document.getElementById('library-files');
                    i.files=dt.files;
                    const count=i.files.length;
                    i.dispatchEvent(new Event('change',{bubbles:true}));
                    return count;
                })()`);
                assert(injected===5,'个人库 FileList 注入失败: '+q(injected));
            };
            const selectMode=async(mode,name)=>{
                await goto(base+'/start.html');
                await clickSel('#'+mode+'-btn');
                await waitFor(async()=>await evalJS(`!document.getElementById('library-start').disabled && document.querySelectorAll('#library-list option').length===1`),8000,'个人库初始空白');
                if(name){
                    await upload();
                    await waitFor(async()=>await evalJS(`document.querySelectorAll('#library-list option').length===4`),10000,'文件夹解析');
                    const info=await evalJS(`({status:document.getElementById('library-status').textContent,errors:document.getElementById('library-errors').hidden?0:document.querySelectorAll('#library-errors li').length})`);
                    assert(/跳过 2 项/.test(info.status)&&info.errors===2,'坏文件未跳过2项: '+q(info));
                    const picked=await evalJS(`(() => { const l=document.getElementById('library-list'); const o=[...l.options].find(x=>x.textContent.includes(${q(name)})); if(!o)return false; l.value=o.value; l.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
                    assert(picked,'个人库找不到所选文件 '+name);
                }
            };
            const waitPrepared=async()=>{
                await waitFor(async()=>await evalJS(`typeof game!=='undefined' && !!window.LoadoutSelection && LoadoutSelection.isOpen()`),20000,'载入后公开选卡');
                const aiPublic=await evalJS(`(() => { const s2=document.querySelector('.public-army[data-seat="2"]'); return { filled:s2?s2.querySelectorAll('.is-filled:disabled').length:-1, header:s2?s2.querySelector('header').textContent:'' }; })()`);
                assert(aiPublic.filled===10&&/电脑/.test(aiPublic.header)&&/已确认/.test(aiPublic.header),'AI 未先公开成军: '+q(aiPublic));
                await clickSel('#loadout-recommend'); await clickSel('#loadout-confirm');
                await waitFor(async()=>await evalJS(`game.isPreparationPhase && !LoadoutSelection.isOpen()`),15000,'准备阶段');
                await sleep(350);
            };
            // 账号本机存档
            await selectMode('hotseat','snapshot.warpiece'); await shot('personal-library');
            await clickSel('#library-start');
            await waitFor(async()=>await evalJS(`location.pathname==='/index.html' && new URLSearchParams(location.search).get('loadFromFile')==='true'`),20000,'读取存档');
            await waitFor(async()=>await evalJS(`typeof game!=='undefined' && game.loadedFromSave && game.unitRegistry.getAll().length===3`),20000,'存档恢复3单位');
            // 空白地图 + AI + 1024 金
            await selectMode('ai-battle',null);
            await evalJS(`RandomMapOptions.setSize(24,16); (() => { const g=document.getElementById('opening-gold'); g.value='1024'; g.dispatchEvent(new Event('change',{bubbles:true})); })(); true`);
            await clickSel('#library-start');
            await waitFor(async()=>await evalJS(`location.pathname==='/index.html' && new URLSearchParams(location.search).get('loadMapFromFile')==='true'`),20000,'空白地图开局');
            await waitPrepared();
            const blank=await evalJS(`({dims:[game.gridSizeX,game.gridSizeY],ai:game.aiPlayerId,gold:game.playerManager.getGold(1),terrain:game.gridManager.getCellData(0,0).terrainType})`);
            assert(q(blank.dims)===q([24,16])&&blank.ai===2&&blank.gold===1024&&blank.terrain==='plains','空白地图/AI/1024金结果不对: '+q(blank));
            // 所选地图 + AI + 1024 金
            await selectMode('ai-battle','map.warpiecemap');
            await evalJS(`RandomMapOptions.setSize(24,16); (() => { const g=document.getElementById('opening-gold'); g.value='1024'; g.dispatchEvent(new Event('change',{bubbles:true})); })(); true`);
            await clickSel('#library-start');
            await waitFor(async()=>await evalJS(`location.pathname==='/index.html' && new URLSearchParams(location.search).get('loadMapFromFile')==='true'`),20000,'所选地图开局');
            await waitPrepared();
            const mapped=await evalJS(`({dims:[game.gridSizeX,game.gridSizeY],ai:game.aiPlayerId,gold:game.playerManager.getGold(1),terrain:game.gridManager.getCellData(0,0).terrainType})`);
            assert(q(mapped.dims)===q([20,15])&&mapped.ai===2&&mapped.gold===1024&&mapped.terrain==='plains','所选地图/AI/1024金结果不对: '+q(mapped));
            for(const [name,text] of Object.entries(sample))assert(fs.readFileSync(path.join(folder,name),'utf8')===text,'个人库文件被改写或删除: '+name);
            return '存档3单位恢复；空白24×16/AI/1024金；地图20×15/AI/1024金；2坏文件跳过；5源文件未改';
        });

        await check('C6 热座佣兵竞拍：严格整数/预算校验、切座清空报价、密封无早扣、揭晓78/62扣78并关闭结果框',async()=>{
            await enterHotseat();
            for(const pid of [1,2]){
                const placed=await evalJS(`(() => {
                    const g=game, fm=g.fortificationManager, pid=${pid};
                    const s=pid===1?0:Math.floor(g.gridSizeX/2), e=pid===1?Math.floor(g.gridSizeX/2):g.gridSizeX;
                    for(let r=1;r<g.gridSizeY-2;r++)for(let c=s+1;c<e-3;c++){
                        if(g.grid[r]&&g.grid[r][c])continue;
                        const res=fm.placeDeploymentBuilding('banner',r,c,pid,'horizontal');
                        if(res&&res.ok)return {ok:true,row:r,col:c};
                    }
                    return {ok:false};
                })()`);
                assert(placed.ok,'P'+pid+' 军旗布置失败: '+q(placed));
                await clickSel('#preparation-skip-button');
                if(pid===1)await waitFor(async()=>await evalJS(`game.preparationPhasePlayer===2`),10000,'切到P2布阵');
            }
            await waitFor(async()=>await evalJS(`(() => { const d=document.getElementById('mercenary-dialog'); return !!(d&&d.open&&game.mercenaryManager.pending); })()`),10000,'佣兵报价框');
            const opening=await evalJS(`(() => { const d=document.getElementById('mercenary-dialog'); const r=d.getBoundingClientRect(); const vw=innerWidth; return {text:d.innerText,x:r.x,width:r.width,center:Math.abs(r.x+r.width/2-vw/2),price:game.mercenaryManager.state.lots[0].price,gold:game.playerManager.getGold(1)}; })()`);
            assert(/玩家 1/.test(opening.text)&&opening.center<2,'首座报价框/居中不对: '+q(opening));
            await evalJS(`(() => { const d=document.getElementById('mercenary-dialog'), i=d.querySelector('input'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
            for(const value of [String(opening.price/2),'999999']){
                const state=await evalJS(`(() => { const d=document.getElementById('mercenary-dialog'), i=d.querySelector('input'); i.value=${q(value)}; i.dispatchEvent(new Event('input',{bubbles:true})); return {disabled:d.querySelector('button').disabled,status:d.querySelector('[role=status]').textContent}; })()`);
                assert(state.disabled&&state.status,'非法报价应禁用提交: '+q({value,state}));
            }
            await evalJS(`(() => { const d=document.getElementById('mercenary-dialog'), i=d.querySelector('input'); i.value='78'; i.dispatchEvent(new Event('input',{bubbles:true})); return d.querySelector('button').disabled; })()`);
            await clickSel('#mercenary-dialog button');
            await waitFor(async()=>await evalJS(`/玩家 2/.test(document.getElementById('mercenary-dialog').innerText) && game.mercenaryManager.state.submitted.includes(1)`),8000,'切到玩家2密封报价');
            const next=await evalJS(`(() => { const d=document.getElementById('mercenary-dialog'), i=d.querySelector('input'); return {text:d.innerText,value:i.value,gold:game.playerManager.getGold(1),sealed:game.saveManager.createSaveData('bid').runtime.mercenaries?.sealedBids}; })()`);
            assert(next.value===''&&next.gold===opening.gold&&next.sealed===undefined,'切座后应清空输入且不早扣/不泄漏密封价: '+q(next));
            await shot('hire-secret');
            await evalJS(`(() => { const d=document.getElementById('mercenary-dialog'), i=d.querySelector('input'); i.value='62'; i.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
            await clickSel('#mercenary-dialog button');
            await waitFor(async()=>await evalJS(`/78 \\/ 62/.test(document.getElementById('mercenary-dialog').innerText)`),8000,'双方揭晓');
            const reveal=await evalJS(`({gold:game.playerManager.getGold(1),phase:game.mercenaryManager.state.phase,text:document.getElementById('mercenary-dialog').innerText})`);
            assert(reveal.phase==='resolved'&&reveal.gold===opening.gold-78&&/玩家 1/.test(reveal.text),'揭晓/扣款/归属错误: '+q(reveal));
            await shot('hire-reveal');
            await clickSel('#mercenary-dialog button');
            await waitFor(async()=>await evalJS(`!document.getElementById('mercenary-dialog').open && game.mercenaryManager.state.phase==='resolved' && game.playerManager.currentPlayerId===1`),5000,'关闭揭晓框');
            return '整批报价校验；切座输入清空；未提前扣'+opening.gold+'或写密封价；揭晓78/62，P1扣78，返回P1行动';
        });

        await check('C7 全程无未捕获页面异常',async()=>{
            assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,3).join(' | '));
            return '0 page exceptions';
        });
    }finally{
        try{ if(cdp)cdp.close(); }catch(_){}
        try{ if(edge&&!edge.killed)edge.kill(); }catch(_){}
        try{ if(server&&!server.killed)server.kill(); }catch(_){}
        try{ fs.rmSync(tmp,{recursive:true,force:true}); }catch(_){}
    }
    console.log('\nCloud-5 新入口 Edge 结果: '+passed+' 通过 / '+failed+' 失败');
    console.log('截图目录: '+OUT);
    process.exit(failed?1:0);
})().catch(e=>{ console.error(e&&e.stack||e); process.exit(1); });
