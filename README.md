# Playlist True Shuffle

Chrome extension that gives YouTube Music a genuinely random shuffle. YT Music's own
"Shuffle" still lets its algorithm influence what plays; this fetches your entire playlist,
shuffles it with an unbiased Fisher-Yates (using `crypto.getRandomValues`), and plays that
exact order. The order is fixed for the browser tab's session, so Previous/Next behave predictably.

## Install
1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the `extension/` folder (reload it after updating).
3. Open any playlist on music.youtube.com and click YT Music's own shuffle: the **Shuffle** button in the header, or **Shuffle play** in the three-dots menu under the title. The extension intercepts it and plays a true random order.

By default the only thing the extension shows is the toast when shuffling starts. An optional pill (**Show playlist progress**, off by default) shows your position, e.g. `Shuffled 3 / 250`, with a **Stop** button. Next/Previous buttons and media keys follow the shuffled order. Closing the tab ends the session.

## Turning it off
Click the extension's toolbar icon (pin it via the puzzle-piece menu) and flip **Take over Shuffle**. When off, YT Music's native shuffle works as normal, and any active session ends.

The popup also has a **Show manual Shuffle button** option (off by default) that adds a True Shuffle button on playlist pages as a fallback. Turning it on also turns on the progress pill, which you can then switch off separately.

When True Shuffle takes over, a toast slides in at the bottom-right saying it's active. If something goes wrong it says so there, and your click falls through to YT Music's own shuffle.

## Notes
- Uses YT Music's internal web endpoints, so a site change could break it.
- Interception currently covers playlist pages (`/playlist?list=…`); album pages and the player-bar shuffle toggle are left alone.
- Tracks are de-duplicated: a song appears once per shuffle even if it's in the playlist twice.
