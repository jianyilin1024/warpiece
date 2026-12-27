/**
 * AudioManager — v3.1 M7 正式游戏音频（所有玩家；区别于仅开发者的 AudioDebug）
 * - 默认设置开启但绝不在首次用户手势前播放（浏览器自动播放合规）。
 * - 只用仓库内原创 OGG；SFX 池化/懒惰创建，事件节流；BGM 三条等功率循环。
 * - localStorage wp.audioSettings.v1 持久化静音/音量；页面隐藏暂停、恢复继续。
 */
(function(root,factory){'use strict';var api=factory(root);if(typeof module!=='undefined'&&module.exports)module.exports=api;if(root)root.AudioManager=api;})(typeof window!=='undefined'?window:globalThis,function(root){
 'use strict';
 var STORAGE_KEY='wp.audioSettings.v1', BASE='audio/bard_vol1/';
 var DEFAULTS={enabled:true,bgmVolume:0.35,sfxVolume:0.6};
 var BGMS={theme_loop:'music/01_war_piece_theme_loop.ogg',night_loop:'music/02_night_watch_loop.ogg',dawn_loop:'music/03_dawn_muster_loop.ogg'};
 var CUE_IDS={unit_select:{id:'unit_select',volume:.46,throttle:65},crossbow_bolt:{id:'crossbow_bolt',volume:.8,throttle:100},arrow_hit:{id:'arrow_hit',volume:.82,throttle:55},melee_hit:{id:'melee_hit',volume:.8,throttle:55},bow_release:{id:'bow_release',volume:.8,throttle:70},arrow_whoosh:{id:'arrow_whoosh',volume:.55,throttle:70},crossbow_wind:{id:'crossbow_wind',volume:.78,throttle:180},ballista_wind:{id:'ballista_wind',volume:.72,throttle:180},ballista_fire:{id:'ballista_fire',volume:.9,throttle:140},ballista_pierce:{id:'ballista_pierce',volume:.85,throttle:140},mage_cast:{id:'mage_cast',volume:.8,throttle:180},heal_spell:{id:'heal_spell',volume:1,throttle:180},meteor_impact:{id:'meteor_impact',volume:.72,throttle:700},banner_plant:{id:'banner_plant',volume:.85,throttle:70},building_place:{id:'building_place',volume:.8,throttle:70},fire_burn:{id:'fire_burn',volume:.9,throttle:100}};
 function clamp(v,d){var n=Number(v);return isFinite(n)?Math.max(0,Math.min(1,n)):d;}
 function normalizeSettings(raw){var s={enabled:true,bgmVolume:DEFAULTS.bgmVolume,sfxVolume:DEFAULTS.sfxVolume};if(raw&&typeof raw==='object'){if(typeof raw.enabled==='boolean')s.enabled=raw.enabled;if(raw.bgmVolume!==undefined)s.bgmVolume=clamp(raw.bgmVolume,DEFAULTS.bgmVolume);if(raw.sfxVolume!==undefined)s.sfxVolume=clamp(raw.sfxVolume,DEFAULTS.sfxVolume);}return s;}
 function sndFile(id){ if(CUE_IDS[id])id=CUE_IDS[id].id; if(root&&root.AudioDebug&&Array.isArray(root.AudioDebug.SFX)){var e=root.AudioDebug.SFX.find(function(x){return x.id===id;});if(e)return e.file;} return 'sfx/sfx_'+(id==='fire_burn'?'fire_burning':id)+'.ogg'; }
 var singleton=null;
 function create(opts){ if(singleton){singleton.refresh();return singleton;} opts=opts||{}; var win=opts.window||root; if(!win||!win.document||!win.Audio)return null;
  var state=normalizeSettings((function(){try{return JSON.parse(win.localStorage.getItem(STORAGE_KEY)||'null');}catch(_){return null;}})());
  var unlocked=false, bgmAudio=null, bgmId=null, sfxPools={}, sfxLast={}, variants={}, visible=!win.document.hidden, destroyed=false, listeners=[];
  function save(){try{win.localStorage.setItem(STORAGE_KEY,JSON.stringify(state));}catch(_){}}
  function developerDebugOwns(){try{return !!(root.AudioDebug&&typeof root.AudioDebug.isDeveloper==='function'&&root.AudioDebug.isDeveloper()&&root.AudioDebug.getState&&root.AudioDebug.getState().state.enabled);}catch(_){return false;}}
  function audioElement(src,loop){var a=new win.Audio();a.preload='auto';a.loop=!!loop;a.src=src;try{a.volume=0.35;}catch(_){}return a;}
  function isHidden(){try{return !!win.document.hidden;}catch(_){return false;}}
  function startBgm(id){ if(destroyed||!unlocked||!state.enabled||developerDebugOwns()||isHidden())return; id=id||bgmId||'dawn_loop'; if(!BGMS[id])id='theme_loop'; if(bgmAudio&&bgmId===id){try{bgmAudio.volume=state.bgmVolume;if(bgmAudio.paused){var resume=bgmAudio.play();if(resume&&resume.catch)resume.catch(function(){});}}catch(_){}return;} if(bgmAudio){try{bgmAudio.pause();}catch(_){}} bgmId=id; if(!bgmAudio){bgmAudio=audioElement(BASE+BGMS[id],true);}else{bgmAudio.src=BASE+BGMS[id];} try{bgmAudio.volume=state.bgmVolume;}catch(_){} try{var p=bgmAudio.play();if(p&&p.catch)p.catch(function(){});}catch(_){} }
  function stopBgm(){if(bgmAudio){try{bgmAudio.pause();}catch(_){}}}
  function updateSfx(stop){
   Object.keys(sfxPools).forEach(function(k){
    sfxPools[k].forEach(function(a){try{if(stop)a.pause();else a.volume=state.sfxVolume*a._wpGain;}catch(_){}});
   });
  }
  function playSfx(id,volume,throttle,rate){
   if(destroyed||!unlocked||!state.enabled||developerDebugOwns()||isHidden())return false;
   var catalog=root.AudioDebug&&root.AudioDebug.SFX;
   if(Array.isArray(catalog) ? !catalog.some(function(x){return x.id===id;}) : !Object.prototype.hasOwnProperty.call(CUE_IDS,id))return false;
   var entry=CUE_IDS[id]||{}, now=Date.now(), gain=clamp(volume==null?entry.volume:volume,1);
   if(!gain||!state.sfxVolume||now-(sfxLast[id]||0)<(throttle||entry.throttle||45))return false;
   sfxLast[id]=now;
   var pool=sfxPools[id]||(sfxPools[id]=[]);
   var a=pool.find(function(x){return x.paused||x.ended;});
   if(!a&&pool.length<3){a=audioElement(BASE+sndFile(id),false);pool.push(a);}
   if(!a){a=pool.shift();pool.push(a);}
   // 只改变短促动作音。使用独立计数，不改变抽牌、命中等逻辑的随机序列。
   var speed=rate||1;
   if(/^(melee_hit|arrow_hit|armor_step|swords_clash|unit_deploy|card_draw|bow_release|arrow_whoosh)$/.test(id)){
    var index=variants[id]||0;
    speed*=[1,0.966,1.038,0.986][index];
    variants[id]=(index+1)%4;
   }
   try{a.preservesPitch=false;a.playbackRate=speed;}catch(_){}
   try{
    a.currentTime=0;a._wpGain=gain;a.volume=state.sfxVolume*gain;
    var p=a.play();if(p&&p.catch)p.catch(function(){});return true;
   }catch(_){return false;}
  }
  function handleEvent(name,data){ if(!unlocked||!state.enabled||developerDebugOwns())return false; var rule=null; try{if(root.AudioDebug&&typeof root.AudioDebug.resolveEventSfx==='function')rule=root.AudioDebug.resolveEventSfx(name,data||{});}catch(_){} if(!rule)return false; return playSfx(rule.id,rule.volumeScale,rule.throttleMs,rule.rate); }
  function handleCue(cue){ if(!unlocked||!state.enabled||developerDebugOwns())return false; var entry=CUE_IDS[cue]||{id:cue,volume:1,throttle:45}; return playSfx(entry.id,entry.volume); }
  function unlock(){ if(unlocked)return; unlocked=true; if(!state.enabled)return; var g=win.game; var bgm='dawn_loop'; try{if(g&&g.gameMode!=='deployment')bgm=(g.turnManager&&!g.turnManager.isDaytime)?'night_loop':'theme_loop';else if(g&&g.isPreparationPhase===false){bgm=(g.turnManager&&!g.turnManager.isDaytime)?'night_loop':'theme_loop';}}catch(_){} startBgm(bgm); syncUi(); }
  function onGesture(){unlock();}
  function onVis(){ visible=!isHidden(); if(!visible){stopBgm();updateSfx(true);} else if(unlocked&&state.enabled&&!developerDebugOwns())startBgm(bgmId||undefined); }
  // 首次可信用户手势：pointerdown/keydown/touchstart（不依赖 click 的自动播放宽容）
  try{win.addEventListener('pointerdown',onGesture,{capture:true,passive:true});win.addEventListener('keydown',onGesture,{capture:true});win.addEventListener('touchstart',onGesture,{capture:true,passive:true});win.document.addEventListener('visibilitychange',onVis);}catch(_){}
  function bindEvent(name){
   if(typeof eventBus==='undefined'||!eventBus||!eventBus.on)return;
   var off=eventBus.on(name,function(d){handleEvent(name,d);});
   if(typeof off==='function')listeners.push(off);
  }
  ['card:draw','card:use','card:discard','turn:start','preparation:complete','piece:select','batch:select','piece:place','piece:death','public:event'].forEach(bindEvent);
  // 包住既有关卡动作 cue 入口：开发者 AudioDebug 处理时短路，否则正式层按同一 cue 播放。
  var prevCue=win.wpAudioCue; var wrapped=function(cue){var handled=false;try{if(typeof prevCue==='function')handled=!!prevCue(cue);}catch(_){} if(!handled)handled=handleCue(cue); return handled;}; try{win.wpAudioCue=wrapped;}catch(_){}
  function injectUi(){try{var body=win.document.querySelector('#ui-settings-panel .settings-body');if(!body||win.document.getElementById('audio-settings-section'))return;var sec=win.document.createElement('div');sec.id='audio-settings-section';sec.className='settings-section';sec.innerHTML='<div class="settings-section-title">🔊 游戏音频</div><div class="audio-formal-grid"><label class="audio-formal-check"><input type="checkbox" id="audio-formal-enabled"> 启用声音（首次操作后播放）</label><label>背景音乐 <input type="range" id="audio-formal-bgm" min="0" max="100" step="1"></label><label>音效音量 <input type="range" id="audio-formal-sfx" min="0" max="100" step="1"></label></div><div class="audio-formal-status" id="audio-formal-status"></div>';body.appendChild(sec);syncUi();}catch(_){}}
  function syncUi(){try{var sec=win.document.getElementById('audio-settings-section');if(!sec)return;var en=sec.querySelector('#audio-formal-enabled'),b=sec.querySelector('#audio-formal-bgm'),s=sec.querySelector('#audio-formal-sfx'),st=sec.querySelector('#audio-formal-status');if(en)en.checked=!!state.enabled;if(b)b.value=String(Math.round(state.bgmVolume*100));if(s)s.value=String(Math.round(state.sfxVolume*100));if(st)st.textContent=(state.enabled?'已开启':'已静音')+' · 音乐 '+Math.round(state.bgmVolume*100)+'% · 音效 '+Math.round(state.sfxVolume*100)+'%'+(unlocked?'':' · 点击或按键后开始播放');}catch(_){}}
  function bindUi(){var sec=win.document.getElementById('audio-settings-section');if(!sec||sec._bound)return;sec._bound=true;try{sec.addEventListener('change',function(e){var t=e.target;if(!t)return;if(t.id==='audio-formal-enabled'){state.enabled=!!t.checked;save();if(!state.enabled){stopBgm();updateSfx(true);}else if(unlocked)startBgm(bgmId||undefined);syncUi();}});sec.addEventListener('input',function(e){var t=e.target;if(!t)return;if(t.id==='audio-formal-bgm'){state.bgmVolume=clamp(Number(t.value)/100,DEFAULTS.bgmVolume);if(bgmAudio)try{bgmAudio.volume=state.bgmVolume;}catch(_){}save();syncUi();}else if(t.id==='audio-formal-sfx'){state.sfxVolume=clamp(Number(t.value)/100,DEFAULTS.sfxVolume);updateSfx(false);save();syncUi();}});}catch(_){}}
  function refresh(){if(destroyed)return;injectUi();bindUi();syncUi(); if(unlocked&&state.enabled&&!developerDebugOwns()&&!isHidden())startBgm(bgmId||undefined);}
  function updateBgmForGame(g){if(!unlocked||!g)return;if(developerDebugOwns())return;var id='theme_loop';if(g.isPreparationPhase)id='dawn_loop';else if(g.turnManager&&!g.turnManager.isDaytime)id='night_loop';if(id!==bgmId)startBgm(id);}
  function destroy(){if(destroyed)return;destroyed=true;listeners.splice(0).forEach(function(off){off();});var sec=win.document.getElementById('audio-settings-section');if(sec&&sec.remove)sec.remove();stopBgm();try{win.removeEventListener('pointerdown',onGesture,{capture:true});win.removeEventListener('keydown',onGesture,{capture:true});win.removeEventListener('touchstart',onGesture,{capture:true});win.document.removeEventListener('visibilitychange',onVis);}catch(_){} Object.keys(sfxPools).forEach(function(k){sfxPools[k].forEach(function(a){try{a.pause();}catch(_){}});}); if(win.wpAudioCue===wrapped)win.wpAudioCue=prevCue; singleton=null;}
  singleton={refresh:refresh,updateBgmForGame:updateBgmForGame,handleCue:handleCue,handleEvent:handleEvent,playSfx:playSfx,unlock:unlock,destroy:destroy,getState:function(){return {settings:Object.assign({},state),unlocked:unlocked,bgm:bgmId,developerDebugOwns:developerDebugOwns(),visible:visible};},setVolumes:function(b,s){if(b!=null)state.bgmVolume=clamp(b,DEFAULTS.bgmVolume);if(s!=null)state.sfxVolume=clamp(s,DEFAULTS.sfxVolume);updateSfx(false);if(bgmAudio)try{bgmAudio.volume=state.bgmVolume;}catch(_){}save();syncUi();}};
  try{if(win.document.readyState==='loading')win.document.addEventListener('DOMContentLoaded',refresh);else refresh();}catch(_){} return singleton;
 }
 // 页面加载即创建正式层单例（只挂手势/设置，不创建Audio）；不依赖 game hook 时机。
 if(typeof window!=='undefined' && window.document && window.Audio && window.document.getElementById('current-player-cards')){ if(window.document.readyState==='loading') window.document.addEventListener('DOMContentLoaded',function(){create({window:window});}); else setTimeout(function(){create({window:window});},0); }
 return {create:create,normalizeSettings:normalizeSettings,DEFAULTS:DEFAULTS,STORAGE_KEY:STORAGE_KEY,BGMS:BGMS,CUE_IDS:CUE_IDS,get singleton(){return singleton;}};
});
