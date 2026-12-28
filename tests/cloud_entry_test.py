"""Run against a temporary local server. Needs Python Playwright and Chromium."""
import os
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(os.environ.get('WP_PROOF', ROOT / '.out/cloud'))
OUT.mkdir(parents=True, exist_ok=True)

def enter(page, url):
    page.goto(url + '/start.html')
    page.click('#hotseat-btn')
    page.evaluate('RandomMapOptions.setSize(44,28)')
    page.click('#new-game-btn')
    page.wait_for_url('**/index.html*')
    page.wait_for_selector('#loadout-recommend',state='visible')
    for seat in (1, 2):
        if seat == 2 and page.locator('#loadout-handoff-next').is_visible():
            page.click('#loadout-handoff-next')
        page.click('#loadout-recommend')
        assert page.locator(f'.public-army[data-seat="{seat}"] [data-slot-group="deployment"] .is-filled').count()==6
        if seat == 2:
            assert page.locator('.public-army[data-seat="1"] .is-filled:disabled').count()==10
            page.wait_for_timeout(900)
            assert page.locator('#loadout-grid .loadout-card').first.is_visible()
            page.screenshot(path=str(OUT/'loadout.png'))
            print('PASS public 6+4, P1 locked and visible to P2')
        page.click('#loadout-confirm')
    page.wait_for_function("game.isPreparationPhase && !LoadoutSelection.isOpen()")
    page.wait_for_timeout(500)
    assert page.evaluate("[game.gridSizeX,game.gridSizeY]")==[44,28]

def status(page):
    print(page.evaluate("""() => {
        const g = game, sm = g.statusManager;
        g._onlineUnlockTest = true;
        g.isPreparationPhase = false;
        g.preparationPhasePlayer = null;
        g.fogOfWarManager.fogEnabled = false;
        g.playerManager.currentPlayerId = 1;
        const row = 8, col = 6;
        const a = g.placePiece(row,col,1,'crossbowman','right');
        const b = g.placePiece(row+3,col+6,2,'axe_warrior','left');
        const c = g.placePiece(row+2,col,1,'mage','right');
        const el = p => g.displayManager._getPieceElementsForFog(p)[0];
        const badges = p => el(p).querySelector('.status-ribbon')?.textContent || '';
        const check = (ok, label) => { if (!ok) throw Error(label); };
        check(!badges(a) && !badges(b) && !badges(c), 'initial');
        const card = g.cardManager.cardTypes.fire_attack;
        check(card.applyFireAttack(g,g.cardManager,row,col), 'fire card');
        check(badges(a)==='火3' && !card.applyFireAttack(g,g.cardManager,row,col), 'fire repeat');
        if (g.selectedPiece) throw Error('must be unselected');
        g.attackManager._applyFireAttackOnHit(b,a);
        check(badges(a)==='火2' && badges(b)==='灼3', 'hit');
        sm.addStatus(a,'poisoned',1);
        sm.addStatus(a,'stunned',2);
        check(badges(a)==='火2毒1+1', 'multiple');
        sm.addStatus(c,'flexible_shot',12);
        check(badges(c)==='射12', 'changed intrinsic');
        sm.addStatus(c,'flexible_shot',20);
        check(!badges(c), 'default restored');
        check(g.persistentEffectManager.startDuel([a.id,b.id],1), 'duel');
        const save = SaveCodec.decode(JSON.stringify(SaveCodec.toCompact(g.saveManager.createSaveData('badge'))),'latest');
        g.applyAuthoritySnapshot({snapshot:{save}});
        const restored = g.grid[row][col], target = g.grid[row+3][col+6];
        check(restored!==a && badges(restored)==='火2毒1+1' && badges(target)==='灼3','save and snapshot');
        check(el(restored).classList.contains('duel-bound') && el(restored).dataset.duelLabel, 'duel rebuild');
        g.displayManager.hidePieceForFog(el(target));
        sm.addStatus(target,'burning',2);
        check(!el(target).querySelector('.status-ribbon').getClientRects().length,'fog');
        g.displayManager.revealPieceFromFog(target);
        check(badges(target)==='灼2','reveal');
        el(restored).classList.add('selected');
        check(getComputedStyle(el(restored).querySelector('.status-ribbon')).pointerEvents==='none','pointer');
        window.badgeTest = {restored,target};
        g.mapWindowManager.setMapTransform({scale:1.6,x:-85,y:-95});
        return 'PASS status initial, fire, hit, multiple, innate, compact + snapshot, duel, fog';
    }"""))
    page.wait_for_timeout(450)
    page.screenshot(path=str(OUT/'status.png'))
    print(page.evaluate("""() => {
        const {restored,target} = window.badgeTest;
        const el = game.displayManager._getPieceElementsForFog(restored)[0];
        game.statusManager.removeStatus(restored,'poisoned');
        game.statusManager.removeStatus(restored,'stunned');
        game.attackManager._applyFireAttackOnHit(target,restored);
        if(el.querySelector('.status-ribbon')?.textContent !== '火1') throw Error('second hit');
        game.attackManager._applyFireAttackOnHit(target,restored);
        if(el.querySelector('.status-ribbon') || !el.matches('.duel-bound.selected.player1')) throw Error('remove');
        return 'PASS final consumption and selection, team, duel retained';
    }"""))

def focus(page):
    print(page.evaluate("""() => {
        const g=game, tm=g.turnManager, camera=g.mapWindowManager;
        const {restored,target}=window.badgeTest;
        g.fogOfWarManager.fogEnabled=false;
        g.isOnlineMode=false;
        g.isPreparationPhase=false;
        g.persistentEffectManager.reset?.();
        tm.restoreFocus();
        const view=document.getElementById('game-container');
        camera.setMapTransform({scale:2.5,x:0,y:0});
        const old=tm.focusSerial;
        tm.markDamage(restored,target);
        tm.markDamage(target,restored);
        g.endTurn();
        if (tm.focusSerial!==old+1) throw Error('turn not advanced');
        const point=tm.turnCentroid(g.playerManager.currentPlayerId);
        const {x,y,scale}=camera.getMapTransform();
        const expected=(v,size,p)=>Math.round(Math.max(Math.min(v-size*32*scale,0),Math.min(0,v/2-(p+.5)*32*scale)));
        if (scale!==2.5 || x!==expected(view.clientWidth,g.gridSizeX,point.col) ||
            y!==expected(view.clientHeight,g.gridSizeY,point.row)) throw Error('wrong camera transform');
        return 'PASS endTurn, scale, bounds '+JSON.stringify({point,x,y,scale});
    }"""))
    page.wait_for_timeout(400)
    page.screenshot(path=str(OUT/'focus.png'))

def library(page, url, tmp):
    folder = Path(tmp)/'sample-files'
    folder.mkdir()
    saved = page.evaluate("JSON.stringify(SaveCodec.toCompact(game.saveManager.createSaveData('测试档')))")
    files = {
        'snapshot.warpiece': saved,
        'broken.json': '{',
        'map.warpiecemap': '{"type":"map_editor_save","_v":"3.0","w":20,"h":15,"g":"d300","n":"平原"}',
        'old.json': '{"type":"map_editor_save","width":10,"height":10,"cells":'+str([[{}]*10 for _ in range(10)])+'}',
        'truncated.json':'{"type":"game_save","_v":"3.0","w":50,"h":30,"g":"d12"}'
    }
    for name, contents in files.items():
        (folder/name).write_text(contents)
    def select(mode, name=None):
        page.goto(url+'/start.html')
        page.click('#'+mode+'-btn')
        page.wait_for_function("!document.getElementById('library-start').disabled")
        assert page.locator('#library-list option').count()==1
        if name:
            page.set_input_files('#library-files',str(folder))
            page.wait_for_function("document.querySelectorAll('#library-list option').length===4")
            assert '跳过 2 项' in page.inner_text('#library-status')
            option=page.locator('#library-list option').filter(has_text=name).first
            page.select_option('#library-list',value=option.get_attribute('value'))
    select('hotseat','snapshot.warpiece')
    page.wait_for_timeout(600)
    page.screenshot(path=str(OUT/'personal-library.png'))
    page.click('#library-start')
    page.wait_for_url('**/index.html?loadFromFile=true')
    page.wait_for_function("game.loadedFromSave && game.unitRegistry.getAll().length===3")
    print('PASS folder, legacy map, corrupt files, save load')
    for name,width,height in [(None,24,16),('map.warpiecemap',20,15)]:
        select('ai-battle',name)
        page.evaluate('RandomMapOptions.setSize(24,16)')
        page.select_option('#opening-gold','1024')
        page.click('#library-start')
        page.wait_for_url('**/index.html?loadMapFromFile=true')
        page.wait_for_selector('#loadout-recommend')
        assert page.locator('.public-army[data-seat="2"] .is-filled:disabled').count()==10
        page.click('#loadout-recommend')
        page.click('#loadout-confirm')
        page.wait_for_function("game.isPreparationPhase && !LoadoutSelection.isOpen()")
        assert page.evaluate('[game.gridSizeX,game.gridSizeY,game.aiPlayerId,game.playerManager.players[1].gold]')==[width,height,2,1024]
        assert page.evaluate("game.gridManager.getCellData(0,0).terrainType==='plains'")
    assert all((folder/name).read_text()==data for name,data in files.items())
    print('PASS blank map + AI, selected map + AI, 1024 gold, unchanged files')

def hire(page,url):
    enter(page,url)
    for pid in (1,2):
        page.evaluate("""pid=>{
            const col=pid===1?3:game.gridSizeX-6;
            const ok=game.fortificationManager.placeDeploymentBuilding('banner',2,col,pid,'horizontal');
            if(!ok.ok || !game.placePiece(7,col,pid,'sword_warrior')) throw Error('prep setup '+JSON.stringify(ok));
        }""",pid)
        page.click('#preparation-skip-button')
        page.wait_for_timeout(250)
    modal=page.locator('#mercenary-dialog')
    modal.wait_for(state='visible')
    assert '玩家 1' in modal.inner_text()
    box = modal.bounding_box()
    assert abs(box['x'] + box['width']/2 - page.viewport_size['width']/2) < 2
    price=page.evaluate('game.mercenaryManager.state.lots[0].price')
    gold=page.evaluate('game.playerManager.getGold(1)')
    first=modal.locator('input').first
    first.fill(str(price/2))
    assert modal.locator('button').is_disabled()
    first.fill('999999')
    assert modal.locator('button').is_disabled()
    first.fill('78')
    modal.locator('button').click()
    assert '玩家 2' in modal.inner_text() and first.input_value()==''
    assert page.evaluate('game.playerManager.getGold(1)')==gold
    assert page.evaluate('game.saveManager.createSaveData("bid").runtime.mercenaries.sealedBids===undefined')
    page.screenshot(path=str(OUT/'hire-secret.png'))
    first.fill('62')
    modal.locator('button').click()
    assert '78 / 62' in modal.inner_text()
    page.screenshot(path=str(OUT/'hire-reveal.png'))
    assert page.evaluate('game.playerManager.getGold(1)')==gold-78
    modal.locator('button').click()
    assert page.evaluate('game.playerManager.currentPlayerId===1 && game.mercenaryManager.state.phase==="resolved"')
    print('PASS real hotseat ready buttons, auction, strict input, seat change, reveal, award')

def run():
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
        sock.close()
        url = f'http://127.0.0.1:{port}'
        env = dict(os.environ, PORT=str(port), ACCOUNTS_DIR=tmp+'/accounts', BUGS_DIR=tmp+'/bugs', SAVES_DIR=tmp+'/saves')
        server = subprocess.Popen(['node','server.js'],cwd=ROOT,env=env,stdout=subprocess.DEVNULL)
        try:
            for _ in range(80):
                try:
                    urllib.request.urlopen(url+'/api/health', timeout=1).close()
                    break
                except OSError:
                    time.sleep(.1)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=shutil.which('chromium'))
                page = browser.new_page(viewport={'width':1440,'height':1000})
                errors = []
                page.on('pageerror',lambda e: errors.append(str(e)))
                page.set_default_timeout(8000)
                try:
                    enter(page,url)
                    status(page)
                    focus(page)
                    library(page,url,tmp)
                    hire(page,url)
                    assert not errors, errors
                except Exception:
                    print(errors, page.url, page.locator('body').inner_text()[:500])
                    page.screenshot(path=str(OUT/'failure.png'))
                    raise
                finally:
                    browser.close()
        finally:
            server.terminate()
            server.wait(timeout=5)

if __name__ == '__main__':
    run()
