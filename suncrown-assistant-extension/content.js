(() => {
  'use strict';

  const STORAGE_KEY = 'sca_tasks_v1';
  const RUN_KEY = 'sca_running_v1';
  const HIDDEN_KEY = 'sca_panel_hidden_v1';

  // 三个固定任务。旧版本里的点选目标 / 自动识别 / 快捷添加 / 走位寻路全部移除。
  const DEFAULT_TASKS = [
    {
      id: 'repair',
      name: '智能修墙',
      desc: '围墙血量低于阈值时点击修复',
      enabled: true,
      interval: 2000,
      type: 'element',
      onlyEnabled: true,
      condPattern: '(\\d+)/(\\d+)',
      condOp: '<',
      condValue: '0.6',
      icon: '🛡️'
    },
    {
      id: 'night',
      name: '黑夜按空格',
      desc: '天黑时按住空格攻击，天亮自动松开',
      enabled: true,
      interval: 500,
      type: 'key',
      mode: 'hold',
      key: ' ',
      pageHas: '黑夜|天快黑了',
      icon: '🌙'
    },
    {
      id: 'miner',
      name: '矿工按 K',
      desc: '出现「派矿工采集」时按一次 K',
      enabled: true,
      interval: 1500,
      type: 'key',
      mode: 'tap',
      key: 'k',
      pageHas: '派矿工采集',
      icon: '⛏️'
    }
  ];

  const DIAG_MAX = 20;
  let tasks = [];
  let running = false;
  const timers = new Map();
  const stats = new Map();
  const heldKeys = new Set();
  const lastKeyPress = new Map();
  const diagLog = [];
  const diagLast = new Map();
  let condReason = '';
  let panel = null;
  let tasksEl = null;
  let statusDot = null;
  let runBtn = null;
  let diagEl = null;

  init();

  async function init() {
    try {
      const data = await chrome.storage.local.get([STORAGE_KEY, RUN_KEY, HIDDEN_KEY]);
      tasks = loadTasks(data[STORAGE_KEY]);
      saveTasks();
      running = !!data[RUN_KEY];
      buildPanel();
      render();
      if (data[HIDDEN_KEY]) panel.classList.add('sca-hidden');
      if (running) startAll();
    } catch (err) {
      console.warn('[SCA] init failed', err);
    }

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg.type !== 'string') return;
      switch (msg.type) {
        case 'PING':
          sendResponse({ ok: true, running, taskCount: tasks.length });
          break;
        case 'TOGGLE_PANEL':
          togglePanelHidden();
          sendResponse({ ok: true });
          break;
        case 'SHOW_PANEL':
          showPanel();
          sendResponse({ ok: true });
          break;
        case 'TOGGLE_RUNNING':
          setRunning(!running);
          sendResponse({ ok: true, running });
          break;
        case 'START':
          setRunning(true);
          sendResponse({ ok: true, running });
          break;
        case 'STOP':
          setRunning(false);
          sendResponse({ ok: true, running });
          break;
        default:
          sendResponse({ ok: false, error: 'unknown message' });
      }
    });

    // 跨标签页同步：任一标签页改了托管开关 / 任务 / 显隐，其他标签页跟随
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !panel) return;
      if (changes[RUN_KEY] && typeof changes[RUN_KEY].newValue === 'boolean') {
        const next = changes[RUN_KEY].newValue;
        if (next !== running) applyRunning(next, true);
      }
      if (changes[STORAGE_KEY] && Array.isArray(changes[STORAGE_KEY].newValue)) {
        const next = loadTasks(changes[STORAGE_KEY].newValue);
        if (JSON.stringify(next) !== JSON.stringify(tasks)) {
          tasks = next;
          render();
          if (running) startAll();
        }
      }
      if (changes[HIDDEN_KEY] && typeof changes[HIDDEN_KEY].newValue === 'boolean') {
        panel.classList.toggle('sca-hidden', changes[HIDDEN_KEY].newValue);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.altKey && e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        togglePanelHidden();
      }
    });

    // 游戏在失焦 / 页面隐藏 / Meta 键时会清空自身按键状态，同步清理并定期补发 keydown
    window.addEventListener('blur', syncHeldKeys);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) syncHeldKeys();
    });
    window.addEventListener('keyup', (e) => {
      const key = String(e.key || '').toLowerCase();
      if (key === 'meta') syncHeldKeys();
      else if (key.length === 1) {
        heldKeys.delete(key);
        lastKeyPress.delete(key);
      }
    }, true);
  }

  function syncHeldKeys() {
    heldKeys.clear();
    lastKeyPress.clear();
  }

  // 把旧版存档合并成固定三任务；只保留开关、间隔、修墙阈值这三项用户设置
  function loadTasks(saved) {    const old = Array.isArray(saved) ? saved : [];
    return DEFAULT_TASKS.map((def) => {
      const prev = old.find((t) => t && t.id === def.id) ||
        old.find((t) => t && (t.name === def.name || t.name === '防守·智能修墙'));
      const task = Object.assign({}, def);
      if (prev) {
        if (typeof prev.enabled === 'boolean') task.enabled = prev.enabled;
        if (Number(prev.interval) >= 100) task.interval = Number(prev.interval);
        if (def.id === 'repair' && prev.condValue) task.condValue = String(prev.condValue);
      }
      return task;
    });
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.className = 'sca-panel';
    panel.innerHTML =
      '<div class="sca-head">' +
        '<span class="sca-dot"></span>' +
        '<span class="sca-title">Suncrown 面板 v0.6.1</span>' +
        '<button class="sca-icon-btn" data-act="collapse" title="折叠/展开">−</button>' +
        '<button class="sca-icon-btn" data-act="hide" title="隐藏面板（Alt+Shift+S 重新显示）">×</button>' +
      '</div>' +
      '<div class="sca-body">' +
        '<div class="sca-toolbar">' +
          '<button class="sca-btn sca-primary" data-act="run">开始托管</button>' +
          '<button class="sca-btn" data-act="selectAll">全选</button>' +
          '<button class="sca-btn" data-act="clearAll">全清除</button>' +
          '<button class="sca-btn" data-act="diag">诊断</button>' +
        '</div>' +
        '<div class="sca-diag" style="display:none;"></div>' +
        '<div class="sca-tasks"></div>' +
      '</div>';

    document.body.appendChild(panel);
    tasksEl = panel.querySelector('.sca-tasks');
    statusDot = panel.querySelector('.sca-dot');
    runBtn = panel.querySelector('[data-act="run"]');
    diagEl = panel.querySelector('.sca-diag');
    panel.addEventListener('click', onPanelClick);
    tasksEl.addEventListener('change', onTaskChange);
    tasksEl.addEventListener('input', onTaskChange);
    makeDraggable(panel.querySelector('.sca-head'), panel);
    updateStatusUI();
  }

  function onPanelClick(e) {
    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.getAttribute('data-act');
    if (act === 'collapse') {
      panel.classList.toggle('sca-collapsed');
      actEl.textContent = panel.classList.contains('sca-collapsed') ? '+' : '−';
    } else if (act === 'hide') {
      hidePanel();
    } else if (act === 'run') {
      toggleRunning();
    } else if (act === 'selectAll' || act === 'clearAll') {
      setAllEnabled(act === 'selectAll');
    } else if (act === 'diag') {
      const show = diagEl.style.display === 'none';
      diagEl.style.display = show ? '' : 'none';
      actEl.textContent = show ? '收起诊断' : '诊断';
      if (show) renderDiag();
    }
  }

  function setAllEnabled(enabled) {
    tasks.forEach((t) => { t.enabled = enabled; });
    // 全清除时停掉正在跑的任务，避免关闭开关后按键仍被按住
    if (running) {
      if (enabled) startAll();
      else stopAll();
    }
    saveTasks();
    render();
    toast(enabled ? '已全选三个功能' : '已全部取消');
  }

  function onTaskChange(e) {
    const el = e.target;
    const card = el.closest('[data-id]');
    if (!card) return;
    const task = tasks.find((t) => t.id === card.getAttribute('data-id'));
    if (!task) return;

    if (el.classList.contains('sca-enabled')) {
      task.enabled = el.checked;
      card.classList.toggle('sca-off', !task.enabled);
      if (running) {
        if (task.enabled) schedule(task);
        else stopTimer(task.id);
      }
    } else if (el.classList.contains('sca-interval')) {
      const n = parseInt(el.value, 10);
      task.interval = Number.isFinite(n) && n >= 100 ? n : 100;
      if (running && task.enabled) {
        stopTimer(task.id);
        schedule(task);
      }
    } else if (el.classList.contains('sca-threshold')) {
      const v = parseFloat(el.value);
      task.condValue = Number.isFinite(v) && v > 0 && v <= 1 ? String(v) : '0.6';
    } else {
      return;
    }
    saveTasks();
  }

  function render() {
    if (!tasksEl) return;
    tasksEl.innerHTML = tasks.map(taskCardHtml).join('');
  }

  function taskCardHtml(task) {
    const s = stats.get(task.id) || { count: 0, last: 0, kind: '', reason: '' };
    return (
      '<div class="sca-task' + (task.enabled ? '' : ' sca-off') + '" data-id="' + esc(task.id) + '">' +
        '<div class="sca-task-top">' +
          '<span class="sca-task-icon">' + task.icon + '</span>' +
          '<span class="sca-task-name">' + esc(task.name) + '</span>' +
          '<label class="sca-check"><input type="checkbox" class="sca-enabled"' + (task.enabled ? ' checked' : '') + '>启用</label>' +
        '</div>' +
        '<div class="sca-task-desc">' + esc(task.desc) + '</div>' +
        '<div class="sca-task-state">' +
          '<span class="sca-state">' + esc(stateLabel(s.kind)) + '</span>' +
          '<span class="sca-count">点击 ' + s.count + '</span>' +
          '<span class="sca-last">' + (s.last ? esc(timeStr(s.last)) : '—') + '</span>' +
        '</div>' +
        '<div class="sca-task-opts">' +
          '<label>间隔 <input class="sca-input sca-num sca-interval" type="number" min="100" step="100" value="' + task.interval + '"> ms</label>' +
          (task.id === 'repair'
            ? '<label>阈值 <input class="sca-input sca-num sca-threshold" type="number" min="0.1" max="1" step="0.1" value="' + esc(task.condValue) + '"></label>'
            : '') +
        '</div>' +
      '</div>'
    );
  }

  function stateLabel(kind) {
    if (!kind) return '待运行';
    if (kind === 'hit') return '已执行';
    if (kind === 'skip') return '已跳过';
    return '出错';
  }

  function timeStr(ts) {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  }

  function updateTaskMeta(id) {
    if (!tasksEl) return;
    const card = tasksEl.querySelector('[data-id="' + CSS.escape(id) + '"]');
    if (!card) return;
    const s = stats.get(id) || { count: 0, last: 0, kind: '' };
    const stateEl = card.querySelector('.sca-state');
    const countEl = card.querySelector('.sca-count');
    const lastEl = card.querySelector('.sca-last');
    if (stateEl) {
      stateEl.textContent = stateLabel(s.kind);
      stateEl.className = 'sca-state sca-state-' + (s.kind || 'idle');
    }
    if (countEl) countEl.textContent = '点击 ' + s.count;
    if (lastEl) lastEl.textContent = s.last ? timeStr(s.last) : '—';
    const task = tasks.find((t) => t.id === id);
    if (task) card.classList.toggle('sca-off', !task.enabled);
  }

  function setRunning(next) {
    running = !!next;
    chrome.storage.local.set({ [RUN_KEY]: running });
    applyRunning(running, false);
  }

  function applyRunning(next, quiet) {
    running = !!next;
    if (running) startAll();
    else stopAll();
    updateStatusUI();
    if (!quiet) toast(running ? '已开始' : '已停止');
  }

  function toggleRunning() {
    setRunning(!running);
  }

  function updateStatusUI() {
    if (!statusDot || !runBtn) return;
    statusDot.classList.toggle('sca-on', running);
    runBtn.textContent = running ? '停止托管' : '开始托管';
    runBtn.classList.toggle('sca-danger', running);
  }

  function startAll() {
    stopAll();
    tasks.forEach((t) => {
      if (t.enabled) schedule(t);
    });
  }

  function stopAll() {
    timers.forEach((id) => clearTimeout(id));
    timers.clear();
    releaseAllKeys();
  }

  function stopTimer(id) {
    const timer = timers.get(id);
    if (timer) clearTimeout(timer);
    timers.delete(id);
  }

  function schedule(task) {
    if (!running) return;
    stopTimer(task.id);
    const timer = setTimeout(() => {
      timers.delete(task.id);
      if (!running) return;
      const current = tasks.find((t) => t.id === task.id);
      if (!current || !current.enabled) return;
      try {
        performClick(current);
      } catch (err) {
        console.warn('[SCA] performClick failed', current.name, err);
        logDiag(current, 'error', '执行异常：' + (err && err.message ? err.message : String(err)));
      }
      schedule(current);
    }, Math.max(100, Number(task.interval) || 1000));
    timers.set(task.id, timer);
  }

  function getText(el) {
    if (!el) return '';
    return String(el.innerText || el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
  }

  function isEnabled(el) {
    try {
      if (el.matches(':disabled') || el.closest('[disabled]')) return false;
      if (el.getAttribute('aria-disabled') === 'true') return false;
      const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
      if (/\b(disabled|disable|unavailable)\b/.test(cls)) return false;
      let node = el;
      for (let i = 0; i < 3 && node; i++) {
        const style = window.getComputedStyle(node);
        if (i === 0 && style.pointerEvents === 'none') return false;
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        const op = parseFloat(style.opacity);
        if (Number.isFinite(op) && op < 0.4) return false;
        node = node.parentElement;
      }
      return true;
    } catch (err) {
      return true;
    }
  }

  // 读取游戏文字时必须排除面板自身：面板里的任务名「黑夜按空格」和描述
  // 「派矿工采集」会被条件正则匹配到，导致白天也攻击、矿工被反复派出又召回。
  // 同步隐藏再恢复，不会在画面上产生闪烁。
  function getGameText() {
    if (!document.body) return '';
    const prev = panel ? panel.style.display : null;
    if (panel) panel.style.display = 'none';
    try {
      return document.body.innerText || '';
    } finally {
      if (panel) panel.style.display = prev;
    }
  }

  function checkCondition(task, el) {
    condReason = '';
    const bodyText = getGameText();
    if (task.pageHas) {
      try {
        if (!new RegExp(task.pageHas).test(bodyText)) {
          condReason = '页面未出现「' + task.pageHas + '」';
          return false;
        }
      } catch (err) {
        condReason = '页面条件正则无效';
        return false;
      }
    }
    if (!task.condPattern || !task.condOp) return true;
    let match;
    try {
      match = getText(el).match(new RegExp(task.condPattern));
    } catch (err) {
      condReason = '数值正则无效或目标无文本';
      return false;
    }
    if (!match) {
      condReason = '按钮文本未匹配「' + task.condPattern + '」';
      return false;
    }
    const nums = match.slice(1).filter((v) => v !== undefined && v !== '').map(Number);
    if (!nums.length) {
      condReason = '正则未捕获到数字';
      return false;
    }
    const actual = nums.length >= 2 ? nums[0] / nums[1] : nums[0];
    const expected = Number(task.condValue);
    if (!Number.isFinite(actual) || !Number.isFinite(expected)) {
      condReason = '数值无效';
      return false;
    }
    const pass = task.condOp === '<' ? actual < expected
      : task.condOp === '<=' ? actual <= expected
      : task.condOp === '>' ? actual > expected
      : task.condOp === '>=' ? actual >= expected : true;
    if (!pass) condReason = '数值 ' + actual.toFixed(2) + ' 不满足 ' + task.condOp + ' ' + expected;
    return pass;
  }

  // 修复按钮不依赖固定 class：先按 class 找，再按按钮文字兜底，避免游戏改版后失效
  function resolveRepair() {
    const selectors = ['button.d-btn.repair', 'button.repair', 'button[class*="repair"]'];
    let el = null;
    for (const s of selectors) {
      try {
        el = document.querySelector(s);
      } catch (err) {
        el = null;
      }
      if (el && el.isConnected) break;
      el = null;
    }
    if (!el) {
      el = Array.from(document.querySelectorAll('button')).find((b) => /修墙|repair/i.test(getText(b))) || null;
    }
    if (!el || !el.isConnected) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) return null;
    return { el, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  function performClick(task) {
    if (task.type === 'key') {
      if (!checkCondition(task, null)) {
        releaseKey(task.key);
        logDiag(task, 'skip', condReason || '条件不满足');
        return;
      }
      if (task.mode === 'tap') tapKey(task.key);
      else holdKey(task.key);
      recordHit(task);
      logDiag(task, 'hit', task.mode === 'tap' ? '已按 ' + task.key : '已按住 ' + task.key);
      return;
    }
    const resolved = resolveRepair();
    if (!resolved) {
      logDiag(task, 'skip', '未找到修复按钮');
      return;
    }
    if (task.onlyEnabled && !isEnabled(resolved.el)) {
      logDiag(task, 'skip', '按钮当前不可用');
      return;
    }
    if (!checkCondition(task, resolved.el)) {
      logDiag(task, 'skip', condReason || '条件不满足');
      return;
    }
    fireMouseClick(resolved.el, resolved.x, resolved.y);
    recordHit(task);
    logDiag(task, 'hit', '已点击修复 · ' + (getText(resolved.el).slice(0, 24) || '按钮'));
  }

  function recordHit(task) {
    const s = stats.get(task.id) || { count: 0, last: 0 };
    s.count++;
    s.last = Date.now();
    stats.set(task.id, s);
    updateTaskMeta(task.id);
  }

  const KEY_INFO = {
    ' ': { code: 'Space', keyCode: 32 },
    'k': { code: 'KeyK', keyCode: 75 }
  };

  function keyEvent(type, key) {
    const info = KEY_INFO[key] || { code: key, keyCode: String(key).toUpperCase().charCodeAt(0) };
    try {
      window.dispatchEvent(new KeyboardEvent(type, {
        key,
        code: info.code,
        keyCode: info.keyCode,
        which: info.keyCode,
        bubbles: true,
        cancelable: true
      }));
    } catch (err) {}
  }

  function tapKey(key) {
    keyEvent('keydown', key);
    keyEvent('keyup', key);
  }

  function holdKey(key) {
    const now = Date.now();
    const last = lastKeyPress.get(key) || 0;
    if (!heldKeys.has(key) || now - last >= 1000) {
      heldKeys.add(key);
      lastKeyPress.set(key, now);
      keyEvent('keydown', key);
    }
  }

  function releaseKey(key) {
    if (heldKeys.has(key)) {
      heldKeys.delete(key);
      lastKeyPress.delete(key);
      keyEvent('keyup', key);
    }
  }

  function releaseAllKeys() {
    Array.from(heldKeys).forEach(releaseKey);
  }

  function fireMouseClick(el, x, y) {
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y
    };
    dispatch(el, 'pointermove', base, { pointerId: 1, pointerType: 'mouse', isPrimary: true });
    dispatch(el, 'mousemove', base, {});
    dispatch(el, 'pointerdown', base, { pointerId: 1, pointerType: 'mouse', isPrimary: true });
    dispatch(el, 'mousedown', base, {});
    const up = Object.assign({}, base, { buttons: 0 });
    dispatch(el, 'pointerup', up, { pointerId: 1, pointerType: 'mouse', isPrimary: true });
    dispatch(el, 'mouseup', up, {});
    dispatch(el, 'click', up, {});
  }

  function dispatch(el, type, opts, extra) {
    const usePointer = type.indexOf('pointer') === 0 && typeof PointerEvent !== 'undefined';
    const Ctor = usePointer ? PointerEvent : MouseEvent;
    const payload = Object.assign({}, opts, extra || {});
    if (!usePointer) {
      delete payload.pointerId;
      delete payload.pointerType;
      delete payload.isPrimary;
    }
    el.dispatchEvent(new Ctor(type, payload));
  }

  function logDiag(task, kind, reason) {
    const now = Date.now();
    const s = stats.get(task.id) || { count: 0, last: 0 };
    s.kind = kind;
    s.reason = reason;
    stats.set(task.id, s);
    updateTaskMeta(task.id);

    const sig = kind + '|' + reason;
    const prev = diagLast.get(task.id);
    if (prev && prev.sig === sig && now - prev.ts < 5000) return;
    diagLast.set(task.id, { sig, ts: now });
    diagLog.unshift({ ts: now, name: task.name, kind, reason });
    if (diagLog.length > DIAG_MAX) diagLog.pop();
    if (diagEl && diagEl.style.display !== 'none') renderDiag();
  }

  function renderDiag() {
    if (!diagEl) return;
    if (!diagLog.length) {
      diagEl.innerHTML = '<div class="sca-diag-empty">暂无记录。开始托管后，这里会显示每个任务的执行与跳过原因。</div>';
      return;
    }
    diagEl.innerHTML = diagLog.map((d) => {
      const label = d.kind === 'skip' ? '跳过' : d.kind === 'error' ? '出错' : '执行';
      return '<div class="sca-diag-row sca-diag-' + d.kind + '">' +
        '<span class="sca-diag-time">' + esc(timeStr(d.ts)) + '</span>' +
        '<span class="sca-diag-label">' + label + '</span>' +
        '<span class="sca-diag-name">' + esc(d.name) + '</span>' +
        '<span class="sca-diag-reason">' + esc(d.reason) + '</span>' +
        '</div>';
    }).join('');
  }

  function togglePanelHidden() {
    if (!panel) return;
    if (panel.classList.contains('sca-hidden')) showPanel();
    else hidePanel();
  }

  function hidePanel() {
    if (!panel) return;
    panel.classList.add('sca-hidden');
    chrome.storage.local.set({ [HIDDEN_KEY]: true });
  }

  function showPanel() {
    if (!panel) return;
    panel.classList.remove('sca-hidden');
    chrome.storage.local.set({ [HIDDEN_KEY]: false });
  }

  function makeDraggable(handle, target) {
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('.sca-icon-btn')) return;
      const rect = target.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const left = rect.left;
      const top = rect.top;
      target.style.right = 'auto';
      target.style.left = left + 'px';
      target.style.top = top + 'px';
      e.preventDefault();
      const move = (ev) => {
        const maxLeft = window.innerWidth - target.offsetWidth - 4;
        const maxTop = window.innerHeight - target.offsetHeight - 4;
        target.style.left = Math.max(4, Math.min(maxLeft, left + ev.clientX - startX)) + 'px';
        target.style.top = Math.max(4, Math.min(maxTop, top + ev.clientY - startY)) + 'px';
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  function saveTasks() {
    chrome.storage.local.set({ [STORAGE_KEY]: tasks });
  }

  function toast(message) {
    const el = document.createElement('div');
    el.className = 'sca-toast';
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 1800);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
})();
