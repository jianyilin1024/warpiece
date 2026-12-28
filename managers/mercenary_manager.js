/** 一局一次，在布阵结束后竞价。未揭晓的报价只存在于结算端。 */
class MercenaryManager {
    #bids = {};
    constructor(game) {
        this.game = game;
        this.enabled = false;
        this.state = null;
    }

    get pending() { return this.state?.phase === 'bidding'; }

    center() {
        const g = this.game;
        return { row: Math.floor((g.gridSizeY - 4)/2), col: Math.floor((g.gridSizeX - 4)/2) };
    }

    fits(lot, used = new Set()) {
        const g = this.game, corner = this.center();
        if (g._isCavalryMountainBlockedAt(lot.type,lot.row,lot.col)) return false;
        return g.getUnitOccupiedCells(lot.type,lot.row,lot.col,'right').every(({row,col}) =>
            row >= corner.row && row < corner.row+4 && col >= corner.col && col < corner.col+4 &&
            g.grid[row]?.[col] === null && !used.has(row* g.gridSizeX + col) &&
            !g.structureManager.getCampfireAt?.(row,col) && !g.structureManager.getLocationBase(row,col) &&
            !g.structureManager.getTrainingCampAt(row,col) && !g.fortificationManager?.isCellBlockedForPlacement(row,col));
    }

    generate(random = Math.random) {
        const g = this.game, corner = this.center(), bm = g.buildingManager;
        const bothKnights = [1,2].every(pid => g.unitRegistry.getAll().some(p =>
            !p.isDead && p.player === pid && p.type === 'knight'));
        const catalog = bm.deploymentUnits.filter(d => Number.isSafeInteger(d.basePrice) && d.basePrice > 0 &&
            (bothKnights || d.id !== 'knight_apprentice') &&
            [1,2].every(pid => bm.checkDeploymentUnitLimit(d.id,pid).allowed));
        const cells = Array.from({length:16}, (_,i) =>
            ({row:corner.row+Math.floor(i/4),col:corner.col+i%4}));
        const pick = list => list[Math.floor(random()*list.length)];
        const used = new Set(), lots = [];
        const target = 20 + Math.floor(random()*81);
        let value = 0;
        while (value < target && lots.length < 16) {
            const groups = [];
            for (const d of catalog) {
                const count = lots.some(l => l.type === d.id) ? 1 :
                    d.id === 'spearman' ? 3 : d.id === 'sword_warrior' ? 2 : 1;
                if (value + count*d.basePrice > 100) continue;
                const options = cells.map(pos => ({...pos,type:d.id,price:d.basePrice}))
                    .filter(l => this.fits(l,used));
                if (options.length >= count) groups.push({options,count});
            }
            if (!groups.length) break;
            const {options,count} = pick(groups);
            for (let n=0; n<count; n++) {
                const lot = pick(options);
                options.splice(options.indexOf(lot),1);
                lots.push(lot);
                value += lot.price;
                for (const cell of g.getUnitOccupiedCells(lot.type,lot.row,lot.col,'right')) {
                    used.add(cell.row*g.gridSizeX+cell.col);
                }
            }
        }
        if (value >= 20) return lots;
        // 中央几乎被占满时，单个合法高价值单位也可以独立满足下限。
        for (const d of catalog.filter(d => d.basePrice >= 20 && d.basePrice <= 100)) {
            const lot = cells.map(pos => ({...pos,type:d.id,price:d.basePrice})).find(l => this.fits(l));
            if (lot) return [lot];
        }
        return [];
    }

    begin() {
        const g = this.game;
        if (!this.enabled || this.state || g.isPreparationPhase || g.gameMode !== 'deployment' ||
            (g.isOnlineMode && !g.isServerMode)) return;
        const lots = this.generate();
        this.state = {phase:lots.length?'bidding':'skipped',lots,submitted:[]};
        this.refresh();
    }

    validate(pid, amounts) {
        if (!this.pending || ![1,2].includes(pid)) return '没有待处理的竞拍';
        if (this.state.submitted.includes(pid)) return '本方已经报价';
        if (!Array.isArray(amounts) || amounts.length !== this.state.lots.length) return '报价数量错误';
        let sum = 0;
        for (let i=0; i<amounts.length; i++) {
            const price = amounts[i];
            if (!Number.isSafeInteger(price) || (price !== 0 && price <= this.state.lots[i].price/2)) {
                return '报价须为高于起拍价的整数，留空可弃拍';
            }
            sum += price;
        }
        if (sum > this.game.playerManager.getGold(pid)) return '全部报价合计不能超过本方金币';
        return null;
    }

    submit(pid, amounts) {
        const error = this.validate(pid,amounts);
        if (error) return {code:'invalid_mercenary_bid',error};
        const g = this.game;
        if (g.isOnlineMode && !g.isServerMode) {
            const intent = {type:'mercenaryBid',amounts};
            const ob = g.onlineBattle;
            if (!ob?.connected || (!g.hotseatOnlineTest && Number(g.onlinePlayerId)!==pid))
                return {code:'offline',error:'请等待本方连接恢复'};
            if (g.hotseatOnlineTest) {
                if (!ob.sendIntentAsSeat(pid,intent)) return {code:'offline',error:'提交失败'};
            } else ob.sendIntent(intent);
            return {queued:true};
        }
        this.#bids[pid] = amounts.slice();
        this.state.submitted.push(pid);
        if (this.state.submitted.length === 2) this.settle();
        this.refresh();
        return {player:pid,submitted:true};
    }

    settle() {
        if (!this.pending || !this.#bids[1] || !this.#bids[2]) return;
        const g = this.game, pm = g.playerManager;
        this.state.phase = 'resolved';
        this.state.results = this.state.lots.map((lot,i) => {
            const a = this.#bids[1][i], b = this.#bids[2][i];
            const winner = a === b ? 0 : a > b ? 1 : 2;
            const result = {a,b,winner:0};
            if (!winner || !this.fits(lot) || !g.buildingManager.checkDeploymentUnitLimit(lot.type,winner).allowed) return result;
            const paid = Math.max(a,b);
            if (!pm.consumeGold(winner,paid)) return result;
            // 象兵的锚点随朝向调整，确保双方获得同一块预留区域。
            const col = lot.col + (lot.type === 'elephant_warrior' && winner === 2 ? 1 : 0);
            const unit = g.placePiece(lot.row,col,winner,lot.type,winner===2?'left':'right');
            if (!unit) pm.addGold(winner,paid);
            else result.winner = winner;
            return result;
        });
        this.#bids = {};
        g.detectFormationStatusForActionPoints?.();
        if (!g.isServerMode) {
            pm.updatePlayerUI();
            g.displayManager.updateGameInfo();
            g.fogOfWarManager?.updateFog();
            g.turnManager.focusTurn(pm.currentPlayerId);
        }
    }

    // 普通存档、热座界面、双方网络快照均不含原始报价。仅密封的服务端断线检查点保存它。
    save(privateCheckpoint = false) {
        if (!this.enabled && !this.state) return null;
        const data = {enabled:this.enabled,state:this.state};
        if (this.pending && privateCheckpoint && this.game.isServerMode) data.sealedBids = this.#bids;
        return JSON.parse(JSON.stringify(data));
    }

    load(data) {
        const g = this.game;
        const wasPending = this.pending;
        this.enabled = !!data?.enabled;
        this.state = data?.state ? JSON.parse(JSON.stringify(data.state)) : null;
        this.#bids = {};
        if (this.pending && (!g.isOnlineMode || g.isServerMode)) {
            // 本地明文存档恢复同一批次，但双方重新报价，避免把先手报价写入可见文件。
            this.state.submitted = [];
            if (g.isServerMode && data.sealedBids) {
                for (const pid of [1,2]) {
                    const amounts = data.sealedBids[pid];
                    if (amounts && !this.validate(pid,amounts)) {
                        this.#bids[pid] = amounts.slice();
                        this.state.submitted.push(pid);
                    }
                }
            }
        }
        // 旧对局和普通同步快照不反复弹出已结束的拍卖。
        if (this.state?.phase !== 'resolved' || wasPending) this.refresh();
    }

    refresh() {
        const g = this.game;
        if (g.isServerMode || typeof document === 'undefined' || !window.HTMLDialogElement) return;
        if (this.pending && !g.isOnlineMode) {
            for (const pid of [1,2]) {
                if ((g.aiVersusAi || Number(g.aiPlayerId)===pid) && !this.state.submitted.includes(pid)) {
                    let gold = g.playerManager.getGold(pid);
                    return this.submit(pid,this.state.lots.map(lot => {
                        const offer = Math.floor(lot.price/2)+1;
                        if (gold < offer) return 0;
                        gold -= offer;
                        return offer;
                    }));
                }
            }
        }
        window.MercenaryDialog.render(this);
    }
}
window.MercenaryManager = MercenaryManager;
