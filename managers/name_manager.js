/**
 * NameManager - 名字管理器
 * 负责管理单位名字的生成、注册和注销
 * 从名字列表中随机生成唯一的名字分配给单位
 */
class NameManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.nameList = null;
        this.usedNames = new Set();
    }
    
    /**
     * 设置名字列表
     * @param {Object} nameList - 名字列表对象，包含male、female、family数组
     */
    setNameList(nameList) {
        this.nameList = nameList;
    }
    
    /**
     * 生成唯一名字
     * 从名字列表中随机组合生成一个未被使用的名字
     * @returns {string} 生成的唯一名字
     */
    generateUniqueName() {
        if (!this.nameList) {
            console.warn('NameManager: nameList未设置');
            return `Unit-${Date.now()}`;
        }
        
        if (!this.nameList.family || this.nameList.family.length === 0) {
            console.warn('NameManager: family名字列表为空', this.nameList);
            return `Unit-${Date.now()}`;
        }
        
        let attempts = 0;
        const maxAttempts = 100;
        
        while (attempts < maxAttempts) {
            const isMale = Math.random() > 0.5;
            const firstNames = isMale ? this.nameList.male : this.nameList.female;
            const firstName = firstNames[Math.floor(Math.random() * firstNames.length)];
            const familyName = this.nameList.family[Math.floor(Math.random() * this.nameList.family.length)];
            const fullName = `${firstName} ${familyName}`;
            
            if (!this.isNameUsed(fullName)) {
                this.usedNames.add(fullName);
                return fullName;
            }
            attempts++;
        }
        
        return `Unit-${Date.now()}`;
    }
    
    /**
     * 检查名字是否已被使用
     * @param {string} name - 要检查的名字
     * @returns {boolean} 名字是否已被使用
     */
    isNameUsed(name) {
        return this.usedNames.has(name);
    }
    
    /**
     * 注册名字
     * 将名字添加到已使用名字集合中
     * @param {string} name - 要注册的名字
     */
    registerName(name) {
        this.usedNames.add(name);
    }
    
    /**
     * 注销名字
     * 将名字从已使用名字集合中移除
     * @param {string} name - 要注销的名字
     */
    unregisterName(name) {
        this.usedNames.delete(name);
    }
    
    /**
     * 根据名字获取单位
     * @param {string} name - 单位名字
     * @returns {Object|undefined} 找到的单位对象，未找到则返回undefined
     */
    getUnitByName(name) {
        if (this.game.unitRegistry) {
            return this.game.unitRegistry.getByName(name);
        }
        return this.game.pieces.find(piece => piece.name === name);
    }
    
    /**
     * 清空已使用名字集合
     * 通常在游戏重新开始时调用
     */
    clearUsedNames() {
        this.usedNames.clear();
    }
    
    /**
     * 重建已使用名字集合
     * 遍历所有单位，重新收集已使用的名字
     */
    rebuildUsedNames() {
        this.usedNames.clear();
        const units = this.game.unitRegistry ? this.game.unitRegistry.getAll() : this.game.pieces;
        for (const piece of units) {
            if (piece.name) {
                this.usedNames.add(piece.name);
            }
        }
    }
}

window.NameManager = NameManager;
