// Clicking the toolbar icon opens the vault in a tab (a popup would close during Google sign-in).
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('index.html');
  const [tab] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
  if (tab) { await chrome.tabs.update(tab.tabId, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); }
  else await chrome.tabs.create({ url });
});
