/**
 * DebugManager - 调试管理器
 * 负责处理游戏调试模式的激活、单位属性自定义等调试功能
 * 通过输入特定代码激活调试模式
 */
class DebugManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.debugMode = false;
        this.debugCodeInput = '';
        this.debugCode = 'sekb1002';
        
        this.init();
    }
    
    /**
     * 初始化调试管理器
     * 设置键盘事件监听器
     */
    init() {
        this.setupEventListeners();
    }
    
    /**
     * 设置键盘事件监听器
     * 监听键盘输入以激活调试模式或执行调试操作
     */
    setupEventListeners() {
        document.addEventListener('keydown', (event) => {
            this.handleKeyPress(event);
        });
    }
    
    /**
     * 处理按键事件
     * ESC键关闭调试模式，S键打开单位自定义界面
     * @param {KeyboardEvent} event - 键盘事件对象
     */
    handleKeyPress(event) {
        if (event.key === 'Escape') {
            if (this.debugMode) {
                this.debugMode = false;
                this.debugCodeInput = '';
                alert('调试模式已关闭');
            }
            return;
        }
        
        if (this.debugMode && event.key === 's') {
            this.handleUnitCustomization();
            return;
        }
        
        if (!this.debugMode) {
            if (event.key.length === 1) {
                this.handleCodeInput(event.key);
            }
        }
    }
    
    /**
     * 处理调试代码输入
     * 检测输入是否匹配调试代码，匹配则激活调试模式
     * @param {string} key - 输入的字符
     */
    handleCodeInput(key) {
        if (!/^[a-zA-Z0-9]$/.test(key)) return;
        
        this.debugCodeInput += key;
        
        if (this.debugCodeInput.length >= this.debugCode.length) {
            if (this.debugCodeInput === this.debugCode) {
                this.debugMode = true;
                this.debugCodeInput = '';
                alert('调试模式已激活！按S键可自定义单位属性，按ESC键关闭调试模式');
            } else {
                this.debugCodeInput = '';
            }
        }
    }
    
    /**
     * 处理单位自定义
     * 打开选中单位的属性自定义界面
     */
    handleUnitCustomization() {
        if (!this.game.selectedPiece) {
            alert('请先选中一个单位！');
            return;
        }
        
        const { row, col } = this.game.selectedPiece;
        const piece = this.game.grid[row][col];
        
        if (!piece) {
            alert('选中的位置没有单位！');
            return;
        }
        
        if (this.game.mapWindowManager) {
            this.game.mapWindowManager.showDebugUnitCustomization(piece);
        }
    }
    
    /**
     * 检查调试模式是否启用
     * @returns {boolean} 调试模式状态
     */
    isEnabled() {
        return this.debugMode;
    }
    
    /**
     * 启用调试模式
     */
    enable() {
        this.debugMode = true;
    }
    
    /**
     * 禁用调试模式
     */
    disable() {
        this.debugMode = false;
        this.debugCodeInput = '';
    }
}

window.DebugManager = DebugManager;
