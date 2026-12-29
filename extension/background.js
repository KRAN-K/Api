// Clicking the toolbar icon opens the vault in a tab (a popup would close during Google sign-in).
async function openVault() {
  const url = chrome.runtime.getURL('index.html');
  const [tab] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
  if (tab) { await chrome.tabs.update(tab.tabId, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); }
  else await chrome.tabs.create({ url });
}
chrome.action.onClicked.addListener(openVault);
// Reloading after an in-app update closes the vault's tab, so bring it back.
chrome.runtime.onInstalled.addListener(async () => {
  const { reopenAfterUpdate } = await chrome.storage.local.get('reopenAfterUpdate');
  if (!reopenAfterUpdate) return;
  await chrome.storage.local.remove('reopenAfterUpdate');
  await openVault();
});
