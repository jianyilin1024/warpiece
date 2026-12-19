/* 探测: 塔射建筑兜底各环节 */
'use strict';
const { Game } = require('../engine.js');

const g = new Game({ seed: 62 });
g.ores = [];
g.players[1].ore = 10;
const W = g.R.GRID_W;
for (let r = 8; r <= 14; r++) for (let c = 8; c <= 18; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
g.towers.push({ id: 'tw1', player: 1, row: 10, col: 10, hp: 32, maxHp: 32, cells: [[10, 10], [10, 11], [11, 10], [11, 11]] });
const cb = g._spawn(1, 'crossbowman', 10, 10);
cb.height = 0;
const wl = { id: 'w9', player: 2, row: 10, col: 14, horizontal: true, hp: 64, maxHp: 64, cells: [[10, 14], [10, 15], [10, 16], [10, 17]] };
g.walls.push(wl);

cb.cool = 0; cb.reloadT = 0;
console.log('garrison:', g._garrisonTower(cb) ? 'OK' : 'NULL');
console.log('aim(14):', JSON.stringify(g._ballistaBestAim(cb, 14)));
const b = g._nearestEnemyBuilding(cb, 14);
console.log('nearestBuilding:', JSON.stringify(b));
if (b) {
    cb.angleDeg = Math.atan2(b.row - cb.row, b.col - cb.col) * 180 / Math.PI;
    const ray = g._findRayTargets(cb, 14);
    console.log('ray targets:', ray.length, JSON.stringify(ray));
}
console.log('atk =', g._towerAttack(cb), '墙hp =', wl.hp, 'attacks =', g.stats[1].attacks);
