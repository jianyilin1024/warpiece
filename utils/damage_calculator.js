class DamageCalculator {
    static calculateDamage(baseDamage, armorValue, armorPenetration = 0, skipArmor = false, skipArmorPenetration = false) {
        let actualDamage = baseDamage;
        
        if (!skipArmor && armorValue > 0) {
            if (skipArmorPenetration) {
                actualDamage = Math.max(0, actualDamage - armorValue);
            } else {
                if (armorPenetration >= armorValue) {
                    actualDamage = actualDamage;
                } else if (armorPenetration > 0) {
                    actualDamage = Math.max(0, actualDamage - (armorValue - armorPenetration));
                } else {
                    actualDamage = Math.max(0, actualDamage - armorValue);
                }
            }
        }
        
        return actualDamage;
    }
    
    static calculateWithDetails(baseDamage, armorValue, armorPenetration = 0, skipArmor = false, skipArmorPenetration = false) {
        let actualDamage = baseDamage;
        let effectiveArmor = 0;
        
        if (!skipArmor && armorValue > 0) {
            if (skipArmorPenetration) {
                effectiveArmor = armorValue;
                actualDamage = Math.max(0, actualDamage - armorValue);
            } else {
                if (armorPenetration >= armorValue) {
                    effectiveArmor = 0;
                    actualDamage = actualDamage;
                } else if (armorPenetration > 0) {
                    effectiveArmor = armorValue - armorPenetration;
                    actualDamage = Math.max(0, actualDamage - effectiveArmor);
                } else {
                    effectiveArmor = armorValue;
                    actualDamage = Math.max(0, actualDamage - armorValue);
                }
            }
        }
        
        return {
            baseDamage: baseDamage,
            armorValue: armorValue,
            armorPenetration: armorPenetration,
            effectiveArmor: effectiveArmor,
            finalDamage: actualDamage
        };
    }
}