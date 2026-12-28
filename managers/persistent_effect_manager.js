/**
 * PersistentEffectManager — v3.1 统一长持续/派生属性层（M4/M5/M6）
 * 基础字段永不覆写：雨/烈日/烈风只在读取处派生；全部状态可序列化到 save.runtime / 权威快照。
 * 持续期按完整大轮：施放当轮计第1轮，expiresRound = castRound + duration - 1。
 */
class PersistentEffectManager {
    constructor(game) {
        this.game = game;
        this.resetState();
        try { if (typeof eventBus !== 'undefined' && eventBus && eventBus.on) eventBus.on('piece:death', (d) => this.onPieceDeath(d)); } catch (_) {}
    }

    resetState() {
        this.state = {
            dayNightReversal: { active: false, cycleStart: null, cycleEnd: null },
            rain: { active: false, expiresRound: null },
            wind: { active: false, direction: null, expiresRound: null },
            scorchingSun: { active: false, expiresRound: null },
            reinforce: { active: false, expiresRound: null, grantedRound: null },
            duel: { active: false, pairIds: [], startedRound: null },
            warSpoils: {}
        };
        this._spoilsProcessed = this._spoilsProcessed || new Set();
        this._dom = null;
    }
    get currentRound() { const tm = this.game && this.game.turnManager; return Math.max(1, Number(tm && tm.roundNumber) || 1); }
    _clone(v) { return JSON.parse(JSON.stringify(v)); }
    getSaveData() { return this._clone(this.state); }
    applySaveData(data) {
        this.resetState();
        if (data && typeof data === 'object') {
            for (const k of Object.keys(this.state)) {
                if (k === 'warSpoils') { if (data.warSpoils && typeof data.warSpoils === 'object') this.state.warSpoils = Object.assign({}, data.warSpoils); }
                else if (data[k] && typeof data[k] === 'object') this.state[k] = Object.assign({}, this.state[k], data[k]);
            }
        }
        // 读档/快照可能对应任意时间点（续玩/回溯）；当前轮已超过 expiresRound 的按过期处理。
        this.expireForRound(this.currentRound);
        this.refreshVisuals();
        return this.state;
    }

    /* ── 激活/刷新 ── */
    applyRain(duration = 3) { const r=this.currentRound; this.state.rain = { active:true, expiresRound:r+duration-1 }; this.refreshVisuals(); return true; }
    applyScorchingSun(duration = 3) { const r=this.currentRound; this.state.scorchingSun = { active:true, expiresRound:r+duration-1 }; this.refreshVisuals(); return true; }
    applyWind(direction, duration = 3) {
        const dir = this.normalizeDirection(direction); if (!dir) return false;
        const r=this.currentRound; this.state.wind = { active:true, direction:dir, expiresRound:r+duration-1 }; this.refreshVisuals(); return true;
    }
    applyDayNightReversal() {
        const cycleStart = Math.floor((this.currentRound - 1) / 24) * 24 + 1;
        this.state.dayNightReversal = { active:true, cycleStart, cycleEnd:cycleStart+23 };
        this.refreshVisuals(); return true;
    }
    applyReinforcements(duration = 3) {
        const cur=this.state.reinforce; const now=this.currentRound;
        const wasActive = !!(cur.active && cur.expiresRound != null && now <= cur.expiresRound);
        this.state.reinforce = { active:true, expiresRound: now+duration-1, grantedRound: wasActive ? cur.grantedRound : now };
        if (!wasActive) { for (const pid of [1,2]) { try { this.game.playerManager.addGold(pid, 150); } catch (_) {} } }
        this.refreshVisuals(); return true;
    }
    applyWarSpoils(playerId, duration = 3) { const pid=Number(playerId)===2?2:1; this.state.warSpoils[pid]=this.currentRound+duration-1; this.refreshVisuals(); return true; }
    startDuel(pairIds, startedRound) {
        if (this.isDuelActive()) return false;
        if (!Array.isArray(pairIds) || pairIds.length !== 2 || pairIds[0] === pairIds[1]) return false;
        this.state.duel = { active:true, pairIds:[String(pairIds[0]),String(pairIds[1])], startedRound: startedRound != null ? Number(startedRound) : this.currentRound };
        this.refreshVisuals();
        try{if(this.game.displayManager){const s=this.getDuelGuidance();if(s)this.game.displayManager.showMessage('斗将：'+s.short+' — 五轮内只可互伤；每回合未动受罚，'+s.remaining+'轮后未决将强制移师并解除');}}catch(_){}
        return true;
    }

    normalizeDirection(dir) {
        const map = { right:[0,1], left:[0,-1], down:[1,0], up:[-1,0], 'down-right':[1,1], 'down-left':[1,-1], 'up-right':[-1,1], 'up-left':[-1,-1] };
        if (typeof dir === 'string' && map[dir]) return dir;
        if (dir && Number.isFinite(Number(dir.row ?? dir.dr)) && Number.isFinite(Number(dir.col ?? dir.dc))) {
            const dr=Math.sign(Number(dir.row ?? dir.dr)), dc=Math.sign(Number(dir.col ?? dir.dc));
            for (const [k,v] of Object.entries(map)) if (v[0]===dr && v[1]===dc) return k;
        }
        return null;
    }
    getDirectionVector(dir) { const d={ right:[0,1], left:[0,-1], down:[1,0], up:[-1,0], 'down-right':[1,1], 'down-left':[1,-1], 'up-right':[-1,1], 'up-left':[-1,-1] }; return d[dir] ? d[dir].slice() : null; }
    directionFromVector(dr, dc) { return this.normalizeDirection({ row:dr, col:dc }); }

    /* ── 查询/派生（绝不改基础值） ── */
    _active(effect, round) { const e=this.state[effect]; return !!(e && e.active && (e.expiresRound == null || round <= e.expiresRound)); }
    isRainActive() { return this._active('rain', this.currentRound); }
    isWindActive() { return this._active('wind', this.currentRound); }
    isScorchingSunActive() { return this._active('scorchingSun', this.currentRound); }
    isReinforcementsActive() { return this._active('reinforce', this.currentRound); }
    isDuelActive() { return !!(this.state.duel && this.state.duel.active && this.state.duel.pairIds && this.state.duel.pairIds.length === 2); }
    isDuelBound(piece) {
        if (!piece || piece.isStructure || piece.isDead) return false;
        return !!(this.isDuelActive() && piece.id != null && this.state.duel.pairIds.indexOf(String(piece.id)) !== -1);
    }
    /** 纯视觉的“斗将”标记；规则仍以 state.duel.pairIds + canDamage 为准，不往 piece.statuses 写持久状态。 */
    applyDuelPieceVisual(pieceElement, piece) {
        if (!pieceElement || !pieceElement.classList) return false;
        const bound = this.isDuelBound(piece);
        pieceElement.classList.toggle('duel-bound', bound);
        if (bound) {
            pieceElement.dataset.duelLabel = this._unitDisplayName(piece);
            pieceElement.dataset.duelState = '斗将';
        } else {
            delete pieceElement.dataset.duelLabel;
            delete pieceElement.dataset.duelState;
        }
        return bound;
    }
    isDayNightReversed(round = this.currentRound) { const d=this.state.dayNightReversal; return !!(d.active && d.cycleStart != null && round >= d.cycleStart && round <= d.cycleEnd); }
    getMoveSpeed(unit) {
        if (!unit) return 0; const base = Number(unit.moveSpeed) || 0; if (base <= 0) return 0;
        let v = base - (this.isRainActive() ? 1 : 0); if (base > 0) v = Math.max(1, v); return v;
    }
    getUnitVisionRange(unit, dayBonus = 0) {
        if (!unit) return 0; let base = (Number(unit.moveSpeed) || 0) + (Number(dayBonus) || 0);
        if (this.state.scorchingSun && this._active('scorchingSun', this.currentRound)) base += 1;
        if (this.isRainActive()) base -= 1;
        return Math.max(1, base);
    }
    getEffectiveArmor(unit) {
        if (!unit || !unit.armor) return 0; const value = Number(unit.armor.value) || 0;
        if (this._active('scorchingSun', this.currentRound) && value > 3) return 3;
        return value;
    }
    canDamage(attacker, target) {
        if (!this.isDuelActive()) return true;
        const pair=this.state.duel.pairIds; const tid=target && target.id; const aid=attacker && attacker.id;
        const aBound=!!(aid && pair.indexOf(String(aid)) !== -1), tBound=!!(tid && pair.indexOf(String(tid)) !== -1);
        if (!aBound && !tBound) return true; // 双方都非绑定者：正常结算
        return !!(aBound && tBound && String(aid) !== String(tid)); // 只允许绑定两人彼此伤害
    }
    /** 风偏纯函数：实际落点 = T + windDir * ceil(L/4)；不偏时返回原目标。 */
    getWindArrowDrift(originRow, originCol, targetRow, targetCol) {
        const tr=Number(targetRow), tc=Number(targetCol); if (!this.isWindActive()) return { row:tr, col:tc, drift:0, direction:null };
        const vec=this.getDirectionVector(this.state.wind.direction); const L=Math.max(Math.abs(tr-Number(originRow)),Math.abs(tc-Number(originCol))); const n=Math.ceil(L/4);
        return { row:tr+(vec?vec[0]*n:0), col:tc+(vec?vec[1]*n:0), drift:n, direction:this.state.wind.direction };
    }
    /** 整军待援：己方军旗任一占格切比雪夫距离≤3，按正常价与真实空位校验。 */
    canReinforcePlace(playerId, unitId, row, col) {
        const pid=Number(playerId)===2?2:1;
        if (!this.isReinforcementsActive()) return { ok:false, reason:'not_active' };
        const flag=this.game.fortificationManager && this.game.fortificationManager.getBanner(pid); if (!flag) return { ok:false, reason:'no_banner' };
        const cells=flag.cells || []; const near=cells.some(c=>Math.max(Math.abs(c.row-Number(row)),Math.abs(c.col-Number(col)))<=3);
        if (!near) return { ok:false, reason:'out_of_range' };
        if (Math.floor(this.game.gridSizeX/2) && (pid===1 && Number(col) >= Math.floor(this.game.gridSizeX/2))) { /* v3.1 整军待援：以军旗3格为准，战斗期也能在己方半场外? 仍禁敌半 */ }
        if ((pid===1 && Number(col)>=Math.floor(this.game.gridSizeX/2)) || (pid===2 && Number(col)<Math.floor(this.game.gridSizeX/2))) return { ok:false, reason:'out_of_zone' };
        const def=(this.game.buildingManager ? this.game.buildingManager.deploymentUnits : []).find(u=>u.id===unitId); if (!def) return { ok:false, reason:'unknown_unit' };
        if (this.game.playerManager.getGold(pid) < def.basePrice) return { ok:false, reason:'not_enough_gold' };
        const occupant=this.game.grid[Number(row)] && this.game.grid[Number(row)][Number(col)]; if (occupant && !occupant.isDead) return { ok:false, reason:'occupied' };
        if (this.game.fortificationManager && this.game.fortificationManager.isCellBlockedForPlacement && this.game.fortificationManager.isCellBlockedForPlacement(Number(row),Number(col))) return { ok:false, reason:'occupied' };
        return { ok:true, price:def.basePrice, player:pid };
    }

    /* ── 到期/回合结算 ── */
    expireForRound(round) {
        const s=this.state; let changed=false; const exp=(e)=>{ if(e && e.active && e.expiresRound != null && round > e.expiresRound){e.active=false;changed=true;} };
        exp(s.rain); exp(s.wind); exp(s.scorchingSun); exp(s.reinforce);
        if (s.dayNightReversal.active && round > s.dayNightReversal.cycleEnd) { s.dayNightReversal.active=false; changed=true; }
        for(const pid of Object.keys(s.warSpoils||{})){ if(round > Number(s.warSpoils[pid])){ delete s.warSpoils[pid]; changed=true; } }
        if (changed) { this.refreshVisuals(); try { if(this.game.fogOfWarManager && !this.game.isServerMode) this.game.fogOfWarManager.updateFog(); } catch (_) {} try { if(!this.game.isServerMode && this.game.buildingManager && this.game.buildingManager.generateDeploymentPanel && this.game.gameMode==='deployment') this.game.buildingManager.generateDeploymentPanel(); } catch (_) {} }
        return changed;
    }
    onFullRoundAdvance(newRound) {
        this.expireForRound(newRound);
        if (this.isDuelActive() && newRound >= this.state.duel.startedRound + 5) {
            const moved=this._teleportDuelPair(); this.state.duel = { active:false, pairIds:[], startedRound:null };
            try{if(this.game.displayManager)this.game.displayManager.showMessage(moved?'斗将期满：五轮未决，双方已移师中线两侧并解除绑定':'斗将期满：无合法落点，双方留在原地并解除绑定');}catch(_){}
        }
        this.refreshVisuals();
    }
    _canTeleportCell(row,col) {
        if(row<0||col<0||row>=this.game.gridSizeY||col>=this.game.gridSizeX) return false;
        if(this.game.grid[row] && this.game.grid[row][col]) return false;
        if(this.game.fortificationManager && this.game.fortificationManager.isCellBlockedForPlacement(row,col)) return false;
        try{const cd=this.game.gridManager.getCellData(row,col); if(cd && cd.terrainType==='water') return false;}catch(_){}
        return true;
    }
    _relocateUnit(piece,row,col) {
        if(!piece) return false; const oldRow=piece.row, oldCol=piece.col; const el=this.game.getPieceElement(oldRow,oldCol);
        const oldCells=piece.occupiedCells&&piece.occupiedCells.length?piece.occupiedCells.map(c=>({row:c.row,col:c.col})):[{row:oldRow,col:oldCol}];
        for(const c of oldCells){if(this.game.grid[c.row]&&this.game.grid[c.row][c.col]===piece) this.game.grid[c.row][c.col]=null;}
        const dr=row-oldRow, dc=col-oldCol; piece.row=row; piece.col=col; if(piece.occupiedCells&&piece.occupiedCells.length) piece.occupiedCells=oldCells.map(c=>({row:c.row+dr,col:c.col+dc}));
        const newCells=piece.occupiedCells&&piece.occupiedCells.length?piece.occupiedCells:[{row,col}]; let blocked=false; for(const c of newCells){if(!this._canTeleportCell(c.row,c.col)){blocked=true;break;}}
        if(blocked){ piece.row=oldRow; piece.col=oldCol; if(piece.occupiedCells) piece.occupiedCells=oldCells; for(const c of oldCells) this.game.grid[c.row][c.col]=piece; return false; }
        for(const c of newCells) this.game.grid[c.row][c.col]=piece;
        if(el && this.game.displayManager){ const visRow=Math.min(...newCells.map(c=>c.row)),visCol=Math.min(...newCells.map(c=>c.col)); this.game.displayManager.updatePiecePosition(el,visRow,visCol,row,col); }
        try{if(this.game.fogOfWarManager && !this.game.isServerMode)this.game.fogOfWarManager.updateFog();}catch(_){} return true;
    }
    _teleportDuelPair() {
        const pair=this.state.duel.pairIds.map(id=>this.game.unitRegistry&&this.game.unitRegistry.getById?this.game.unitRegistry.getById(id):null); if(pair.some(p=>!p||p.isDead)) return false;
        const mid=Math.floor(this.game.gridSizeX/2), avg=Math.round((pair[0].row+pair[1].row)/2); let chosen=null;
        for(let off=0;off<this.game.gridSizeY&&!chosen;off++){ for(const sign of [1,-1]){const r=avg+off*sign; if(r<0||r>=this.game.gridSizeY)continue; const c1=mid-4,c2=mid+4; if(this._canTeleportCell(r,c1)&&this._canTeleportCell(r,c2)){chosen={r,c1,c2};break;}} }
        if(!chosen) return false; const [a,b]=pair; const byPlayer=a.player===1?[a,b]:[b,a];
        if(!this._relocateUnit(a,chosen.r,a.player===1?chosen.c1:chosen.c2)) return false; if(!this._relocateUnit(b,chosen.r,b.player===1?chosen.c1:chosen.c2)) {this._relocateUnit(a,avg,mid-4); return false;}
        try{if(this.game.displayManager)this.game.displayManager.showMessage('斗将五轮未决，双方被传至中线两侧！');}catch(_){} return true;
    }
    onTurnEnd(previousPlayer, nextPlayer) {
        let acted=false;
        if (this.isWindActive()) acted=this._resolveWindPush(previousPlayer)||acted;
        if (this.isDuelActive()) acted=this._applyDuelPenalty(previousPlayer)||acted;
        if(acted) { this.refreshVisuals(); if(this.game.updateGameInfo)this.game.updateGameInfo(); }
    }
    _windExempt(piece) {
        if(!piece) return true; if(['elephant_warrior','ballista','ballista'].includes(piece.type)) return true;
        if(piece.type==='shield_bearer' && piece.shieldMode==='erected' && piece.shield) { const h=piece.shield.health!==undefined?piece.shield.health:piece.shield; if(h>0) return true; }
        const sm=this.game.shieldBearerManager; if(sm && sm.getProtectionRange && this.game.unitRegistry){
            for(const b of this.game.unitRegistry.getAll()){ if(!b||b.isDead||b.type!=='shield_bearer')continue; const range=sm.getProtectionRange(b)||[]; if(range.some(p=>p.row===piece.row&&p.col===piece.col)) return true; }
        } return false;
    }
    _resolveWindPush(previousPlayer) {
        const w=this.state.wind; const vec=this.getDirectionVector(w.direction); if(!vec) return false; const step=[-vec[0],-vec[1]];
        const moved=this.game.movementManager && this.game.movementManager.movedPieces; if(!moved) return false; const units=[]; for(const id of Array.from(moved)){const p=this.game.unitRegistry&&this.game.unitRegistry.getById?this.game.unitRegistry.getById(id):null; if(p&&!p.isDead&&p.player===previousPlayer)units.push(p);}
        let acted=false; for(const p of units){ if(this._windExempt(p))continue; const nr=p.row+step[0],nc=p.col+step[1]; if(!this._canWindEnter(p,nr,nc))continue; if(this._relocateUnit(p,nr,nc)){acted=true;} }
        return acted;
    }
    _canWindEnter(piece,row,col) {
        if(row<0||col<0||row>=this.game.gridSizeY||col>=this.game.gridSizeX) return false;
        const occ=this.game.grid[row]&&this.game.grid[row][col]; if(occ && !occ.isDead) return false; // 任何占位都阻挡，不连锁
        let here=null,dest=null; try{here=this.game.gridManager.getCellData(piece.row,piece.col);dest=this.game.gridManager.getCellData(row,col);}catch(_){}
        if(dest && dest.terrainType==='water') return false; if(here && dest && Number(dest.height)>Number(here.height)) return false;
        if(piece.type==='cavalry' && dest && dest.terrainType==='mountain') return false;
        if(this.game.fortificationManager && this.game.fortificationManager.isCellBlockedForPlacement(row,col)) return false;
        return true;
    }
    _applyDuelPenalty(previousPlayer) {
        if(!this.isDuelActive()) return false; const ids=this.state.duel.pairIds; const moved=this.game.movementManager && this.game.movementManager.movedPieces;
        const unit=ids.map(id=>this.game.unitRegistry&&this.game.unitRegistry.getById?this.game.unitRegistry.getById(id):null).find(p=>p&&!p.isDead&&p.player===previousPlayer); if(!unit) return false;
        if(moved && moved.has(unit.id)) return false;
        const maxHp=Number(unit.getMaxHealth?unit.getMaxHealth():unit.maxHealth)||8; const dmg=Math.max(4,Math.ceil(maxHp*0.25)); unit.health=Math.max(0,(Number(unit.health)||0)-dmg);
        this.game.turnManager?.markDamage?.(unit);
        try{if(this.game.displayManager)this.game.displayManager.showMessage('斗将未动：'+ (unit.name||'武将') +' 受 '+dmg+' 点未战之罚！');}catch(_){}
        if(unit.health<=0){ try{this.game.handleUnitDeath(unit);}catch(_){} try{if(typeof eventBus!=='undefined')eventBus.emit('piece:death',{piece:unit,attacker:null,damage:dmg,row:unit.row,col:unit.col,player:unit.player,type:unit.type});}catch(_){} }
        return true;
    }
    onPieceDeath(data) {
        if(!data || !data.piece) return; const piece=data.piece; if(piece.isStructure || !piece.type) return;
        // 斗将：任一方死亡立即解绑
        if(this.isDuelActive()){ const pair=this.state.duel.pairIds; if(pair.indexOf(String(piece.id))!==-1){ const otherId=pair.find(id=>id!==String(piece.id)); const other=this.game.unitRegistry&&this.game.unitRegistry.getById?this.game.unitRegistry.getById(otherId):null; const loser=this._unitDisplayName(piece); const winner=other?this._unitDisplayName(other):'对手'; this.state.duel={active:false,pairIds:[],startedRound:null}; try{if(this.game.displayManager)this.game.displayManager.showMessage('斗将结束：'+winner+'胜出，'+loser+'阵亡，绑定解除');}catch(_){} this.refreshVisuals(); } }
        const key=String(piece.id||''); if(!key||this._spoilsProcessed.has(key)) return;
        this._spoilsProcessed.add(key);
        const now=this.currentRound; const dataCost=(typeof UNIT_DATA!=='undefined'&&UNIT_DATA[piece.type])?Number(UNIT_DATA[piece.type].basePrice)||0:0; const gain=Math.floor(dataCost/2); if(gain<=0) return;
        const row=Number(piece.row), col=Number(piece.col);
        for(const pid of [1,2]){ const exp=Number(this.state.warSpoils[pid]); if(!exp||now>exp) continue; const alive=this.game.getAlivePieces?this.game.getAlivePieces(pid):[]; const near=alive.some(u=>u&&!u.isDead&&u.id!==piece.id&&Math.max(Math.abs(Number(u.row)-row),Math.abs(Number(u.col)-col))<=3); if(near){ this.game.playerManager.addGold(pid,gain); try{if(this.game.displayManager)this.game.displayManager.showMessage('以战养战：玩家'+pid+' 获得 '+gain+' 金币');}catch(_){} } }
        try{if(this.game.updateGameInfo)this.game.updateGameInfo();}catch(_){}
    }

    /* ── 纯视觉（不进逻辑/不写存档） ── */
    _unitDisplayName(unit) {
        if(!unit)return '未知单位'; const def=(typeof UNIT_DATA!=='undefined'&&UNIT_DATA[unit.type])||{}; const role='玩家'+(Number(unit.player)===2?2:1)+' '+(def.name||unit.type||'单位'); const name=String(unit.name||'').trim(); return name?role+'「'+name+'」':role;
    }
    getDuelGuidance() {
        if(!this.isDuelActive()||!this.game.unitRegistry||!this.game.unitRegistry.getById)return null; const d=this.state.duel; const a=this.game.unitRegistry.getById(d.pairIds[0]),b=this.game.unitRegistry.getById(d.pairIds[1]); if(!a||!b)return null; const started=Number(d.startedRound)||this.currentRound; const deadline=started+5; const remaining=Math.max(0,deadline-this.currentRound); const names=[this._unitDisplayName(a),this._unitDisplayName(b)]; return {pairIds:[a.id,b.id],startedRound:started,deadline,remaining,short:names.join(' ⚔ '),detail:'斗将绑定：'+names.join(' ⚔ ')+' · 只可彼此造成/承受伤害 · 每回合己方绑定单位未移动受罚 · 距强制移师还剩 '+remaining+' 大轮（第'+deadline+'轮开始）'};
    }
    _applyDuelGuidance() {
        if(typeof document==='undefined'||!document.body)return; const g=this.game; const s=this.isDuelActive()?this.getDuelGuidance():null; let hud=document.getElementById('duel-guidance-hud'); if(s){ if(!hud){hud=document.createElement('div');hud.id='duel-guidance-hud';hud.setAttribute('aria-live','polite');document.body.appendChild(hud);} hud.textContent='⚔ '+s.detail; hud.style.display='block'; } else if(hud){hud.style.display='none';hud.textContent='';} if(g&&g.unitRegistry){ for(const p of g.unitRegistry.getAll()){ const el=g.getPieceElement?g.getPieceElement(p.row,p.col):null; if(el)this.applyDuelPieceVisual(el,p); } }
    }
    refreshVisuals() {
        if(typeof document==='undefined' || !document.body) return;
        try{
            const g=this.game; const map=document.getElementById('map-container');
            if(map){ map.classList.toggle('effect-rain',this.isRainActive()); map.classList.toggle('effect-scorching-sun',this.isScorchingSunActive()); map.classList.toggle('effect-wind',this.isWindActive()); map.dataset.windDirection=this.isWindActive()?this.state.wind.direction:''; }
            document.body.classList.toggle('effect-rain',this.isRainActive()); document.body.classList.toggle('effect-scorching-sun',this.isScorchingSunActive()); document.body.classList.toggle('effect-wind',this.isWindActive());
            if(g.unitRegistry){ for(const p of g.unitRegistry.getAll()){ const el=g.getPieceElement?g.getPieceElement(p.row,p.col):null; if(el) this.applyDuelPieceVisual(el,p); } }
            let hud=document.getElementById('persistent-effects-hud'); if(!hud && (this.isRainActive()||this.isWindActive()||this.isScorchingSunActive()||this.isReinforcementsActive()||this.isDuelActive()||this.isDayNightReversed())){ hud=document.createElement('div'); hud.id='persistent-effects-hud'; hud.setAttribute('aria-live','polite'); document.body.appendChild(hud); }
            if(hud){ const tags=[]; if(this.isRainActive())tags.push('🌧️ 求雨 至第'+this.state.rain.expiresRound+'轮'); if(this.isWindActive())tags.push('🌬️ 烈风 '+this.state.wind.direction+' 至第'+this.state.wind.expiresRound+'轮'); if(this.isScorchingSunActive())tags.push('🌞 烈日 至第'+this.state.scorchingSun.expiresRound+'轮'); if(this.isReinforcementsActive())tags.push('🚩 整军待援 至第'+this.state.reinforce.expiresRound+'轮'); if(this.isDuelActive())tags.push('⚔️ 斗将 '+this.state.duel.pairIds.length); if(this.isDayNightReversed())tags.push('🌗 日月倒悬'); hud.textContent=tags.join(' · '); hud.style.display=tags.length?'block':'none'; }
        }catch(_){/* 纯视觉失败不影响规则 */}
        try { this._applyDuelGuidance(); } catch (_) {}
        try {
            if(this.game.displayManager && typeof this.game.displayManager.updateUnitInfo==='function' && this.game.selectedPiece){
                const sp=this.game.grid[this.game.selectedPiece.row]&&this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
                if(sp) this.game.displayManager.updateUnitInfo(sp);
            }
        } catch (_) {}
    }
}
