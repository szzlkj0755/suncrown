(() => {
  'use strict';

  const statusEl = document.getElementById('status');
  const panelBtn = document.getElementById('showPanel');

  async function connect() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const state = await chrome.tabs.sendMessage(tab.id, { type: 'PING' });
      if (!state?.ok) return;
      statusEl.textContent = state.pauseNotice || '已连接当前游戏页 · 任务 ' + state.taskCount + ' 个';
      panelBtn.disabled = false;
      panelBtn.addEventListener('click', async () => {
        try {
          const response = await chrome.tabs.sendMessage(tab.id, { type: 'SHOW_PANEL' });
          if (response?.ok) window.close();
        } catch {
          statusEl.textContent = '游戏页面已变更，请重新打开面板。';
          panelBtn.disabled = true;
        }
      });
    } catch {
      statusEl.textContent = '当前标签页未检测到游戏面板。';
    }
  }

  connect();
})();
