#!/usr/bin/env node
/**
 * audio_debug_manager_test.js — 开发者本地音频调试的纯 Node 回归
 * 验证：静态目录/资源存在、默认值、仅开发者门禁、BGM主版/循环版切换、音量与localStorage持久化、
 *       SFX试听、事件映射/开关/节流、账号失效即停、reset；全部用假 Audio，不碰真实声卡/网络。
 */
'use strict';
const fs = require('fs'); const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const AudioDebug = require('../managers/audio_debug_manager.js');
let passed=0, failed=0;
function check(name, fn) { try { const d=fn(); passed++; console.log('  OK    '+name+(d?' — '+d:'')); } catch(e){ failed++; console.log('  FAIL  '+name+' — '+(e&&e.message||e)); } }
function assert(c,m){ if(!c) throw new Error(m||'断言失败'); }
function q(v){ try{return JSON.stringify(v)}catch(_){return String(v)} }
class FakeAudio {
    constructor(src){ this.src=src; this.loop=false; this.preload=''; this.volume=1; this.paused=true; this.ended=false; this.currentTime=0; this.playCalls=0; this.pauseCalls=0; this.handlers={}; FakeAudio.instances.push(this); }
    play(){ this.paused=false; this.playCalls++; return Promise.resolve(); }
    pause(){ this.paused=true; this.pauseCalls++; }
    addEventListener(n,fn){ (this.handlers[n]=this.handlers[n]||[]).push(fn); }
    emit(n){ for(const fn of this.handlers[n]||[]) fn(); }
}
FakeAudio.instances=[];
class FakeStorage { constructor(seed){ this.map=Object.assign({},seed||{}); } getItem(k){ return Object.prototype.hasOwnProperty.call(this.map,k)?this.map[k]:null; } setItem(k,v){ this.map[k]=String(v); } }
function makeWin(account){ return { AccountPanel:{ getAccount:()=>account && typeof account==='object'?account:null }, navigator:{userAgent:'node-audio-debug-test'} }; }
function fresh(state){ FakeAudio.instances=[]; const storage=new FakeStorage(state?{[AudioDebug.STORAGE_KEY]:JSON.stringify(state)}:{}); const account={id:'dev1',username:'dev',isDeveloper:true}; const win=makeWin(account); const api=AudioDebug.create({window:win,storage,AudioCtor:FakeAudio}); return {api,storage,win,account}; }

check('A1 静态目录与资源：6 BGM +12 SFX 全在仓库/catalog一致',()=>{
    assert(AudioDebug.MUSIC_TRACKS.length===6 && AudioDebug.SFX.length===12,'曲目/音效数量不对: '+AudioDebug.MUSIC_TRACKS.length+'/'+AudioDebug.SFX.length);
    const cat=JSON.parse(fs.readFileSync(path.join(ROOT,'audio/bard_vol1/catalog.json'),'utf8'));
    assert(cat.music.length===6 && cat.sfx.length===12,'catalog.json数量不对');
    for(const x of [...AudioDebug.MUSIC_TRACKS,...AudioDebug.SFX]){ const rel='audio/bard_vol1/'+x.file; assert(fs.existsSync(path.join(ROOT,rel)),'缺少音频: '+rel); assert(fs.statSync(path.join(ROOT,rel)).size>5000,rel+' 文件过小'); }
    for(let i=0;i<6;i++) assert(cat.music[i].id===AudioDebug.MUSIC_TRACKS[i].id && cat.music[i].file===AudioDebug.MUSIC_TRACKS[i].file,'music目录不一致 '+i);
    for(let i=0;i<12;i++) assert(cat.sfx[i].id===AudioDebug.SFX[i].id && cat.sfx[i].file===AudioDebug.SFX[i].file,'sfx目录不一致 '+i);
    return '6曲(3主版+3循环)/12音效；OGG共 '+AudioDebug.MUSIC_TRACKS.length+'+'+AudioDebug.SFX.length+' 文件存在';
});

check('A2 默认与仅开发者门禁：非开发调用全 no-op、不创建Audio；切开发 refresh 才启动默认主题循环',()=>{
    FakeAudio.instances=[]; const storage=new FakeStorage(); const account={id:'guest',isDeveloper:false}; const win=makeWin(account); const api=AudioDebug.create({window:win,storage,AudioCtor:FakeAudio});
    assert(api.getState().state.enabled===true && api.getState().state.bgm==='theme_loop' && api.getState().state.bgmVolume===0.45 && api.getState().state.sfxVolume===0.75,'默认值不对: '+q(api.getState().state));
    assert(api.isDeveloper()===false,'游客误判为开发者');
    assert(api.setBgm('night_loop')===false && api.previewSfx('card_draw')===false && api.handleEvent('turn:start',{})===false,'非开发者调用应全部拒绝');
    assert(FakeAudio.instances.length===0,'非开发者不应创建 Audio');
    account.isDeveloper=true; api.refresh();
    assert(FakeAudio.instances.length===1,'开发者 refresh 应启动BGM');
    const a=FakeAudio.instances[0]; assert(a.src.endsWith('music/01_war_piece_theme_loop.ogg') && a.loop===true && a.volume===0.45 && a.playCalls===1,'默认BGM应用不对: '+q({src:a.src,loop:a.loop,volume:a.volume}));
    assert(api.getState().playingBgm==='theme_loop' && api.getState().developer===true,'state应反映正在播放');
    account.isDeveloper=false; api.refresh(); assert(a.paused===true && api.getState().playingBgm===null,'开发者失效后应停止BGM');
    return '游客0 Audio；开发自动 theme_loop×0.45；取消开发立即暂停';
});

check('A3 随时切歌：主版不循环、循环版 loop=true；换曲/重播会停旧开新，off静音',()=>{
    const {api}=fresh(); api.refresh(); assert(FakeAudio.instances.length===1,'初始BGM未建立');
    assert(api.setBgm('night_master')===true,'切守夜主版失败'); let a=FakeAudio.instances[1]; assert(a.src.endsWith('02_night_watch_master.ogg') && a.loop===false && a.paused===false,'主版应loop=false并播放: '+q(a.src));
    assert(FakeAudio.instances[0].paused===true,'旧曲未暂停');
    assert(api.setBgm('dawn_loop')===true,'切黎明循环失败'); a=FakeAudio.instances[2]; assert(a.src.endsWith('03_dawn_muster_loop.ogg') && a.loop===true,'循环版loop应true');
    assert(api.setBgm('dawn_loop')===true && FakeAudio.instances.length===4 && FakeAudio.instances[2].paused===true,'同曲再设应重播新Audio且停旧');
    assert(api.setBgm('off')===true && api.getState().playingBgm===null && FakeAudio.instances[3].paused===true,'off应停音并清playing');
    return 'theme→night_master→dawn_loop→重播；loop/暂停正确';
});

check('A4 音量实时/Persist：滑杆值写 localStorage，新实例恢复同一BGM与音量；范围clamp',()=>{
    const {api,storage}=fresh(); api.refresh(); api.setBgm('night_loop');
    assert(api.setBgmVolume(0.3)===0.3 && FakeAudio.instances.at(-1).volume===0.3,'音乐音量未实时生效');
    assert(api.setSfxVolume(0.6)===0.6 && api.getState().state.sfxVolume===0.6,'SFX音量未存');
    api.setEventSfx(false); api.setEnabled(false); const saved=JSON.parse(storage.getItem(AudioDebug.STORAGE_KEY));
    assert(saved.enabled===false && saved.bgm==='night_loop' && saved.bgmVolume===0.3 && saved.sfxVolume===0.6 && saved.eventSfx===false,'localStorage保存值不对: '+q(saved));
    assert(FakeAudio.instances.at(-1).paused===true,'setEnabled(false)应立即停BGM'); api.setEnabled(true); assert(FakeAudio.instances.at(-1).paused===false,'重新启用应恢复BGM');
    const api2=AudioDebug.create({window:makeWin({id:'dev1',isDeveloper:true}),storage,AudioCtor:FakeAudio}); api2.refresh();
    assert(api2.getState().state.bgm==='night_loop' && api2.getState().state.bgmVolume===0.3 && FakeAudio.instances.at(-1).volume===0.3,'新实例未恢复本机偏好');
    assert(api.setBgmVolume(99)===1 && api.setSfxVolume(-3)===0,'clamp失败 '+api.getState().state.sfxVolume);
    return 'persist enabled=false/bgm=night_loop/vol .3/.6/event=false；重载恢复；clamp';
});

check('A5 SFX试听：只创建该SFX Audio、loop=false、按sfxVolume×事件缩放设音量；关事件仍可手动试听',()=>{
    const {api}=fresh({enabled:true,bgm:'off',bgmVolume:0.3,sfxVolume:0.6,eventSfx:true}); api.refresh(); FakeAudio.instances.length=0;
    assert(api.previewSfx('swords_clash')===true,'试听剑击失败'); const a=FakeAudio.instances.at(-1);
    assert(a.src.endsWith('sfx/sfx_swords_clash.ogg') && a.loop===false && Math.abs(a.volume-0.6)<1e-9 && a.paused===false,'SFX播放参数不对: '+q(a));
    api.setEventSfx(false); assert(api.handleEvent('piece:death',{})===false,'事件音效关闭后不应触发'); const n=FakeAudio.instances.length;
    assert(api.previewSfx('rain_spell')===true && FakeAudio.instances.length===n+1,'关事件后手动试听仍应可用');
    assert(api.stopSfx()===undefined && FakeAudio.instances.at(-1).paused===true,'停止音效未暂停');
    api.setEnabled(false); const n2=FakeAudio.instances.length; assert(api.previewSfx('card_draw')===false && FakeAudio.instances.length===n2,'停用后不应创建/播放SFX');
    return 'swords_clash loop=false volume=0.6；关事件仍能手试听；停用后拒绝';
});

check('A6 局内事件映射/节流：抽牌→card_draw、火攻→fire_spell、永夜→night_curse、阳光→sun_blessing、死亡→swords_clash，未知忽略',()=>{
    assert(AudioDebug.resolveEventSfx('card:use',{cardId:'fire_attack'}).id==='fire_spell','火攻映射错');
    assert(AudioDebug.resolveEventSfx('card:use',{cardId:'eternal_night'}).id==='night_curse','永夜映射错');
    assert(AudioDebug.resolveEventSfx('card:use',{cardId:'sunshine'}).id==='sun_blessing','阳光映射错');
    assert(AudioDebug.resolveEventSfx('card:draw',{}).id==='card_draw','抽牌映射错');
    assert(AudioDebug.resolveEventSfx('piece:death',{}).id==='swords_clash','死亡映射错');
    assert(AudioDebug.resolveEventSfx('card:use',{cardId:'japanese_apology'})===null && AudioDebug.resolveEventSfx('mystery:event',{})===null,'未知事件不应映射');
    const {api}=fresh({enabled:true,bgm:'off',bgmVolume:0.45,sfxVolume:0.75,eventSfx:true}); api.refresh(); FakeAudio.instances.length=0;
    assert(api.handleEvent('card:use',{cardId:'fire_attack'})===true,'火攻事件未播放'); const a=FakeAudio.instances.at(-1); assert(a.src.endsWith('sfx/sfx_fire_spell.ogg') && Math.abs(a.volume-0.75*0.8)<1e-6,'火攻事件音效/缩放不对: '+a.volume);
    assert(api.handleEvent('card:use',{cardId:'fire_attack'})===false,'同事件节流应拒绝瞬时重复');
    assert(api.handleEvent('card:draw',{})===true && FakeAudio.instances.at(-1).src.endsWith('sfx/sfx_card_draw_parchment.ogg'),'抽牌事件未响');
    assert(api.handleEvent('piece:death',{})===true && FakeAudio.instances.at(-1).src.endsWith('sfx/sfx_swords_clash.ogg'),'死亡事件未响');
    return '映射5类+未知null；节流生效；火攻缩放=0.6音量';
});

check('A7 账号退出/失效立即停音且不能换声；恢复后重新应用；reset回默认',()=>{
    const {api,account}=fresh(); api.refresh(); api.previewSfx('gold_coins'); const sfx=FakeAudio.instances.at(-1), bgm=FakeAudio.instances[0];
    account.isDeveloper=false; api.refresh(); assert(bgm.paused===true && sfx.paused===true,'取消开发权限后BGM/SFX未全停');
    assert(api.setBgm('theme_master')===false && api.getState().state.bgm==='theme_loop','失效开发不应改偏好');
    account.isDeveloper=true; api.refresh(); assert(FakeAudio.instances.at(-1).paused===false && api.getState().playingBgm==='theme_loop','恢复开发后应重新播放');
    api.setBgm('dawn_master'); api.setBgmVolume(0.1); api.setSfxVolume(0.2); api.setEventSfx(false); api.reset();
    const s=api.getState().state; assert(s.bgm==='theme_loop' && s.bgmVolume===0.45 && s.sfxVolume===0.75 && s.eventSfx===true && s.enabled===true,'reset未回默认: '+q(s));
    assert(FakeAudio.instances.at(-1).src.endsWith('music/01_war_piece_theme_loop.ogg') && FakeAudio.instances.at(-1).paused===false,'reset后未重播默认BGM');
    return '退出双停+拒绝改声；恢复重响；reset回默认并播放 theme_loop';
});

check('A8 脏localStorage自愈与边界：坏JSON→默认；非法曲/类型被过滤；音量clamp；不存在的sfx拒绝',()=>{
    const raw={enabled:'yes',bgm:'evil_track',bgmVolume:'0.3',sfxVolume:5,eventSfx:0};
    const s=AudioDebug.normalizeState(raw); assert(s.bgm==='theme_loop' && s.enabled===true && s.bgmVolume===0.3 && s.sfxVolume===1 && s.eventSfx===true,'normalize不对: '+q(s));
    const storage=new FakeStorage({[AudioDebug.STORAGE_KEY]:'{broken'}); const api=AudioDebug.create({window:makeWin({isDeveloper:true}),storage,AudioCtor:FakeAudio}); assert(api.getState().state.bgm==='theme_loop','坏JSON未回默认');
    assert(api.previewSfx('not_a_sound')===false,'未知音效应拒绝'); assert(api.setBgm('unknown')===false,'未知曲目返回值应false');
    return '坏JSON/非法类型安全回退；越界volume clamp；未知id拒绝';
});

check('A9 导出契约与事件覆盖：create/normalizeState/resolveEventSfx齐全；8类游戏事件均有合法映射或明确忽略',()=>{
    assert(typeof AudioDebug.create==='function' && typeof AudioDebug.normalizeState==='function' && typeof AudioDebug.resolveEventSfx==='function','导出缺函数');
    const mapped=[['card:draw',{}],['card:use',{cardId:'fire_attack'}],['card:discard',{}],['turn:start',{}],['preparation:complete',{}],['piece:select',{}],['piece:place',{}],['piece:death',{}]];
    for(const [e,d] of mapped){ const r=AudioDebug.resolveEventSfx(e,d); assert(r && typeof r.id==='string' && AudioDebug.SFX.some(x=>x.id===r.id),'事件未映射到合法音效: '+e+' '+q(r)); }
    const {api}=fresh({enabled:true,bgm:'off',bgmVolume:0.45,sfxVolume:0.75,eventSfx:true}); api.refresh(); FakeAudio.instances.length=0;
    for(const [e,d] of mapped){ api.handleEvent(e,d); }
    assert(FakeAudio.instances.length>=5,'应至少触发5种独立音效（同id节流合并）: '+FakeAudio.instances.length);
    return '导出齐全；8类真实事件名全部映射到有效SFX；实际触发 '+FakeAudio.instances.length+' 个Audio';
});

console.log(`\n开发者本地音频调试 Node 测试: ${passed} 通过 / ${failed} 失败`);
process.exit(failed?1:0);
