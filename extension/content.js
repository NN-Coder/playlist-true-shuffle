// YT Music True Shuffle — runs in the page's own context (world: MAIN) so it can
// reuse YT Music's session config for the playlist fetch and its router for navigation.
(() => {
  if (window.__trueShuffleLoaded) return;
  window.__trueShuffleLoaded = true;

  const DOCK_ID = 'true-shuffle-dock';

  // ---------- randomness ----------
  function randInt(n) {
    // Unbiased via rejection sampling on crypto randomness.
    const max = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    do { crypto.getRandomValues(buf); } while (buf[0] >= max);
    return buf[0] % n;
  }
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = randInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- session (one fixed order per tab session) ----------
  // Kept in memory only: a page refresh stops playback, so it should end the session too.
  // (sessionStorage would resurrect a stale session with nothing playing.)
  let session = null;
  const load = () => session;
  const save = (s) => { session = s; };
  const clear = () => { session = null; };

  // ---------- fetching the full playlist ----------
  function playlistIdFromUrl() {
    const id = new URL(location.href).searchParams.get('list');
    return id || null;
  }

  async function browse(body) {
    const cfg = window.ytcfg;
    const res = await fetch(`/youtubei/v1/browse?key=${cfg.get('INNERTUBE_API_KEY')}&prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ context: cfg.get('INNERTUBE_CONTEXT'), ...body }),
    });
    if (!res.ok) throw new Error(`browse failed: ${res.status}`);
    return res.json();
  }

  function extract(json) {
    const ids = [];
    let token = null;
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      const r = o.musicResponsiveListItemRenderer;
      if (r) {
        const v = r.playlistItemData && r.playlistItemData.videoId;
        if (v) ids.push(v);
      }
      if (o.continuationCommand && o.continuationCommand.token) token = o.continuationCommand.token;
      for (const k in o) walk(o[k]);
    })(json);
    return { ids, token };
  }

  async function fetchPlaylist(listId, onProgress) {
    // Albums/singles use OLAK... ids and browse via MPREb; playlists use VL<id>.
    let json = await browse({ browseId: 'VL' + listId.replace(/^VL/, '') });
    let { ids, token } = extract(json);
    const seenTokens = new Set();
    while (token && !seenTokens.has(token)) {
      seenTokens.add(token);
      onProgress && onProgress(ids.length);
      json = await browse({ continuation: token });
      const next = extract(json);
      ids = ids.concat(next.ids);
      token = next.token;
    }
    return [...new Set(ids)]; // a track can appear only once per shuffle
  }

  // ---------- playback control ----------
  let advancing = false;
  let navToken = 0;
  let settledId = null;        // video id the player settled on after our last navigation
  let lastRemaining = Infinity; // seconds left in the current track at the last check

  // What's loaded, as the player itself reports it. The URL is NOT reliable: in a
  // signed-in session YT Music keeps the page on /playlist while the track changes.
  function currentId() {
    const mp = document.getElementById('movie_player');
    const d = mp && typeof mp.getVideoData === 'function' ? mp.getVideoData() : null;
    return (d && d.video_id) || new URL(location.href).searchParams.get('v');
  }

  // Position within the CURRENT TRACK. The <video> element can't be used: YT Music appends
  // the next song to the same stream for gapless playback, so video.duration keeps growing
  // and 'ended' never fires. getProgressState().seekableEnd is the real track length.
  function trackPos() {
    const mp = document.getElementById('movie_player');
    const ps = mp && typeof mp.getProgressState === 'function' ? mp.getProgressState() : null;
    if (ps && isFinite(ps.seekableEnd) && ps.seekableEnd > 0) return { cur: ps.current, len: ps.seekableEnd };
    const bar = document.querySelector('ytmusic-player-bar #progress-bar');
    if (bar && +bar.max > 0) return { cur: +bar.value, len: +bar.max };
    return null;
  }

  // YT Music opens the full player page whenever a music-video track starts (clicking such a
  // row in a playlist does the same natively). Stay on the page the user was on instead.
  const playerPageOpen = () => {
    const layout = document.querySelector('ytmusic-app-layout');
    return !!layout && layout.hasAttribute('player-page-open');
  };
  const closePlayerPage = () => {
    const t = document.querySelector('ytmusic-player-bar .toggle-player-page-button');
    if (t) t.click();
  };

  function goTo(videoId) {
    advancing = true;
    settledId = null;
    lastRemaining = Infinity;
    const endpoint = {
      watchEndpoint: {
        videoId,
        watchEndpointMusicSupportedConfigs: {
          watchEndpointMusicConfig: { musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' },
        },
      },
      commandMetadata: {
        webCommandMetadata: { url: `/watch?v=${videoId}`, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 102830 },
      },
    };
    const fire = () => {
      const app = document.querySelector('ytmusic-app');
      if (app) app.dispatchEvent(new CustomEvent('yt-navigate', { detail: { endpoint }, bubbles: true, composed: true }));
    };
    // Must be read BEFORE firing: the player/URL can update synchronously.
    const prevId = currentId();
    const pageWasOpen = playerPageOpen();
    fire();

    // Wait for YT Music to load the track, retrying once if nothing happens.
    const mine = ++navToken;
    const started = Date.now();
    // YT Music may swap in a sibling ID for the same song (e.g. audio vs video version),
    // so "landed" means the loaded track changed (or already matches what we asked for).
    const landed = () => {
      const id = currentId();
      return id === videoId || id !== prevId;
    };
    let retried = false;
    const poll = setInterval(() => {
      if (mine !== navToken) return clearInterval(poll); // superseded by a newer track
      const elapsed = Date.now() - started;
      if (landed()) {
        clearInterval(poll);
        // The layout flips a moment after the track loads, so check twice.
        const restoreLayout = () => { if (mine === navToken && !pageWasOpen && playerPageOpen()) closePlayerPage(); };
        setTimeout(restoreLayout, 800);
        setTimeout(restoreLayout, 2000);
        setTimeout(() => {
          if (mine !== navToken) return;
          settledId = currentId();
          advancing = false;
          const v = document.querySelector('video');
          if (v && v.paused) v.play().catch(() => {});
        }, 500);
      } else if (!retried && elapsed > 4000) {
        retried = true;
        fire();
      } else if (elapsed > 8000) {
        // Never force a full page load: it stops playback and triggers "Leave site?".
        clearInterval(poll);
        advancing = false;
        showToast('Couldn’t switch tracks. Try Next again.', { kind: 'error', ms: 5000 });
      }
    }, 250);
    renderDock();
  }

  function playIndex(i) {
    const s = load();
    if (!s || !s.order.length) return;
    if (i >= s.order.length) {
      // Finished a full pass: every song has played once. Start a fresh random order
      // rather than repeating the same one, and don't open with the song just played.
      const last = s.order[s.order.length - 1];
      let order = shuffle(s.order);
      if (order.length > 1 && order[0] === last) {
        const j = 1 + randInt(order.length - 1);
        [order[0], order[j]] = [order[j], order[0]];
      }
      s.order = order;
      i = 0;
      showToast('Playlist finished · reshuffled', { kind: 'ok' });
    }
    s.idx = ((i % s.order.length) + s.order.length) % s.order.length;
    save(s);
    goTo(s.order[s.idx]);
  }
  const next = () => { const s = load(); if (s) playIndex(s.idx + 1); };
  const prev = () => {
    const s = load();
    if (!s) return;
    const p = trackPos();
    const mp = document.getElementById('movie_player');
    if (p && p.cur > 3 && mp && typeof mp.seekTo === 'function') { mp.seekTo(0, true); return; }
    playIndex(s.idx - 1);
  };

  let loading = false;
  let bypass = false; // lets a re-dispatched click reach YT Music's native handler
  // opts.setLabel: progress text for the manual button; opts.nativeEl: the YT Music
  // button that was clicked, so we can hand control back to it if we fail.
  async function startShuffle(opts = {}) {
    const listId = playlistIdFromUrl();
    if (!listId || loading) return;
    loading = true;
    const setLabel = opts.setLabel || (() => {});
    showToast('Loading playlist…', { sticky: true });
    try {
      const ids = await fetchPlaylist(listId, (n) => {
        setLabel(`Loading… ${n}`);
        showToast(`Loading playlist… ${n} tracks`, { sticky: true });
      });
      if (!ids.length) throw new Error('no tracks found');
      save({ listId, order: shuffle(ids), idx: 0 });
      playIndex(0);
      showToast(`True Shuffle active · ${ids.length} tracks`, { kind: 'ok' });
      setLabel(null);
    } catch (e) {
      console.error('[true-shuffle]', e);
      const fallback = opts.nativeEl ? ' Using YT Music’s shuffle instead.' : '';
      showToast(`True Shuffle failed: ${e.message || e}.${fallback}`, { kind: 'error', ms: 6000 });
      setLabel('Failed – see console');
      setTimeout(() => setLabel(null), 2500);
      if (opts.nativeEl) {
        bypass = true;
        try { opts.nativeEl.click(); } finally { bypass = false; }
      }
    } finally {
      loading = false;
    }
  }

  // ---------- styling (matches YT Music's dark theme) ----------
  // Built with DOM calls, not innerHTML: YT Music enforces Trusted Types and blocks string HTML.
  const ICON_PATHS = {
    shuffle: 'M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z',
    error: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z',
  };
  function iconEl(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICON_PATHS[name]);
    svg.appendChild(path);
    const wrap = document.createElement('span');
    wrap.className = 'ts-ico';
    wrap.appendChild(svg);
    return wrap;
  }
  function textEl(t, cls) {
    const el = document.createElement('span');
    if (cls) el.className = cls;
    el.textContent = t;
    return el;
  }
  function ensureStyle() {
    if (document.getElementById('true-shuffle-style')) return;
    const st = document.createElement('style');
    st.id = 'true-shuffle-style';
    st.textContent = `
      #true-shuffle-toast, #true-shuffle-dock {
        font-family: Roboto, "YouTube Sans", Arial, sans-serif; letter-spacing: .2px;
        -webkit-font-smoothing: antialiased; box-sizing: border-box;
      }
      .ts-ico { display: inline-flex; flex: none; }
      .ts-ico svg { width: 20px; height: 20px; fill: currentColor; }
      #true-shuffle-toast {
        position: fixed; right: 16px; bottom: 88px; z-index: 100000;
        display: flex; align-items: center; gap: 12px; max-width: 360px;
        padding: 14px 16px; background: #212121; color: #fff;
        border: 1px solid rgba(255,255,255,.1); border-radius: 8px;
        box-shadow: 0 4px 32px rgba(0,0,0,.5);
        font-size: 14px; line-height: 20px; pointer-events: none;
        transform: translateX(calc(100% + 24px)); opacity: 0;
        transition: transform .35s cubic-bezier(.2,.8,.2,1), opacity .25s;
      }
      #true-shuffle-toast.ts-show { transform: none; opacity: 1; }
      #true-shuffle-toast.ts-error .ts-ico { color: #ff4e45; }
      .ts-spin {
        width: 18px; height: 18px; margin: 1px; flex: none; border-radius: 50%;
        border: 2px solid rgba(255,255,255,.25); border-top-color: #fff;
        animation: ts-rot .8s linear infinite;
      }
      @keyframes ts-rot { to { transform: rotate(360deg); } }
      /* One element that is the "True Shuffle" button while idle and morphs into the
         progress pill while a shuffle is running. */
      #true-shuffle-dock {
        position: fixed; left: 16px; bottom: 88px; z-index: 99999;
        height: 38px; overflow: hidden; border-radius: 999px;
        background: #212121; color: #fff; border: 1px solid rgba(255,255,255,.1);
        box-shadow: 0 4px 32px rgba(0,0,0,.5); font-size: 13px; font-weight: 500;
        transition: width .35s cubic-bezier(.2,.8,.2,1), background .15s;
        animation: ts-dock-in .3s cubic-bezier(.2,.8,.2,1);
      }
      @keyframes ts-dock-in { from { opacity: 0; transform: translateY(8px); } }
      #true-shuffle-dock[data-state="idle"]:hover { background: #333; }
      #true-shuffle-dock .ts-layer {
        position: absolute; left: 0; top: 0; height: 100%;
        display: flex; align-items: center; gap: 8px; white-space: nowrap;
        opacity: 0; pointer-events: none; transition: opacity .2s;
      }
      #true-shuffle-dock[data-state="idle"] .ts-idle,
      #true-shuffle-dock[data-state="active"] .ts-active { opacity: 1; pointer-events: auto; }
      #true-shuffle-dock .ts-idle {
        padding: 0 16px 0 14px; margin: 0; border: 0; background: none;
        color: inherit; font: inherit; cursor: pointer;
      }
      #true-shuffle-dock .ts-idle:disabled { opacity: .6; cursor: default; }
      #true-shuffle-dock .ts-active { padding: 0 4px 0 14px; }
      #true-shuffle-dock .ts-count { color: #aaa; font-weight: 400; margin-right: 4px; }
      #true-shuffle-dock .ts-stop {
        border: 0; border-radius: 999px; padding: 6px 14px; cursor: pointer;
        background: rgba(255,255,255,.1); color: #fff; font: inherit;
      }
      #true-shuffle-dock .ts-stop:hover { background: rgba(255,255,255,.2); }
    `;
    document.head.appendChild(st);
  }

  // ---------- toast (slides in bottom-right) ----------
  let toastEl = null, toastTimer = null;
  function showToast(text, { kind = 'info', sticky = false, ms = 3500 } = {}) {
    ensureStyle();
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'true-shuffle-toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    // info = loading spinner, ok = shuffle icon, error = error icon
    const icon = kind === 'info' ? textEl('', 'ts-spin') : iconEl(kind === 'error' ? 'error' : 'shuffle');
    toastEl.replaceChildren(icon, textEl(text));
    toastEl.classList.toggle('ts-error', kind === 'error');
    void toastEl.offsetWidth; // reflow so the slide-in animates on first show
    toastEl.classList.add('ts-show');
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(() => toastEl.classList.remove('ts-show'), ms);
  }

  // ---------- enabled flag (set by bridge.js from chrome.storage) ----------
  const isEnabled = () => document.documentElement.dataset.trueShuffleEnabled !== 'false';
  const showButton = () => document.documentElement.dataset.trueShuffleButton === 'true'; // off by default
  const showProgress = () => document.documentElement.dataset.trueShuffleProgress === 'true'; // off by default

  // ---------- intercept YT Music's own Shuffle button ----------
  const HEADER_SEL = 'ytmusic-responsive-header-renderer, ytmusic-detail-header-renderer, ytmusic-immersive-header-renderer, ytmusic-header-renderer';
  const MENU_ITEM_RE = /^YTMUSIC-MENU-(SERVICE|NAVIGATION)-ITEM-RENDERER$/;
  function nativeShuffleEl(path) {
    for (const n of path) {
      if (!n.tagName) continue;
      // The "Shuffle play" entry in the three-dots menu under the playlist title.
      // Menu popups render outside the page header, so match on the item itself.
      if (MENU_ITEM_RE.test(n.tagName)) {
        if (/^shuffle( play)?$/i.test((n.innerText || '').trim())) return n;
        continue;
      }
      // The header's own Shuffle button (layout used on some playlists/albums).
      if (n.tagName !== 'BUTTON' && n.tagName !== 'A') continue;
      const label = (n.getAttribute('aria-label') || n.innerText || '').trim();
      if (/^shuffle/i.test(label) && n.closest(HEADER_SEL) && !n.closest('ytmusic-player-bar')) return n;
    }
    return null;
  }
  // Our interception swallows the click, so YT Music never closes its own popup menu.
  function closeMenu(el) {
    const dd = el.closest && el.closest('tp-yt-iron-dropdown');
    if (dd && typeof dd.close === 'function') dd.close();
  }
  document.addEventListener('click', (e) => {
    if (bypass || !isEnabled() || !location.pathname.startsWith('/playlist') || !playlistIdFromUrl()) return;
    const el = nativeShuffleEl(e.composedPath());
    if (!el) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    closeMenu(el);
    startShuffle({ nativeEl: el });
  }, true);

  // ---------- take over next / previous / auto-advance ----------
  document.addEventListener('click', (e) => {
    if (!load()) return;
    const path = e.composedPath();
    const hit = (cls) => path.some((n) => n.classList && n.classList.contains(cls));
    if (hit('next-button')) { e.stopImmediatePropagation(); e.preventDefault(); next(); }
    else if (hit('previous-button')) { e.stopImmediatePropagation(); e.preventDefault(); prev(); }
  }, true);

  function hookMediaKeys() {
    if (!load() || !navigator.mediaSession) return;
    try {
      navigator.mediaSession.setActionHandler('nexttrack', next);
      navigator.mediaSession.setActionHandler('previoustrack', prev);
    } catch {}
  }
  setInterval(hookMediaKeys, 2000);

  // Auto-advance. Runs often because the window before the song ends is short, and we
  // must move first or YT Music's own autoplay picks a song from its queue instead.
  setInterval(() => {
    if (advancing || !load()) return;
    const id = currentId();
    if (settledId && id && id !== settledId) {
      // The track changed and we didn't do it.
      if (lastRemaining < 3) {
        next(); // YT Music's autoplay beat us to the end of the song: take over again
      } else {
        clear(); // the user picked something else in YT Music: leave the shuffle
        settledId = null;
        renderDock();
      }
      return;
    }
    const p = trackPos();
    if (!p) return;
    lastRemaining = p.len - p.cur;
    if (lastRemaining >= 0 && lastRemaining < 0.7) next();
  }, 150);

  // ---------- UI: one dock that morphs between button and progress pill ----------
  let dock = null, idleLayer = null, idleText = null, activeLayer = null, countEl = null;

  function sizeDock() {
    if (!dock) return;
    const layer = dock.dataset.state === 'active' ? activeLayer : idleLayer;
    dock.style.width = `${layer.offsetWidth + 2}px`; // +2 for the border
  }
  function setIdleLabel(t) {
    if (!dock) return;
    idleText.textContent = t || 'True Shuffle';
    idleLayer.disabled = !!t;
    sizeDock();
  }
  function buildDock() {
    ensureStyle();
    dock = document.createElement('div');
    dock.id = DOCK_ID;

    idleLayer = document.createElement('button');
    idleLayer.className = 'ts-layer ts-idle';
    idleText = textEl('True Shuffle');
    idleLayer.append(iconEl('shuffle'), idleText);
    idleLayer.addEventListener('click', () => startShuffle({ setLabel: setIdleLabel }));

    activeLayer = document.createElement('div');
    activeLayer.className = 'ts-layer ts-active';
    countEl = textEl('', 'ts-count');
    const stop = document.createElement('button');
    stop.className = 'ts-stop';
    stop.textContent = 'Stop';
    stop.title = 'End true shuffle and return to normal YT Music behavior';
    stop.addEventListener('click', () => { clear(); renderDock(); });
    activeLayer.append(iconEl('shuffle'), textEl('Shuffled'), countEl, stop);

    dock.append(idleLayer, activeLayer);
    document.body.appendChild(dock);
  }

  function renderDock() {
    const s = load();
    const on = isEnabled();
    const onPlaylist = location.pathname.startsWith('/playlist') && !!playlistIdFromUrl();
    // Progress wins while shuffling (on any page); otherwise the button, on playlist pages.
    const state = on && s && showProgress() ? 'active' : on && showButton() && onPlaylist ? 'idle' : null;

    if (!state) {
      if (dock) { dock.remove(); dock = null; }
      return;
    }
    if (dock && !dock.isConnected) dock = null; // YT Music re-rendered the page
    const fresh = !dock;
    if (fresh) buildDock();
    if (state === 'active') countEl.textContent = `${s.idx + 1} / ${s.order.length}`;
    if (dock.dataset.state !== state) {
      dock.dataset.state = state;
      if (fresh) {
        dock.style.transition = 'none'; // appear at the right size, don't animate from 0
        sizeDock();
        void dock.offsetWidth;
        dock.style.transition = '';
      } else {
        sizeDock(); // animates the morph
      }
    } else {
      sizeDock(); // count text may have changed width
    }
  }

  setInterval(() => {
    if (!isEnabled() && load()) clear(); // toggled off: hand control back to YT Music
    renderDock();
  }, 1000);
})();
