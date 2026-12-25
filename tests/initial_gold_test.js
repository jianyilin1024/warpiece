#!/usr/bin/env node
/**
 * initial_gold_test.js — v3.1 初始金币两档（512 默认 / 1024）纯数据+权威对局回归
 * 不依赖浏览器/声卡；部署模式统一验证，legacy standard 保持旧逻辑。
 */
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm');
const ROOT=path.resolve(__dirname,'..');
const MC=require('../utils/match_config.js');
const { AuthoritativeMatch }=require('../server/engine/match');
let passed=0,failed=0;
function check(name,fn){try{const d=fn();passed++;console.log('  OK    '+name+(d?' — '+d:''));}catch(e){failed++;console.log('  FAIL  '+name+' — '+(e&&e.message||e));}}
function assert(c,m){if(!c)throw new Error(m||'断言失败');} function q(v){try{return JSON.stringify(v)}catch(_){return String(v)}}
check('G1 两档契约：常量[512,1024]、默认512；仅精确1024→1024其余回默认512',()=>{
    assert(MC.DEFAULT_INITIAL_GOLD===512 && q(MC.INITIAL_GOLD_OPTIONS)==='[512,1024]' && MC.LEGACY_STANDARD_GOLD===1024,'常量不对');
    const cases=[[undefined,512],[null,512],['',512],[512,512],[1024,1024],['1024',512],[100,512],[2048,512],[512.1,512],[-1024,512],[NaN,512],[Infinity,512]];
    for(const [input,want] of cases) assert(MC.normalizeInitialGold(input)===want,'normalize('+String(input)+') 应'+want+'得'+MC.normalizeInitialGold(input));
    assert(MC.isValidInitialGold(512)&&MC.isValidInitialGold(1024)&&!MC.isValidInitialGold(2048)&&!MC.isValidInitialGold('1024'),'isValid只认数值档');
    return '默认512；数值1024合法；100/2048/小数/字符串1024均归512';
});
check('G2 在线房间归一化：deployment 只认512/1024默认512；standard固定legacy1024不接客户端任意值',()=>{
    assert(MC.normalizeRoomGold('deployment',1024)===1024 && MC.normalizeRoomGold('deployment',512)===512,'部署合法档');
    for(const bad of [undefined,null,9999,-1,'1024',100]) assert(MC.normalizeRoomGold('deployment',bad)===512,'部署非法值应512: '+String(bad));
    assert(MC.normalizeRoomGold('standard',2048)===1024 && MC.normalizeRoomGold('standard',512)===1024,'standard房间应保持1024，不受新两档影响');
    return 'deployment默认/非法512，1024可设；standard恒1024';
});
check('G3 旧存档/经营值读取保留：legacyInitialGold任意非负整数原样，坏值fallback',()=>{
    assert(MC.legacyInitialGold(2048)===2048 && MC.legacyInitialGold('300')===300 && MC.legacyInitialGold(0)===0,'旧非负整数应保留');
    assert(MC.legacyInitialGold(undefined)===1024 && MC.legacyInitialGold(NaN,512)===512 && MC.legacyInitialGold(-3)===1024,'坏值fallback不对');
    return '旧2048/300/0保留；undefined/NaN/负数回退';
});
check('G4 本地金币档暂存：read默认512；write只落512/1024；consume读后清除；非法/损坏回默认',()=>{
    const map={}; const storage={getItem:k=>Object.prototype.hasOwnProperty.call(map,k)?map[k]:null,setItem:(k,v)=>{map[k]=String(v)},removeItem:k=>{delete map[k]}};
    assert(MC.readLocalInitialGold(storage)===512,'初始读取应默认512');
    assert(MC.writeLocalInitialGold(1024,storage)===1024 && map[MC.LOCAL_KEY]==='1024','写1024失败');
    assert(MC.readLocalInitialGold(storage)===1024,'读回1024失败'); assert(MC.consumeLocalInitialGold(storage)===1024 && !(MC.LOCAL_KEY in map),'consume应读后清除');
    storage.setItem(MC.LOCAL_KEY,'9999'); assert(MC.readLocalInitialGold(storage)===512,'坏档应回默认512');
    const broken={getItem(){throw new Error('denied')},setItem(){throw new Error('denied')},removeItem(){throw new Error('denied')}}; assert(MC.readLocalInitialGold(broken)===512 && MC.writeLocalInitialGold(1024,broken)===1024 && MC.consumeLocalInitialGold(broken)===512,'storage异常不应抛');
    return '默认512→写1024→consume读后清→坏档512→storage异常安全';
});
check('G5 深度菜单本地选择与index/start接线存在：模式页512/1024按钮、准备面板按钮组替换旧number输入、在线房主选择+只读显示',()=>{
    const idx=fs.readFileSync(path.join(ROOT,'index.html'),'utf8'), start=fs.readFileSync(path.join(ROOT,'start.html'),'utf8');
    assert(idx.includes('id="deployment-gold-choice"') && idx.includes('data-initial-gold="512"') && idx.includes('data-initial-gold="1024"') && /initial-gold-btn is-active[^>]*data-initial-gold="512"/.test(idx),'本地模式页应默认高亮512两档');
    assert(!idx.includes('type="number" id="deployment-initial-gold"'),'旧任意number金币输入应移除');
    assert(idx.includes('class="prep-gold-btn is-active" data-gold="512"') && idx.includes('data-gold="1024"') && idx.includes('id="online-prep-config"'),'准备面板两档/在线只读回显缺失');
    assert(start.includes('id="room-gold-choice"') && /room-gold-btn is-active[^>]*data-initial-gold="512"/.test(start),'在线房主选择默认512缺失');
    assert(fs.existsSync(path.join(ROOT,'styles/match_gold.css')) && idx.includes('styles/match_gold.css') && start.includes('styles/match_gold.css'),'两档样式未引入');
    return '本地默认512/可切1024、旧number删除、准备组+在线只读、房主组/样式已接线';
});
check('G6 权威部署新局默认：未传 initialGold → deploymentConfig.initialGold=512，双方金币512',()=>{
    const m=new AuthoritativeMatch({mapName:'完全平原.json',mode:'deployment',enforceLoadout:false});
    try{const g=m.game; assert(g.deploymentConfig.initialGold===512,'config应512: '+q(g.deploymentConfig.initialGold)); assert(g.playerManager.getGold(1)===512 && g.playerManager.getGold(2)===512,'双方金币应512: '+q([g.playerManager.getGold(1),g.playerManager.getGold(2)])); assert(g.health||true,''); return 'config512；P1/P2金币512/512';}finally{m.dispose();}
});
check('G7 权威部署房主选1024：config/双方金币同档1024；快照保留该档（旧受限快照策略不变）',()=>{
    const m=new AuthoritativeMatch({mapName:'完全平原.json',mode:'deployment',enforceLoadout:false,initialGold:1024});
    try{const g=m.game; assert(g.deploymentConfig.initialGold===1024 && g.playerManager.getGold(1)===1024 && g.playerManager.getGold(2)===1024,'1024未同时生效'); const s=m.snapshotFor(1).save; assert(s.deploymentConfig.initialGold===1024 && s.playerStats[1].gold===1024 && s.playerStats[2].gold===1024,'快照金币/档不对: '+q(s.playerStats)); return 'config1024；P1/P2金币1024；快照1024';}finally{m.dispose();}
});
check('G8 权威部署恶意值/字符串：9999/2048/-7/字符串1024均归512（不信任客户端任意额度）',()=>{
    for(const bad of [9999,2048,-7,'1024',true]){const m=new AuthoritativeMatch({mapName:'完全平原.json',mode:'deployment',enforceLoadout:false,initialGold:bad}); try{const g=m.game; assert(g.deploymentConfig.initialGold===512 && g.playerManager.getGold(1)===512 && g.playerManager.getGold(2)===512,'恶意值'+String(bad)+'未归512: '+q(g.deploymentConfig.initialGold));}finally{m.dispose();}}
    return '5种非法值均512/512';
});
console.log(`\n初始金币两档测试结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed?1:0);
