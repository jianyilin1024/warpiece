/** 个人库：浏览本机账号数据及用户选定的文件夹。只读，不自动导入、删除或写回。 */
window.PersonalLibrary = (() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const accountId = () => window.AccountSession?.current()?.id;
    let files = [], entries = [], revision = 0, actions;
    function selection() {
        return entries[byId('library-list').selectedIndex - 1];
    }
    function updateLabel() {
        const entry = selection();
        byId('library-start').textContent = !entry ? '开始空白地图' :
            entry.kind === 'save' ? '继续所选存档' : '使用所选地图开局';
    }
    async function refresh() {
        const ticket = ++revision, owner = accountId();
        const items = [], errors = [];
        const list = byId('library-list');
        byId('library-status').textContent = '正在读取本机文件…';
        byId('library-start').disabled = true;
        entries = [];
        list.replaceChildren(new Option('空白地图 · 全平原，沿用随机地图尺寸', 'blank', true, true));
        updateLabel();
        function append(text, name, source) {
            const parsed = ArchiveModel.parseArchiveText(text, name);
            const data = parsed.compact || parsed.raw;
            const width = Number(data.w ?? data.gridSizeX ?? data.grid?.[0]?.length);
            const height = Number(data.h ?? data.gridSizeY ?? data.grid?.length);
            if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
                width*height > 250000 || !SaveCodec.validate(data, parsed.kind === 'map' ? 'map_editor_save' : 'game_save')) {
                throw Error('尺寸或数据无效');
            }
            if (parsed.expanded && (data.grid.length !== height ||
                !data.grid.every(row => Array.isArray(row) && row.length === width))) throw Error('旧存档网格不完整');
            const prefix = parsed.kind === 'save' ? '存档 · 第'+(parsed.roundNumber || data.roundNumber || 1)+'轮' :
                '地图 · '+width+'×'+height;
            items.push({ ...parsed, owner, label:prefix+'  '+parsed.name+'  · '+source });
        }
        if (owner) {
            for (const [store, all, load] of [[window.LocalSaveStore,'list','load'],[window.LocalArchiveStore,'listMaps','loadMap']]) {
                try {
                    for (const meta of await store[all](owner)) {
                        if (ticket !== revision) return;
                        try { append(JSON.stringify(await store[load](owner,meta.id)),meta.name,'本机账号'); }
                        catch (e) { errors.push(meta.name+' · '+e.message); }
                    }
                } catch (e) { errors.push('账号库 · '+e.message); }
            }
        }
        for (const file of files) {
            if (ticket !== revision) return;
            const path = file.webkitRelativePath || file.name;
            if (!/\.(json|txt|warpiece|warpiecemap)$/i.test(path)) continue;
            try { append(await file.text(),file.name,path); }
            catch (e) { errors.push(path+' · '+e.message); }
        }
        if (ticket !== revision || owner !== accountId()) return;
        entries = items;
        items.forEach((entry,i) => list.add(new Option(entry.label, String(i))));
        byId('library-status').textContent = (items.length ? '可用 '+items.length+' 项' : '暂无可用文件，可直接开始空白地图') +
            (errors.length ? ' · 跳过 '+errors.length+' 项' : '');
        const details = byId('library-errors');
        details.hidden = !errors.length;
        details.querySelector('ul').replaceChildren(...errors.map(msg => {
            const li = document.createElement('li');
            li.textContent = msg;
            return li;
        }));
        byId('library-start').disabled = false;
    }
    async function start() {
        const entry = selection();
        try {
            if (entry && entry.owner !== accountId()) throw Error('账号已切换，请重新选择');
            if (!entry) {
                const {width,height} = RandomMapOptions.getState();
                const compact = SaveCodec.mapToCompact({name:'空白地图',width,height,cells:[]});
                await actions.map(compact,compact.n);
            } else if (entry.kind === 'map') await actions.map(entry.compact,entry.name);
            else actions.save(entry);
        } catch (e) { byId('library-status').textContent = '加载失败 · '+e.message; }
    }
    function bind(callbacks) {
        actions = callbacks;
        const gold = byId('opening-gold');
        gold.value = String(MatchConfig.readLocalInitialGold());
        gold.onchange = () => MatchConfig.writeLocalInitialGold(Number(gold.value));
        const chooser = byId('library-files');
        byId('pick-folder').onclick = () => chooser.click();
        chooser.onchange = () => {
            files = Array.from(chooser.files);
            chooser.value = '';
            refresh();
        };
        byId('library-list').onchange = updateLabel;
        byId('library-start').onclick = start;
        window.addEventListener('account:change', () => {
            files = [];
            refresh();
        });
    }
    return {bind,refresh};
})();
