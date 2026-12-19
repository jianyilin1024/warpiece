/**
 * ResourceLoader - 资源加载器
 * 负责加载游戏所需的所有资源，包括图片和名字列表
 * 提供加载进度回调功能
 */
class ResourceLoader {
    constructor() {
        this.images = new Map();
        this.nameList = null;
        this.totalResources = 0;
        this.loadedResources = 0;
        this.onProgressCallback = null;
    }
    
    /**
     * 设置进度回调函数
     * @param {Function} callback - 回调函数，接收(text, progress)参数
     */
    setProgressCallback(callback) {
        this.onProgressCallback = callback;
    }
    
    /**
     * 更新加载进度
     * @param {string} text - 进度文本描述
     * @param {number} progress - 进度百分比(0-100)
     */
    updateProgress(text, progress) {
        if (this.onProgressCallback) {
            this.onProgressCallback(text, progress);
        }
    }
    
    /**
     * 获取需要加载的图片列表
     * @returns {string[]} 图片路径数组
     */
    getImageList() {
        return [
            'images/grids/grass_grid.png',
            'images/grids/grass_grid_2.png',
            'images/grids/grass_grid_3.png',
            'images/player_1_civilian.png',
            'images/player_2_civilian.png',
            'images/player_1_strong_civilian.png',
            'images/player_2_strong_civilian.png',
            'images/player_1_swift_civilian.png',
            'images/player_2_swift_civilian.png',
            'images/player_1_unit.png',
            'images/player_2_unit.png',
            'images/player_1_thrower_flash/player_1_thrower_1.png',
            'images/player_1_thrower_flash/player_1_thrower_2.png',
            'images/player_1_thrower_flash/player_1_thrower_3.png',
            'images/player_1_thrower_flash/player_1_thrower_4.png',
            'images/player_1_thrower_flash/player_1_thrower_5.png',
            'images/player_1_thrower_flash/player_1_thrower_6.png',
            'images/player_2_thrower_flash/player_2_thrower_1.png',
            'images/player_2_thrower_flash/player_2_thrower_2.png',
            'images/player_2_thrower_flash/player_2_thrower_3.png',
            'images/player_2_thrower_flash/player_2_thrower_4.png',
            'images/player_2_thrower_flash/player_2_thrower_5.png',
            'images/player_2_thrower_flash/player_2_thrower_6.png',
            'images/civilian_armor.png',
            'images/civilian_weapon.png',
            'images/thrower_weapon.png',
            'images/armor and weapon/armor.png',
            'images/armor and weapon/sword.png',
            'images/armor and weapon/axe.png',
            'images/armor and weapon/ArmorDestroyer.png',
            'images/armor and weapon/spear.png',
            'images/armor and weapon/flagstaff.png'
        ];
    }
    
    /**
     * 加载所有资源
     * 包括名字列表和所有图片资源
     * @returns {Promise<Object>} 包含images和nameList的对象
     */
    async loadAll() {
        const imageList = this.getImageList();
        this.totalResources = imageList.length + 1;
        
        this.updateProgress('正在加载名字列表...', 0);
        // 名字表与图片并行请求：此前先 await 名字列表再发图片请求，等于白等一个 RTT
        const namesPromise = this.loadNames().then(() => {
            this.loadedResources++;
        });
        
        const imagePromises = imageList.map((src, index) => {
            return this.loadImage(src).then(() => {
                this.loadedResources++;
                const progress = Math.floor((this.loadedResources / this.totalResources) * 100);
                this.updateProgress(`正在加载图片资源 (${this.loadedResources}/${this.totalResources})...`, progress);
            });
        });
        
        await Promise.all([namesPromise, ...imagePromises]);
        this.updateProgress('资源加载完成!', 100);
        
        return {
            images: this.images,
            nameList: this.nameList
        };
    }
    
    /**
     * 加载单张图片
     * @param {string} src - 图片路径
     * @returns {Promise<HTMLImageElement|null>} 加载完成的图片对象，失败返回null
     */
    loadImage(src) {
        return new Promise((resolve, reject) => {
            if (this.images.has(src)) {
                resolve(this.images.get(src));
                return;
            }
            
            const img = new Image();
            img.onload = () => {
                this.images.set(src, img);
                resolve(img);
            };
            img.onerror = () => {
                console.warn(`图片加载失败: ${src}`);
                resolve(null);
            };
            img.src = src;
        });
    }
    
    /**
     * 加载名字列表
     * 从names.txt文件加载并解析名字列表
     */
    async loadNames() {
        try {
            const response = await fetch('/api/names');
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            const data = await response.json();
            this.nameList = data;
        } catch (error) {
            console.error('从服务器加载名字列表失败，使用默认列表:', error);
            this.nameList = this.getDefaultNameList();
        }
    }
    
    
    /**
     * 获取默认名字列表
     * 当名字文件加载失败时使用
     * @returns {Object} 默认名字列表对象
     */
    getDefaultNameList() {
        return {
            male: ['John', 'James', 'William', 'Thomas', 'Charles'],
            female: ['Mary', 'Elizabeth', 'Sarah', 'Anne', 'Jane'],
            family: ['Smith', 'Johnson', 'Williams', 'Brown', 'Jones']
        };
    }
    
    /**
     * 获取已加载的图片
     * @param {string} src - 图片路径
     * @returns {HTMLImageElement|undefined} 图片对象
     */
    getImage(src) {
        return this.images.get(src);
    }
    
    /**
     * 检查图片是否已加载
     * @param {string} src - 图片路径
     * @returns {boolean} 图片是否已加载
     */
    isImageLoaded(src) {
        return this.images.has(src);
    }
}

window.ResourceLoader = ResourceLoader;
