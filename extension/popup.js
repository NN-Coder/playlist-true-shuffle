const enabledBox = document.getElementById('enabled');
const buttonBox = document.getElementById('showButton');
const progressBox = document.getElementById('showProgress');
const hint = document.getElementById('hint');
const DEFAULTS = { enabled: true, showButton: false, showProgress: false };
const show = (on) => {
  hint.textContent = on
    ? 'Clicking Shuffle play on a playlist uses a truly random order.'
    : 'Off: YT Music’s own shuffle is used.';
  buttonBox.disabled = !on;
  progressBox.disabled = !on;
};
chrome.storage.sync.get(DEFAULTS, (v) => {
  enabledBox.checked = v.enabled;
  buttonBox.checked = v.showButton;
  progressBox.checked = v.showProgress;
  show(v.enabled);
});
enabledBox.addEventListener('change', () => { chrome.storage.sync.set({ enabled: enabledBox.checked }); show(enabledBox.checked); });
buttonBox.addEventListener('change', () => {
  const update = { showButton: buttonBox.checked };
  // Turning the manual button on also turns the progress pill on; it can be switched off after.
  if (buttonBox.checked && !progressBox.checked) { update.showProgress = true; progressBox.checked = true; }
  chrome.storage.sync.set(update);
});
progressBox.addEventListener('change', () => chrome.storage.sync.set({ showProgress: progressBox.checked }));
