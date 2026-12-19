// 优先从 data/data_loader.js 加载的 JSON 数据读取，fallback 到硬编码值
var UNIT_DATA = window.UNIT_DATA || {
    'civilian': { name: '民夫', damage: 6, armor: 0, penetration: 0, basePrice: 6 },
    'strong_civilian': { name: '健壮民夫', damage: 8, armor: 0, penetration: 0, basePrice: 8 },
    'swift_civilian': { name: '迅捷民夫', damage: 6, armor: 0, penetration: 0, basePrice: 4 },
    'thrower_civilian': { name: '投掷者民夫', damage: 6, armor: 0, penetration: 0, basePrice: 6 },
    'axe_warrior': { name: '战斧兵', damage: 12, armor: 0, penetration: 0, basePrice: 10 },
    'armor_destroyer': { name: '破甲锥手', damage: 6, armor: 0, penetration: 0, basePrice: 4 },
    'sword_warrior': { name: '剑士', damage: 8, armor: 0, penetration: 0, basePrice: 6 },
    'spearman': { name: '长矛兵', damage: 8, armor: 0, penetration: 0, basePrice: 7 },
    'strongman': { name: '壮汉', damage: 10, armor: 0, penetration: 1, basePrice: 8 },
    'shield_bearer': { name: '盾兵', damage: 0, armor: 0, penetration: 0, basePrice: 12 },
    'archer': { name: '弓箭手', damage: 6, armor: 0, penetration: 0, basePrice: 6 },
    'crossbowman': { name: '弩手', damage: 6, armor: 0, penetration: 2, basePrice: 6 },
    'cavalry': { name: '轻骑兵', damage: 12, armor: 0, penetration: 0, basePrice: 16 },
    'knight': { name: '骑士', damage: 16, armor: 5, penetration: 0, basePrice: 36 },
    'knight_apprentice': { name: '骑士学徒', damage: 10, armor: 0, penetration: 0, basePrice: 8 },
    'mage': { name: '魔法师', damage: 6, armor: 0, penetration: 0, basePrice: 32 },
    'healer': { name: '治疗师', damage: 6, armor: 0, penetration: 0, basePrice: 32 },
    'ballista': { name: '床弩', damage: 20, armor: 5, penetration: 0, basePrice: 32 },
    'elephant_warrior': { name: '象兵', damage: 8, armor: 7, penetration: 0, basePrice: 100 }
};
