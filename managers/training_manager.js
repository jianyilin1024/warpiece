/**
 * TrainingManager - 单位训练/升级管理器
 * 负责处理单位训练和升级逻辑
 * 基础训练（民夫→迅捷/投掷/健壮民夫）使用训练点
 * 升级（民夫→剑兵/矛兵等）使用金币
 */
class TrainingManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.trainingWindowOpen = false;
    }

    /**
     * 训练后真实属性（与 completeTraining 使用同一份 Unit.setUnitProperties / data/units.json 数据源）。
     * 菜单描述一律由这里生成，避免手写文案与转职后的引擎属性脱节。
     */
    getTrainingStats(type) {
        try {
            if (typeof Unit === 'undefined' || typeof Unit.setUnitProperties !== 'function') return null;
            const probe = new Unit(1, 0, 0, 'civilian');
            Unit.setUnitProperties(probe, type);
            return {
                hp: probe.maxHealth != null ? probe.maxHealth : probe.health,
                atk: probe.attackPower != null ? probe.attackPower : 0,
                move: probe.moveSpeed != null ? probe.moveSpeed : 0,
                armor: probe.armor ? (Number(probe.armor.value) || 0) : 0,
                range: probe.attackRange != null ? probe.attackRange : 0
            };
        } catch (_) {
            return null;
        }
    }

    /** 生成训练按钮的统一属性描述：只写真实基础属性 + 稳定的机制说明（不写易失真/条件加成的数值）。 */
    describeTraining(type) {
        const stats = this.getTrainingStats(type);
        const notes = {
            swift_civilian: ['轻装单位'],
            thrower_civilian: ['投掷攻击'],
            strong_civilian: [],
            sword_warrior: [],
            spearman: ['楔形阵攻击伤害随移动距离提升'],
            knight_apprentice: ['需成矢型阵才可攻击'],
            armor_destroyer: ['破甲6', '灵活攻击'],
            cavalry: ['可切换近战/骑射形态'],
            axe_warrior: ['碎甲1'],
            strongman: ['冲击1'],
            shield_bearer: ['可立盾防护'],
            archer: ['远程射击'],
            crossbowman: ['破甲2', '灵活攻击'],
            knight: ['自动攻击', '冲锋'],
            healer: ['可治疗友军'],
            mage: ['魔法攻击'],
            ballista: ['大型单位', '上弦后手动瞄准发射']
        }[type] || [];
        if (!stats) return notes.join('，');
        const parts = [`生命值${stats.hp}`];
        if (stats.atk > 0) parts.push(`攻击力${stats.atk}`);
        if (stats.armor > 0) parts.push(`护甲${stats.armor}`);
        if (stats.move > 0) parts.push(`移速${stats.move}`);
        if (stats.range > 1) parts.push(`射程${stats.range}`);
        if (notes.length) parts.push(notes.join('，'));
        return parts.join('，');
    }

    /** 批量升级面板：所有按钮描述从同一真实属性/说明来源刷新（避免两套文案各自失真）。 */
    _applyBatchTrainingDescriptions(html) {
        const typeByKey = {
            'swift': 'swift_civilian', 'thrower': 'thrower_civilian', 'strong': 'strong_civilian',
            'sword': 'sword_warrior', 'spear': 'spearman', 'knight-apprentice': 'knight_apprentice',
            'armor-destroyer': 'armor_destroyer', 'cavalry': 'cavalry', 'axe': 'axe_warrior',
            'strongman': 'strongman', 'shield': 'shield_bearer', 'archer': 'archer',
            'crossbowman': 'crossbowman', 'ballista': 'ballista', 'knight': 'knight',
            'mage': 'mage', 'healer': 'healer'
        };
        return html.replace(/(<button id="batch-train-([^"]+)"[\s\S]*?<span class="btn-desc">)[^<]*(<\/span>)/g, (m, pre, key, post) => {
            const type = typeByKey[key];
            return type ? pre + this.describeTraining(type) + post : m;
        });
    }
    
    /**
     * 处理升级按键事件
     * 根据选中单位的状态显示不同的升级选项
     */
    handleTrainingKey() {
        if (!this.game.gameActive) return;
        // 排兵布阵模式没有训练营/训练系统：即使有其它入口调用也不得打开训练菜单
        if (this.game.gameMode === 'deployment') return;
        
        if (this.trainingWindowOpen) {
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            const allThrowerCivilians = this.game.selectedPieces.every(p => p.type === 'thrower_civilian');
            const allThrowerCiviliansProficiencyOk = allThrowerCivilians && this.game.selectedPieces.every(p => p.proficiency >= 2);
            
            if (allThrowerCivilians && this.game.selectedPieces.length === 4) {
                if (!allThrowerCiviliansProficiencyOk) {
                    alert('所有投掷者民夫的熟练度都需要达到2才能升级为床弩！');
                    return;
                }
                this.batchTrainToBallista();
                return;
            }
            
            if (allThrowerCivilians) {
                if (this.game.selectedPieces.length < 4) {
                    alert(`需要 4 个投掷者民夫才能升级为床弩，当前选中 ${this.game.selectedPieces.length} 个`);
                } else if (this.game.selectedPieces.length > 4) {
                    alert(`床弩升级需要恰好 4 个投掷者民夫，当前选中 ${this.game.selectedPieces.length} 个`);
                }
            }
            
            if (this.game.selectedPieces.length === 2) {
                const hasKnight = this.game.selectedPieces.some(p => p.type === 'knight');
                const hasCavalry = this.game.selectedPieces.some(p => p.type === 'cavalry');
                
                if (hasKnight && hasCavalry) {
                    this.batchTrainToElephantWarrior();
                    return;
                }
            }
            
            this.batchTrainUnits();
            return;
        }
        
        if (!this.game.selectedPiece) {
            alert('请先选中一个单位！');
            return;
        }
        
        const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
        
        if (!piece) {
            alert('选中的位置没有单位！');
            return;
        }
        
        if (piece.player !== this.game.playerManager.currentPlayerId) {
            alert('只能升级我方单位！');
            return;
        }
        
        const availableTrainings = this.getAvailableTrainings(piece);
        
        if (availableTrainings.length === 0) {
            this.showDirectTrainingSelection(piece);
            return;
        }
        
        if (availableTrainings.length === 1) {
            this.showSingleTraining(piece, availableTrainings[0]);
            return;
        }
        
        this.showMultipleTrainings(piece, availableTrainings);
    }
    
    /**
     * 获取单位可用的训练/升级选项
     * 基础训练使用训练点，升级使用金币
     * @param {Object} piece - 单位对象
     * @returns {Array} 可用训练/升级选项数组
     */
    getAvailableTrainings(piece) {
        const trainings = [];
        const gold = this.game.playerManager.getGold(this.game.playerManager.currentPlayerId);
        const trainingPoints = this.game.playerManager.getTrainingPoints(this.game.playerManager.currentPlayerId);
        
        if (piece.type === 'civilian') {
            trainings.push({
                type: 'swift_civilian',
                name: '迅捷民夫',
                cost: 1,
                costType: 'trainingPoints',
                desc: '生命值4，移速4，轻装单位',
                canAfford: trainingPoints >= 1
            });
            trainings.push({
                type: 'thrower_civilian',
                name: '投掷者民夫',
                cost: 1,
                costType: 'trainingPoints',
                desc: '生命值4，攻击力4，射程2',
                canAfford: trainingPoints >= 1
            });
            trainings.push({
                type: 'strong_civilian',
                name: '健壮民夫',
                cost: 1,
                costType: 'trainingPoints',
                desc: '生命值8，护甲2，移速2',
                canAfford: trainingPoints >= 1
            });
            trainings.push({
                type: 'sword_warrior',
                name: '剑兵',
                cost: 4,
                costType: 'gold',
                desc: '生命值8，护甲6，攻击力8',
                canAfford: gold >= 4
            });
            trainings.push({
                type: 'spearman',
                name: '矛兵',
                cost: 5,
                costType: 'gold',
                desc: '生命值8，护甲6，攻击力6+（基于移动距离）',
                canAfford: gold >= 5
            });
            trainings.push({
                type: 'knight_apprentice',
                name: '骑士学徒',
                cost: 6,
                costType: 'gold',
                desc: '生命值10，护甲4，攻击力6，移速3',
                canAfford: gold >= 6
            });
        }
        
        if (piece.type === 'swift_civilian') {
            trainings.push({
                type: 'armor_destroyer',
                name: '破甲锥手',
                cost: 2,
                costType: 'gold',
                desc: '生命值8，护甲3，攻击力6，灵活攻击',
                canAfford: gold >= 2
            });
            
            if (piece.proficiency >= 4) {
                trainings.push({
                    type: 'cavalry',
                    name: '轻骑兵',
                    cost: 10,
                    costType: 'gold',
                    desc: '生命值12，护甲3，移速6，可切换 melee/archer 形态',
                    canAfford: gold >= 10
                });
            }
        }
        
        if (piece.type === 'strong_civilian') {
            trainings.push({
                type: 'axe_warrior',
                name: '战斧兵',
                cost: 6,
                costType: 'gold',
                desc: '生命值12，护甲6，攻击力10，碎甲1',
                canAfford: gold >= 6
            });
            trainings.push({
                type: 'strongman',
                name: '大力士',
                cost: 4,
                costType: 'gold',
                desc: '生命值12，攻击力6，冲击1（被攻击单位后移一格，后方有敌军则受伤），轻装单位',
                canAfford: gold >= 4
            });
            
            if (piece.proficiency >= 2) {
                trainings.push({
                    type: 'shield_bearer',
                    name: '盾兵',
                    cost: 8,
                    costType: 'gold',
                    desc: '生命值16，护甲6，攻击力0，移速2',
                    canAfford: gold >= 8
                });
            }
        }
        
        if (piece.type === 'thrower_civilian') {
            trainings.push({
                type: 'archer',
                name: '弓箭手',
                cost: 2,
                costType: 'gold',
                desc: '生命值 6，攻击力 6，移速 2，轻装单位',
                canAfford: gold >= 2
            });
            trainings.push({
                type: 'crossbowman',
                name: '弩手',
                cost: 4,
                costType: 'gold',
                desc: '生命值 6，攻击力 6，移速 2，破甲 2，中等单位',
                canAfford: gold >= 4
            });
        }
        
        if (piece.type === 'knight_apprentice') {
            if (piece.proficiency >= 6) {
                trainings.push({
                    type: 'knight',
                    name: '骑士',
                    cost: 20,
                    costType: 'gold',
                    extraCost: { trainingPoints: 4 },
                    desc: '生命值14，护甲6，攻击力8，移速4，冲锋攻击',
                    canAfford: gold >= 20 && trainingPoints >= 4
                });
            }
            
            if (piece.proficiency >= 10) {
                trainings.push({
                    type: 'healer',
                    name: '治疗师',
                    cost: 20,
                    costType: 'gold',
                    desc: '生命值6，治疗能力，射程12',
                    canAfford: gold >= 20
                });
            }
        }
        
        for (const training of trainings) {
            training.desc = this.describeTraining(training.type);
        }
        return trainings;
    }
    
    /**
     * 显示单一训练/升级选项
     * 当只有一个选项时直接执行
     * @param {Object} piece - 单位对象
     * @param {Object} training - 训练/升级选项
     */
    showSingleTraining(piece, training) {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        if (!training.canAfford) {
            let missingMsg = '';
            if (training.costType === 'trainingPoints') {
                missingMsg = `训练点不足！需要 ${training.cost} 训练点`;
            } else {
                missingMsg = `金币不足！需要 ${training.cost} 金币`;
                if (training.extraCost && training.extraCost.trainingPoints) {
                    missingMsg += ` 和 ${training.extraCost.trainingPoints} 训练点`;
                }
            }
            alert(missingMsg);
            return;
        }
        this.completeTraining(piece, training.type, training.cost, training.costType, training.extraCost);
    }
    
    /**
     * 显示多选训练/升级窗口
     * 当有多个选项时显示选择界面
     * @param {Object} piece - 单位对象
     * @param {Array} trainings - 可用训练/升级选项数组
     */
    showMultipleTrainings(piece, trainings) {
        if (this.trainingWindowOpen) {
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        const gold = this.game.playerManager.getGold(currentPlayer);
        const trainingPoints = this.game.playerManager.getTrainingPoints(currentPlayer);
        
        this.trainingWindowOpen = true;
        
        const modal = document.createElement('div');
        modal.className = 'training-modal-overlay';
        
        const selectionWindow = document.createElement('div');
        selectionWindow.className = 'training-window';
        
        let optionsHTML = '';
        for (const training of trainings) {
            const disabled = !training.canAfford ? 'disabled' : '';
            const costLabel = training.costType === 'trainingPoints' ? '训练点' : '金币';
            let costText = `消耗${costLabel}：${training.cost}`;
            if (training.extraCost && training.extraCost.trainingPoints) {
                costText += ` + ${training.extraCost.trainingPoints}训练点`;
            }
            const notEnough = !training.canAfford ? ` (资源不足)` : '';
            optionsHTML += `
                <button class="training-btn" data-training-type="${training.type}" data-cost-type="${training.costType}" ${disabled}>
                    <span class="btn-title">${training.name}</span>
                    <span class="btn-desc">${training.desc}${notEnough}</span>
                    <span class="btn-cost">${costText}</span>
                </button>
            `;
        }
        
        selectionWindow.innerHTML = `
            <h3 class="training-title">单位训练/升级</h3>
            <p class="training-desc">当前金币：${gold}，训练点：${trainingPoints}</p>
            <div class="training-options">
                ${optionsHTML}
            </div>
            <button id="cancel-multi-training" class="training-cancel-btn">取消</button>
        `;
        
        modal.appendChild(selectionWindow);
        document.body.appendChild(modal);
        
        const closeModal = () => {
            if (modal.parentNode) {
                document.body.removeChild(modal);
            }
            this.trainingWindowOpen = false;
        };
        
        const buttons = selectionWindow.querySelectorAll('.training-btn[data-training-type]');
        buttons.forEach(btn => {
            btn.addEventListener('click', () => {
                const trainingType = btn.dataset.trainingType;
                const costType = btn.dataset.costType;
                const training = trainings.find(t => t.type === trainingType);
                if (training && training.canAfford) {
                    this.completeTraining(piece, trainingType, training.cost, costType, training.extraCost);
                    closeModal();
                }
            });
        });
        
        document.getElementById('cancel-multi-training').addEventListener('click', () => {
            closeModal();
        });
        
        const escHandler = (event) => {
            if (event.key === 'Escape') {
                closeModal();
                document.removeEventListener('keydown', escHandler);
            }
        };
        document.addEventListener('keydown', escHandler);
    }
    
    /**
     * 训练/升级是“原地变形”，不移动单位：若目标类型是轻骑兵，而单位当前站在山脉格上，
     * 变形后会变成“轻骑兵在山脉格”，违反“轻骑兵无法进入山脉格”。
     * 与 MovementManager.isCavalryMountainBlocked 同一判定；必须在扣金币/训练点之前调用，
     * 被拒时保持原兵种、金币、训练点完全不变。
     *
     * @param {Object|Array} pieces - 待训练单位（单个或数组）
     * @param {string} targetType - 训练后的兵种类型
     * @returns {boolean} true 表示应拒绝（存在会落到山脉格的轻骑兵目标）
     */
    _hasCavalryMountainBlockedPiece(pieces, targetType) {
        if (targetType !== 'cavalry') return false;
        const list = Array.isArray(pieces) ? pieces : [pieces];
        const blockedAt = (piece) => {
            if (!piece) return false;
            if (typeof this.game._isCavalryMountainBlockedAt === 'function') {
                return this.game._isCavalryMountainBlockedAt('cavalry', piece.row, piece.col);
            }
            const gm = this.game.gridManager;
            const cell = gm && typeof gm.getCellData === 'function'
                ? gm.getCellData(piece.row, piece.col)
                : ((this.game.cellData && this.game.cellData[piece.row] && this.game.cellData[piece.row][piece.col]) || null);
            const mm = this.game.movementManager;
            if (mm && typeof mm.isCavalryMountainBlocked === 'function') {
                return mm.isCavalryMountainBlocked({ type: 'cavalry' }, cell);
            }
            return !!(cell && cell.terrainType === 'mountain');
        };
        return list.some(blockedAt);
    }

    /**
     * 完成训练/升级
     * 消耗资源，转换单位类型，更新显示
     * @param {Object} piece - 单位对象
     * @param {string} trainingType - 目标类型
     * @param {number} cost - 消耗数量
     * @param {string} costType - 消耗类型 ('gold' 或 'trainingPoints')
     * @param {Object} extraCost - 额外消耗 { trainingPoints: number }
     */
    completeTraining(piece, trainingType, cost, costType = 'gold', extraCost = null) {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        // 轻骑兵不能进入山脉格：训练为轻骑兵是原地变形，目标格为山脉时在扣费前整次拒绝
        if (this._hasCavalryMountainBlockedPiece(piece, trainingType)) {
            alert('轻骑兵无法进入山脉格：不能在山脉格上把单位训练为轻骑兵！');
            return;
        }
        
        if (costType === 'trainingPoints') {
            if (!this.game.playerManager.consumeTrainingPoints(currentPlayer, cost)) {
                alert(`训练点不足！需要 ${cost} 训练点`);
                return;
            }
        } else {
            if (!this.game.playerManager.consumeGold(currentPlayer, cost)) {
                alert(`金币不足！需要 ${cost} 金币`);
                return;
            }
        }
        
        if (extraCost && extraCost.trainingPoints) {
            if (!this.game.playerManager.consumeTrainingPoints(currentPlayer, extraCost.trainingPoints)) {
                if (costType === 'gold') {
                    this.game.playerManager.addGold(currentPlayer, cost);
                }
                alert(`训练点不足！需要 ${extraCost.trainingPoints} 训练点`);
                return;
            }
        }
        
        piece.type = trainingType;
        Unit.setUnitProperties(piece, trainingType);
        
        this.updatePieceDisplay(piece);
        
        setTimeout(() => {
            this.game.formationManager.clearFormationStatus();
            this.game.formationManager.checkWedgeFormations(this.game.playerManager.currentPlayerId);
            this.game.formationManager.checkAllHexagramFormations();
            this.game.throwerManager.checkThrowerFormations();
        }, 0);
        
        this.game.updateGameInfo();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        const typeNames = {
            'swift_civilian': '迅捷民夫',
            'thrower_civilian': '投掷者民夫',
            'strong_civilian': '健壮民夫',
            'axe_warrior': '战斧兵',
            'armor_destroyer': '破甲锥手',
            'sword_warrior': '剑兵',
            'spearman': '矛兵',
            'strongman': '大力士',
            'shield_bearer': '盾兵',
            'archer': '弓箭手',
            'crossbowman': '弩手',
            'cavalry': '轻骑兵',
            'knight_apprentice': '骑士学徒',
            'knight': '骑士',
            'mage': '魔法师',
            'healer': '治疗师',
            'ballista': '床弩'
        };
        
        const costLabel = costType === 'trainingPoints' ? '训练点' : '金币';
        let costMsg = `消耗${cost}${costLabel}`;
        if (extraCost && extraCost.trainingPoints) {
            costMsg += ` 和 ${extraCost.trainingPoints}训练点`;
        }
        alert(`单位已成功训练/升级为${typeNames[trainingType]}！${costMsg}。`);
    }
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    /**
     * 批量升级单位
     * 对选中的多个单位进行统一升级
     */
    batchTrainUnits() {
        if (this.game.selectedPieces.length === 0) {
            alert('请先选择要升级的单位！');
            return;
        }
        
        this.showBatchTrainingSelection();
    }
    
    /**
     * 显示批量升级选择窗口
     * 根据选中单位的类型显示对应的升级选项
     */
    showBatchTrainingSelection() {
        if (this.trainingWindowOpen) {
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        this.trainingWindowOpen = true;
        
        const modal = document.createElement('div');
        modal.className = 'training-modal-overlay';
        
        const selectionWindow = document.createElement('div');
        selectionWindow.className = 'training-window';
        
        const gold = this.game.playerManager.getGold(currentPlayer);
        const trainingPoints = this.game.playerManager.getTrainingPoints(currentPlayer);
        const selectedCount = this.game.selectedPieces.length;
        
        let optionsHTML = '';
        let title = '批量升级单位选择';
        
        const allCivilians = this.game.selectedPieces.every(p => p.type === 'civilian');
        const allSwiftCivilians = this.game.selectedPieces.every(p => p.type === 'swift_civilian');
        const allStrongCivilians = this.game.selectedPieces.every(p => p.type === 'strong_civilian');
        const allThrowerCivilians = this.game.selectedPieces.every(p => p.type === 'thrower_civilian');
        const allKnightApprentices = this.game.selectedPieces.every(p => p.type === 'knight_apprentice');
        
        if (allCivilians) {
            title = '批量升级民夫';
            optionsHTML = `
                <div class="training-section">
                    <h4>基础训练（消耗训练点）</h4>
                    <div class="training-options">
                        <button id="batch-train-swift" class="training-btn" ${trainingPoints < selectedCount ? 'disabled' : ''}>
                            <span class="btn-title">迅捷民夫</span>
                            <span class="btn-desc">生命值 6，攻击力 8，移速 5</span>
                            <span class="btn-cost">消耗训练点：${selectedCount}</span>
                        </button>
                        <button id="batch-train-thrower" class="training-btn" ${trainingPoints < selectedCount ? 'disabled' : ''}>
                            <span class="btn-title">投掷者民夫</span>
                            <span class="btn-desc">生命值 6，攻击力 6，移速 2</span>
                            <span class="btn-cost">消耗训练点：${selectedCount}</span>
                        </button>
                        <button id="batch-train-strong" class="training-btn" ${trainingPoints < selectedCount ? 'disabled' : ''}>
                            <span class="btn-title">健壮民夫</span>
                            <span class="btn-desc">生命值 12，攻击力 10，移速 3</span>
                            <span class="btn-cost">消耗训练点：${selectedCount}</span>
                        </button>
                    </div>
                </div>
                <div class="training-section">
                    <h4>战斗升级（消耗金币）</h4>
                    <div class="training-options">
                        <button id="batch-train-sword" class="training-btn" ${gold < 4 * selectedCount ? 'disabled' : ''}>
                            <span class="btn-title">剑兵</span>
                            <span class="btn-desc">生命值 8，攻击力 8，护甲 3</span>
                            <span class="btn-cost">消耗金币：${4 * selectedCount}</span>
                        </button>
                        <button id="batch-train-spear" class="training-btn" ${gold < 5 * selectedCount ? 'disabled' : ''}>
                            <span class="btn-title">矛兵</span>
                            <span class="btn-desc">生命值 10，攻击力 6，护甲 3</span>
                            <span class="btn-cost">消耗金币：${5 * selectedCount}</span>
                        </button>
                        <button id="batch-train-knight-apprentice" class="training-btn" ${gold < 6 * selectedCount ? 'disabled' : ''}>
                            <span class="btn-title">骑士学徒</span>
                            <span class="btn-desc">生命值 10，攻击力 6，护甲 4</span>
                            <span class="btn-cost">消耗金币：${6 * selectedCount}</span>
                        </button>
                    </div>
                </div>
            `;
        } else if (allSwiftCivilians) {
            title = '批量升级迅捷民夫';
            optionsHTML = `
                <div class="training-options">
                    <button id="batch-train-armor-destroyer" class="training-btn" ${gold < 2 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">破甲锥手</span>
                        <span class="btn-desc">生命值 6，攻击力 6，破甲 6</span>
                        <span class="btn-cost">消耗金币：${2 * selectedCount}</span>
                    </button>
                    <button id="batch-train-cavalry" class="training-btn" ${gold < 10 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">轻骑兵</span>
                        <span class="btn-desc">生命值 12，攻击力 8，移速 6</span>
                        <span class="btn-cost">消耗金币：${10 * selectedCount}</span>
                    </button>
                </div>
            `;
        } else if (allStrongCivilians) {
            title = '批量升级健壮民夫';
            optionsHTML = `
                <div class="training-options">
                    <button id="batch-train-axe" class="training-btn" ${gold < 6 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">战斧兵</span>
                        <span class="btn-desc">生命值 12，攻击力 10，护甲 6</span>
                        <span class="btn-cost">消耗金币：${6 * selectedCount}</span>
                    </button>
                    <button id="batch-train-strongman" class="training-btn" ${gold < 4 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">大力士</span>
                        <span class="btn-desc">生命值 12，攻击力 6，冲击 1</span>
                        <span class="btn-cost">消耗金币：${4 * selectedCount}</span>
                    </button>
                    <button id="batch-train-shield" class="training-btn" ${gold < 8 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">盾兵</span>
                        <span class="btn-desc">生命值 16，攻击力 6，护甲 6</span>
                        <span class="btn-cost">消耗金币：${8 * selectedCount}</span>
                    </button>
                </div>
            `;
        } else if (allThrowerCivilians) {
            title = '批量升级投掷者民夫';
            const ballistaCost = 32;
            optionsHTML = `
                <div class="training-options">
                    <button id="batch-train-archer" class="training-btn archer-btn" ${gold < 2 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">弓箭手</span>
                        <span class="btn-desc">生命值 6，攻击力 6，移速 3</span>
                        <span class="btn-cost">消耗金币：${2 * selectedCount}</span>
                    </button>
                    <button id="batch-train-crossbowman" class="training-btn crossbowman-btn" ${gold < 4 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">弩手</span>
                        <span class="btn-desc">生命值 6，攻击力 6，破甲 2</span>
                        <span class="btn-cost">消耗金币：${4 * selectedCount}</span>
                    </button>
                </div>
                ${selectedCount === 4 ? `
                <div class="training-section">
                    <h4>特殊升级</h4>
                    <button id="batch-train-ballista" class="training-btn" ${gold < ballistaCost ? 'disabled' : ''}>
                        <span class="btn-title">床弩</span>
                        <span class="btn-desc">将4个投掷者合并为床弩</span>
                        <span class="btn-cost">消耗金币：${ballistaCost}</span>
                    </button>
                </div>
                ` : ''}
            `;
        } else if (allKnightApprentices) {
            title = '批量升级骑士学徒';
            optionsHTML = `
                <div class="training-options">
                    <button id="batch-train-knight" class="training-btn" ${gold < 20 * selectedCount || trainingPoints < 4 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">骑士</span>
                        <span class="btn-desc">生命值 14，攻击力 8，护甲 6</span>
                        <span class="btn-cost">消耗金币：${20 * selectedCount}，训练点：${4 * selectedCount}</span>
                    </button>
                    <button id="batch-train-mage" class="training-btn" ${gold < 20 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">魔法师</span>
                        <span class="btn-desc">生命值 6，攻击力 8，射程 20</span>
                        <span class="btn-cost">消耗金币：${20 * selectedCount}</span>
                    </button>
                    <button id="batch-train-healer" class="training-btn" ${gold < 20 * selectedCount ? 'disabled' : ''}>
                        <span class="btn-title">治疗师</span>
                        <span class="btn-desc">生命值 6，攻击力 6，射程 12</span>
                        <span class="btn-cost">消耗金币：${20 * selectedCount}</span>
                    </button>
                </div>
            `;
        } else {
            optionsHTML = `<p class="training-desc">选中的单位类型不一致，无法批量升级。</p>`;
        }
        
        // 所有批量按钮描述统一由真实属性生成（与单选/训练后详情同源）
        optionsHTML = this._applyBatchTrainingDescriptions(optionsHTML);
        selectionWindow.innerHTML = `
            <h3 class="training-title">${title}</h3>
            <p class="training-desc">已选中${selectedCount}个单位</p>
            <p class="training-desc">当前金币：${gold}，训练点：${trainingPoints}</p>
            ${optionsHTML}
            <button id="batch-cancel-training" class="training-cancel-btn">取消</button>
        `;
        
        modal.appendChild(selectionWindow);
        document.body.appendChild(modal);
        
        const closeModal = () => {
            if (modal.parentNode) {
                document.body.removeChild(modal);
            }
            this.trainingWindowOpen = false;
        };
        
        const addButtonListener = (id, targetType, cost, costType = 'gold', extraCost = null) => {
            const btn = document.getElementById(id);
            if (btn) {
                btn.addEventListener('click', () => {
                    this.executeBatchTrainingWithType(targetType, cost, costType, extraCost);
                    closeModal();
                });
            }
        };
        
        addButtonListener('batch-train-swift', 'swift_civilian', 1, 'trainingPoints');
        addButtonListener('batch-train-thrower', 'thrower_civilian', 1, 'trainingPoints');
        addButtonListener('batch-train-strong', 'strong_civilian', 1, 'trainingPoints');
        addButtonListener('batch-train-sword', 'sword_warrior', 4, 'gold');
        addButtonListener('batch-train-spear', 'spearman', 5, 'gold');
        addButtonListener('batch-train-knight-apprentice', 'knight_apprentice', 6, 'gold');
        addButtonListener('batch-train-armor-destroyer', 'armor_destroyer', 2, 'gold');
        addButtonListener('batch-train-cavalry', 'cavalry', 10, 'gold');
        addButtonListener('batch-train-axe', 'axe_warrior', 6, 'gold');
        addButtonListener('batch-train-strongman', 'strongman', 4, 'gold');
        addButtonListener('batch-train-shield', 'shield_bearer', 8, 'gold');
        addButtonListener('batch-train-archer', 'archer', 2, 'gold');
        addButtonListener('batch-train-crossbowman', 'crossbowman', 4, 'gold');
        addButtonListener('batch-train-knight', 'knight', 20, 'gold', { trainingPoints: 4 });
        addButtonListener('batch-train-mage', 'mage', 20, 'gold');
        addButtonListener('batch-train-healer', 'healer', 20, 'gold');
        
        const ballistaBtn = document.getElementById('batch-train-ballista');
        if (ballistaBtn) {
            ballistaBtn.addEventListener('click', () => {
                closeModal();
                this.batchTrainToBallista();
            });
        }
        
        document.getElementById('batch-cancel-training').addEventListener('click', () => {
            closeModal();
        });
        
        const escHandler = (event) => {
            if (event.key === 'Escape') {
                closeModal();
                document.removeEventListener('keydown', escHandler);
            }
        };
        document.addEventListener('keydown', escHandler);
    }
    
    /**
     * 执行批量升级
     * 将选中的所有单位升级为指定类型
     * @param {string} targetType - 目标升级类型
     * @param {number} costPerUnit - 每个单位消耗的金币
     */
    executeBatchTraining(targetType, costPerUnit, costType = 'gold') {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        // 轻骑兵不能进入山脉格：所选单位中任一目标格为山脉 → 整批拒绝（不扣费、不变形）
        if (this._hasCavalryMountainBlockedPiece(this.game.selectedPieces, targetType)) {
            alert('轻骑兵无法进入山脉格：所选单位中有单位位于山脉格，无法训练为轻骑兵！');
            return;
        }
        
        const totalCost = costPerUnit * this.game.selectedPieces.length;
        
        if (costType === 'trainingPoints') {
            if (!this.game.playerManager.consumeTrainingPoints(currentPlayer, totalCost)) {
                alert(`训练点不足！需要 ${totalCost} 训练点`);
                return;
            }
        } else {
            if (!this.game.playerManager.consumeGold(currentPlayer, totalCost)) {
                alert(`金币不足！需要 ${totalCost} 金币`);
                return;
            }
        }
        
        for (const piece of this.game.selectedPieces) {
            piece.type = targetType;
            Unit.setUnitProperties(piece, targetType);
            this.updatePieceDisplay(piece);
        }
        
        this.game.updateGameInfo();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        const typeNames = {
            'swift_civilian': '迅捷民夫',
            'thrower_civilian': '投掷者民夫',
            'strong_civilian': '健壮民夫',
            'sword_warrior': '剑兵',
            'spearman': '矛兵',
            'knight_apprentice': '骑士学徒',
            'armor_destroyer': '破甲锥手',
            'cavalry': '轻骑兵',
            'axe_warrior': '战斧兵',
            'strongman': '大力士',
            'shield_bearer': '盾兵',
            'archer': '弓箭手',
            'crossbowman': '弩手',
            'knight': '骑士',
            'mage': '魔法师',
            'healer': '治疗师'
        };
        
        const costLabel = costType === 'trainingPoints' ? '训练点' : '金币';
        alert(`已将${this.game.selectedPieces.length}个单位升级为${typeNames[targetType]}！消耗${totalCost}${costLabel}。`);
        
        this.game.selectedPieces = [];
    }
    
    executeBatchTrainingWithType(targetType, costPerUnit, costType = 'gold', extraCost = null) {
        // 轻骑兵不能进入山脉格：所选单位中任一目标格为山脉 → 整批拒绝（在扣金币/训练点之前）
        if (this._hasCavalryMountainBlockedPiece(this.game.selectedPieces, targetType)) {
            alert('轻骑兵无法进入山脉格：所选单位中有单位位于山脉格，无法训练为轻骑兵！');
            return;
        }
        
        const totalCost = costPerUnit * this.game.selectedPieces.length;
        
        if (costType === 'trainingPoints') {
            if (!this.game.playerManager.consumeTrainingPoints(this.game.playerManager.currentPlayerId, totalCost)) {
                alert(`训练点不足！需要 ${totalCost} 训练点`);
                return;
            }
        } else {
            if (!this.game.playerManager.consumeGold(this.game.playerManager.currentPlayerId, totalCost)) {
                alert(`金币不足！需要 ${totalCost} 金币`);
                return;
            }
        }
        
        if (extraCost && extraCost.trainingPoints) {
            const totalExtraCost = extraCost.trainingPoints * this.game.selectedPieces.length;
            if (!this.game.playerManager.consumeTrainingPoints(this.game.playerManager.currentPlayerId, totalExtraCost)) {
                if (costType === 'gold') {
                    this.game.playerManager.addGold(this.game.playerManager.currentPlayerId, totalCost);
                }
                alert(`训练点不足！需要 ${totalExtraCost} 训练点`);
                return;
            }
        }
        
        for (const piece of this.game.selectedPieces) {
            piece.type = targetType;
            Unit.setUnitProperties(piece, targetType);
            this.updatePieceDisplay(piece);
        }
        
        this.game.updateGameInfo();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        const typeNames = {
            'swift_civilian': '迅捷民夫',
            'thrower_civilian': '投掷者民夫',
            'strong_civilian': '健壮民夫',
            'sword_warrior': '剑兵',
            'spearman': '矛兵',
            'knight_apprentice': '骑士学徒',
            'armor_destroyer': '破甲锥手',
            'cavalry': '轻骑兵',
            'axe_warrior': '战斧兵',
            'strongman': '大力士',
            'shield_bearer': '盾兵',
            'archer': '弓箭手',
            'crossbowman': '弩手',
            'knight': '骑士',
            'mage': '魔法师',
            'healer': '治疗师'
        };
        
        let costText = costType === 'trainingPoints' ? `${totalCost}训练点` : `${totalCost}金币`;
        if (extraCost && extraCost.trainingPoints) {
            costText += `，${extraCost.trainingPoints * this.game.selectedPieces.length}训练点`;
        }
        
        alert(`已将${this.game.selectedPieces.length}个单位升级为${typeNames[targetType]}！消耗${costText}。`);
        
        this.game.selectedPieces = [];
    }
    
    /**
     * 批量升级床弩
     * 将4个投掷者民夫合并升级为一个床弩
     */
    batchTrainToBallista() {
        if (this.game.selectedPieces.length !== 4) {
            alert('床弩升级需要恰好4个投掷者民夫！');
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        const cost = 24;
        if (!this.game.playerManager.consumeGold(currentPlayer, cost)) {
            alert(`金币不足！需要 ${cost} 金币`);
            return;
        }
        
        const positions = this.game.selectedPieces.map(p => ({ row: p.row, col: p.col }));
        
        const centerRow = Math.round(positions.reduce((sum, p) => sum + p.row, 0) / 4);
        const centerCol = Math.round(positions.reduce((sum, p) => sum + p.col, 0) / 4);
        
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                const r = centerRow + dr;
                const c = centerCol + dc;
                if (r < 0 || r >= this.game.gridSizeY || c < 0 || c >= this.game.gridSizeX) {
                    alert('床弩位置超出地图边界！');
                    this.game.playerManager.addGold(this.game.playerManager.currentPlayerId, cost);
                    return;
                }
            }
        }
        
        for (const piece of this.game.selectedPieces) {
            this.game.removePieceFromLayer(piece.row, piece.col);
            this.game.grid[piece.row][piece.col] = null;
            if (this.game.unitRegistry) {
                this.game.unitRegistry.remove(piece);
            } else {
                const index = this.game.pieces.indexOf(piece);
                if (index > -1) {
                    this.game.pieces.splice(index, 1);
                }
            }
        }
        
        const ballista = new Unit(
            this.game.playerManager.currentPlayerId,
            centerRow,
            centerCol,
            'ballista'
        );
        
        ballista.id = `ballista_${Date.now()}`;
        ballista.health = 20;
        ballista.maxHealth = 20;
        ballista.attackPower = 20;
        ballista.range = 15;
        ballista.attackCooldown = 0;
        ballista.maxAttackCooldown = 3;
        ballista.size = 3;
        ballista.direction = this.game.playerManager.currentPlayerId === 1 ? 'right' : 'left';
        
        Unit.setUnitProperties(ballista, 'ballista');
        
        ballista.occupiedCells = this.game.ballistaManager.calculateOccupiedCells(centerRow, centerCol, ballista.direction);
        
        for (const cell of ballista.occupiedCells) {
            this.game.grid[cell.row][cell.col] = ballista;
        }
        if (this.game.unitRegistry) {
            this.game.unitRegistry.add(ballista);
        } else {
            this.game.pieces.push(ballista);
            if (this.game.aliveUnits) {
                this.game.aliveUnits.add(ballista);
            }
        }
        this.game.playerManager.players[ballista.player].units.push(ballista);
        
        this.game.renderPiece(centerRow, centerCol, ballista.player, ballista.id);
        
        this.game.selectedPieces = [];
        this.game.selectedPiece = null;
        this.game.updateGameInfo();
        
        alert('床弩升级完成！消耗24金币。');
    }
    
    /**
     * 批量升级象兵
     * 将1个骑士和1个轻骑兵合并升级为一个象兵
     */
    batchTrainToElephantWarrior() {
        if (this.game.selectedPieces.length !== 2) {
            alert('象兵升级需要恰好1个骑士和1个轻骑兵！');
            return;
        }
        
        const hasKnight = this.game.selectedPieces.some(p => p.type === 'knight');
        const hasCavalry = this.game.selectedPieces.some(p => p.type === 'cavalry');
        
        if (!hasKnight || !hasCavalry) {
            alert('象兵升级需要1个骑士和1个轻骑兵！');
            return;
        }

        const knightUpgrade = this.game.selectedPieces.find(p => p.type === 'knight');
        const cavalryUpgrade = this.game.selectedPieces.find(p => p.type === 'cavalry');
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        if (knightUpgrade.player !== currentPlayer || cavalryUpgrade.player !== currentPlayer) {
            alert('只能升级我方单位！');
            return;
        }
        const player = this.game.playerManager.players[currentPlayer];
        if (player && player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法升级单位！');
            return;
        }
        
        const cost = 48;
        if (this.game.playerManager.getGold(currentPlayer) < cost) {
            alert(`金币不足！需要 ${cost} 金币`);
            return;
        }
        
        const positions = this.game.selectedPieces.map(p => ({ row: p.row, col: p.col }));
        
        const knight = knightUpgrade;
        const cavalry = cavalryUpgrade;
        
        const targetRow = knight.row;
        const targetCol = knight.col;
        
        const direction = knight.direction || 'right';
        const occupiedCells = this.game.elephantWarriorManager.calculateOccupiedCells(targetRow, targetCol, direction);
        
        for (const cell of occupiedCells) {
            if (cell.row < 0 || cell.row >= this.game.gridSizeY || cell.col < 0 || cell.col >= this.game.gridSizeX) {
                alert('象兵位置超出地图边界！');
                return;
            }
        }
        // 两格互斥：材料自身会先移除；其它存活单位占用锚点/朝向任一格 → 整次拒绝
        // （不覆盖/不推挤；此前在扣金币之前校验，被拒时金币不变）
        const materialSet = new Set(this.game.selectedPieces);
        for (const cell of occupiedCells) {
            const occ = this.game.grid[cell.row] && this.game.grid[cell.row][cell.col];
            if (occ && !occ.isDead && !materialSet.has(occ)) {
                alert('象兵的第二格被其他单位占用，无法合成！');
                return;
            }
        }
        if (!this.game.playerManager.consumeGold(currentPlayer, cost)) {
            alert(`金币不足！需要 ${cost} 金币`);
            return;
        }
        
        for (const piece of this.game.selectedPieces) {
            // 材料也要从玩家 units 列表移除，否则会留下幽灵单位
            const ownerUnits = this.game.playerManager.players[piece.player] && this.game.playerManager.players[piece.player].units;
            if (Array.isArray(ownerUnits)) {
                const ui = ownerUnits.indexOf(piece);
                if (ui > -1) ownerUnits.splice(ui, 1);
            }
            this.game.removePieceFromLayer(piece.row, piece.col);
            this.game.grid[piece.row][piece.col] = null;
            if (this.game.unitRegistry) {
                this.game.unitRegistry.remove(piece);
            } else {
                const index = this.game.pieces.indexOf(piece);
                if (index > -1) {
                    this.game.pieces.splice(index, 1);
                }
            }
        }
        
        const elephantWarrior = new Unit(
            this.game.playerManager.currentPlayerId,
            targetRow,
            targetCol,
            'elephant_warrior'
        );
        
        elephantWarrior.id = `elephant_warrior_${Date.now()}`;
        elephantWarrior.name = this.game.nameManager.generateUniqueName();
        elephantWarrior.health = 32;
        elephantWarrior.maxHealth = 32;
        elephantWarrior.attackPower = 8;
        elephantWarrior.range = 16;
        elephantWarrior.speed = 4;
        elephantWarrior.armor = { value: 7, durability: 10 };
        elephantWarrior.armorType = 'heavy';
        elephantWarrior.elephantHasAttackedThisTurn = false;
        elephantWarrior.elephantHasRangedAttackedThisTurn = false;
        
        // ★ 注意顺序：setUnitProperties 对多格单位会把 occupiedCells 清空、direction 重置为 'right'
        //   （构造期“占位由各自经理计算”的占位符）。必须先 setUnitProperties，再写回两格占位与朝向，
        //   否则合成出的象兵 occupiedCells=[] / direction=right：移动时 clearGridCells/setGridCells
        //   无法清旧格、也无法占住头部格（旧代码就是这个顺序 bug）。
        Unit.setUnitProperties(elephantWarrior, 'elephant_warrior');
        elephantWarrior.direction = direction;
        elephantWarrior.occupiedCells = occupiedCells;
        
        for (const cell of occupiedCells) {
            this.game.grid[cell.row][cell.col] = elephantWarrior;
        }
        if (this.game.unitRegistry) {
            this.game.unitRegistry.add(elephantWarrior);
        } else {
            this.game.pieces.push(elephantWarrior);
            if (this.game.aliveUnits) {
                this.game.aliveUnits.add(elephantWarrior);
            }
        }
        this.game.playerManager.players[elephantWarrior.player].units.push(elephantWarrior);
        
        this.game.renderPiece(targetRow, targetCol, elephantWarrior.player, elephantWarrior.id);
        
        this.game.selectedPieces = [];
        this.game.selectedPiece = null;
        this.game.updateGameInfo();
        
        alert('象兵升级完成！消耗48金币。');
    }
    
    /**
     * 显示直接训练选择
     * 当没有可用训练选项时显示基础训练界面
     * @param {Object} piece - 单位对象
     */
    showDirectTrainingSelection(piece) {
        if (this.trainingWindowOpen) {
            return;
        }
        
        this.trainingWindowOpen = true;
        
        const modal = document.createElement('div');
        modal.className = 'training-modal-overlay';
        
        const selectionWindow = document.createElement('div');
        selectionWindow.className = 'training-window';
        
        selectionWindow.innerHTML = `
            <h3 class="training-title">训练单位</h3>
            <p class="training-desc">当前单位：${this.getUnitTypeName(piece.type)}</p>
            <p class="training-desc">熟练值：${piece.proficiency}</p>
            <p class="training-desc">当前没有可用的训练选项</p>
            <button id="close-direct-training" class="training-cancel-btn">关闭</button>
        `;
        
        modal.appendChild(selectionWindow);
        document.body.appendChild(modal);
        
        const closeModal = () => {
            if (modal.parentNode) {
                document.body.removeChild(modal);
            }
            this.trainingWindowOpen = false;
        };
        
        document.getElementById('close-direct-training').addEventListener('click', () => {
            closeModal();
        });
        
        const escHandler = (event) => {
            if (event.key === 'Escape') {
                closeModal();
                document.removeEventListener('keydown', escHandler);
            }
        };
        document.addEventListener('keydown', escHandler);
    }
    
    /**
     * 获取单位类型的中文名称
     * @param {string} type - 单位类型
     * @returns {string} 中文名称
     */
    getUnitTypeName(type) {
        const typeNames = {
            'civilian': '民夫',
            'swift_civilian': '敏捷民夫',
            'strong_civilian': '强壮民夫',
            'thrower_civilian': '投掷者民夫',
            'sword_warrior': '剑兵',
            'spearman': '长矛兵',
            'axe_warrior': '战斧兵',
            'armor_destroyer': '破甲锥手',
            'strongman': '大力士',
            'shield_bearer': '盾兵',
            'archer': '弓箭手',
            'crossbowman': '弩手',
            'cavalry': '轻骑兵',
            'knight_apprentice': '骑士学徒',
            'knight': '骑士',
            'mage': '魔法师',
            'healer': '治疗师',
            'ballista': '床弩'
        };
        return typeNames[type] || type;
    }
    
    /**
     * 更新单位显示
     * 刷新单位在地图上的显示
     * @param {Object} piece - 单位对象
     */
    updatePieceDisplay(piece) {
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        if (!pieceElement) {
            this.game.renderPiece(piece.row, piece.col, piece.player, piece.id);
            return;
        }
        
        pieceElement.className = `piece player${piece.player} ${piece.type}`;
        
        this.game.overlayManager.applyPieceOverlay(pieceElement, piece, piece.player);
        
        if (piece.armor && piece.armor.durability > 0 && 
            (piece.type === 'civilian' || piece.type === 'strong_civilian' || 
             piece.type === 'swift_civilian' || piece.type === 'thrower_civilian')) {
            pieceElement.classList.add('armored');
        }
        
        this.game.updateHealthBar(pieceElement, piece);
    }
}

window.TrainingManager = TrainingManager;
