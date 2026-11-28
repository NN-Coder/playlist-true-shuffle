const enabledBox = document.getElementById('enabled');
const buttonBox = document.getElementById('showButton');
const progressBox = document.getElementById('showProgress');
const group = document.getElementById('group');
const hint = document.getElementById('hint');
const DEFAULTS = { enabled: true, showButton: false, showProgress: false };

const render = (on) => {
  hint.textContent = on
    ? 'Shuffle play on a playlist uses a truly random order.'
    : 'Off. YT Music’s own shuffle is used.';
  // Sub-settings are greyed out and unclickable while the extension is off.
  group.classList.toggle('off', !on);
  buttonBox.disabled = !on;
  progressBox.disabled = !on;
};

chrome.storage.sync.get(DEFAULTS, (v) => {
  enabledBox.checked = v.enabled;
  buttonBox.checked = v.showButton;
  progressBox.checked = v.showProgress;
  render(v.enabled);
});
enabledBox.addEventListener('change', () => {
  chrome.storage.sync.set({ enabled: enabledBox.checked });
  render(enabledBox.checked);
});
buttonBox.addEventListener('change', () => {
  const update = { showButton: buttonBox.checked };
  // Turning the manual button on also turns progress on; it can be switched off after.
  if (buttonBox.checked && !progressBox.checked) { update.showProgress = true; progressBox.checked = true; }
  chrome.storage.sync.set(update);
});
progressBox.addEventListener('change', () => chrome.storage.sync.set({ showProgress: progressBox.checked }));
