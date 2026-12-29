class KnightApprenticeManager extends UnitManager {
    showAttackIndicators(piece) {
        return this.renderKnightIndicators(piece, false);
    }

    showAttackIndicatorsWithoutClear(piece) {
        return this.renderKnightIndicators(piece, true);
    }

    /** 骑士学徒：必须成反向楔形阵才有攻击范围 */
    renderKnightIndicators(piece, append) {
        if (!piece) return 0;
        const formationInfo = this.isInReverseWedgeFormation(piece);
        if (!formationInfo) return 0;
        // 攻击/指示器方向一律按阵型方向，与成员自身朝向无关（2026-12-22 澄清）。
        return this.showConeIndicators(piece, formationInfo.direction, {
            maxRange: 3,
            includeSide: true,
            append
        });
    }

    static ATTACK_FX = { selector: '.lance-overlay', transform: 'scale(1.2) rotate(45deg)', restore: 'rotate(45deg)' };

    constructor(game) {
        super(game);
        // 本回合已用掉矢型阵额外 +1 移动的成员。统一用 Set：
        // save_manager.collectRuntimeState 用 setValues(...)（对 Set 才返回成员数组）序列化，
        // restore 用 asSet(...) 还原；旧实现是 Map + .set，读档/权威快照恢复后会变成 Set 并在
        // useWedgeBonus 调 .set 时崩溃（audit 2026-12-22 实测）。
        this.wedgeFormationBonusUsed = new Set();
        // 矢型阵（knight_charge）本回合移动状态（2026-12-22 两条新规则）：
        //  - arrowFirstMoveDirs: pieceId -> 本回合第一次移动的方向（8 向；后退/横移/斜移都不符合“面向矢型阵”）
        //  - arrowAllMovesAsMember: pieceId -> 本回合截至目前的每次移动是否都是“作为矢型阵成员做出”
        //    （缺省视为 true：尚未移动过的成员不受规则2影响；只要有一次非成员移动就永久置 false，下回合清空）
        this.arrowFirstMoveDirs = new Map();
        this.arrowAllMovesAsMember = new Map();
        // affiliation 兜底（2026-12-22 审计补充）：任一成员在合法矢型阵中沿阵型方向移动时，
        // 把该阵型方向记给阵型全体成员。后续成员即使因“逐个单步移动”导致移动前几何瞬时不全，
        // 只要本次移动方向 == 亲和方向，仍算“作为矢型成员移动”；横移/后退不算。
        this.arrowAffiliatedDir = new Map();
    }
    
    resetTurnUsage() {
        super.resetTurnUsage();
        this.wedgeFormationBonusUsed.clear();
        this.arrowFirstMoveDirs.clear();
        this.arrowAllMovesAsMember.clear();
        this.arrowAffiliatedDir.clear();
    }

    /* ───────────── 矢型阵成员资格 / 额外移动（2026-12-22 新规则） ───────────── */

    /** 只接受 4 个主方向（中英文均可）；斜向/空值返回 null */
    normalizeCardinalDirection(direction) {
        const map = {
            '上': 'up', '下': 'down', '左': 'left', '右': 'right',
            up: 'up', down: 'down', left: 'left', right: 'right'
        };
        return map[direction] || null;
    }

    /**
     * 规则1：本回合第一次移动的方向必须与候选矢型阵方向一致。
     * 从未移动过的成员不受限制（回合开始就已摆好的合法矢型仍算阵型）。
     * @param {Object} piece
     * @param {string} formationDirection - 'up'|'down'|'left'|'right'
     * @returns {boolean}
     */
    isArrowFirstMoveCompatible(piece, formationDirection) {
        if (!piece || !piece.id) return false;
        if (!this.arrowFirstMoveDirs.has(piece.id)) return true;
        return this.normalizeCardinalDirection(this.arrowFirstMoveDirs.get(piece.id)) === formationDirection;
    }

    /**
     * 规则2：本次移动能否使用矢型阵额外 +1 移动机会（只判定，不消耗）。
     * 条件：当前仍是合法矢型成员（含规则1）；本回合所有移动都作为成员做出；
     *       本回合额外次数未用；本次移动方向 == 该矢型阵方向（斜向不等于主方向）。
     * @param {Object} piece
     * @param {string} moveDirection - 本次移动方向（8 向）
     * @param {Object|null} [formationInfo] - 移动前 isInReverseWedgeFormation(piece) 的结果；不传则现算
     */
    canUseArrowBonusMove(piece, moveDirection, formationInfo) {
        if (!piece || (piece.type !== 'knight' && piece.type !== 'knight_apprentice')) return false;
        if (!this.canUseWedgeBonus(piece)) return false;
        if (this.arrowAllMovesAsMember.get(piece.id) === false) return false;
        const dir = this.normalizeCardinalDirection(moveDirection);
        if (!dir) return false;
        const info = formationInfo !== undefined ? formationInfo : this.isInReverseWedgeFormation(piece);
        if (info && info.direction) return dir === info.direction;
        // 逐个单步移动导致移动前几何瞬时不全：本回合已在同一矢型阵中沿该方向合法移动过（affiliation）。
        // 仍要求方向匹配、allMovesAsMember 未被置 false、额外次数未用。
        return this.arrowAffiliatedDir.get(piece.id) === dir;
    }

    /**
     * 记录一次已经生效的移动 / 原地转向（消耗了一次移动次数）：
     *  - 本回合第一次 → 记 firstMoveDir（8 向）；
     *  - “作为矢型成员做出” = 移动前是合法矢型成员 且 本次移动方向 == 该矢型阵方向；
     *    只要有一次不是，本回合 arrowAllMovesAsMember 永久为 false（下回合清空）。
     * @param {Object} piece
     * @param {string|null} moveDirection
     * @param {Object|null} preMoveFormation - 移动前 isInReverseWedgeFormation(piece) 的结果
     */
    recordArrowMove(piece, moveDirection, preMoveFormation) {
        if (!piece || !piece.id) return;
        if (piece.type !== 'knight' && piece.type !== 'knight_apprentice') return;
        const id = piece.id;
        if (!this.arrowFirstMoveDirs.has(id)) {
            this.arrowFirstMoveDirs.set(id, moveDirection || '');
        }
        const dir = this.normalizeCardinalDirection(moveDirection);
        // “移动前是合法成员 + 本次方向 == 阵型方向” → 合法成员移动：
        // 把该阵型方向记给阵型全体成员（affiliation），供同回合后续逐个单步移动兜底。
        const legalMemberMove = !!(preMoveFormation && preMoveFormation.direction &&
            dir && dir === preMoveFormation.direction);
        if (legalMemberMove) {
            const memberIds = Array.isArray(preMoveFormation.memberIds)
                ? preMoveFormation.memberIds
                : ((preMoveFormation.members || []).map(m => m && m.id));
            for (const mid of memberIds) {
                if (mid != null && mid !== '') this.arrowAffiliatedDir.set(mid, dir);
            }
        }
        // 作为成员移动 = 常规判定（移动前合法成员+方向匹配） 或 affiliation 兜底（方向 == 亲和方向）
        const asMember = legalMemberMove || (!!dir && this.arrowAffiliatedDir.get(id) === dir);
        if (!asMember) {
            this.arrowAllMovesAsMember.set(id, false);
        } else if (!this.arrowAllMovesAsMember.has(id)) {
            this.arrowAllMovesAsMember.set(id, true);
        }
    }
    
    isInReverseWedgeFormation(piece) {
        if (!piece || (piece.type !== 'knight' && piece.type !== 'knight_apprentice')) {
            return false;
        }
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                if (this.game.grid[row][col] !== null) continue;
                
                const emptyRow = row;
                const emptyCol = col;
                
                const directions = [
                    { row: -1, col: 0, name: '上', nameEn: 'up' },
                    { row: 1, col: 0, name: '下', nameEn: 'down' },
                    { row: 0, col: -1, name: '左', nameEn: 'left' },
                    { row: 0, col: 1, name: '右', nameEn: 'right' }
                ];
                
                const neighbors = [];
                let missingDirection = null;
                
                for (const dir of directions) {
                    const checkRow = emptyRow + dir.row;
                    const checkCol = emptyCol + dir.col;
                    
                    if (checkRow >= 0 && checkRow < this.game.gridSizeY && 
                        checkCol >= 0 && checkCol < this.game.gridSizeX) {
                        const neighbor = this.game.grid[checkRow][checkCol];
                        if (neighbor && 
                            (neighbor.type === 'knight' || neighbor.type === 'knight_apprentice') &&
                            neighbor.player === piece.player) {
                            neighbors.push({ row: checkRow, col: checkCol, piece: neighbor, dir: dir.name });
                        } else {
                            missingDirection = dir.name;
                        }
                    } else {
                        missingDirection = dir.name;
                    }
                }
                
                if (neighbors.length === 3 && missingDirection) {
                    let allNotInWater = true;
                    if (this.game.gridManager) {
                        // 三名成员 + 查询单位自身格都要查水域（与 registry 严格校验一致；
                        // 旧实现漏查 piece 自身格 → 自身站在水上的成员会被误认）。
                        for (const cell of [...neighbors, { row: piece.row, col: piece.col }]) {
                            const cellData = this.game.gridManager.getCellData(cell.row, cell.col);
                            if (cellData && cellData.terrainType === 'water') {
                                allNotInWater = false;
                                break;
                            }
                        }
                    }
                    if (!allNotInWater) {
                        continue;
                    }
                    
                    const oppositeDirection = this.getOppositeDirection(missingDirection);
                    const formationDirectionEn = this.normalizeDirection(oppositeDirection);
                    
                    const memberPieces = Array.from(new Set([...neighbors.map(n => n.piece), piece]));
                    // 2026-12-22 澄清：矢型阵是否生效只看几何（阵眼 + 3 名骑士/学徒），
                    // 不再要求成员当前 facing 等于阵型方向（回合开始无论内部朝向如何、含斜向，均生效）。
                    // 方向只由几何决定：阵眼缺失侧的对面 = 阵型主方向。
                    // 规则1（2026-12-22）：本回合第一次移动方向必须与矢型阵方向一致。
                    // 后退/左右平移/斜移的首次移动 → 本回合内不能成为该方向矢型阵的成员
                    // （之后即使重新面向/重组也不恢复；从未移动过的成员不受此限）。
                    if (!memberPieces.every(m => this.isArrowFirstMoveCompatible(m, formationDirectionEn))) {
                        continue;
                    }
                    
                    const coreOffset = this.getDirectionOffset(oppositeDirection);
                    const coreRow = emptyRow + coreOffset.row;
                    const coreCol = emptyCol + coreOffset.col;
                    
                    if (piece.row === coreRow && piece.col === coreCol) {
                        return {
                            center: { row: emptyRow, col: emptyCol },
                            core: { row: coreRow, col: coreCol, piece: piece },
                            direction: formationDirectionEn,
                            isCore: true,
                            members: memberPieces,
                            memberIds: memberPieces.map(m => m.id)
                        };
                    }
                    
                    for (const neighbor of neighbors) {
                        if (neighbor.row === piece.row && neighbor.col === piece.col) {
                            
                            return {
                                center: { row: emptyRow, col: emptyCol },
                                core: { row: coreRow, col: coreCol },
                                direction: formationDirectionEn,
                                isCore: false,
                                members: memberPieces,
                                memberIds: memberPieces.map(m => m.id)
                            };
                        }
                    }
                }
            }
        }
        
        return false;
    }
    
    getOppositeDirection(direction) {
        const oppositeMap = {
            '上': '下',
            '下': '上',
            '左': '右',
            '右': '左',
            'up': 'down',
            'down': 'up',
            'left': 'right',
            'right': 'left'
        };
        return oppositeMap[direction] || direction;
    }
    
    normalizeDirection(direction) {
        const directionMap = {
            '上': 'up',
            '下': 'down',
            '左': 'left',
            '右': 'right',
            'up': 'up',
            'down': 'down',
            'left': 'left',
            'right': 'right'
        };
        return directionMap[direction] || 'right';
    }
    
    getChineseDirection(direction) {
        const chineseMap = {
            'up': '上',
            'down': '下',
            'left': '左',
            'right': '右',
            '上': '上',
            '下': '下',
            '左': '左',
            '右': '右'
        };
        return chineseMap[direction] || direction;
    }
    
    canUseWedgeBonus(piece) {
        const pieceKey = piece.id;
        return !this.wedgeFormationBonusUsed.has(pieceKey);
    }
    
    useWedgeBonus(piece) {
        const pieceKey = piece.id;
        this.wedgeFormationBonusUsed.add(pieceKey);
    }
    
    getAttackRange(piece) {
        const formationInfo = this.isInReverseWedgeFormation(piece);
        
        if (!formationInfo) return [];
        
        const direction = formationInfo.direction;
        const offset = this.getDirectionOffset(direction);
        const targets = [];
        
        for (let i = 1; i <= 3; i++) {
            const targetRow = piece.row + offset.row * i;
            const targetCol = piece.col + offset.col * i;
            
            if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                targetCol < 0 || targetCol >= this.game.gridSizeX) {
                break;
            }
            
            const targetPiece = this.game.grid[targetRow][targetCol];
            
            if (targetPiece && !targetPiece.isDead) {
                if (targetPiece.player !== piece.player) {
                    const duelFx = this.game.persistentEffectManager;
                    if (duelFx && typeof duelFx.canDamage === 'function' && !duelFx.canDamage(piece, targetPiece)) {
                        continue;
                    }
                    targets.push({
                        row: targetRow,
                        col: targetCol,
                        piece: targetPiece,
                        distance: i
                    });
                    break;
                } else {
                    continue;
                }
            }
        }
        
        return targets;
    }

    /** 学徒只随矢型阵移动后自动攻击，不能走空格手动攻击兜底。 */
    executeSpace() {
        return false;
    }
    
    calculateDamage(piece) {
        const pieceId = piece.id;
        const moveCount = this.game.movementManager.getPieceMoves(pieceId) || 0;
        return 5 * moveCount;
    }
    
    autoAttack(piece) {
        if (!piece || piece.health <= 0) return false;
        
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        
        const formationInfo = this.isInReverseWedgeFormation(piece);
        if (!formationInfo) return false;
        
        const targets = this.getAttackRange(piece);
        
        if (targets.length === 0) return false;
        
        const damage = this.calculateDamage(piece);
        
        if (damage <= 0) return false;
        
        this.playAttackAnimation(piece);
        
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: damage
        });
        
        if (attackResults.totalDamage > 0) {
            this.game.checkGameEnd();
            this.game.updateGameInfo();
        }
        
        return attackResults.totalDamage > 0;
    }
    
    
    
    updatePieceVisual(piece) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        if (!pieceElement) return;
        
        const direction = piece.direction || 'right';
        
        if (piece.type === 'knight_apprentice') {
            const lanceOverlay = pieceElement.querySelector('.lance-overlay');
            if (lanceOverlay) {
                const rotationMap = {
                    'right': '0deg',
                    'down': '90deg',
                    'left': '180deg',
                    'up': '270deg',
                    'up-right': '45deg',
                    'down-right': '135deg',
                    'down-left': '225deg',
                    'up-left': '315deg'
                };
                const baseRotation = 45;
                const directionRotation = parseInt(rotationMap[direction]) || 0;
                lanceOverlay.style.transform = `rotate(${baseRotation + directionRotation}deg)`;
            }
        }
        
        this.game.directionArrowManager.createDirectionArrow(pieceElement, direction);
    }
    
    updatePieceVisuals(piece, searchRow, searchCol) {
        const piecesLayer = document.getElementById('pieces-layer');
        const row = searchRow !== undefined ? searchRow : piece.row;
        const col = searchCol !== undefined ? searchCol : piece.col;
        const pieceElement = piecesLayer.querySelector(`[data-row="${row}"][data-col="${col}"]`);
        
        if (!pieceElement) return;
        
        const direction = piece.direction || 'right';
        
        if (piece.type === 'knight_apprentice') {
            const lanceOverlay = pieceElement.querySelector('.lance-overlay');
            if (lanceOverlay) {
                const rotationMap = {
                    'right': '0deg',
                    'down': '90deg',
                    'left': '180deg',
                    'up': '270deg',
                    'up-right': '45deg',
                    'down-right': '135deg',
                    'down-left': '225deg',
                    'up-left': '315deg'
                };
                const baseRotation = 45;
                const directionRotation = parseInt(rotationMap[direction]) || 0;
                lanceOverlay.style.transform = `rotate(${baseRotation + directionRotation}deg)`;
                lanceOverlay.style.transformOrigin = 'center center';
            }
        }
    }
}
