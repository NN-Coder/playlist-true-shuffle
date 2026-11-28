// Isolated-world bridge: content.js runs in the page's world and can't use chrome.*,
// so mirror the stored settings onto DOM attributes it can read.
const apply = (v) => {
  if ('enabled' in v) document.documentElement.dataset.trueShuffleEnabled = String(v.enabled);
  if ('showButton' in v) document.documentElement.dataset.trueShuffleButton = String(v.showButton);
  if ('showProgress' in v) document.documentElement.dataset.trueShuffleProgress = String(v.showProgress);
};
chrome.storage.sync.get({ enabled: true, showButton: false, showProgress: false }, apply);
chrome.storage.onChanged.addListener((changes) => {
  const v = {};
  for (const k of ['enabled', 'showButton', 'showProgress']) if (changes[k]) v[k] = changes[k].newValue;
  apply(v);
});
