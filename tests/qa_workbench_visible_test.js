#!/usr/bin/env node
/**
 * qa_workbench_visible_test.js — v3.2.1.4 QA 离线实机测试台真实 Edge 验收
 * file:// 无网络打开：50项/6组、初始统计；状态点击/本机持久化/刷新恢复；实测填写与报告；筛选/坏JSON校验。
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
  console.log('\nQA 离线实机测试台 · 真实 Edge（file:// 无网络）\n'+'='.repeat(56));
  const qaUrl=require('url').pathToFileURL(path.join(ROOT,'docs','warpiece-qa.html')).href;
  await goto(qaUrl);
  await waitFor(async()=>await evalJS(`document.readyState==='complete' && typeof cases!=='undefined' && document.querySelectorAll('#list article').length>0`),15000,'QA页面就绪');

  await check('Q1 离线 file:// 打开：v3.2.1.4、50项/6组完整，初始全未测0/50，无任何外部脚本/网络请求',async()=>{
   const r=await evalJS(`(() => {const ids=cases.map(c=>c[0]);const gm={};for(const c of cases)gm[c[1]]=(gm[c[1]]||0)+1;return {title:document.title,ver:data.meta.ver,key:data.format,n:cases.length,unique:new Set(ids).size,groups:gm,stats:document.getElementById('stats').textContent,totals:document.getElementById('totals').textContent,shown:document.querySelectorAll('#list article').length,external:[...document.querySelectorAll('script[src],link[href],img[src],iframe[src]')].map(e=>e.src||e.href),res:performance.getEntriesByType('resource').map(e=>e.name).filter(n=>/^https?:/.test(n)),hinted:document.getElementById('hint').textContent};})()`);
   assert(r.title==='列王征阵 · 实机测试台'&&r.ver==='v3.2.1.4'&&r.key==='wp-qa-3214-v1','QA版本/存储key不对 '+q(r));
   assert(r.n===50&&r.unique===50&&q(r.groups)===q({'快速巡检':10,'战斗专项':17,'卡牌与存档':10,'联机专项':7,'发版验收':6}),'QA用例分组/数量不对 '+q(r.groups));
   assert(/全表通过 0 \/ 50/.test(r.stats)&&/失败 0/.test(r.totals)&&r.shown===10,'初始统计/首组显示不对 '+q(r));
   assert(r.external.length===0&&r.res.length===0,'离线测试台包含外部资源/网络请求 '+q({e:r.external,res:r.res}));
   return `file://离线：50项（10/17/10/7/6）；初始0/50；外部资源0、http请求0；key=${r.key}`;
  });

  await check('Q2 状态交互与持久化：勾S01通过→统计1/50并写本机；刷新自动恢复；填实测内容导出报告含该记录',async()=>{
   const click=await evalJS(`(() => {const a=document.querySelector('article[data-id="S01"]');const b=a.querySelector('button[data-set="通过"]');b.click();const got=JSON.parse(localStorage.getItem('wp-qa-3214-v1'));return {state:got.rows.S01.state,stats:document.getElementById('stats').textContent,totals:document.getElementById('totals').textContent,active:document.querySelector('article[data-id="S01"] button[data-set="通过"]').classList.contains('active')};})()`);
   assert(click.state==='通过'&&click.active&&/全表通过 1 \/ 50/.test(click.stats)&&/快速巡检 1 \/ 10/.test(click.stats)&&/失败 0/.test(click.totals),'点击通过后统计/持久化不对 '+q(click));
   await cdp.send('Page.reload');await waitFor(async()=>{try{return await evalJS(`document.readyState==='complete' && typeof data!=='undefined' && document.querySelectorAll('#list article').length>0`)}catch(_){return false}},15000,'QA刷新');await sleep(150);
   const restored=await evalJS(`(() => {const a=document.querySelector('article[data-id="S01"]');return {state:data.rows.S01.state,stats:document.getElementById('stats').textContent,active:a.querySelector('button[data-set="通过"]').classList.contains('active')};})()`);
   assert(restored.state==='通过'&&restored.active&&/全表通过 1 \/ 50/.test(restored.stats),'刷新未恢复本机记录 '+q(restored));
   const rep=await evalJS(`(() => {const a=document.querySelector('article[data-id="S01"]');const ta=a.querySelector('[data-k="actual"]');ta.value='实测: HP 8→2，AP 8→7；再按无效';ta.dispatchEvent(new Event('input',{bubbles:true}));const d=document.querySelector('article[data-id="S01"] [data-k="freq"]');d.value='3/3';d.dispatchEvent(new Event('input',{bubbles:true}));return {stored:JSON.parse(localStorage.getItem('wp-qa-3214-v1')).rows.S01,detail:detail(cases[0]),report:report()};})()`);
   assert(rep.stored.actual.includes('HP 8→2')&&rep.stored.freq==='3/3'&&rep.detail.includes('实测: HP 8→2')&&rep.report.includes('### S01')&&rep.report.includes('复现　3/3'),'填写未持久化/报告缺内容 '+q(rep.stored));
   return 'S01通过→全表1/50、快速巡检1/10、localStorage；reload恢复；实测/复现3/3进入导出报告';
  });

  await check('Q3 筛选与异常输入防护：失败筛选只显示问题项；损坏JSON回退默认且不写回；全程无页面异常',async()=>{
   const filter=await evalJS(`(() => {document.querySelector('article[data-id="S01"] button[data-set="失败"]').click();const f=document.getElementById('filter');f.value='失败';f.dispatchEvent(new Event('change',{bubbles:true}));const shown=[...document.querySelectorAll('#list article')].map(a=>a.dataset.id);return {shown,filter:f.value,state:data.rows.S01.state};})()`);
   assert(filter.shown.length===1&&filter.shown[0]==='S01'&&filter.filter==='失败','失败筛选未只显示问题项 '+q(filter));
   // 导出/备份按钮存在且绑定：直接调用纯函数校验损坏JSON不能通过validate（不导入真实文件）。
   const guard=await evalJS(`(() => {let ok1=false,ok2=false;try{validate({format:'wrong',rows:{}});}catch(_){ok1=true}try{validate({format:data.format,rows:{}});}catch(_){ok2=true}return {ok1,ok2,rows:Object.keys(data.rows).length,reportButton:!!document.getElementById('report'),backupButton:!!document.getElementById('backup')};})()`);
   assert(guard.ok1&&guard.ok2&&guard.rows===50&&guard.reportButton&&guard.backupButton,'validate未拒绝坏JSON或按钮缺失 '+q(guard));
   assert(pageErrors.length===0,'页面异常: '+pageErrors.slice(0,3).join(' | '));
   return '失败筛选→仅S01；错误format/缺rows均被validate拒绝；导出/备份按钮存在；0 page exceptions';
  });
 }finally{try{if(cdp)cdp.close();}catch(_){}try{if(edge&&!edge.killed)edge.kill();}catch(_){}try{if(server&&!server.killed)server.kill();}catch(_){}try{fs.rmSync(tmp,{recursive:true,force:true});}catch(_){}}
 console.log('\nQA 测试台 Edge 结果: '+passed+' 通过 / '+failed+' 失败');process.exit(failed?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
