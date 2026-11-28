// YT Music True Shuffle — runs in the page's own context (world: MAIN) so it can
// reuse YT Music's session config for the playlist fetch and its router for navigation.
(() => {
  if (window.__trueShuffleLoaded) return;
  window.__trueShuffleLoaded = true;

  const STORE = 'trueShuffle.session';
  const BTN_ID = 'true-shuffle-btn';
  const BAR_ID = 'true-shuffle-bar';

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
  const load = () => { try { return JSON.parse(sessionStorage.getItem(STORE)); } catch { return null; } };
  const save = (s) => sessionStorage.setItem(STORE, JSON.stringify(s));
  const clear = () => sessionStorage.removeItem(STORE);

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

  function goTo(videoId) {
    advancing = true;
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
    // What's currently loaded, as the player itself reports it. The URL is NOT reliable:
    // in a signed-in session YT Music keeps the page on /playlist while the track changes.
    const currentId = () => {
      const mp = document.getElementById('movie_player');
      const d = mp && typeof mp.getVideoData === 'function' ? mp.getVideoData() : null;
      return (d && d.video_id) || new URL(location.href).searchParams.get('v');
    };
    // Must be read BEFORE firing: the player/URL can update synchronously.
    const prevId = currentId();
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
        setTimeout(() => {
          if (mine !== navToken) return;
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
    renderBar();
  }

  function playIndex(i) {
    const s = load();
    if (!s || !s.order.length) return;
    s.idx = ((i % s.order.length) + s.order.length) % s.order.length;
    save(s);
    goTo(s.order[s.idx]);
  }
  const next = () => { const s = load(); if (s) playIndex(s.idx + 1); };
  const prev = () => {
    const s = load();
    if (!s) return;
    const v = document.querySelector('video');
    if (v && v.currentTime > 3) { v.currentTime = 0; return; }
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

  // ---------- toast (slides in bottom-right) ----------
  let toastEl = null, toastTimer = null;
  function showToast(text, { kind = 'info', sticky = false, ms = 3500 } = {}) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'true-shuffle-toast';
      Object.assign(toastEl.style, {
        position: 'fixed', right: '16px', bottom: '96px', zIndex: 100000,
        maxWidth: '320px', padding: '12px 16px', borderRadius: '8px',
        color: '#fff', font: '500 13px/1.35 Roboto, sans-serif',
        boxShadow: '0 4px 16px rgba(0,0,0,.5)',
        transform: 'translateX(calc(100% + 24px))', opacity: '0',
        transition: 'transform .3s cubic-bezier(.2,.8,.2,1), opacity .3s',
        pointerEvents: 'none',
      });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = (kind === 'ok' ? '🔀 ' : kind === 'error' ? '⚠️ ' : '🔀 ') + text;
    toastEl.style.background = kind === 'error' ? '#b3261e' : kind === 'ok' ? '#1e7a3c' : '#2b2b2b';
    // force a reflow so the slide-in animates even on first show
    void toastEl.offsetWidth;
    toastEl.style.transform = 'translateX(0)';
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    if (!sticky) {
      toastTimer = setTimeout(() => {
        toastEl.style.transform = 'translateX(calc(100% + 24px))';
        toastEl.style.opacity = '0';
      }, ms);
    }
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
  document.addEventListener('click', (e) => {
    if (bypass || !isEnabled() || !location.pathname.startsWith('/playlist') || !playlistIdFromUrl()) return;
    const el = nativeShuffleEl(e.composedPath());
    if (!el) return;
    e.stopImmediatePropagation();
    e.preventDefault();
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

  function hookVideo() {
    const v = document.querySelector('video');
    if (!v || v.__trueShuffle) return;
    v.__trueShuffle = true;
    v.addEventListener('timeupdate', () => {
      if (advancing || !load() || !isFinite(v.duration) || v.duration < 5) return;
      if (v.duration - v.currentTime < 0.35) next(); // beat YT's own autoplay to it
    });
    v.addEventListener('ended', () => { if (!advancing && load()) next(); });
  }
  setInterval(hookVideo, 1000);

  // ---------- UI ----------
  function styleBtn(el) {
    Object.assign(el.style, {
      position: 'fixed', left: '16px', zIndex: 99999, padding: '10px 16px',
      border: 'none', borderRadius: '999px', background: '#fff', color: '#000',
      font: '600 13px Roboto, sans-serif', cursor: 'pointer',
      boxShadow: '0 2px 10px rgba(0,0,0,.5)',
    });
  }

  function renderBtn() {
    const onPlaylist = isEnabled() && showButton() && location.pathname.startsWith('/playlist') && playlistIdFromUrl();
    let btn = document.getElementById(BTN_ID);
    if (!onPlaylist) { if (btn) btn.remove(); return; }
    if (btn) return;
    btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.textContent = '🔀 True Shuffle';
    styleBtn(btn);
    btn.style.bottom = '90px';
    btn.addEventListener('click', () => startShuffle({ setLabel: (t) => { btn.textContent = t || '🔀 True Shuffle'; } }));
    document.body.appendChild(btn);
  }

  function renderBar() {
    const s = load();
    let bar = document.getElementById(BAR_ID);
    if (!s || !isEnabled() || !showProgress()) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = BAR_ID;
      styleBtn(bar);
      bar.style.bottom = '140px';
      bar.style.cursor = 'default';
      bar.style.display = 'flex';
      bar.style.gap = '10px';
      bar.style.alignItems = 'center';
      const txt = document.createElement('span');
      const stop = document.createElement('button');
      stop.textContent = 'Stop';
      stop.title = 'End true shuffle and return to normal YT Music behavior';
      Object.assign(stop.style, { border: 'none', background: '#e5e5e5', borderRadius: '999px', padding: '4px 10px', cursor: 'pointer', font: 'inherit' });
      stop.addEventListener('click', () => { clear(); renderBar(); });
      bar.append(txt, stop);
      document.body.appendChild(bar);
    }
    bar.firstChild.textContent = `🔀 Shuffled ${s.idx + 1} / ${s.order.length}`;
  }

  setInterval(() => {
    if (!isEnabled() && load()) clear(); // toggled off: hand control back to YT Music
    renderBtn();
    renderBar();
  }, 1000);
})();
