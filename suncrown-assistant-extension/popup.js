(() => {
  'use strict';

  const statusEl = document.getElementById('status');
  const panelBtn = document.getElementById('showPanel');
  const languageBtn = document.getElementById('language');
  let language = 'en';
  let status = 'connecting';

  function renderStatus() {
    statusEl.textContent = SCA_I18N.text(language, status);
  }

  function renderLanguage(value) {
    language = SCA_I18N.normalize(value);
    document.documentElement.lang = language;
    document.title = SCA_I18N.text(language, 'popupTitle');
    for (const el of document.querySelectorAll('[data-text]')) {
      el.textContent = SCA_I18N.text(language, el.dataset.text);
    }
    SCA_I18N.updateLanguageButton(languageBtn, language);
    renderStatus();
  }

  async function init() {
    try {
      const data = await chrome.storage.local.get(SCA_I18N.storageKey);
      renderLanguage(data[SCA_I18N.storageKey]);
    } catch (err) {
      console.warn('[SCA] language load failed', err);
    }
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[SCA_I18N.storageKey]) {
        renderLanguage(changes[SCA_I18N.storageKey].newValue);
      }
    });
    languageBtn.addEventListener('click', async () => {
      try {
        const next = SCA_I18N.otherLanguage(language);
        await chrome.storage.local.set({ [SCA_I18N.storageKey]: next });
        renderLanguage(next);
      } catch (err) {
        console.warn('[SCA] language update failed', err);
      }
    });
    connect();
  }

  async function connect() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const state = await chrome.tabs.sendMessage(tab.id, { type: 'PING' });
      if (!state?.ok) {
        status = 'noGamePanel';
        renderStatus();
        return;
      }
      status = state.pauseNotice || ['connected', state.taskCount];
      renderStatus();
      panelBtn.disabled = false;
      panelBtn.addEventListener('click', async () => {
        try {
          const response = await chrome.tabs.sendMessage(tab.id, { type: 'SHOW_PANEL' });
          if (response?.ok) window.close();
        } catch {
          status = 'tabChanged';
          renderStatus();
          panelBtn.disabled = true;
        }
      });
    } catch {
      status = 'noGamePanel';
      renderStatus();
    }
  }

  init();
})();
