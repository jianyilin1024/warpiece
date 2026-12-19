/**
 * developer_access.js — 开发者专属入口显隐
 *
 * - 开始菜单里带 data-developer-only 的入口（关卡编辑器、阵型标注器）默认隐藏；
 *   仅当当前账号 isDeveloper=true 时显示。
 * - 真正的访问控制由服务端完成：直接访问 /campaign_editor、/formation_editor
 *   以及 /api/campaigns、/api/formation-ranges 时，未登录/非开发者会得到 403。
 * - 账号状态变化（登录/退出/开发者授权刷新）由 AccountPanel 的 account:change 触发。
 */
(function () {
    'use strict';
    var root = document.documentElement;

    function account() {
        try {
            return (window.AccountPanel && window.AccountPanel.getAccount)
                ? window.AccountPanel.getAccount() : null;
        } catch (_) { return null; }
    }

    function isDeveloper() {
        var a = account();
        return !!(a && a.isDeveloper === true);
    }

    function apply() {
        var dev = isDeveloper();
        root.classList.toggle('developer-account', dev);
        var nodes = document.querySelectorAll('[data-developer-only]');
        for (var i = 0; i < nodes.length; i++) {
            if (dev) nodes[i].removeAttribute('aria-hidden');
            else nodes[i].setAttribute('aria-hidden', 'true');
        }
        return dev;
    }

    window.addEventListener('account:change', apply);
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', apply);
    } else {
        apply();
    }

    window.DeveloperAccess = {
        isDeveloper: isDeveloper,
        refresh: apply,
        /** 等待 AccountPanel 首次 /me 校验完成（页面初始化用） */
        ready: function () {
            return new Promise(function (resolve) {
                var tries = 0;
                (function poll() {
                    if (window.AccountPanel && (window.AccountPanel.getAccount() || tries > 30)) {
                        resolve(apply());
                    } else if (tries++ < 40) {
                        setTimeout(poll, 100);
                    } else {
                        resolve(apply());
                    }
                })();
            });
        }
    };
})();
