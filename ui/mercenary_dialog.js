/** 原生模态框隔离棋盘点击，切座时销毁所有输入元素。 */
window.MercenaryDialog = (() => {
    let dialog, dismissed = false, actor = null;
    function render(manager) {
        const g = manager.game, state = manager.state;
        if (!state || state.phase === 'skipped' || (state.phase === 'resolved' && dismissed)) {
            dialog?.close();
            return;
        }
        if (!dialog) {
            dialog = document.createElement('dialog');
            dialog.id = 'mercenary-dialog';
            dialog.setAttribute('aria-labelledby','mercenary-title');
            dialog.addEventListener('cancel',e => e.preventDefault());
            for (const k of ['keydown','keyup','keypress']) dialog.addEventListener(k,e=>e.stopPropagation());
            document.body.appendChild(dialog);
        }
        const seats = g.isOnlineMode && !g.hotseatOnlineTest ? [Number(g.onlinePlayerId)] : [1,2];
        const pid = seats.find(id=>!state.submitted.includes(id));
        const resolved = state.phase === 'resolved';
        const oldValues = (!resolved && pid && actor === pid) ? Array.from(dialog.querySelectorAll('input'),n=>n.value) : [];
        actor = pid;
        if (!resolved) dismissed = false;
        const lots = state.lots;
        const corner = manager.center();
        const map = Array(16).fill('·');
        const rows = lots.map((lot,i) => {
            const unit = g.buildingManager.deploymentUnits.find(u=>u.id===lot.type);
            for (const c of g.getUnitOccupiedCells(lot.type,lot.row,lot.col,'right')) {
                map[(c.row-corner.row)*4+c.col-corner.col] = i+1;
            }
            const r = state.results?.[i];
            const choice = resolved && r ? '<span>'+Number(r.a)+' / '+Number(r.b)+'</span><b>'+
                (r.winner?'玩家 '+Number(r.winner):'流拍')+'</b>' :
                pid ? '<input type="number" step="1" inputmode="numeric" autocomplete="off" aria-label="第'+(i+1)+'号报价" placeholder="弃拍">' : '<span>已密封</span>';
            return '<div class="hire-row"><span>'+(i+1)+' · '+(unit?.name || '未知')+'</span><span>'+Number(lot.price)+' 金</span><span>'+lot.price/2+' 金</span>'+choice+'</div>';
        });
        dialog.innerHTML = '<h2 id="mercenary-title">雇佣士兵 · '+(resolved?'双方揭晓':pid?'玩家 '+pid+' 报价':'等待对方报价')+'</h2>'+
            '<p>地图中央 4 × 4 · 总价值 '+lots.reduce((sum,l)=>sum+Number(l.price),0)+' 金'+
            (pid && !resolved?' · 可用 '+Number(g.playerManager.getGold(pid))+' 金':'')+'</p>'+
            '<div class="hire-content"><aside><div class="hire-board">'+map.map(n=>'<b>'+n+'</b>').join('')+'</div>'+
            '<p>编号对应中央格位。报价须高于起拍价，留空或填 0 弃拍。价高者按自己的报价支付，同价流拍。</p></aside>'+
            '<section><div class="hire-row hire-head"><span>编号 · 兵种</span><span>原价</span><span>起拍</span>'+
            (resolved?'<span>玩家 1 / 2</span><span>归属</span>':'<span>秘密报价</span>')+'</div>'+rows.join('')+'</section></div>'+
            '<footer><span role="status"></span><button type="button">'+(resolved?'返回战场':'密封提交')+'</button></footer>';
        const button = dialog.querySelector('button');
        const status = dialog.querySelector('[role=status]');
        if (resolved) {
            button.onclick = () => { dismissed = true; dialog.close(); };
        } else if (pid) {
            const fields = Array.from(dialog.querySelectorAll('input'));
            const amounts = () => fields.map(n=>n.validity.badInput ? NaN : n.value === '' ? 0 : n.valueAsNumber);
            function update() {
                const values = amounts();
                const error = manager.validate(pid,values);
                status.textContent = error || '合计 '+values.reduce((a,b)=>a+b,0)+' 金';
                button.disabled = !!error;
            }
            fields.forEach((n,i)=>{ n.value = oldValues[i] || ''; n.oninput = update; });
            update();
            button.onclick = () => {
                const result = manager.submit(pid,amounts());
                if (result.error) status.textContent = result.error;
                if (result.queued) {
                    fields.forEach(n=>{n.value=''; n.disabled=true;});
                    button.disabled = true;
                    status.textContent = '等待服务器确认';
                }
            };
        } else button.hidden = true;
        if (!dialog.open) dialog.showModal();
    }
    return {render};
})();
