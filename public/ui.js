/* CloudServer 管理台共享脚本：统一 Toast 提示与按钮加载态。
   各页面直接调用 window.UI.toast(...) / window.UI.busy(...)。 */
(function () {
    'use strict';

    function ensureContainer() {
        var el = document.getElementById('toast-container');
        if (!el) {
            el = document.createElement('div');
            el.id = 'toast-container';
            el.className = 'toast-container';
            document.body.appendChild(el);
        }
        return el;
    }

    function toast(message, type, duration) {
        var container = ensureContainer();
        var box = document.createElement('div');
        box.className = 'toast ' + (type || 'info');
        box.setAttribute('role', type === 'error' ? 'alert' : 'status');
        box.textContent = String(message == null ? '' : message);
        container.appendChild(box);
        var ttl = typeof duration === 'number' ? duration : 3500;
        setTimeout(function () {
            box.classList.add('hide');
            setTimeout(function () { box.remove(); }, 260);
        }, ttl);
        return box;
    }

    function busy(btn, on, label) {
        if (!btn) return;
        if (on) {
            if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
            btn.disabled = true;
            btn.classList.add('is-busy');
            btn.innerHTML = '<span class="ui-spinner"></span>' + (label ? ' ' + label : '');
        } else {
            btn.disabled = false;
            btn.classList.remove('is-busy');
            if (btn.dataset.originalHtml) {
                btn.innerHTML = btn.dataset.originalHtml;
                delete btn.dataset.originalHtml;
            }
        }
    }

    window.UI = { toast: toast, busy: busy, ensureContainer: ensureContainer };
})();
