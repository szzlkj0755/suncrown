'use strict';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'CHECK_GAME_FOREGROUND' || sender.id !== chrome.runtime.id ||
      sender.origin !== 'https://suncrown.tapegame.org' || sender.frameId !== 0 ||
      !Number.isInteger(sender.tab?.id)) return;

  readForeground(sender.tab.id).then(sendResponse, () => sendResponse('unknown'));
  return true;
});

async function readForeground(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) return 'tab';
  const window = await chrome.windows.get(tab.windowId);
  return window.focused && window.state !== 'minimized' ? 'foreground' : 'window';
}
