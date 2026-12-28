/**
 * HotseatAuthorityClient — 单窗口热座·在线测试专用桥（仅排兵布阵）
 * 同一浏览器内两个内部 WebSocket 占 P1/P2 两座位，服务端仍用同一个 AuthoritativeMatch 结算；
 * 热座本地只做乐观预测，意图全部上传，权威回传完整 hotseat_snapshot 覆盖本地状态。
 * 不是公开在线通道：房间标记 hotseatTest，不在大厅列表、不回传 opponent_events。
 */
(function(root){'use strict';
 class HotseatAuthorityClient {
  constructor(game,opts){opts=opts||{};this.game=game;this.url=opts.url||null;this.hostWs=null;this.guestWs=null;this.hostOpen=false;this.guestOpen=false;this.connected=false;this.ready=false;this.authority=false;this.roomId=null;this.playerId=1;this.authoritySeq=0;this.authorityMeta=null;this.recentIntents=[];this.recentFailures=[];this._pendingIntents=[];this._seedPending=0;this._seedDone=false;this._seeding=false;this.destroyed=false;this.isHotseatAuthority=true;this._deferredSnapshot=null;this._lastAckSeq=0;this._lastRejectSeq=0;this.lastSnapshotSeq=0;
   this.callbacks={onAuthorityReady:null,onAuthoritySnapshot:null,onAuthorityEvents:null,onIntentAck:null,onIntentRejected:null,onConnectionChange:null,onGameOver:null,onError:null};
   this._turnHandler=()=>setTimeout(()=>this.syncSeat(),0); try{if(typeof eventBus!=='undefined'&&eventBus&&eventBus.on)eventBus.on('turn:start',this._turnHandler);}catch(_){}
  }
  on(event,cb){if(Object.prototype.hasOwnProperty.call(this.callbacks,event))this.callbacks[event]=cb;return this;}
  off(event){if(Object.prototype.hasOwnProperty.call(this.callbacks,event))this.callbacks[event]=null;}
  _token(){try{return root.localStorage.getItem('warpiece.account.token')||'';}catch(_){return '';}}
  _send(ws,data){if(!ws||ws.readyState!==1)return false;try{const token=this._token();ws.send(JSON.stringify(token?Object.assign({},data,{token}):data));return true;}catch(_){return false;}}
  activeSeat(){const g=this.game;try{if(g.isPreparationPhase)return Number(g.preparationPhasePlayer)===2?2:1;return Number(g.playerManager.currentPlayerId)===2?2:1;}catch(_){return 1;}}
  syncSeat(){if(this.destroyed)return;const seat=this.activeSeat();this.playerId=seat;try{if(this.game.onlinePlayerId!==seat)this.game.onlinePlayerId=seat;}catch(_){}}
  _status(text){try{if(this.game.displayManager&&this.game.displayManager.showSyncOverlay)this.game.displayManager.showSyncOverlay(text||'在线测试：等待云端权威…');}catch(_){}}
  _errorText(d){try{if(this.game.displayManager&&this.game.displayManager.showMessage)this.game.displayManager.showMessage('在线测试：'+(d&&d.message||'连接失败'));}catch(_){}}
  connect(url){this.url=url||this.url;if(this.destroyed)return;let ws;try{ws=new WebSocket(this.url);}catch(e){this._errorText({message:'无法连接服务器'});return;}this.hostWs=ws;
   ws.onopen=()=>{this.hostOpen=true;const g=this.game;const md=g._hotseatCloudMapData||g.pendingMapData||null;if(!md||!Array.isArray(md.cells)){this._errorText({message:'找不到可上传的当前地图'});return;}this._status('在线测试：正在创建云端权威对局…');this._send(ws,{type:'create_room',mapName:g.mapName||'热座测试地图',mode:'deployment',initialGold:Number(g.deploymentConfig&&g.deploymentConfig.initialGold)===1024?1024:512,hotseatTest:true,mercenaries:true,hotseatMapData:md,rulesVersion:g.rulesVersion||'3.2',developerPreset:g._developerTestPreset||null});};
   ws.onmessage=(ev)=>{let m;try{m=JSON.parse(String(ev.data));}catch(_){return;}this._handle(m,'host');};
   ws.onerror=()=>this._errorText({message:'无法连接服务器'});
   ws.onclose=()=>{if(this.destroyed)return;this.hostOpen=false;this._markDisconnected('在线测试连接已断开');};
  }
  _openGuest(){try{const ws=new WebSocket(this.url);this.guestWs=ws;ws.onopen=()=>{this.guestOpen=true;this._send(ws,{type:'join_room',roomId:this.roomId});};ws.onmessage=(ev)=>{let m;try{m=JSON.parse(String(ev.data));}catch(_){return;}this._handle(m,'guest');};ws.onerror=()=>this._errorText({message:'内部第二座位连接失败'});ws.onclose=()=>{if(this.destroyed)return;this.guestOpen=false;this._markDisconnected('在线测试连接已断开');};}catch(e){this._errorText({message:'无法建立第二座位连接'});}}
  _markDisconnected(msg){if(this.connected){this.connected=false;if(this.callbacks.onConnectionChange)this.callbacks.onConnectionChange(false);}if(msg)this._errorText({message:msg});}
  _handle(msg,role){if(this.destroyed||!msg||!msg.type)return;const d=msg.data||{};switch(msg.type){
   case 'room_created': if(role==='host'){this.roomId=d.roomId;this._status('在线测试：正在接入双座位与云端权威…');this._openGuest();} break;
   case 'room_joined': break;
   case 'game_start': break;
   case 'authority_ready': if(role==='host'&&this.ready!==true){this.ready=true;this.authority=true;this.authorityMeta=d.meta||null;if(this.callbacks.onAuthorityReady)this.callbacks.onAuthorityReady(d);this._beginSeed();} break;
   case 'hotseat_snapshot': if(role==='host'&&this._seedDone){this._onSnapshot(d);} break;
   case 'intent_ack': this._onAck(d); break;
   case 'intent_rejected': this._onRejected(d); break;
   case 'game_over': if(role==='host'&&this.callbacks.onGameOver)this.callbacks.onGameOver({winner:d.winner,authoritative:true}); break;
   case 'error': if(this.callbacks.onError)this.callbacks.onError(d);this._errorText(d); break;
  }}
  _beginSeed(){if(this._seeding)return;this._seeding=true;const g=this.game;const loadouts=(g.deploymentConfig&&g.deploymentConfig.loadouts)||{};this._seedPending=0;this._seedDone=false;for(const pid of [1,2]){const lo=loadouts[pid];if(!lo)continue;this._seedPending++;this._sendIntentForSeat(pid,{type:'setLoadout',loadout:JSON.parse(JSON.stringify(lo))},true);}if(this._seedPending===0){this._finishSeed();}}
   _finishSeed(){this._seedDone=true;this._seeding=false;this._status('在线测试：正在获取云端权威初始状态…');this._send(this.hostWs,{type:'hotseat_test_resync'});}
   _onSnapshot(d){this.authority=true;this.authoritySeq=Number(d.seq)||this.authoritySeq;if(d.snapshot&&d.snapshot.meta)this.authorityMeta=d.snapshot.meta;if(!this.connected){this.connected=true;if(this.callbacks.onConnectionChange)this.callbacks.onConnectionChange(true);}const seq=Number(d.seq)||0;if(this._pendingIntents.length){const prev=this._deferredSnapshot;if(!prev||seq>=(Number(prev.seq)||0))this._deferredSnapshot=d;return;}if(seq<this._lastAckSeq||seq<=this._lastRejectSeq)return;this._emitSnapshot(d);}
   _emitSnapshot(d){this.lastSnapshotSeq=Math.max(this.lastSnapshotSeq,Number(d.seq)||0);if(this.callbacks.onAuthoritySnapshot)this.callbacks.onAuthoritySnapshot(d);this.syncSeat();}
   _flushDeferredSnapshot(){const d=this._deferredSnapshot;if(!d||this._pendingIntents.length)return;this._deferredSnapshot=null;const seq=Number(d.seq)||0;if(seq<this._lastAckSeq||seq<=this._lastRejectSeq)return;this._emitSnapshot(d);}
  _sendIntentForSeat(seat,intent,track=true){const ws=Number(seat)===2?this.guestWs:this.hostWs;if(!ws||ws.readyState!==1){this._errorText({message:'在线测试连接尚未就绪，操作未上传'});return false;}if(track){this._pendingIntents.push({type:intent.type,at:Date.now()});this.recentIntents.push({at:new Date().toISOString(),type:intent.type,intent:intent.type==='mercenaryBid'?{type:intent.type}:JSON.parse(JSON.stringify(intent))});if(this.recentIntents.length>10)this.recentIntents.shift();}return this._send(ws,{type:'intent',intent});}
  sendIntent(intent){if(!intent||!intent.type||!this.ready)return false;this.syncSeat();const ok=this._sendIntentForSeat(this.playerId,intent,true);if(ok&&(intent.type==='endTurn'||intent.type==='prepSkip'))setTimeout(()=>this.syncSeat(),0);return ok;}
  sendPrepPlace(unitData){return this.sendIntent({type:'prepPlace',row:unitData.row,col:unitData.col,unitType:unitData.type,direction:unitData.direction||null});}
  sendPrepSkip(){const ok=this.sendIntent({type:'prepSkip'});setTimeout(()=>this.syncSeat(),0);return ok;}
  sendTurnAck(){} syncGameState(){} sendGameOp(){} sendGameAction(){} sendResumeCheckpoint(){} declareGameOver(){this.sendIntent({type:'surrender'});}
  sendIntentAsSeat(pid,intent){if(!this.ready||!intent||!intent.type)return false;return this._sendIntentForSeat(Number(pid)===2?2:1,intent,true);}
  _removePending(type){if(!this._pendingIntents.length)return;let i=type?this._pendingIntents.findIndex(p=>p&&p.type===type):-1;if(i<0)i=0;this._pendingIntents.splice(i,1);}
   _onAck(d){this._removePending(d.intentType);if(d.seq!=null)this._lastAckSeq=Math.max(this._lastAckSeq,Number(d.seq)||0);if(this._seeding&&d.intentType==='setLoadout'){if(this._seedPending>0)this._seedPending--;if(this._seedPending===0)this._finishSeed();return;}if(d.intentType==='setLoadout'){this._flushDeferredSnapshot();return;}this._onAckNormal(d);this._flushDeferredSnapshot();}
  _onAckNormal(d){this.lastAck=JSON.parse(JSON.stringify(d||{}));if(!this.connected){this.connected=true;if(this.callbacks.onConnectionChange)this.callbacks.onConnectionChange(true);}if(this.callbacks.onIntentAck)this.callbacks.onIntentAck(d);this.syncSeat();}
   _onRejected(d){this.lastReject=JSON.parse(JSON.stringify(d||{}));this._removePending(null);if(d.seq!=null)this._lastRejectSeq=Math.max(this._lastRejectSeq,Number(d.seq)||0);this.recentFailures.push({at:new Date().toISOString(),code:d.code||null,error:d.error||null,seq:d.seq!=null?d.seq:null});if(this.recentFailures.length>10)this.recentFailures.shift();if(this.callbacks.onIntentRejected)this.callbacks.onIntentRejected(d);this.syncSeat();this._flushDeferredSnapshot();}
  destroy(){this.destroyed=true;try{if(typeof eventBus!=='undefined'&&eventBus&&eventBus.off)eventBus.off('turn:start',this._turnHandler);}catch(_){}for(const ws of [this.hostWs,this.guestWs])try{if(ws&&ws.readyState===1)ws.close();}catch(_){}this.hostWs=null;this.guestWs=null;this.connected=false;}
 }
 root.HotseatAuthorityClient=HotseatAuthorityClient;if(typeof module!=='undefined'&&module.exports)module.exports=HotseatAuthorityClient;
})(typeof window!=='undefined'?window:globalThis);
