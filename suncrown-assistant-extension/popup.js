(function () {
  'use strict';

  const RUN_KEY = 'sca_running_v1';
  const HIDDEN_KEY = 'sca_panel_hidden_v1';
  const STORAGE_KEY = 'sca_tasks_v1';

  const statusEl = document.getElementById('status');
  const panelBtn = document.getElementById('togglePanel');
  const runBtn = document.getElementById('toggleRun');

  let running = false;
  let connected = 0;

  // 统计当前窗口里注入了面板的游戏标签页数量
  async function countConnected() {
    try {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      let n = 0;
      await Promise.all(tabs.map(async (tab) => {
        try {
          const res = await chrome.tabs.sendMessage(tab.id, { type: 'PING' });
          if (res && res.ok) n++;
        } catch (err) { /* 非游戏标签页没有面板，忽略 */ }
      }));
      return n;
    } catch (err) {
      return 0;
    }
  }

  function setStatus(text, ok) {
    statusEl.textContent = text;
    statusEl.style.color = ok ? '#b6c0ca' : '#ffb4a8';
  }

  function updateButtons() {
    panelBtn.disabled = connected === 0;
    runBtn.disabled = false; // 开关走 storage，无需页面在线也能设置
    runBtn.textContent = running ? '停止全部托管' : '开始全部托管';
    runBtn.classList.toggle('primary', !running);
    runBtn.classList.toggle('danger', running);
  }

  async function refresh() {
    const store = await chrome.storage.local.get([RUN_KEY, STORAGE_KEY]);
    running = !!store[RUN_KEY];
    connected = await countConnected();
    const taskCount = Array.isArray(store[STORAGE_KEY]) ? store[STORAGE_KEY].length : 0;

    if (connected === 0) {
      setStatus('未检测到面板。请打开游戏页面并刷新一次。', false);
    } else {
      setStatus('已连接 ' + connected + ' 个游戏标签页 · 任务 ' + taskCount + ' 个 · ' +
        (running ? '全部托管中' : '已停止'), true);
    }
    updateButtons();
  }

  panelBtn.addEventListener('click', async () => {
    const store = await chrome.storage.local.get([HIDDEN_KEY]);
    // 所有标签页通过 storage.onChanged 同步显隐
    await chrome.storage.local.set({ [HIDDEN_KEY]: !store[HIDDEN_KEY] });
    await refresh();
  });

  runBtn.addEventListener('click', async () => {
    // 写 storage 即广播到所有游戏标签页，避免只控制当前活动标签
    await chrome.storage.local.set({ [RUN_KEY]: !running });
    await refresh();
  });

  document.addEventListener('DOMContentLoaded', refresh);
  refresh();
})();
