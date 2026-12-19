/**
 * ManagerLoader - 管理器加载器
 * 负责加载和初始化所有游戏管理器，以及初始化游戏属性
 */
class ManagerLoader {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.managers = {};
    }
    
    /**
     * 加载所有管理器
     * 首先初始化游戏属性，然后根据配置创建所有管理器实例
     * @returns {Object} 管理器实例映射表
     */
    loadAllManagers() {
        if (typeof MANAGER_CONFIG === 'undefined') {
            console.error('ManagerLoader: MANAGER_CONFIG not defined — config script not fully loaded');
            return this.managers;
        }
        this.initializeGameProperties();
        
        MANAGER_CONFIG.managers.forEach(({ name, class: ManagerClass }) => {
            if (typeof ManagerClass !== 'function') {
                console.warn('ManagerLoader: skipping "' + name + '" — class not available');
                return;
            }
            this.managers[name] = new ManagerClass(this.game);
            this.game[name] = this.managers[name];
        });
        
        return this.managers;
    }
    
    /**
     * 获取指定名称的管理器实例
     * @param {string} name - 管理器名称
     * @returns {Object|null} 管理器实例
     */
    getManager(name) {
        return this.managers[name] || this.game[name];
    }
    
    /**
     * 初始化游戏属性
     * 从配置中读取属性定义并设置到游戏实例上
     * 支持静态值和函数形式的动态值
     */
    initializeGameProperties() {
        const props = MANAGER_CONFIG.gameProperties;
        Object.keys(props).forEach(key => {
            const value = props[key];
            this.game[key] = typeof value === 'function' ? value() : value;
        });
    }
}

window.ManagerLoader = ManagerLoader;
