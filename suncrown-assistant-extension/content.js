(() => {
  'use strict';

  const STORAGE_KEY = 'sca_tasks_v1';
  const HIDDEN_KEY = 'sca_panel_hidden_v1';
  const STOCK_FIELDS = { wood: 'woodFloor', stone: 'stoneFloor' };
  const RESOURCE_NAMES = { gem: '宝石', crate: '木箱', chest: '金宝箱', wood: '木材', stone: '石头', other: '其他资源' };
  const HIDDEN_NOTICE = '游戏标签页已切到后台，托管已暂停';
  const FOREGROUND_NOTICES = {
    tab: HIDDEN_NOTICE,
    window: 'Chrome 窗口已离开前台，托管已暂停',
    unknown: '无法核实 Chrome 前台状态，托管已暂停'
  };

  // 固定任务。旧版存档继续保留开关、间隔和修墙阈值。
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
      desc: '黑夜按住空格攻击，天亮自动松开',
      enabled: true,
      interval: 500,
      type: 'key',
      key: ' ',
      icon: '🌙'
    },
    {
      id: 'miner',
      name: '矿工采集',
      desc: '托管开始和进入新一天时优先在城内核验矿工',
      enabled: true,
      interval: 1200,
      type: 'miner',
      icon: '⛏️'
    },
    {
      id: 'castle',
      name: '自动升级城堡',
      desc: '在城内升级已有城堡，消耗游戏显示的材料，高等级含宝石',
      enabled: false,
      interval: 1400,
      type: 'castle',
      icon: '🏰'
    },
    {
      id: 'gather',
      name: '白天自动采集',
      desc: '优先宝石和箱子，库存低时补木石。入夜先收尾，再回城。',
      enabled: false,
      interval: 300,
      type: 'gather',
      woodFloor: 1000,
      stoneFloor: 1000,
      icon: '🌲'
    },
    {
      id: 'popup',
      name: '关闭教程提示',
      desc: '自动关闭游戏教程提示',
      enabled: true,
      interval: 900,
      type: 'popup',
      icon: '🪟'
    }
  ];

  // 走位任务的内部状态（不持久化）
  const gatherState = {
    target: null,
    targetSince: 0,
    targetSeenAt: 0,
    lockedTarget: null,
    nightFinishUntil: 0,
    attempts: new Map(),
    blacklist: new WeakMap(),
    probeUntil: 0,
    probeCount: 0,
    anchor: null,
    stuckCount: 0,
    detourUntil: 0,
    detourKeys: null,
    searchPoint: null,
    stepUntil: 0,
    lastProgressAt: 0,
    pips: null,
    spaceHeld: false,
    mode: null,
    fence: 0,
    exiting: false,
    departedCity: false,
    returnAnchor: null,
    returnSide: 0,
    returnAligned: false,
    slideUntil: 0,
    slideDir: 'a'
  };

  // 只在矿工按钮确认状态后计数。
  const minerState = {
    walking: false,
    needsCheck: true,
    checkedDay: null,
    lastPress: 0,
    pressCount: 0,
    giveUpUntil: 0
  };

  let castleRequest = null;

  // 弹窗自动点击的节流
  const popupState = { lastClick: 0 };

  // 扩展重载后，旧页面的 content script 仍在跑但上下文已失效；此时直接停手，避免报错
  function contextAlive() {
    try {
      return !!chrome.runtime && !!chrome.runtime.id;
    } catch (err) {
      return false;
    }
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function jitter(ms, pct) {
    const p = pct == null ? 0.28 : pct;
    return Math.max(100, Math.round(ms * (1 + (Math.random() * 2 - 1) * p)));
  }

  const DIAG_MAX = 20;
  let tasks = [];
  let running = false;
  let pauseNotice = '';
  let foregroundTimer = null;
  let foregroundGeneration = 0;
  let foregroundVerified = false;
  const timers = new Map();
  const stats = new Map();
  const gatherCounts = new Map();
  const heldKeys = new Set();
  const lastKeyPress = new Map();
  let movementTimer = null;
  let movementRequested = false;
  const diagLog = [];
  const diagLast = new Map();
  let condReason = '';
  let panelRoot = null;
  let panel = null;
  let tasksEl = null;
  let statusDot = null;
  let runBtn = null;
  let diagEl = null;
  let pauseEl = null;
  const gameNoticeObserver = new MutationObserver(() => {
    if (running) pauseIfBlocked();
  });

  init();

  async function init() {
    try {
      const data = await chrome.storage.local.get([STORAGE_KEY, HIDDEN_KEY]);
      tasks = loadTasks(data[STORAGE_KEY]);
      saveTasks();
      buildPanel();
      render();
      if (data[HIDDEN_KEY]) panel.classList.add('sca-hidden');
    } catch (err) {
      console.warn('[SCA] init failed', err);
    }

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id || !msg || typeof msg.type !== 'string') return;
      switch (msg.type) {
        case 'PING':
          sendResponse({ ok: true, running, taskCount: tasks.length, pauseNotice });
          break;
        case 'SHOW_PANEL':
          showPanel();
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false, error: 'unknown message' });
      }
    });

    // 跨标签页同步任务与显隐设置，运行状态属于当前页面。
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !panel) return;
      if (changes[STORAGE_KEY] && Array.isArray(changes[STORAGE_KEY].newValue)) {
        const next = loadTasks(changes[STORAGE_KEY].newValue);
        if (JSON.stringify(next) !== JSON.stringify(tasks)) {
          const minerWasEnabled = minerEnabled();
          tasks = next;
          if (!minerWasEnabled && minerEnabled()) resetMinerCheck();
          render();
          if (running && !pauseIfBlocked()) startAll();
        }
      }
      if (changes[HIDDEN_KEY] && typeof changes[HIDDEN_KEY].newValue === 'boolean') {
        panel.classList.toggle('sca-hidden', changes[HIDDEN_KEY].newValue);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (!e.isTrusted) return;
      const key = e.key.toLowerCase();
      if (e.altKey && e.shiftKey && key === 's') {
        e.preventDefault();
        togglePanelHidden();
        return;
      }
      if (running && !e.altKey && !e.ctrlKey && !e.metaKey &&
          (MOVE_KEYS.includes(key) || key === ' ' || key.startsWith('arrow') || key === 'escape') &&
          !e.target.closest?.('input, textarea, select, button, [contenteditable], .sca-root')) {
        setRunning(false, '已手动接管，托管已暂停');
      }
    }, true);

    document.addEventListener('pointerdown', (e) => {
      if (running && e.isTrusted && !e.composedPath().includes(panelRoot.host)) {
        setRunning(false, '已手动接管，托管已暂停');
      }
    }, true);
    window.addEventListener('blur', verifyForegroundOnBlur);
    window.addEventListener('focus', resetForegroundCheck);
    window.addEventListener('pagehide', () => {
      if (running) setRunning(false, '游戏页面已退出，托管已暂停');
    });
    document.addEventListener('visibilitychange', () => {
      if (running && document.hidden) pauseIfBlocked();
    });
    window.addEventListener('offline', () => {
      if (running) setRunning(false, '浏览器已离线，托管已暂停');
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

  function loadTasks(saved) {
    const old = Array.isArray(saved) ? saved : [];
    return DEFAULT_TASKS.map((def) => {
      const prev = old.find((t) => t && t.id === def.id) ||
        old.find((t) => t && (t.name === def.name ||
          (def.id === 'repair' && t.name === '防守·智能修墙') ||
          (def.id === 'popup' && t.name === '自动点弹窗')));
      const task = Object.assign({}, def);
      if (prev) {
        if (typeof prev.enabled === 'boolean') task.enabled = prev.enabled;
        if (Number(prev.interval) >= 100) task.interval = Number(prev.interval);
        if (def.id === 'repair' && prev.condValue) task.condValue = String(prev.condValue);
        if (def.id === 'gather') {
          for (const field of Object.values(STOCK_FIELDS)) task[field] = stockFloor(prev[field], def[field]);
        }
      }
      return task;
    });
  }

  function stockFloor(value, fallback) {
    if (value === '' || value == null) return fallback;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
  }

  function buildPanel() {
    // 游戏页面与内容脚本共享文档。控件保留在封闭的树中，页面不能找到或修改它们。
    const host = document.createElement('div');
    host.className = 'sca-root';
    panelRoot = host.attachShadow({ mode: 'closed' });
    panelRoot.adoptedStyleSheets = [SCA_PANEL_STYLE];
    panel = document.createElement('div');
    panel.className = 'sca-panel';
    panel.innerHTML =
      '<div class="sca-head">' +
        '<span class="sca-dot"></span>' +
        '<span class="sca-title">Suncrown 面板 v' + esc(chrome.runtime.getManifest().version) + '</span>' +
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
        '<div class="sca-pause" role="status" hidden></div>' +
        '<div class="sca-diag" style="display:none;"></div>' +
        '<div class="sca-tasks"></div>' +
      '</div>';

    panelRoot.appendChild(panel);
    document.body.appendChild(host);
    tasksEl = panel.querySelector('.sca-tasks');
    statusDot = panel.querySelector('.sca-dot');
    runBtn = panel.querySelector('[data-act="run"]');
    diagEl = panel.querySelector('.sca-diag');
    pauseEl = panel.querySelector('.sca-pause');
    panel.addEventListener('click', onPanelClick);
    tasksEl.addEventListener('change', onTaskChange);
    tasksEl.addEventListener('input', onTaskChange);
    makeDraggable(panel.querySelector('.sca-head'), panel);
    updateStatusUI();
  }

  function onPanelClick(e) {
    if (!e.isTrusted) return;
    const actEl = e.target.closest('[data-act]');
    if (!actEl || !panel.contains(actEl)) return;
    const act = actEl.getAttribute('data-act');
    if (act === 'collapse') {
      panel.classList.toggle('sca-collapsed');
      actEl.textContent = panel.classList.contains('sca-collapsed') ? '+' : '−';
    } else if (act === 'hide') {
      hidePanel();
    } else if (act === 'run') {
      setRunning(!running);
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
    if (enabled && !minerEnabled()) resetMinerCheck();
    tasks.forEach((t) => { t.enabled = enabled; });
    // 全清除时停掉正在跑的任务，避免关闭开关后按键仍被按住
    if (running) {
      if (enabled) startAll();
      else stopAll();
    }
    saveTasks();
    render();
    toast(enabled ? '已全选所有功能' : '已全部取消');
  }

  function onTaskChange(e) {
    const el = e.target;
    if (!e.isTrusted || !(el instanceof HTMLInputElement) || !tasksEl.contains(el)) return;
    const card = el.closest('[data-id]');
    if (!card) return;
    const task = tasks.find((t) => t.id === card.getAttribute('data-id'));
    if (!task) return;

    if (el.classList.contains('sca-enabled')) {
      task.enabled = el.checked;
      card.classList.toggle('sca-off', !task.enabled);
      if (running) {
        if (task.enabled) {
          if (task.id === 'gather') stopMinerWalk();
          if (task.id === 'miner') resetMinerCheck();
          schedule(task, task.id === 'miner' ? 0 : undefined);
        } else {
          stopTimer(task.id);
          if (task.id === 'gather') stopGather();
          if (task.id === 'miner') stopMinerWalk();
          if (task.id === 'night' && !gatherState.spaceHeld) releaseKey(' ');
        }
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
    } else if (task.id === 'gather' && el.classList.contains('sca-stock-floor')) {
      const field = STOCK_FIELDS[el.dataset.resource];
      if (!Object.hasOwn(STOCK_FIELDS, el.dataset.resource)) return;
      task[field] = stockFloor(el.value, task[field]);
      if (e.type === 'change') el.value = String(task[field]);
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
          '<span class="sca-count">' + countPrefix(task.type) + s.count + '</span>' +
          '<span class="sca-last">' + (s.last ? esc(timeStr(s.last)) : '—') + '</span>' +
        '</div>' +
        (task.id === 'gather' ? '<div class="sca-gather-summary">' + esc(gatherSummary()) + '</div>' : '') +
        '<div class="sca-task-opts">' +
          '<label>间隔 <input class="sca-input sca-num sca-interval" type="number" min="100" step="100" value="' + task.interval + '"> ms</label>' +
          (task.id === 'repair'
            ? '<label>阈值 <input class="sca-input sca-num sca-threshold" type="number" min="0.1" max="1" step="0.1" value="' + esc(task.condValue) + '"></label>'
            : '') +
          (task.id === 'gather' ? Object.entries(STOCK_FIELDS).map(([type, field]) =>
            '<label>' + RESOURCE_NAMES[type] + '下限 <input class="sca-input sca-num sca-stock-floor" type="number" min="0" step="1" data-resource="' + type + '" value="' + task[field] + '" title="库存低于此值时优先补充，0 表示关闭"></label>'
          ).join('') : '') +
        '</div>' +
      '</div>'
    );
  }

  function countPrefix(type) {
    if (type === 'gather') return '确认采完 ';
    if (type === 'popup') return '关闭 ';
    if (type === 'miner') return '派出 ';
    if (type === 'castle') return '确认升级 ';
    return '点击 ';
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
    const gatherSummaryEl = card.querySelector('.sca-gather-summary');
    if (stateEl) {
      stateEl.textContent = stateLabel(s.kind);
      stateEl.className = 'sca-state sca-state-' + (s.kind || 'idle');
    }
    if (countEl) {
      const t = tasks.find((x) => x.id === id);
      countEl.textContent = countPrefix(t && t.type) + s.count;
    }
    if (lastEl) lastEl.textContent = s.last ? timeStr(s.last) : '—';
    if (gatherSummaryEl) gatherSummaryEl.textContent = gatherSummary();
    const task = tasks.find((t) => t.id === id);
    if (task) card.classList.toggle('sca-off', !task.enabled);
  }

  function setRunning(next, notice = '') {
    resetForegroundCheck();
    pauseNotice = next ? automationBlockReason() : notice;
    running = next && !pauseNotice;
    if (running) {
      resetMinerCheck();
      startAll();
      // 游戏将账号接管和登录校验等浮层挂在 body 上。
      gameNoticeObserver.observe(document.body, { childList: true });
      if (!document.hasFocus()) verifyForegroundOnBlur();
    } else {
      gameNoticeObserver.disconnect();
      stopAll();
    }
    updateStatusUI();
    toast(pauseNotice || (running ? '已开始' : '已停止'));
  }

  function updateStatusUI() {
    if (!statusDot || !runBtn) return;
    statusDot.classList.toggle('sca-on', running);
    runBtn.textContent = running ? '停止托管' : '开始托管';
    runBtn.classList.toggle('sca-danger', running);
    pauseEl.textContent = pauseNotice;
    pauseEl.hidden = !pauseNotice;
  }

  function startAll() {
    stopAll();
    tasks.forEach((t) => {
      if (t.enabled) schedule(t, t.id === 'miner' ? 0 : undefined);
    });
  }

  function stopAll() {
    timers.forEach((id) => clearTimeout(id));
    timers.clear();
    stopGather();
    stopMinerWalk();
    releaseAllKeys();
  }

  function stopTimer(id) {
    const timer = timers.get(id);
    if (timer) clearTimeout(timer);
    timers.delete(id);
  }

  function hasVisibleNotice(selector) {
    return Array.from(document.querySelectorAll(selector)).some((el) =>
      el.getClientRects().length && window.getComputedStyle(el).visibility !== 'hidden');
  }

  function automationBlockReason() {
    if (!contextAlive()) return '扩展已重载，请刷新游戏页面';
    if (!navigator.onLine) return '浏览器已离线，托管已暂停';
    if (hasVisibleNotice('.takeover .tk-card')) {
      return '游戏提示账号在另一设备使用，托管已暂停';
    }
    if (hasVisibleNotice('.lg-wrap .lg-card, iframe[src^="https://challenges.cloudflare.com/"]')) {
      return '游戏显示登录或真人验证，托管已暂停';
    }
    if (hasVisibleNotice('[role="alertdialog"]')) return '游戏有待处理的提醒，托管已暂停';
    if (document.hidden) return HIDDEN_NOTICE;
    return '';
  }

  function pauseIfBlocked() {
    const reason = automationBlockReason();
    if (reason) setRunning(false, reason);
    return Boolean(reason);
  }

  function resetForegroundCheck() {
    clearTimeout(foregroundTimer);
    foregroundTimer = null;
    foregroundGeneration++;
    foregroundVerified = false;
  }

  function verifyForegroundOnBlur() {
    if (!running || pauseIfBlocked()) return;
    resetForegroundCheck();
    setMoveKeys();
    releaseAllKeys();
    foregroundTimer = setTimeout(checkBrowserForeground, 250);
  }

  function checkBrowserForeground() {
    if (!running || document.hasFocus() || pauseIfBlocked()) {
      resetForegroundCheck();
      return;
    }
    const generation = ++foregroundGeneration;
    const finish = (state) => {
      if (generation !== foregroundGeneration) return;
      resetForegroundCheck();
      if (!running || document.hasFocus() || pauseIfBlocked()) return;
      if (state !== 'foreground') {
        setRunning(false, FOREGROUND_NOTICES[state] || FOREGROUND_NOTICES.unknown);
        return;
      }
      // 键盘焦点仍在浏览器界面时，继续核对整个窗口，避免切到其他应用后漏停。
      foregroundVerified = true;
      foregroundTimer = setTimeout(checkBrowserForeground, 800);
    };
    foregroundTimer = setTimeout(() => finish('unknown'), 1500);
    chrome.runtime.sendMessage({ type: 'CHECK_GAME_FOREGROUND' }).then(finish, () => finish('unknown'));
  }

  function schedule(task, initialDelay) {
    if (!running) return;
    stopTimer(task.id);
    const timer = setTimeout(() => {
      timers.delete(task.id);
      if (!running) return;
      const current = tasks.find((t) => t.id === task.id);
      if (pauseIfBlocked() || !current || !current.enabled) return;
      if (!document.hasFocus() && !foregroundVerified) {
        if (foregroundTimer === null) verifyForegroundOnBlur();
        schedule(current);
        return;
      }
      try {
        if (current.type === 'miner') performMiner(current);
        else if (current.type === 'gather') performGather(current);
        else if (current.type === 'castle') performCastleUpgrade(current, Date.now());
        else if (minerPending(Date.now())) {
          if (current.id === 'night') releaseKey(current.key);
          logDiag(current, 'skip', '优先核验矿工 · 暂缓此任务');
        }
        else if (current.type === 'popup') performPopup(current);
        else performClick(current);
      } catch (err) {
        if (current.type === 'gather') stopGather();
        if (current.type === 'miner') stopMinerWalk();
        console.warn('[SCA] task failed', current.name, err);
        logDiag(current, 'error', '执行异常：' + (err && err.message ? err.message : String(err)));
      }
      schedule(current);
    }, initialDelay ?? jitter(Number(task.interval) || 1000, 0.28));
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

  function checkCondition(task, el) {
    condReason = '';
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

  // ===== 白天自动采集：使用游戏 HUD 的阶段、投影标记和采集进度 =====
  const MOVE_KEYS = ['w', 'a', 's', 'd'];
  const INNER_SEARCH_RADIUS = 40;
  const OUTER_SEARCH_RADIUS = 44;
  const SEARCH_LIMIT = 47;
  const PURSUIT_RADIUS = 56;
  const resourceTypes = new WeakMap();
  const seenLoot = new WeakSet();

  function isHudVisible(el) {
    return !!el && !el.hidden && !el.classList.contains('hidden');
  }

  function screenPos(el) {
    if (!isHudVisible(el)) return null;
    const x = parseFloat(el.style.left);
    const y = parseFloat(el.style.top);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  function readHero() {
    return screenPos(document.querySelector('.d-head'));
  }

  function readPhase() {
    const label = document.querySelector('.h-dtx em');
    const hud = label?.closest('.h-day')?.parentElement;
    if (!hud || !label.textContent.trim()) return null;
    if (hud.classList.contains('d-night')) return 'night';
    if (hud.classList.contains('d-duskon')) return 'dusk';
    return 'day';
  }

  function readDaySeconds() {
    const label = document.querySelector('.h-dtx strong')?.textContent.trim();
    const match = label?.match(/^(\d+):([0-5]\d)$/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  }

  function readStock(type) {
    const value = document.querySelector('.h-res .h-rc.' + type + ' > b')?.textContent.replace(/[\s,]/g, '');
    const match = value?.match(/^(\d+(?:\.\d+)?)([KM])?$/i);
    return match ? Number(match[1]) * (match[2]?.toUpperCase() === 'M' ? 1000000 : match[2] ? 1000 : 1) : null;
  }

  function materialShortages(task) {
    return new Set(Object.entries(STOCK_FIELDS).filter(([type, field]) => {
      if (!task[field]) return false;
      const stock = readStock(type);
      return stock !== null && stock < task[field];
    }).map(([type]) => type));
  }

  function resourceIconType(icon) {
    if (icon?.querySelector('svg path[fill="#c66aff"]')) return 'gem';
    if (icon?.querySelector('svg rect[fill="#b87a3a"]')) return 'wood';
    if (icon?.querySelector('svg path[fill="#9a9a9a"]')) return 'stone';
    return 'other';
  }

  function resourceType(el) {
    const cached = resourceTypes.get(el);
    if (cached) return cached;
    // 金宝箱有独立类名，其余类型取游戏在资源标记上绘制的图标特征。
    const icon = el.querySelector(':scope > .d-ic');
    const type = el.classList.contains('chest') ? 'chest' : icon?.querySelector('svg text')?.textContent.trim() === '?' ? 'crate' : resourceIconType(icon);
    resourceTypes.set(el, type);
    return type;
  }

  function isPreferred(type) {
    return type === 'gem' || type === 'crate' || type === 'chest';
  }

  function readMarks() {
    const marks = [];
    // 城墙和建筑有独立的 HUD 标记。资源标记同时携带进度格与交互键提示。
    for (const el of document.querySelectorAll('.d-marks > .d-mark')) {
      const p = screenPos(el);
      const op = parseFloat(el.style.opacity);
      if (!p || !Number.isFinite(op) || op <= 0) continue;
      const progress = el.querySelector(':scope > .d-pips');
      if (!progress || !el.querySelector(':scope > .d-mkey')) continue;
      // 透明度只在 8 到 14.6 米之间提供精确距离。
      const dist = op >= 0.999 ? 7.5 : op <= 0.451 ? 16 : 8 + 12 * (1 - op);
      const type = resourceType(el);
      const kind = isPreferred(type) ? 'preferred' : Object.hasOwn(STOCK_FIELDS, type) ? 'material' : 'other';
      marks.push({ el, ...p, op, dist, progress, tgt: el.classList.contains('tgt'), type, kind });
    }
    return marks;
  }

  function pxDx(a, b) { return (b.x - a.x) * window.innerWidth / 100; }
  function pxDy(a, b) { return (b.y - a.y) * window.innerHeight / 100; }

  function screenDist(a, b) {
    return Math.hypot(pxDx(a, b), pxDy(a, b));
  }

  // 已在该方向移动时用较小的停车阈值，避免在边界反复按键。
  function keysToward(from, to) {
    const dx = pxDx(from, to);
    const dy = pxDy(from, to);
    const keys = new Set();
    if (dx > (heldKeys.has('d') ? 7 : 18)) keys.add('d');
    else if (dx < -(heldKeys.has('a') ? 7 : 18)) keys.add('a');
    if (dy > (heldKeys.has('s') ? 7 : 18)) keys.add('s');
    else if (dy < -(heldKeys.has('w') ? 7 : 18)) keys.add('w');
    return keys;
  }

  function setMoveKeys(want = new Set(), duration = 650) {
    clearTimeout(movementTimer);
    movementTimer = null;
    movementRequested = want.size > 0;
    for (const key of MOVE_KEYS) {
      if (!want.has(key)) releaseKey(key);
    }
    for (const key of want) holdKey(key);
    if (want.size) {
      movementTimer = setTimeout(() => {
        movementTimer = null;
        for (const key of want) releaseKey(key);
      }, duration);
    }
  }

  function setGatherAttack(active) {
    const wasHeld = gatherState.spaceHeld;
    gatherState.spaceHeld = active;
    if (active) {
      holdKey(' ');
    } else if (wasHeld) {
      const phase = readPhase();
      const nightOwnsSpace = phase === 'night' && readHero() &&
        running && !minerPending(Date.now()) && tasks.some((task) => task.id === 'night' && task.enabled);
      if (!nightOwnsSpace) releaseKey(' ');
    }
  }

  function setGatherMode(mode) {
    if (gatherState.mode === mode) return;
    gatherState.mode = mode;
    setGatherTarget(null, 0);
    clearGatherLock();
    gatherState.fence = 0;
    gatherState.exiting = false;
    gatherState.departedCity = false;
    gatherState.searchPoint = null;
    resetReturnRoute();
    setGatherAttack(false);
  }

  function stopGather() {
    setGatherMode(null);
    gatherState.nightFinishUntil = 0;
    gatherState.attempts.clear();
    setMoveKeys();
  }

  function setGatherTarget(el, now) {
    if (gatherState.target === el) return;
    gatherState.target = el;
    gatherState.targetSince = now;
    gatherState.targetSeenAt = el ? now : 0;
    gatherState.probeUntil = 0;
    gatherState.probeCount = 0;
    gatherState.stepUntil = 0;
    gatherState.stuckCount = 0;
    gatherState.detourUntil = 0;
    gatherState.anchor = null;
  }

  function clearGatherLock() {
    gatherState.lockedTarget = null;
    gatherState.lastProgressAt = 0;
    gatherState.pips = null;
  }

  function targetAvailable(mark, now) {
    return (gatherState.blacklist.get(mark.el) || 0) <= now;
  }

  function gatherSummary() {
    const types = ['gem', 'crate', 'chest', 'wood', 'stone'];
    const counts = types.map((type) => RESOURCE_NAMES[type] + ' ' + (gatherCounts.get(type)?.complete || 0));
    let unconfirmed = 0;
    let interrupted = 0;
    for (const result of gatherCounts.values()) {
      unconfirmed += result.unconfirmed;
      interrupted += result.interrupted;
    }
    return counts.join(' · ') + ' · 待确认 ' + unconfirmed + ' · 中断 ' + interrupted;
  }

  function recordGatherOutcome(task, type, outcome, detail) {
    const counts = gatherCounts.get(type) || { complete: 0, unconfirmed: 0, interrupted: 0 };
    counts[outcome]++;
    gatherCounts.set(type, counts);
    if (outcome === 'complete') recordHit(task);
    const result = { complete: '确认采完', unconfirmed: '待确认', interrupted: '中断' }[outcome];
    logDiag(task, outcome === 'complete' ? 'hit' : 'skip', RESOURCE_NAMES[type] + ' · ' + result + ' · ' + detail, true);
  }

  function trackGatherAttempt(mark, now) {
    const previous = gatherState.attempts.get(mark.el);
    const existing = previous?.existing || new Set(document.querySelectorAll('.d-fly, .c-banner .c-bsub'));
    gatherState.attempts.set(mark.el, { type: mark.type, x: mark.x, y: mark.y, at: now, existing });
  }

  function observeGatherAttempts(task, now) {
    for (const [el, attempt] of gatherState.attempts) {
      const age = now - attempt.at;
      if (el.isConnected && isHudVisible(el)) {
        if (age > 1200) gatherState.attempts.delete(el);
        continue;
      }
      const wait = attempt.type === 'chest' || attempt.type === 'crate' ? 5200 : 1500;
      const loot = age <= wait + 700 ? gatherLoot(attempt) : null;
      if (!loot && age < wait) continue;
      if (loot) seenLoot.add(loot);
      recordGatherOutcome(task, attempt.type, loot ? 'complete' : 'unconfirmed', loot ? '游戏显示掉落' : '标记消失，等待实机核对');
      gatherState.attempts.delete(el);
      if (gatherState.target === el) setGatherTarget(null, now);
      if (gatherState.lockedTarget === el) clearGatherLock();
    }
  }

  function gatherLoot(attempt) {
    if (attempt.type === 'chest' || attempt.type === 'crate') {
      const banner = document.querySelector('.c-banner:not(.hidden) .c-bsub');
      const text = banner?.textContent || '';
      const origin = attempt.type === 'chest' ? /金宝箱开出来的|from a golden chest/i : /箱子里开出来的|from a crate/i;
      return banner && !attempt.existing.has(banner) && !seenLoot.has(banner) && origin.test(text) ? banner : null;
    }
    if (attempt.type === 'other') return null;
    for (const fly of document.querySelectorAll('.d-fly')) {
      if (attempt.existing.has(fly) || seenLoot.has(fly) || resourceIconType(fly.querySelector('.d-ic')) !== attempt.type) continue;
      const dx = parseFloat(fly.style.left) / window.innerWidth - attempt.x / 100;
      const dy = parseFloat(fly.style.top) / window.innerHeight - attempt.y / 100;
      if (Math.abs(dx) < 0.045 && Math.abs(dy) < 0.10) return fly;
    }
    return null;
  }

  function interruptGatherTarget(task, el, reason) {
    if (!el) return;
    if (gatherState.attempts.has(el) && (!el.isConnected || !isHudVisible(el))) return;
    gatherState.attempts.delete(el);
    recordGatherOutcome(task, resourceType(el), 'interrupted', reason);
  }

  function skipTarget(task, mark, now, reason) {
    gatherState.blacklist.set(mark.el, now + 15000);
    if (gatherState.target === mark.el) setGatherTarget(null, now);
    if (gatherState.lockedTarget === mark.el) clearGatherLock();
    setGatherAttack(false);
    setMoveKeys();
    interruptGatherTarget(task, mark.el, reason);
  }

  function nearestTarget(hero, marks) {
    // 相同透明度无法区分远近，用屏幕位移打破平局。
    const score = (mark) => mark.dist + Math.min(screenDist(hero, mark) / 150, 2);
    return marks.reduce((closest, mark) => (!closest || score(mark) < score(closest) ? mark : closest), null);
  }

  function chooseRegularTarget(hero, marks, home, city) {
    if (!marks.length) return null;
    const point = gatherState.searchPoint;
    const center = city?.wall || city?.center;
    const dx = home ? (point ? point.x - home.x * home.dist : home.x) : pxDx(center, hero);
    const dz = home ? (point ? point.z - home.z * home.dist : home.z) : pxDy(center, hero);
    const length = Math.hypot(dx, dz);
    const nearby = marks.filter((mark) => {
      if (mark.kind === 'preferred') return false;
      const x = pxDx(hero, mark);
      const z = pxDy(hero, mark);
      const distance = Math.hypot(x, z);
      const ahead = x * dx + z * dz > distance * length * 0.75;
      if (mark.kind === 'material' && home?.dist >= INNER_SEARCH_RADIUS - 4) {
        // 外圈主动采木石，避开需要明显朝城堡掉头的长支路。
        return mark.dist <= 12 && (ahead || x * home.x + z * home.z >= -0.25 * distance);
      }
      return mark.op >= 0.98 && (distance <= window.innerHeight * 0.055 ||
        (distance <= window.innerHeight * 0.16 && ahead));
    });
    return nearestTarget(hero, nearby.filter((mark) => mark.kind === 'material')) || nearestTarget(hero, nearby);
  }

  function collectLocked(task, target, now, reason = '采集中 · 游戏已锁定') {
    setMoveKeys();
    gatherState.detourUntil = 0;
    gatherState.anchor = null;
    if (gatherState.lockedTarget !== target.el) {
      clearGatherLock();
      gatherState.lockedTarget = target.el;
    }
    const pips = target.progress.querySelectorAll('i.on').length;
    if (gatherState.pips === null || pips < gatherState.pips) {
      gatherState.lastProgressAt = now;
    }
    gatherState.pips = pips;
    // 游戏最多显示 12 格。满格的高耐久节点需要更多时间才会显示变化。
    if (now - gatherState.lastProgressAt >= (pips === 12 ? 18000 : 8000)) {
      skipTarget(task, target, now, '锁定后长时间无进度');
      return;
    }
    trackGatherAttempt(target, now);
    setGatherAttack(true);
    logDiag(task, 'hit', reason);
  }

  function detectStuck(hero, target, now) {
    const sample = { x: pxDx(hero, target), y: pxDy(hero, target), dist: target.dist, ts: now };
    const anchor = gatherState.anchor;
    if (!movementRequested) {
      gatherState.anchor = null;
      return false;
    }
    if (!anchor || Math.hypot(sample.x - anchor.x, sample.y - anchor.y) >= 5 || sample.dist < anchor.dist - 0.35) {
      gatherState.anchor = sample;
      return false;
    }
    return now - anchor.ts >= 1300;
  }

  function detour(task, hero, target, now) {
    if (++gatherState.stuckCount >= 3) {
      skipTarget(task, target, now, '多次受阻');
      return;
    }
    const perpendicular = Math.abs(pxDx(hero, target)) > Math.abs(pxDy(hero, target)) ? ['w', 's'] : ['a', 'd'];
    gatherState.anchor = null;
    gatherState.detourKeys = new Set([perpendicular[gatherState.stuckCount - 1]]);
    gatherState.detourUntil = now + 550;
    setMoveKeys(gatherState.detourKeys);
    logDiag(task, 'skip', '被挡住 · 侧移绕行');
  }

  function searchForResource(task, hero, home, city, now) {
    if (!home) {
      const center = city.wall || city.center;
      setMoveKeys(keysInDirection(pxDx(center, hero), pxDy(center, hero)));
      logDiag(task, 'skip', '离开城墙附近 · 向外搜索');
      return;
    }
    const x = home.x * home.dist;
    const z = home.z * home.dist;
    let point = gatherState.searchPoint;
    if (!point || now >= point.expiresAt || Math.hypot(point.x - x, point.z - z) < 2) {
      // 已在外面启动时先侧移看一次身边的盲区。从城门出来则直接向外，之后沿外圈换方位。
      const scanNearby = !point && !gatherState.departedCity && home.dist >= 19 && home.dist < 24;
      const bearing = (point?.bearing ?? Math.atan2(home.x, home.z)) + (point || scanNearby ? Math.PI / 8 : 0);
      const radius = scanNearby ? home.dist - 2 : point?.radius === OUTER_SEARCH_RADIUS ? INNER_SEARCH_RADIUS : OUTER_SEARCH_RADIUS;
      point = { bearing, radius, x: Math.sin(bearing) * radius, z: Math.cos(bearing) * radius, expiresAt: now + 8500 };
      gatherState.searchPoint = point;
    }
    const dx = point.x - x;
    const dz = point.z - z;
    setMoveKeys(keysInDirection(dx, dz), Math.hypot(dx, dz) < 8 ? 220 : 650);
    logDiag(task, 'skip', '沿外圈搜索下一片区域');
  }

  function readHome() {
    const el = document.querySelector('.d-tocamp');
    if (!isHudVisible(el)) return null;
    const distance = el.textContent.match(/\d+/);
    const rotation = el.querySelector('.d-arrow')?.style.transform.match(/rotate\(([-\d.]+)deg\)/);
    if (!distance || !rotation) return null;
    const dist = Number(distance[0]);
    const angle = Number(rotation[1]) * Math.PI / 180;
    if (!Number.isFinite(dist) || !Number.isFinite(angle)) return null;
    return { dist, x: -Math.sin(angle), z: Math.cos(angle) };
  }

  function keysInDirection(dx, dz) {
    const keys = new Set();
    const dead = Math.hypot(dx, dz) * 0.28;
    if (dx > dead) keys.add('d');
    else if (dx < -dead) keys.add('a');
    if (dz > dead) keys.add('s');
    else if (dz < -dead) keys.add('w');
    return keys;
  }

  // 城门与仓库在城墙中心的同一轴线上，世界坐标分别为 +9 和 -6。
  function cityProjection() {
    const wall = screenPos(document.querySelector('.d-campwall'));
    const tags = Array.from(document.querySelectorAll('.d-camptag'));
    const storeTag = tags.find(
      (el) => isHudVisible(el) && /仓库|Store|Warehouse/i.test(el.querySelector('b')?.textContent || '')
    ) || (tags.length === 5 ? tags[2] : null);
    const store = screenPos(storeTag);
    if (wall && store) {
      return { wall, gate: { x: wall.x + (wall.x - store.x) * 1.5, y: wall.y + (wall.y - store.y) * 1.5 } };
    }
    // 未建城墙时，用仓库和同一排的军营、矿场估算营地中心。
    if (wall || !store || tags.length !== 5) return null;
    const barracks = screenPos(tags[0]);
    const mine = screenPos(tags[1]);
    if (!barracks || !mine) return null;
    const x = store.x + ((barracks.x + mine.x) / 2 - store.x) * 6 / 3.4;
    const y = store.y + ((barracks.y + mine.y) / 2 - store.y) * 6 / 3.4;
    return { center: { x, y } };
  }

  function insideCity() {
    return isHudVisible(document.querySelector('.d-camp'));
  }

  function resetReturnRoute() {
    gatherState.returnAnchor = null;
    gatherState.returnSide = 0;
    gatherState.returnAligned = false;
    gatherState.slideUntil = 0;
  }

  function alignToGate(dx) {
    const duration = Math.max(35, Math.min(110, Math.abs(dx) * 1.5));
    setMoveKeys(new Set([dx < 0 ? 'a' : 'd']), duration);
  }

  function walkIntoCity(task, hero, now, reason) {
    if (insideCity()) {
      resetReturnRoute();
      setMoveKeys();
      return true;
    }
    const home = readHome();
    if (home && home.dist > 23) {
      resetReturnRoute();
      setMoveKeys(keysInDirection(-home.x, -home.z));
      logDiag(task, 'skip', reason + ' · 沿箭头走');
      return false;
    }
    const city = cityProjection();
    if (city?.center) {
      setMoveKeys(home ? keysInDirection(-home.x, -home.z) : keysToward(hero, city.center));
      logDiag(task, 'skip', reason + ' · 走向营地');
      return false;
    }
    if (home && (!gatherState.returnAligned || home.z <= 0)) {
      // 先保持在城墙外，沿较短的一侧绕到南面的城门。回城箭头在 14.3 米内会隐藏。
      if (home.z > 0 && Math.abs(home.x) <= 0.24) {
        gatherState.returnAligned = true;
      } else {
        if (!gatherState.returnSide) gatherState.returnSide = home.x < 0 ? -1 : 1;
        const radial = Math.max(-0.8, Math.min(0.8, (17.5 - home.dist) / 4));
        const side = gatherState.returnSide;
        setMoveKeys(keysInDirection(-side * home.z + radial * home.x, side * home.x + radial * home.z));
        logDiag(task, 'skip', reason + ' · 绕到城门一侧');
        return false;
      }
    }

    if (!city) {
      if (home) setMoveKeys(keysInDirection(-home.x, -home.z));
      else setMoveKeys();
      logDiag(task, 'skip', reason + (home ? ' · 沿箭头走' : ' · 等待定位'));
      return false;
    }
    const { wall, gate } = city;
    const dx = pxDx(hero, gate);
    if (!gatherState.returnAligned && screenDist(hero, gate) >= 20 &&
        (hero.y < wall.y + (gate.y - wall.y) * 0.7 || Math.abs(dx) > 55)) {
      // 已贴在城墙的背面时，先向外走到箭头重新出现。
      setMoveKeys(keysInDirection(pxDx(wall, hero), pxDy(wall, hero)));
      logDiag(task, 'skip', reason + ' · 退到城墙外沿');
      return false;
    }
    gatherState.returnAligned = true;
    const worldDx = home ? -home.x * home.dist : null;
    if (worldDx === null ? Math.abs(dx) <= 14 : Math.abs(worldDx) <= 0.85) {
      setMoveKeys(new Set(['w']), 220);
      logDiag(task, 'skip', reason + ' · 穿过城门');
      return false;
    }
    if (now < gatherState.slideUntil) {
      setMoveKeys(new Set([gatherState.slideDir]));
      logDiag(task, 'skip', reason + ' · 贴墙找门');
      return false;
    }
    const offset = { x: pxDx(hero, gate), y: pxDy(hero, gate), ts: now };
    const anchor = gatherState.returnAnchor;
    if (!anchor || Math.hypot(offset.x - anchor.x, offset.y - anchor.y) >= 6) {
      gatherState.returnAnchor = offset;
    } else if (now - anchor.ts >= 1200) {
      gatherState.returnAnchor = null;
      gatherState.slideUntil = now + 850;
      gatherState.slideDir = gatherState.slideDir === 'a' ? 'd' : 'a';
      setMoveKeys(new Set([gatherState.slideDir]));
      logDiag(task, 'skip', reason + ' · 贴墙找门');
      return false;
    }
    alignToGate(worldDx === null ? dx : worldDx * window.innerHeight / 32);
    logDiag(task, 'skip', reason + ' · 走向城门');
    return false;
  }

  function leaveCity(task, hero, inCity) {
    const city = cityProjection();
    if (!city) {
      setMoveKeys();
      logDiag(task, 'skip', '等待营地标记');
      return;
    }
    const gate = city.gate;
    const dx = gate ? pxDx(hero, gate) : 0;
    if (!inCity || Math.abs(dx) <= 14) {
      setMoveKeys(new Set(['s']));
      logDiag(task, 'skip', '出城 · 穿过城门');
    } else {
      alignToGate(dx);
      logDiag(task, 'skip', '出城 · 走向城门');
    }
  }

  function approachTarget(task, hero, target, now, rejectedLock, shortage) {
    if (now - gatherState.targetSince >= 15000) {
      skipTarget(task, target, now, '接近目标超时');
      return;
    }
    if (now < gatherState.detourUntil) {
      setMoveKeys(gatherState.detourKeys);
      logDiag(task, 'skip', '绕开障碍');
      return;
    }
    if (detectStuck(hero, target, now)) {
      detour(task, hero, target, now);
      return;
    }
    const stepping = now < gatherState.stepUntil;
    if (stepping || target.op < 0.999 || screenDist(hero, target) > 60 || rejectedLock) {
      gatherState.probeUntil = 0;
      const keys = stepping ? keysInDirection(pxDx(hero, target), pxDy(hero, target)) : keysToward(hero, target);
      if (!keys.size && target.op < 0.999) {
        skipTarget(task, target, now, '标记方向无法确认');
        return;
      }
      setMoveKeys(keys, screenDist(hero, target) < 100 ? 140 : 650);
      logDiag(task, 'skip', shortage ? '补库存 · ' + RESOURCE_NAMES[target.type] :
        '贴近资源 · ' + RESOURCE_NAMES[target.type]);
      return;
    }

    // 敌人在攻击范围内时会优先锁敌。短暂试探，没锁到节点就挪一步。
    setMoveKeys();
    if (!gatherState.probeUntil) gatherState.probeUntil = now + 850;
    if (now < gatherState.probeUntil) {
      trackGatherAttempt(target, now);
      setGatherAttack(true);
      logDiag(task, 'skip', '近身试探 · 等待游戏锁定');
      return;
    }
    if (++gatherState.probeCount >= 3) {
      skipTarget(task, target, now, '试探后仍未锁定');
      return;
    }
    gatherState.probeUntil = 0;
    gatherState.stepUntil = now + 550;
    setMoveKeys(keysInDirection(pxDx(hero, target), pxDy(hero, target)), 140);
    logDiag(task, 'skip', '贴近一步再试');
  }

  function canReachBeforeNight(hero, mark, seconds) {
    if (seconds === null || mark.tgt) return true;
    const distance = mark.op >= 0.999 ? Math.min(mark.dist, screenDist(hero, mark) * 0.035) : mark.dist;
    const approach = Math.max(0, distance - 2.5) / 5;
    return seconds >= approach + 2;
  }

  function performGather(task) {
    const hero = readHero();
    const phase = readPhase();
    if (!hero || !phase) {
      stopGather();
      logDiag(task, 'skip', '等待游戏标记');
      return;
    }
    const now = Date.now();
    observeGatherAttempts(task, now);
    const needMiner = minerPending(now);
    if (phase !== 'night') gatherState.nightFinishUntil = 0;
    if (!needMiner && phase === 'night' && gatherState.mode === 'day' && gatherState.lockedTarget) {
      if (!gatherState.nightFinishUntil) gatherState.nightFinishUntil = now + 6000;
      const locked = readMarks().find((mark) => mark.tgt && mark.el === gatherState.lockedTarget);
      if (locked && now < gatherState.nightFinishUntil) {
        collectLocked(task, locked, now, '入夜 · 收尾 ' + RESOURCE_NAMES[locked.type]);
        return;
      }
    }
    const mode = needMiner ? 'miner' : phase === 'night' ? 'return' : 'day';
    const reason = needMiner ? '核验矿工 · 回城' : '夜间回城';
    if (gatherState.mode === 'day' && mode !== 'day') {
      for (const el of new Set([gatherState.target, gatherState.lockedTarget])) {
        interruptGatherTarget(task, el, reason);
      }
    }
    setGatherMode(mode);
    if (mode !== 'day') {
      if (walkIntoCity(task, hero, now, reason)) {
        logDiag(task, 'skip', mode === 'miner' ? '在城内核验矿工' : '城内驻守');
      }
      return;
    }

    const home = readHome();
    const inCity = insideCity();
    if (inCity) gatherState.exiting = true;
    if (inCity || (gatherState.exiting && !home)) {
      setGatherAttack(false);
      setGatherTarget(null, now);
      clearGatherLock();
      const upgradeTask = inCity && tasks.find((item) => item.type === 'castle' && item.enabled);
      const waitingForUpgrade = upgradeTask && performCastleUpgrade(upgradeTask, now);
      if (!running) return;
      if (waitingForUpgrade) {
        setMoveKeys();
        logDiag(task, 'skip', '城内等待升级确认');
        return;
      }
      leaveCity(task, hero, inCity);
      return;
    }
    if (gatherState.exiting) gatherState.departedCity = true;
    gatherState.exiting = false;
    const city = home ? null : cityProjection();
    if (!home && !city) {
      setGatherAttack(false);
      setGatherTarget(null, now);
      clearGatherLock();
      setMoveKeys();
      logDiag(task, 'skip', '等待营地定位 · 暂停搜索');
      return;
    }
    const returning = !!home && gatherState.fence > 0 && home.dist > gatherState.fence;
    const marks = returning ? [] : readMarks();
    const outsideSearch = !!home && home.dist >= SEARCH_LIMIT;
    const activeLock = marks.find((mark) => mark.tgt);
    const locked = activeLock && targetAvailable(activeLock, now) ? activeLock : null;
    const seconds = phase === 'dusk' ? readDaySeconds() : null;
    let selected = marks.find((mark) => mark.el === gatherState.target && targetAvailable(mark, now));
    if (selected && !canReachBeforeNight(hero, selected, seconds)) {
      interruptGatherTarget(task, selected.el, '剩余白天时间不足');
      setGatherTarget(null, now);
      selected = null;
    }
    if (selected) gatherState.targetSeenAt = now;
    const available = outsideSearch ? [] : marks.filter((mark) => !mark.tgt && targetAvailable(mark, now) && canReachBeforeNight(hero, mark, seconds));
    const shortages = materialShortages(task);
    const replenishment = shortages.has(selected?.type) ? selected :
      nearestTarget(hero, available.filter((mark) => shortages.has(mark.type) && mark.dist <= 12));
    const preferred = selected?.kind === 'preferred' ? selected : nearestTarget(hero, available.filter((mark) => mark.kind === 'preferred'));
    const priority = replenishment || preferred;
    // 已进入攻击范围的木石也要采，其他普通节点只顺手收一击，或打完已开始采的节点。
    const canCollect = locked && (!priority || locked.kind !== 'other' || locked.el === gatherState.lockedTarget ||
      locked.progress.querySelectorAll('i.on').length === 1);
    if (!canCollect && gatherState.lockedTarget) {
      // 附近资源抢锁时暂停接近计时，解锁后继续原来的目标。
      if (!selected && gatherState.lockedTarget === gatherState.target) setGatherTarget(null, now);
      else if (gatherState.target) gatherState.targetSince = now;
      clearGatherLock();
    }
    const waitingForMark = gatherState.target && !selected && now - gatherState.targetSeenAt < 900;
    if (!selected && !waitingForMark && gatherState.target && !gatherState.attempts.has(gatherState.target)) {
      interruptGatherTarget(task, gatherState.target, '资源标记丢失');
      setGatherTarget(null, now);
    }
    if (returning || (outsideSearch && !canCollect && (home.dist >= PURSUIT_RADIUS || (!selected && !waitingForMark)))) {
      if (!returning) {
        gatherState.fence = OUTER_SEARCH_RADIUS - 3;
        if (selected) gatherState.blacklist.set(selected.el, now + 15000);
        interruptGatherTarget(task, gatherState.target, '超出采集范围 · 回到搜索带');
      }
      setGatherAttack(false);
      setGatherTarget(null, now);
      setMoveKeys(keysInDirection(-home.x, -home.z));
      logDiag(task, 'skip', '超出采集范围 · 回到搜索带');
      return;
    }
    gatherState.fence = 0;
    if (canCollect) {
      if (priority && !waitingForMark) setGatherTarget(priority.el, now);
      collectLocked(task, locked, now);
      return;
    }
    if (waitingForMark && (!priority || isPreferred(resourceType(gatherState.target)))) {
      setGatherAttack(false);
      setMoveKeys();
      logDiag(task, 'skip', '等待已选资源重新显示');
      return;
    }
    const target = priority || selected || chooseRegularTarget(hero, available, home, city);
    if (selected && target && selected.el !== target.el && !selected.tgt) {
      interruptGatherTarget(task, selected.el, '库存优先级调整');
    }
    setGatherTarget(target?.el || null, now);
    if (target) {
      approachTarget(task, hero, target, now, !!activeLock, shortages.has(target.type));
    } else if (seconds !== null && seconds < 4) {
      setMoveKeys();
      logDiag(task, 'skip', '临近入夜 · 等待近处资源');
    } else {
      searchForResource(task, hero, home, city, now);
    }
    // 试探跨多个采样周期，期间保留空格。走位时立即松开。
    if (!target || !gatherState.probeUntil || now >= gatherState.probeUntil) setGatherAttack(false);
  }

  // ===== 矿工：使用专用按钮状态，等 HUD 确认后记一次 =====
  function readMiner() {
    const button = document.querySelector('button.d-btn.miners');
    if (!button) return null;
    if (!isHudVisible(button)) return { state: 'locked' };
    const cost = button.querySelector('.d-cost')?.textContent || '';
    const count = Number(cost.match(/\d+/)?.[0]) || null;
    if (button.classList.contains('on')) return { button, state: 'out', count };
    if (button.classList.contains('ok')) return { button, state: 'home', count };
    return { button, state: 'unavailable', count: null };
  }

  function minerEnabled() {
    return tasks.some((task) => task.id === 'miner' && task.enabled);
  }

  function resetMinerCheck() {
    minerState.needsCheck = true;
    minerState.checkedDay = null;
    minerState.lastPress = 0;
    minerState.pressCount = 0;
    minerState.giveUpUntil = 0;
  }

  function minerDay() {
    return document.querySelector('.h-dtx > b')?.textContent.trim() || '';
  }

  function minerPending(now) {
    if (!running || !minerEnabled() || now < minerState.giveUpUntil) return false;
    if (minerState.needsCheck) return true;
    const day = minerDay();
    if (day && day !== minerState.checkedDay) return true;
    // 城外按钮沿用上次渲染结果，只有营地里的按钮可以作为新证据。
    return insideCity() && readMiner()?.state === 'home';
  }

  function stopMinerWalk() {
    if (!minerState.walking) return;
    minerState.walking = false;
    resetReturnRoute();
    setMoveKeys();
  }

  function performMiner(task) {
    const hero = readHero();
    const now = Date.now();
    if (!hero) {
      stopMinerWalk();
      logDiag(task, 'skip', '等待英雄标记');
      return;
    }
    if (!insideCity()) {
      if (!minerPending(now)) {
        stopMinerWalk();
        logDiag(task, 'skip', now < minerState.giveUpUntil ? '派出未确认 · 暂停重试' : '本日已在城内核验');
        return;
      }
      // 白天采集开启时，由它统一控制移动键。
      if (!tasks.some((item) => item.id === 'gather' && item.enabled)) {
        minerState.walking = true;
        walkIntoCity(task, hero, now, '核验矿工 · 回城');
      } else {
        logDiag(task, 'skip', '等候回城核验矿工');
      }
      return;
    }
    stopMinerWalk();
    const info = readMiner();
    if (!info) {
      logDiag(task, 'skip', '等待城内矿工按钮');
      return;
    }
    if (info.state !== 'home') {
      const confirmed = info.state === 'out' && minerState.pressCount > 0;
      if (confirmed) recordHit(task);
      minerState.needsCheck = false;
      minerState.checkedDay = minerDay();
      minerState.pressCount = 0;
      minerState.lastPress = 0;
      minerState.giveUpUntil = 0;
      const miners = info.count ? ' · ' + info.count + ' 个' : '';
      const reason = { out: '矿工正在采集', locked: '矿工尚未解锁', unavailable: '没有待派的矿工' }[info.state];
      logDiag(task, confirmed ? 'hit' : 'skip', (confirmed ? '已确认矿工派出' : reason) + miners);
      return;
    }
    minerState.needsCheck = true;
    if (now < minerState.giveUpUntil) {
      logDiag(task, 'skip', '派出未确认 · 暂停重试');
      return;
    }
    if (now - minerState.lastPress < 8000) {
      logDiag(task, 'skip', '等待派出确认');
      return;
    }
    if (minerState.pressCount >= 4) {
      minerState.giveUpUntil = now + 120000;
      minerState.pressCount = 0;
      logDiag(task, 'skip', '派出未确认 · 暂停 2 分钟');
      return;
    }
    const rect = info.button.getBoundingClientRect();
    if (!rect.width || !rect.height || !isEnabled(info.button)) {
      logDiag(task, 'skip', '矿工按钮暂不可用');
      return;
    }
    minerState.pressCount++;
    minerState.lastPress = now;
    fireMouseClick(info.button, rect.left + rect.width / 2, rect.top + rect.height / 2);
    logDiag(task, 'skip', '已请求派出 · 等待确认');
  }

  function visibleButtonCenter(button) {
    if (!button?.isConnected || !isEnabled(button)) return null;
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  }

  function performCastleUpgrade(task, now) {
    if (!readHero() || !insideCity() || isHudVisible(document.querySelector('.h-arena'))) {
      logDiag(task, 'skip', '等待人物回到自家城内');
      return false;
    }
    const wall = document.querySelector('.h-wall:not(.hidden)');
    if (!isHudVisible(wall)) {
      logDiag(task, 'skip', '等待城堡建成');
      return false;
    }
    const button = document.querySelector('.d-camp > button.d-btn.build');
    const label = getText(button?.querySelector('.h-btx > b'));
    const cost = button?.querySelector('.d-cost');
    if (!label || !cost) {
      logDiag(task, 'skip', '等待城堡升级按钮');
      return false;
    }
    // 桌面版将目标写在按钮名中，移动界面将目标写在费用栏。
    const next = label.split(' · ')[1] ?? getText(cost);
    const wallLimit = getText(wall.querySelector(':scope > span')).split('/')[1]?.trim();
    if (castleRequest) {
      if (next !== castleRequest.next && wallLimit && wallLimit !== castleRequest.wallLimit) {
        recordHit(task);
        logDiag(task, 'hit', '已确认升级 · ' + castleRequest.next);
        castleRequest = null;
        return false;
      }
      const elapsed = now - castleRequest.at;
      logDiag(task, 'skip', elapsed < 30000 ? '等待升级结果' : '升级结果未确认 · 请在游戏内核对');
      return elapsed < 4000;
    }
    if (!next || !button.classList.contains('ok')) {
      logDiag(task, 'skip', next ? '升级材料不足' : '城堡已满级');
      return false;
    }
    if (minerPending(now)) {
      logDiag(task, 'skip', '优先核验矿工 · 暂缓升级');
      return false;
    }
    const point = visibleButtonCenter(button);
    if (!point || document.querySelector('.m-sheetbg')) {
      logDiag(task, 'skip', '等待升级按钮可用');
      return false;
    }
    setMoveKeys();
    fireMouseClick(button, point.x, point.y);
    const sheet = document.querySelector('.m-sheetbg');
    if (sheet) {
      const confirm = sheet.querySelector('button.m-sok:not(.poor)');
      const confirmation = visibleButtonCenter(confirm);
      const title = getText(sheet.querySelector('.m-stitle'));
      if (!confirmation || !insideCity() || getText(sheet.querySelector('.m-ssub')) !== next ||
          !/^(老家升到 \d+ 级|Upgrade home to Lv \d+|ترقية البيت إلى المستوى \d+)$/i.test(title) ||
          pauseIfBlocked() || (!document.hasFocus() && !foregroundVerified)) {
        logDiag(task, 'skip', '请检查游戏中的升级确认');
        return false;
      }
      fireMouseClick(confirm, confirmation.x, confirmation.y);
    }
    castleRequest = { next, wallLimit, at: now };
    logDiag(task, 'skip', '已请求升级 · 等待确认');
    return true;
  }

  function performPopup(task) {
    const button = document.querySelector('.h-tip:not(.hidden) > button.h-tipok');
    const rect = button?.getBoundingClientRect();
    if (!rect?.width || !rect.height || !isEnabled(button)) {
      logDiag(task, 'skip', '没有待关闭的教程提示');
      return;
    }
    const now = Date.now();
    if (now - popupState.lastClick < 1000) {
      logDiag(task, 'skip', '刚点过弹窗');
      return;
    }
    popupState.lastClick = now;
    fireMouseClick(button, rect.left + rect.width / 2, rect.top + rect.height / 2);
    recordHit(task);
    logDiag(task, 'hit', '已关闭教程提示');
  }

  function performClick(task) {
    if (task.id === 'night') {
      const phase = readPhase();
      if (phase !== 'night' || !readHero()) {
        if (!gatherState.spaceHeld) releaseKey(task.key);
        logDiag(task, 'skip', phase && phase !== 'night' ? '尚未入夜' : '等待游戏标记');
        return;
      }
      holdKey(task.key);
      recordHit(task);
      logDiag(task, 'hit', '已按住空格');
      return;
    }
    // 修墙只在城墙内可用：游戏在营外会隐藏 .d-camp 操作栏
    if (task.id === 'repair') {
      const campBox = document.querySelector('.d-camp');
      if (!campBox || campBox.classList.contains('hidden')) {
        logDiag(task, 'skip', '不在城墙内，无法修墙');
        return;
      }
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
    fireMouseClick(resolved.el, resolved.x + rand(-4, 4), resolved.y + rand(-3, 3));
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
    'w': { code: 'KeyW', keyCode: 87 },
    'a': { code: 'KeyA', keyCode: 65 },
    's': { code: 'KeyS', keyCode: 83 },
    'd': { code: 'KeyD', keyCode: 68 }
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

  function holdKey(key) {
    const now = Date.now();
    const last = lastKeyPress.get(key) || 0;
    if (!heldKeys.has(key) || now - last >= rand(900, 1300)) {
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

  function logDiag(task, kind, reason, force = false) {
    const now = Date.now();
    const s = stats.get(task.id) || { count: 0, last: 0 };
    s.kind = kind;
    s.reason = reason;
    stats.set(task.id, s);
    updateTaskMeta(task.id);

    const sig = kind + '|' + reason;
    const prev = diagLast.get(task.id);
    if (!force && prev && prev.sig === sig && now - prev.ts < 5000) return;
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
      if (!e.isTrusted || e.target.closest('.sca-icon-btn')) return;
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
        if (!ev.isTrusted) return;
        const maxLeft = window.innerWidth - target.offsetWidth - 4;
        const maxTop = window.innerHeight - target.offsetHeight - 4;
        target.style.left = Math.max(4, Math.min(maxLeft, left + ev.clientX - startX)) + 'px';
        target.style.top = Math.max(4, Math.min(maxTop, top + ev.clientY - startY)) + 'px';
      };
      const up = (ev) => {
        if (!ev.isTrusted) return;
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
    if (!panelRoot) return;
    const el = document.createElement('div');
    el.className = 'sca-toast';
    el.textContent = message;
    panelRoot.appendChild(el);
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
