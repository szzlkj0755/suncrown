(() => {
  'use strict';

  const STORAGE_KEY = 'sca_tasks_v1';
  const HIDDEN_KEY = 'sca_panel_hidden_v1';
  const CASTLE_CONFIRM_TIMEOUT = 30000;
  const STOCK_FIELDS = { wood: 'woodFloor', stone: 'stoneFloor' };
  const NOTICE_BUTTONS = [
    '.h-tip:not(.hidden) > button.h-tipok',
    '#hud .rankmodal[data-panel="invwel"]:not(.hidden) .d-invwel .d-arbtns > button.d-abtn:not(.ok)',
    '.k-news .k-nrow > button.w-act.alt',
    '#hud .wn-wrap .wn-card > button.wn-ok'
  ].join(', ');
  const GAME_DIALOGS = [
    '[role="alertdialog"]', '#hud .rankmodal:not(.hidden)', '#hud .m-sheetbg',
    '#hud .wn-wrap', '.k-news', '.w-wrap:not(.hidden)', '.sp-wrap:not(.hidden)'
  ].join(', ');

  // 固定任务。旧版存档继续保留开关、间隔和修墙阈值。
  const DEFAULT_TASKS = [
    {
      id: 'repair',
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
      enabled: true,
      interval: 500,
      type: 'key',
      key: ' ',
      duskDelay: 5,
      icon: '🌙'
    },
    {
      id: 'miner',
      enabled: true,
      interval: 1200,
      type: 'miner',
      icon: '⛏️'
    },
    {
      id: 'castle',
      enabled: false,
      interval: 1400,
      type: 'castle',
      icon: '🏰'
    },
    {
      id: 'gather',
      enabled: false,
      interval: 300,
      type: 'gather',
      woodFloor: 0,
      stoneFloor: 0,
      woodPerStone: 0,
      icon: '🌲'
    },
    {
      id: 'popup',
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
    attempts: new Map(),
    blacklist: new WeakMap(),
    probeUntil: 0,
    probeCount: 0,
    anchor: null,
    stuckCount: 0,
    detourUntil: 0,
    detourKeys: null,
    northSweep: null,
    searchPoint: null,
    stepUntil: 0,
    lastProgressAt: 0,
    pips: null,
    spaceHeld: false,
    mode: null,
    fence: 0,
    exiting: false,
    departedCity: false,
    returnSide: 0,
    returnAligned: false,
    returnProgress: null,
    returnBackingUntil: 0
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
  let language = 'en';
  let tasks = [];
  let running = false;
  let pauseNotice = '';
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
  let miniEl = null;
  let miniDot = null;
  let miniText = null;
  let miniBtn = null;
  // 黄昏提示首次出现的时间，用于延迟回城（不持久化）。
  let duskSeenAt = 0;
  const gameObserver = new MutationObserver((changes) => {
    if (!running || pauseIfBlocked() || gatherState.mode === 'return' ||
        !changes.some((change) => change.type === 'attributes') || readPhase() !== 'dusk') return;
    const task = tasks.find((item) => item.enabled && item.id === 'night') ||
      tasks.find((item) => item.enabled && item.id === 'gather');
    if (!duskSeenAt) duskSeenAt = Date.now();
    if (task) schedule(task, Math.max(0, duskSeenAt + duskDelayMs() - Date.now()));
  });

  init();

  async function init() {
    try {
      const data = await chrome.storage.local.get([STORAGE_KEY, HIDDEN_KEY, SCA_I18N.storageKey]);
      language = SCA_I18N.normalize(data[SCA_I18N.storageKey]);
      tasks = loadTasks(data[STORAGE_KEY]);
      saveTasks();
      buildPanel();
      renderLanguage();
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
      if (changes[SCA_I18N.storageKey]) {
        applyLanguage(changes[SCA_I18N.storageKey].newValue);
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
        setRunning(false, 'manualPause');
      }
    }, true);

    document.addEventListener('pointerdown', (e) => {
      if (running && e.isTrusted && e.target.closest?.('#gl, .d-camp > button.d-btn, .h-auto, .m-stick, .m-atk')) {
        setRunning(false, 'manualPause');
      }
    }, true);
    // 游戏在失焦或隐藏时会清空输入。释放旧按键，让后续任务重新判断。
    window.addEventListener('blur', releaseAllKeys);
    window.addEventListener('pagehide', () => {
      if (running) setRunning(false, 'leftGame');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) releaseAllKeys();
    });
    window.addEventListener('offline', () => {
      if (running) setRunning(false, 'offline');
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
      const name = SCA_I18N.text('zh-CN', def.id + 'Name');
      const prev = old.find((t) => t && t.id === def.id) ||
        old.find((t) => t && (t.name === name ||
          (def.id === 'repair' && t.name === '防守·智能修墙') ||
          (def.id === 'popup' && (t.name === '自动点弹窗' || t.name === '关闭教程提示'))));
      const task = { ...def, name, desc: SCA_I18N.text('zh-CN', def.id + 'Desc') };
      if (prev) {
        if (typeof prev.enabled === 'boolean') task.enabled = prev.enabled;
        if (Number(prev.interval) >= 100) task.interval = Number(prev.interval);
        if (def.id === 'repair' && prev.condValue) task.condValue = String(prev.condValue);
        if (def.id === 'night') task.duskDelay = readDuskDelay(prev.duskDelay, def.duskDelay);
        if (def.id === 'gather') {
          for (const field of Object.values(STOCK_FIELDS)) task[field] = stockFloor(prev[field], def[field]);
          task.woodPerStone = readRatio(prev.woodPerStone, def.woodPerStone);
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

  function readDuskDelay(value, fallback) {
    if (value === '' || value == null) return fallback;
    const sec = Number(value);
    return Number.isFinite(sec) && sec >= 0 && sec <= 600 ? sec : fallback;
  }

  function duskDelayMs() {
    const night = tasks.find((item) => item.id === 'night');
    return readDuskDelay(night && night.duskDelay, 5) * 1000;
  }

  function readRatio(value, fallback) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return fallback;
    const ratio = Number(value);
    return Number.isFinite(ratio) && ratio >= 0 ? ratio : fallback;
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
        '<span class="sca-title"></span>' +
        '<button type="button" class="sca-btn sca-primary sca-head-run" data-act="headRun"></button>' +
        '<button type="button" class="sca-icon-btn sca-language" data-act="language"></button>' +
        '<button type="button" class="sca-icon-btn" data-act="collapse" data-title="collapse">−</button>' +
        '<button type="button" class="sca-icon-btn" data-act="hide" data-title="hidePanel">×</button>' +
      '</div>' +
      '<div class="sca-body">' +
        '<div class="sca-toolbar">' +
          '<button class="sca-btn sca-primary" data-act="run"></button>' +
          '<button class="sca-btn" data-act="selectAll" data-text="selectAll"></button>' +
          '<button class="sca-btn" data-act="clearAll" data-text="clearAll"></button>' +
          '<button class="sca-btn" data-act="diag"></button>' +
        '</div>' +
        '<div class="sca-pause" role="status" hidden></div>' +
        '<div class="sca-diag" style="display:none;"></div>' +
        '<div class="sca-tasks"></div>' +
      '</div>';

    // 面板隐藏后显示的迷你状态条：运行状态 + 启动/停止按钮。
    miniEl = document.createElement('div');
    miniEl.className = 'sca-mini';
    miniEl.innerHTML =
      '<span class="sca-mini-label"><span class="sca-dot"></span><span class="sca-mini-text"></span></span>' +
      '<button type="button" class="sca-btn sca-primary" data-act="run"></button>' +
      '<button type="button" class="sca-icon-btn" data-act="show" data-title="showPanel">▤</button>';
    miniDot = miniEl.querySelector('.sca-dot');
    miniText = miniEl.querySelector('.sca-mini-text');
    miniBtn = miniEl.querySelector('[data-act="run"]');
    miniEl.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.getAttribute('data-act');
      if (act === 'run') setRunning(!running);
      else if (act === 'show') showPanel();
    });
    makeDraggable(miniEl.querySelector('.sca-mini-label'), miniEl);
    panelRoot.appendChild(panel);
    panelRoot.appendChild(miniEl);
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
  }

  function t(message) {
    return SCA_I18N.text(language, message);
  }

  function applyLanguage(value) {
    const next = SCA_I18N.normalize(value);
    if (next === language) return;
    language = next;
    renderLanguage();
  }

  function renderLanguage() {
    panel.lang = language;
    panel.querySelector('.sca-title').textContent = t('panelTitle') + ' v' + chrome.runtime.getManifest().version;
    for (const el of panel.querySelectorAll('[data-text]')) el.textContent = t(el.dataset.text);
    for (const el of miniEl.querySelectorAll('[data-title]')) {
      el.title = t(el.dataset.title);
      el.setAttribute('aria-label', el.title);
    }
    for (const el of panel.querySelectorAll('[data-title]')) {
      el.title = t(el.dataset.title);
      el.setAttribute('aria-label', el.title);
    }
    SCA_I18N.updateLanguageButton(panel.querySelector('[data-act="language"]'), language);
    panel.querySelector('[data-act="diag"]').textContent = t(diagEl.style.display === 'none' ? 'diagnostics' : 'hideDiagnostics');
    updateStatusUI();
    render();
    if (diagEl.style.display !== 'none') renderDiag();
    for (const el of panelRoot.querySelectorAll('.sca-toast')) {
      el.lang = language;
      el.textContent = t(el.dataset.message);
    }
  }

  async function changeLanguage() {
    try {
      const next = SCA_I18N.otherLanguage(language);
      await chrome.storage.local.set({ [SCA_I18N.storageKey]: next });
      applyLanguage(next);
    } catch (err) {
      console.warn('[SCA] language update failed', err);
    }
  }

  function onPanelClick(e) {
    if (!e.isTrusted) return;
    const actEl = e.target.closest('[data-act]');
    if (!actEl || !panel.contains(actEl)) return;
    const act = actEl.getAttribute('data-act');
    if (act === 'language') {
      changeLanguage();
    } else if (act === 'collapse') {
      panel.classList.toggle('sca-collapsed');
      actEl.textContent = panel.classList.contains('sca-collapsed') ? '+' : '−';
    } else if (act === 'hide') {
      hidePanel();
    } else if (act === 'run' || act === 'headRun') {
      setRunning(!running);
    } else if (act === 'selectAll' || act === 'clearAll') {
      setAllEnabled(act === 'selectAll');
    } else if (act === 'diag') {
      const show = diagEl.style.display === 'none';
      diagEl.style.display = show ? '' : 'none';
      actEl.textContent = t(show ? 'hideDiagnostics' : 'diagnostics');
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
    toast(enabled ? 'allSelected' : 'allCleared');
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
      if (task.id === 'castle' && task.enabled) clearExpiredCastleRequest();
      if (running) {
        if (task.enabled) {
          if (task.id === 'gather') stopMinerWalk();
          if (task.id === 'miner') resetMinerCheck();
          schedule(task, task.id === 'miner' ? 0 : undefined);
        } else {
          stopTimer(task.id);
          if (task.id === 'gather') stopGather();
          if (task.id === 'miner') stopMinerWalk();
          if (task.id === 'night') {
            if (!gatherEnabled()) stopNightWalk();
            if (!gatherState.spaceHeld) releaseKey(' ');
          }
        }
      }
    } else if (el.classList.contains('sca-interval')) {
      const n = parseInt(el.value, 10);
      task.interval = Number.isFinite(n) && n >= 100 ? n : 100;
      if (running && task.enabled) {
        stopTimer(task.id);
        schedule(task);
      }
    } else if (el.classList.contains('sca-dusk-delay')) {
      if (e.type !== 'change') return;
      task.duskDelay = readDuskDelay(el.value, task.duskDelay);
      el.value = String(task.duskDelay);
    } else if (el.classList.contains('sca-threshold')) {
      const v = parseFloat(el.value);
      task.condValue = Number.isFinite(v) && v > 0 && v <= 1 ? String(v) : '0.6';
    } else if (task.id === 'gather' && el.classList.contains('sca-stock-floor')) {
      const field = STOCK_FIELDS[el.dataset.resource];
      if (!Object.hasOwn(STOCK_FIELDS, el.dataset.resource)) return;
      task[field] = stockFloor(el.value, task[field]);
      if (e.type === 'change') el.value = String(task[field]);
    } else if (task.id === 'gather' && el.classList.contains('sca-material-ratio')) {
      if (e.type !== 'change') return;
      task.woodPerStone = readRatio(el.value, task.woodPerStone);
      el.value = String(task.woodPerStone);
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
          '<span class="sca-task-name">' + esc(t(task.id + 'Name')) + '</span>' +
          '<label class="sca-check"><input type="checkbox" class="sca-enabled"' + (task.enabled ? ' checked' : '') + '>' + esc(t('enabled')) + '</label>' +
        '</div>' +
        '<div class="sca-task-desc">' + esc(t(task.id + 'Desc')) + '</div>' +
        '<div class="sca-task-state">' +
          '<span class="sca-state sca-state-' + (s.kind || 'idle') + '">' + esc(stateLabel(s.kind)) + '</span>' +
          '<span class="sca-count">' + esc(countPrefix(task.type)) + s.count + '</span>' +
          '<span class="sca-last">' + (s.last ? esc(timeStr(s.last)) : '—') + '</span>' +
        '</div>' +
        (task.id === 'gather' ? '<div class="sca-gather-summary">' + esc(gatherSummary()) + '</div>' : '') +
        '<div class="sca-task-opts">' +
          '<label>' + esc(t('interval')) + ' <input class="sca-input sca-num sca-interval" type="number" min="100" step="100" value="' + task.interval + '"> ms</label>' +
          (task.id === 'repair'
            ? '<label>' + esc(t('threshold')) + ' <input class="sca-input sca-num sca-threshold" type="number" min="0.1" max="1" step="0.1" value="' + esc(task.condValue) + '"></label>'
            : '') +
          (task.id === 'night'
            ? '<label>' + esc(t('duskDelay')) + ' <input class="sca-input sca-num sca-dusk-delay" type="number" min="0" max="600" step="1" value="' + task.duskDelay + '" title="' + esc(t('duskDelayTip')) + '"> s</label>'
            : '') +
          (task.id === 'gather' ? Object.entries(STOCK_FIELDS).map(([type, field]) =>
            '<label>' + esc(t(['stockFloor', [type]])) + ' <input class="sca-input sca-num sca-stock-floor" type="number" min="0" step="1" data-resource="' + type + '" value="' + task[field] + '" title="' + esc(t('stockFloorTip')) + '"></label>'
          ).join('') : '') +
          (task.id === 'gather' ? '<label>' + esc(t('materialRatio')) +
            ' <input class="sca-input sca-num sca-material-ratio" type="number" min="0" step="any" value="' + task.woodPerStone +
            '" title="' + esc(t('materialRatioTip')) + '"></label>' : '') +
        '</div>' +
      '</div>'
    );
  }

  function countPrefix(type) {
    const key = { gather: 'complete', popup: 'dismissed', miner: 'dispatched', castle: 'upgraded' }[type];
    return t(key || 'clicks') + ' ';
  }

  function stateLabel(kind) {
    return t(kind || 'idle');
  }

  function timeStr(ts) {
    return new Date(ts).toLocaleTimeString(language, { hourCycle: 'h23' });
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
    pauseNotice = next ? automationBlockReason() : notice;
    running = next && !pauseNotice;
    if (running) {
      clearExpiredCastleRequest();
      resetMinerCheck();
      startAll();
      // 游戏将账号接管和登录校验等浮层挂在 body 上。
      gameObserver.observe(document.body, { childList: true });
      const hud = document.querySelector('#hud');
      if (hud) gameObserver.observe(hud, { attributes: true, attributeFilter: ['class'] });
    } else {
      gameObserver.disconnect();
      stopAll();
    }
    updateStatusUI();
    toast(pauseNotice || (running ? 'started' : 'stopped'));
  }

  function updateStatusUI() {
    if (!statusDot || !runBtn) return;
    statusDot.classList.toggle('sca-on', running);
    runBtn.textContent = t(running ? 'stop' : 'start');
    runBtn.classList.toggle('sca-danger', running);
    pauseEl.textContent = t(pauseNotice);
    pauseEl.hidden = !pauseNotice;
    const headRun = panel.querySelector('.sca-head-run');
    headRun.textContent = t(running ? 'stop' : 'start');
    headRun.classList.toggle('sca-danger', running);
    miniDot.classList.toggle('sca-on', running);
    miniText.textContent = t(running ? 'miniRunning' : 'miniPaused');
    miniBtn.textContent = t(running ? 'stop' : 'start');
    miniBtn.classList.toggle('sca-danger', running);
    miniEl.title = pauseNotice ? t(pauseNotice) : '';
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
    if (!contextAlive()) return 'reloaded';
    if (!navigator.onLine) return 'offline';
    if (hasVisibleNotice('.takeover .tk-card')) {
      return 'accountInUse';
    }
    if (hasVisibleNotice('.lg-wrap .lg-card, iframe[src^="https://challenges.cloudflare.com/"]')) {
      return 'gameVerification';
    }
    if (hasVisibleNotice('.w-wrap:not(.hidden) .w-dlg:not(.hidden) .w-card.w-verify')) {
      return 'emailVerification';
    }
    return '';
  }

  function pauseIfBlocked() {
    const reason = automationBlockReason();
    if (reason) setRunning(false, reason);
    return Boolean(reason);
  }

  function schedule(task, initialDelay) {
    if (!running) return;
    stopTimer(task.id);
    const interval = initialDelay ?? jitter(Number(task.interval) || 1000, 0.28);
    // 回城仍在走位时低频攻击设置不应拖慢路线更新。
    const walkingHome = task.id === 'night' && gatherState.mode === 'return' && movementRequested;
    const timer = setTimeout(() => {
      timers.delete(task.id);
      if (!running) return;
      const current = tasks.find((t) => t.id === task.id);
      if (pauseIfBlocked() || !current || !current.enabled) return;
      try {
        if (current.type === 'popup') performPopup(current);
        else if (hasVisibleNotice(GAME_DIALOGS)) {
          setMoveKeys();
          releaseAllKeys();
          logDiag(current, 'skip', 'waitForDialog');
        }
        else if (current.type === 'miner') performMiner(current);
        else if (current.type === 'gather') performGather(current);
        else if (current.type === 'castle') performCastleUpgrade(current, Date.now());
        else if (current.id === 'night') performNight(current);
        else if (minerPending(Date.now())) {
          logDiag(current, 'skip', 'waitForMinerCheck');
        }
        else performClick(current);
      } catch (err) {
        if (current.type === 'gather') stopGather();
        if (current.id === 'night') {
          stopNightWalk();
          if (!gatherState.spaceHeld) releaseKey(current.key);
        }
        if (current.type === 'miner') stopMinerWalk();
        console.warn('[SCA] task failed', current.name, err);
        logDiag(current, 'error', ['taskError', err && err.message ? err.message : String(err)]);
      }
      schedule(current);
    }, walkingHome ? Math.min(interval, 450) : interval);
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
      condReason = 'invalidNumberPattern';
      return false;
    }
    if (!match) {
      condReason = ['buttonPatternMismatch', task.condPattern];
      return false;
    }
    const nums = match.slice(1).filter((v) => v !== undefined && v !== '').map(Number);
    if (!nums.length) {
      condReason = 'noCapturedNumbers';
      return false;
    }
    const actual = nums.length >= 2 ? nums[0] / nums[1] : nums[0];
    const expected = Number(task.condValue);
    if (!Number.isFinite(actual) || !Number.isFinite(expected)) {
      condReason = 'invalidNumber';
      return false;
    }
    const pass = task.condOp === '<' ? actual < expected
      : task.condOp === '<=' ? actual <= expected
      : task.condOp === '>' ? actual > expected
      : task.condOp === '>=' ? actual >= expected : true;
    if (!pass) condReason = ['conditionFailed', actual.toFixed(2), task.condOp, expected];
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
  // 绕城半径需大于城墙角楼（约 17 米），否则会贴着角楼来回撞墙。须小于回城的 23 米直走阈值。
  const NORTH_SWEEP_RADIUS = 19.5;
  const RING_MAX_EXTRA = 3;
  const NORTH_SWEEP_MOVE_LIMIT = 15000;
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
      const nightOwnsSpace = running && nightEnabled() && readPhase() === 'night' &&
        insideCity() && readHero() && !minerPending(Date.now());
      if (!nightOwnsSpace) releaseKey(' ');
    }
  }

  function setGatherMode(mode, reason) {
    if (gatherState.mode === mode) return;
    if (gatherState.mode === 'return') releaseKey(' ');
    if (gatherState.mode === 'day' && reason) {
      const gatherTask = tasks.find((task) => task.id === 'gather');
      for (const el of new Set([gatherState.target, gatherState.lockedTarget])) {
        interruptGatherTarget(gatherTask, el, reason);
      }
    }
    gatherState.mode = mode;
    setGatherTarget(null, 0);
    clearGatherLock();
    gatherState.fence = 0;
    gatherState.exiting = false;
    gatherState.departedCity = false;
    gatherState.northSweep = null;
    gatherState.searchPoint = null;
    resetReturnRoute();
    setGatherAttack(false);
  }

  function stopGather() {
    setGatherMode(null);
    gatherState.attempts.clear();
    setMoveKeys();
  }

  function setGatherTarget(el, now) {
    if (gatherState.target === el) return;
    if (el && gatherState.northSweep) gatherState.northSweep.lastAt = null;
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
    const counts = types.map((type) => t(type) + ' ' + (gatherCounts.get(type)?.complete || 0));
    let unconfirmed = 0;
    let interrupted = 0;
    for (const result of gatherCounts.values()) {
      unconfirmed += result.unconfirmed;
      interrupted += result.interrupted;
    }
    return counts.concat(t('unconfirmed') + ' ' + unconfirmed, t('interrupted') + ' ' + interrupted).join(' · ');
  }

  function recordGatherOutcome(task, type, outcome, detail) {
    const counts = gatherCounts.get(type) || { complete: 0, unconfirmed: 0, interrupted: 0 };
    counts[outcome]++;
    gatherCounts.set(type, counts);
    if (outcome === 'complete') recordHit(task);
    logDiag(task, outcome === 'complete' ? 'hit' : 'skip', ['gatherOutcome', [type], [outcome], [detail]], true);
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
      recordGatherOutcome(task, attempt.type, loot ? 'complete' : 'unconfirmed', loot ? 'lootVisible' : 'markDisappeared');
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

  function chooseMaterialTarget(hero, materials, ratio) {
    if (ratio > 0 && materials.length > 1) {
      const wood = gatherCounts.get('wood')?.complete || 0;
      const stone = gatherCounts.get('stone')?.complete || 0;
      // 选使下一次采完后更接近目标占比的材料。两者同样合适时选近处。
      const balance = (stone + 0.5) * ratio - (wood + 0.5);
      if (balance !== 0) {
        const type = balance > 0 ? 'wood' : 'stone';
        const preferred = nearestTarget(hero, materials.filter((mark) => mark.type === type));
        if (preferred) return preferred;
      }
    }
    return nearestTarget(hero, materials);
  }

  function chooseRegularTarget(hero, marks, home, city, ratio) {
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
    return chooseMaterialTarget(hero, nearby.filter((mark) => mark.kind === 'material'), ratio) || nearestTarget(hero, nearby);
  }

  function collectLocked(task, target, now) {
    setMoveKeys();
    if (gatherState.northSweep) gatherState.northSweep.lastAt = null;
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
      skipTarget(task, target, now, 'noProgress');
      return;
    }
    trackGatherAttempt(target, now);
    setGatherAttack(true);
    logDiag(task, 'hit', 'collecting');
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
      skipTarget(task, target, now, 'repeatedlyBlocked');
      return;
    }
    const perpendicular = Math.abs(pxDx(hero, target)) > Math.abs(pxDy(hero, target)) ? ['w', 's'] : ['a', 'd'];
    gatherState.anchor = null;
    gatherState.detourKeys = new Set([perpendicular[gatherState.stuckCount - 1]]);
    gatherState.detourUntil = now + 550;
    setMoveKeys(gatherState.detourKeys);
    logDiag(task, 'skip', 'sidestep');
  }

  // 沿城外圆环绕行。1.2 秒内几乎没有沿圆周前进视为被墙或角楼挡住：先向外退一小段，并加大半径。
  function ringKeys(ring, home, tx, tz, now, baseRadius = NORTH_SWEEP_RADIUS) {
    const angle = Math.atan2(home.x, home.z);
    if (ring.at === undefined) Object.assign(ring, { angle, at: now, push: 0, extra: 0 });
    if (now >= ring.push) {
      let moved = Math.abs(angle - ring.angle);
      if (moved > Math.PI) moved = 2 * Math.PI - moved;
      if (moved >= 0.05) {
        ring.angle = angle;
        ring.at = now;
      } else if (now - ring.at >= 1200) {
        ring.push = now + 1000;
        ring.extra = Math.min(RING_MAX_EXTRA, ring.extra + 1.5);
        ring.angle = angle;
        ring.at = ring.push;
      }
    }
    const pushing = now < ring.push;
    const radial = pushing ? 0.9 : Math.max(-0.8, Math.min(0.8, (baseRadius + ring.extra - home.dist) / 4));
    const scale = pushing ? 0.3 : 1;
    return keysInDirection(tx * scale + radial * home.x, tz * scale + radial * home.z);
  }

  function searchNorthOfCamp(task, home, now) {
    const sweep = gatherState.northSweep;
    if (!sweep) return false;
    // 采集时暂停绕墙。只有搜索期间发出的短时走位会消耗绕行预算。
    if (sweep.lastAt !== null) sweep.movedFor += Math.min(650, now - sweep.lastAt);
    const reachedNorth = home.z < 0 && Math.abs(home.x) <= 0.24;
    if (reachedNorth || sweep.movedFor >= NORTH_SWEEP_MOVE_LIMIT) {
      gatherState.northSweep = null;
      return false;
    }
    sweep.lastAt = now;
    const side = sweep.side;
    sweep.ring ||= {};
    setMoveKeys(ringKeys(sweep.ring, home, side * home.z, -side * home.x, now));
    logDiag(task, 'skip', 'searchNorth');
    return true;
  }

  function searchForResource(task, hero, home, city, now) {
    if (!home) {
      const center = city.wall || city.center;
      setMoveKeys(keysInDirection(pxDx(center, hero), pxDy(center, hero)));
      logDiag(task, 'skip', 'searchOutward');
      return;
    }
    if (searchNorthOfCamp(task, home, now)) return;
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
    logDiag(task, 'skip', 'searchOuterArea');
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

  function readCampTags() {
    const tags = Array.from(document.querySelectorAll('.d-camptag'));
    const storeTag = tags.find(
      (el) => isHudVisible(el) && /仓库|Store|Warehouse/i.test(el.querySelector('b')?.textContent || '')
    ) || (tags.length === 5 ? tags[2] : null);
    return { tags, storeTag };
  }

  function campPixelsPerMeter(barracks, mine) {
    // 军营和矿场在同一排，相距 10.4 米。
    return barracks && mine ? pxDx(barracks, mine) / 10.4 : 0;
  }

  // 城门与仓库在城墙中心的同一轴线上，世界坐标分别为 +9 和 -6。
  function cityProjection() {
    const wall = screenPos(document.querySelector('.d-campwall'));
    const { tags, storeTag } = readCampTags();
    const store = screenPos(storeTag);
    if (wall && store) {
      const gate = { x: wall.x + (wall.x - store.x) * 1.5, y: wall.y + (wall.y - store.y) * 1.5 };
      const pixelsPerMeter = campPixelsPerMeter(screenPos(tags[0]), screenPos(tags[1]));
      return { wall, gate, pixelsPerMeter };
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
    gatherState.returnSide = 0;
    gatherState.returnAligned = false;
    gatherState.returnProgress = null;
    gatherState.returnBackingUntil = 0;
    gatherState.returnRing = null;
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
      logDiag(task, 'skip', ['returnStep', [reason], ['followArrow']]);
      return false;
    }
    const city = cityProjection();
    if (city?.center && (home || hero)) {
      setMoveKeys(home ? keysInDirection(-home.x, -home.z) : keysToward(hero, city.center));
      logDiag(task, 'skip', ['returnStep', [reason], ['approachCamp']]);
      return false;
    }
    if (gatherState.returnBackingUntil) {
      if (!home && now < gatherState.returnBackingUntil) {
        setMoveKeys(hero ? new Set(['s']) : new Set());
        logDiag(task, 'skip', ['returnStep', [reason], ['recoverArrow']]);
        return false;
      }
      gatherState.returnBackingUntil = 0;
    }
    if (home && (!gatherState.returnAligned || home.z <= 0)) {
      // 先保持在城墙外，沿较短的一侧绕到南面的城门。回城箭头在 14.3 米内会隐藏。
      if (home.z > 0 && Math.abs(home.x) <= 0.24) {
        gatherState.returnAligned = true;
      } else {
        if (!gatherState.returnSide) gatherState.returnSide = home.x < 0 ? -1 : 1;
        const side = gatherState.returnSide;
        gatherState.returnRing ||= {};
        setMoveKeys(ringKeys(gatherState.returnRing, home, -side * home.z, side * home.x, now));
        logDiag(task, 'skip', ['returnStep', [reason], ['circleToGate']]);
        return false;
      }
    }

    if (!city || !hero) {
      if (home) setMoveKeys(keysInDirection(-home.x, -home.z));
      else setMoveKeys();
      logDiag(task, 'skip', ['returnStep', [reason], [home ? 'followArrow' : 'waitForPosition']]);
      return false;
    }
    const { wall, gate } = city;
    const dx = pxDx(hero, gate);
    if (!gatherState.returnAligned && screenDist(hero, gate) >= 20 &&
        hero.y < wall.y + (gate.y - wall.y) * 0.7) {
      // 已贴在城墙的背面时，先向外走到箭头重新出现。
      setMoveKeys(keysInDirection(pxDx(wall, hero), pxDy(wall, hero)));
      logDiag(task, 'skip', ['returnStep', [reason], ['backAwayFromWall']]);
      return false;
    }
    gatherState.returnAligned = true;
    const pixelsPerMeter = city.pixelsPerMeter > 0 ? city.pixelsPerMeter : window.innerHeight / 32;
    const worldDx = home ? -home.x * home.dist : dx / pixelsPerMeter;
    if (gatherState.returnProgress || Math.abs(worldDx) <= (home ? 0.9 : 1.1)) {
      // 进入门道后持续直走，避免受投影变化影响而反复修正横向位置。
      const northProgress = pxDy(hero, gate) / pixelsPerMeter;
      const previous = movementRequested ? gatherState.returnProgress : null;
      const advancing = !previous || northProgress >= previous.distance + 0.35;
      // 撞墙也可能沿墙向前滑，明显偏出门道时一并重新定位。
      if (previous && (Math.abs(worldDx) > 2 || (!advancing && now - previous.at >= 1600))) {
        gatherState.returnProgress = null;
        gatherState.returnBackingUntil = now + 4500;
        setMoveKeys(new Set(['s']));
        logDiag(task, 'skip', ['returnStep', [reason], ['gateBlocked']]);
        return false;
      }
      if (advancing) gatherState.returnProgress = { distance: northProgress, at: now };
      setMoveKeys(new Set(['w']));
      logDiag(task, 'skip', ['returnStep', [reason], ['passGate']]);
      return false;
    }

    const duration = Math.min(160, Math.max(25, Math.abs(worldDx) * 45));
    setMoveKeys(new Set([worldDx < 0 ? 'a' : 'd']), duration);
    logDiag(task, 'skip', ['returnStep', [reason], ['approachGate']]);
    return false;
  }

  function leaveCity(task, hero, inCity) {
    const city = cityProjection();
    if (!city) {
      setMoveKeys();
      logDiag(task, 'skip', 'waitForCampMarker');
      return;
    }
    const gate = city.gate;
    const dx = gate ? pxDx(hero, gate) : 0;
    if (!inCity || Math.abs(dx) <= 14) {
      setMoveKeys(new Set(['s']));
      logDiag(task, 'skip', 'exitThroughGate');
    } else {
      alignToGate(dx);
      logDiag(task, 'skip', 'exitApproachGate');
    }
  }

  function walkToNorthGuard(task, hero) {
    const { tags, storeTag } = readCampTags();
    const store = screenPos(storeTag);
    const pixelsPerMeter = campPixelsPerMeter(screenPos(tags[0]), screenPos(tags[1]));
    if (!hero || !store || pixelsPerMeter <= 0) {
      releaseKey(' ');
      setMoveKeys();
      logDiag(task, 'skip', 'guardWaitForCamp');
      return false;
    }

    // 仓库标签随建筑等级升高。先换算成英雄标记的高度，再将目标移到仓库以北、城墙以内。
    const storeLevel = Number(getText(storeTag.querySelector('b')).match(/\bLv\s+(\d+)$/i)?.[1] || 0);
    const storeHeight = storeLevel ? 2.7 + Math.min(storeLevel, 10) * 0.06 + Math.max(0, storeLevel - 10) * 0.015 : 1.6;
    const heightOffset = (2.7 - storeHeight) * 0.55;
    const northOffset = 0.55;
    const dx = pxDx(hero, store) / pixelsPerMeter;
    const dy = pxDy(hero, store) / pixelsPerMeter - heightOffset - northOffset;
    const moveX = Math.abs(dx) > 0.45 ? dx : 0;
    const moveY = Math.abs(dy) > 0.45 ? dy : 0;
    const keys = keysInDirection(moveX, moveY);
    if (!keys.size) {
      setMoveKeys();
      return true;
    }

    releaseKey(' ');
    const duration = Math.min(520, Math.max(30, Math.hypot(moveX, moveY) * 55));
    setMoveKeys(keys, duration);
    logDiag(task, 'skip', 'moveToGuardPost');
    return false;
  }

  function approachTarget(task, hero, target, now, rejectedLock, shortage) {
    if (now - gatherState.targetSince >= 15000) {
      skipTarget(task, target, now, 'approachTimeout');
      return;
    }
    if (now < gatherState.detourUntil) {
      setMoveKeys(gatherState.detourKeys);
      logDiag(task, 'skip', 'avoidObstacle');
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
        skipTarget(task, target, now, 'unknownMarkerDirection');
        return;
      }
      setMoveKeys(keys, screenDist(hero, target) < 100 ? 140 : 650);
      logDiag(task, 'skip', [shortage ? 'restockResource' : 'approachResource', [target.type]]);
      return;
    }

    // 敌人在攻击范围内时会优先锁敌。短暂试探，没锁到节点就挪一步。
    setMoveKeys();
    if (!gatherState.probeUntil) gatherState.probeUntil = now + 850;
    if (now < gatherState.probeUntil) {
      trackGatherAttempt(target, now);
      setGatherAttack(true);
      logDiag(task, 'skip', 'waitForLock');
      return;
    }
    if (++gatherState.probeCount >= 3) {
      skipTarget(task, target, now, 'lockFailed');
      return;
    }
    gatherState.probeUntil = 0;
    gatherState.stepUntil = now + 550;
    setMoveKeys(keysInDirection(pxDx(hero, target), pxDy(hero, target)), 140);
    logDiag(task, 'skip', 'stepCloser');
  }

  function gatherEnabled() {
    return tasks.some((task) => task.id === 'gather' && task.enabled);
  }

  function nightEnabled() {
    return tasks.some((task) => task.id === 'night' && task.enabled);
  }

  function nightReturnReason(phase) {
    if (phase !== 'dusk') duskSeenAt = 0;
    if (phase === 'night') return 'returnAtNight';
    if (phase !== 'dusk') return '';
    const now = Date.now();
    if (!duskSeenAt) duskSeenAt = now;
    // 黄昏提示出现后先等待设定的秒数再回城。
    return now - duskSeenAt >= duskDelayMs() ? 'returnAtDusk' : '';
  }

  function returnForNight(task, hero, now, reason) {
    stopMinerWalk();
    setGatherMode('return', reason);
    if (insideCity()) {
      resetReturnRoute();
      return walkToNorthGuard(task, hero);
    }
    releaseKey(' ');
    return walkIntoCity(task, hero, now, reason);
  }

  function stopNightWalk() {
    if (gatherState.mode !== 'return') return;
    setGatherMode(null);
    setMoveKeys();
  }

  function performGather(task) {
    const hero = readHero();
    const phase = readPhase();
    const now = Date.now();
    const returnReason = nightReturnReason(phase);
    if (returnReason) {
      observeGatherAttempts(task, now);
      // 任一任务先达到回城条件都能开始走位，之后由黑夜任务接管。
      if ((!nightEnabled() || gatherState.mode !== 'return') && returnForNight(task, hero, now, returnReason)) {
        logDiag(task, 'skip', phase === 'night' ? 'guarding' : 'waitForNightAtGuardPost');
      }
      return;
    }
    if (!hero || !phase) {
      stopGather();
      logDiag(task, 'skip', 'waitForGameMarker');
      return;
    }
    observeGatherAttempts(task, now);
    if (minerPending(now)) {
      const reason = 'returnForMinerCheck';
      setGatherMode('miner', reason);
      if (walkIntoCity(task, hero, now, reason)) logDiag(task, 'skip', 'checkingMiners');
      return;
    }
    setGatherMode('day');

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
        logDiag(task, 'skip', 'waitForUpgradeInCamp');
        return;
      }
      leaveCity(task, hero, inCity);
      return;
    }
    if (gatherState.exiting) {
      gatherState.departedCity = true;
      gatherState.northSweep = { side: home.x < 0 ? -1 : 1, lastAt: null, movedFor: 0 };
      gatherState.searchPoint = null;
    }
    gatherState.exiting = false;
    const city = home ? null : cityProjection();
    if (!home && !city) {
      setGatherAttack(false);
      setGatherTarget(null, now);
      clearGatherLock();
      setMoveKeys();
      logDiag(task, 'skip', 'searchWaitForCamp');
      return;
    }
    const returning = !!home && gatherState.fence > 0 && home.dist > gatherState.fence;
    const marks = returning ? [] : readMarks();
    const outsideSearch = !!home && home.dist >= SEARCH_LIMIT;
    const activeLock = marks.find((mark) => mark.tgt);
    const locked = activeLock && targetAvailable(activeLock, now) ? activeLock : null;
    const selected = marks.find((mark) => mark.el === gatherState.target && targetAvailable(mark, now));
    if (selected) gatherState.targetSeenAt = now;
    const available = outsideSearch ? [] : marks.filter((mark) => !mark.tgt && targetAvailable(mark, now));
    const shortages = materialShortages(task);
    const replenishment = shortages.has(selected?.type) ? selected :
      chooseMaterialTarget(hero, available.filter((mark) => shortages.has(mark.type) && mark.dist <= 12), task.woodPerStone);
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
      interruptGatherTarget(task, gatherState.target, 'resourceMarkerLost');
      setGatherTarget(null, now);
    }
    if (returning || (outsideSearch && !canCollect && (home.dist >= PURSUIT_RADIUS || (!selected && !waitingForMark)))) {
      if (!returning) {
        gatherState.fence = OUTER_SEARCH_RADIUS - 3;
        if (selected) gatherState.blacklist.set(selected.el, now + 15000);
        interruptGatherTarget(task, gatherState.target, 'outsideGatherRange');
      }
      setGatherAttack(false);
      setGatherTarget(null, now);
      setMoveKeys(keysInDirection(-home.x, -home.z));
      logDiag(task, 'skip', 'outsideGatherRange');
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
      logDiag(task, 'skip', 'waitForSelectedResource');
      return;
    }
    const target = priority || selected || chooseRegularTarget(hero, available, home, city, task.woodPerStone);
    if (selected && target && selected.el !== target.el && !selected.tgt) {
      interruptGatherTarget(task, selected.el, 'restockPriorityChanged');
    }
    setGatherTarget(target?.el || null, now);
    if (target) {
      approachTarget(task, hero, target, now, !!activeLock, shortages.has(target.type));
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
      logDiag(task, 'skip', 'waitForHeroMarker');
      return;
    }
    if (!insideCity()) {
      const returnReason = (nightEnabled() || gatherEnabled()) && nightReturnReason(readPhase());
      if (returnReason) {
        logDiag(task, 'skip', ['returnStep', [returnReason], ['waitToCheckMiners']]);
        return;
      }
      if (!minerPending(now)) {
        stopMinerWalk();
        logDiag(task, 'skip', now < minerState.giveUpUntil ? 'minerRetriesPaused' : 'minersCheckedToday');
        return;
      }
      // 白天采集开启时，由它统一控制移动键。
      if (!gatherEnabled()) {
        stopNightWalk();
        minerState.walking = true;
        walkIntoCity(task, hero, now, 'returnForMinerCheck');
      } else {
        logDiag(task, 'skip', 'returnBeforeMinerCheck');
      }
      return;
    }
    stopMinerWalk();
    const info = readMiner();
    if (!info) {
      logDiag(task, 'skip', 'waitForMinerButton');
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
      const reason = confirmed ? 'dispatchConfirmed' : { out: 'minersGathering', locked: 'minersLocked', unavailable: 'noMinersToDispatch' }[info.state];
      logDiag(task, confirmed ? 'hit' : 'skip', info.count ? ['minerCount', [reason], info.count] : reason);
      return;
    }
    minerState.needsCheck = true;
    if (now < minerState.giveUpUntil) {
      logDiag(task, 'skip', 'minerRetriesPaused');
      return;
    }
    if (now - minerState.lastPress < 8000) {
      logDiag(task, 'skip', 'waitForDispatch');
      return;
    }
    if (minerState.pressCount >= 4) {
      minerState.giveUpUntil = now + 120000;
      minerState.pressCount = 0;
      logDiag(task, 'skip', 'minerRetryCooldown');
      return;
    }
    const rect = info.button.getBoundingClientRect();
    if (!rect.width || !rect.height || !isEnabled(info.button)) {
      logDiag(task, 'skip', 'minerButtonUnavailable');
      return;
    }
    minerState.pressCount++;
    minerState.lastPress = now;
    fireMouseClick(info.button, rect.left + rect.width / 2, rect.top + rect.height / 2);
    logDiag(task, 'skip', 'dispatchRequested');
  }

  function visibleButtonCenter(button) {
    if (!button?.isConnected || !isEnabled(button)) return null;
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  }

  function readCastleLevel() {
    const badge = document.querySelector('#hud .h-lv');
    if (!badge) return null;
    const level = Number(getText(badge));
    return Number.isSafeInteger(level) && level >= 0 ? level : null;
  }

  function clearExpiredCastleRequest() {
    if (castleRequest && Date.now() - castleRequest.at >= CASTLE_CONFIRM_TIMEOUT &&
        readCastleLevel() === castleRequest.level) {
      castleRequest = null;
    }
  }

  function performCastleUpgrade(task, now) {
    const level = readCastleLevel();
    if (castleRequest && level > castleRequest.level) {
      recordHit(task);
      logDiag(task, 'hit', ['upgradeConfirmed', castleRequest.next, level]);
      castleRequest = null;
      return false;
    }
    if (!insideCity() || isHudVisible(document.querySelector('.h-arena'))) {
      logDiag(task, 'skip', 'waitForReturnHome');
      return false;
    }
    if (!level) {
      logDiag(task, 'skip', level === 0 ? 'waitForCastle' : 'waitForCastleLevel');
      return false;
    }
    if (castleRequest) {
      const elapsed = now - castleRequest.at;
      logDiag(task, 'skip', elapsed < CASTLE_CONFIRM_TIMEOUT ? ['waitForUpgrade', castleRequest.level + 1] :
        'upgradeTimeout');
      return elapsed < 4000;
    }
    const button = document.querySelector('.d-camp > button.d-btn.build');
    const label = getText(button?.querySelector('.h-btx > b'));
    const cost = button?.querySelector('.d-cost');
    if (!label || !cost) {
      logDiag(task, 'skip', 'waitForCastleButton');
      return false;
    }
    // 桌面版将目标写在按钮名中，移动界面将目标写在费用栏。
    const next = label.split(' · ')[1] ?? getText(cost);
    if (!next || !button.classList.contains('ok')) {
      logDiag(task, 'skip', next ? 'upgradeMaterialsMissing' : 'castleMaxLevel');
      return false;
    }
    if (minerPending(now)) {
      logDiag(task, 'skip', 'checkMinersBeforeUpgrade');
      return false;
    }
    if (document.querySelector('.m-sheetbg')) {
      logDiag(task, 'skip', 'waitForConfirmationDialog');
      return false;
    }
    const point = visibleButtonCenter(button);
    if (!point) {
      logDiag(task, 'skip', 'upgradeButtonUnavailable');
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
          pauseIfBlocked()) {
        logDiag(task, 'skip', 'checkUpgradeConfirmation');
        return false;
      }
      fireMouseClick(confirm, confirmation.x, confirmation.y);
    }
    castleRequest = { next, level, at: now };
    logDiag(task, 'skip', ['upgradeRequested', level + 1]);
    return true;
  }

  function performPopup(task) {
    const now = Date.now();
    if (now - popupState.lastClick < 1000) return;
    for (const button of document.querySelectorAll(NOTICE_BUTTONS)) {
      const point = visibleButtonCenter(button);
      if (!point) continue;
      popupState.lastClick = now;
      fireMouseClick(button, point.x, point.y);
      recordHit(task);
      logDiag(task, 'hit', ['noticeDismissed', getText(button)]);
      return;
    }
    logDiag(task, 'skip', 'noNotices');
  }

  function performNight(task) {
    const phase = readPhase();
    const hero = readHero();
    const returnReason = nightReturnReason(phase);
    if (!returnReason) {
      stopNightWalk();
      if (!gatherState.spaceHeld) releaseKey(task.key);
      logDiag(task, 'skip', phase ? 'notNightYet' : 'waitForGameMarker');
      return;
    }
    const now = Date.now();
    if (!returnForNight(task, hero, now, returnReason)) return;
    if (phase !== 'night') {
      releaseKey(task.key);
      logDiag(task, 'skip', 'waitForNightAtGuardPost');
      return;
    }
    if (minerPending(now)) {
      releaseKey(task.key);
      logDiag(task, 'skip', 'checkMinersBeforeAttack');
      return;
    }
    holdKey(task.key);
    recordHit(task);
    logDiag(task, 'hit', 'guardingAttack');
  }

  function performClick(task) {
    // 修墙只在城墙内可用：游戏在营外会隐藏 .d-camp 操作栏
    if (task.id === 'repair') {
      const campBox = document.querySelector('.d-camp');
      if (!campBox || campBox.classList.contains('hidden')) {
        logDiag(task, 'skip', 'outsideWall');
        return;
      }
    }
    const resolved = resolveRepair();
    if (!resolved) {
      logDiag(task, 'skip', 'noRepairButton');
      return;
    }
    if (task.onlyEnabled && !isEnabled(resolved.el)) {
      logDiag(task, 'skip', 'buttonUnavailable');
      return;
    }
    if (!checkCondition(task, resolved.el)) {
      logDiag(task, 'skip', condReason || 'conditionNotMet');
      return;
    }
    fireMouseClick(resolved.el, resolved.x + rand(-4, 4), resolved.y + rand(-3, 3));
    recordHit(task);
    logDiag(task, 'hit', ['repairClicked', getText(resolved.el).slice(0, 24) || ['button']]);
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

    const sig = kind + '|' + JSON.stringify(reason);
    const prev = diagLast.get(task.id);
    if (!force && prev && prev.sig === sig && now - prev.ts < 5000) return;
    diagLast.set(task.id, { sig, ts: now });
    diagLog.unshift({ ts: now, taskId: task.id, kind, reason });
    if (diagLog.length > DIAG_MAX) diagLog.pop();
    if (diagEl && diagEl.style.display !== 'none') renderDiag();
  }

  function renderDiag() {
    if (!diagEl) return;
    if (!diagLog.length) {
      diagEl.innerHTML = '<div class="sca-diag-empty">' + esc(t('diagEmpty')) + '</div>';
      return;
    }
    diagEl.innerHTML = diagLog.map((d) => {
      const label = { hit: 'diagHit', skip: 'diagSkip', error: 'error' }[d.kind];
      return '<div class="sca-diag-row sca-diag-' + d.kind + '">' +
        '<span class="sca-diag-time">' + esc(timeStr(d.ts)) + '</span>' +
        '<span class="sca-diag-label">' + esc(t(label)) + '</span>' +
        '<span class="sca-diag-name">' + esc(t(d.taskId + 'Name')) + '</span>' +
        '<span class="sca-diag-reason">' + esc(t(d.reason)) + '</span>' +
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
      if (!e.isTrusted || e.target.closest('.sca-icon-btn, .sca-btn')) return;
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
    el.dataset.message = message;
    el.lang = language;
    el.textContent = t(message);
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
