const enabledBox = document.getElementById('enabled');
const buttonBox = document.getElementById('showButton');
const hint = document.getElementById('hint');
const show = (on) => {
  hint.textContent = on
    ? 'Clicking Shuffle on a playlist uses a truly random order.'
    : 'Off: YT Music’s own shuffle is used.';
  buttonBox.disabled = !on;
};
chrome.storage.sync.get({ enabled: true, showButton: false }, (v) => {
  enabledBox.checked = v.enabled;
  buttonBox.checked = v.showButton;
  show(v.enabled);
});
enabledBox.addEventListener('change', () => { chrome.storage.sync.set({ enabled: enabledBox.checked }); show(enabledBox.checked); });
buttonBox.addEventListener('change', () => chrome.storage.sync.set({ showButton: buttonBox.checked }));
