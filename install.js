// Installing flawless on a phone's home screen.
//
// - Registers the service worker (sw.js), which phones need before they offer
//   to install, and which lets the app open without a connection.
// - Android (Chrome, Edge, Samsung Internet): when the browser says the app can
//   be installed, shows an "Install app" button that opens its install prompt.
// - iPhone and iPad: there is no install prompt, so it shows how to do it by
//   hand: Share, then Add to Home Screen.
// - Shows nothing once flawless is running as an installed app.
//
// A plain script (not a module), loaded at the end of the page, so it is
// listening before the browser's install event can fire.
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
    });
  }

  const bar = document.getElementById('install-bar');
  if (!bar) return;

  const installed = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.navigator.standalone === true; // iPhone home screen
  if (installed()) return;

  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac, so a Mac with a touch screen counts too.
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

  const DISMISSED = 'flawless-install-hint-dismissed';
  const dismissed = () => { try { return localStorage.getItem(DISMISSED) === '1'; } catch { return false; } };
  const remember = () => { try { localStorage.setItem(DISMISSED, '1'); } catch { /* private mode */ } };

  const text = bar.querySelector('.install-text');
  const go = bar.querySelector('.install-go');
  const close = bar.querySelector('.install-close');

  function hide() { bar.hidden = true; }
  close.addEventListener('click', () => { remember(); hide(); });

  // Android and desktop Chrome: the browser decides when the app can be installed.
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own button instead of the browser's mini bar
    deferred = e;
    if (dismissed()) return;
    text.textContent = 'Install flawless on this phone for quick access from your home screen.';
    go.hidden = false;
    bar.hidden = false;
  });
  go.addEventListener('click', async () => {
    if (!deferred) return;
    const prompt = deferred;
    deferred = null;
    hide();
    prompt.prompt();
    try { await prompt.userChoice; } catch { /* closed */ }
  });
  window.addEventListener('appinstalled', () => { deferred = null; hide(); });

  // iPhone and iPad: Share, then Add to Home Screen.
  if (isIOS && !dismissed()) {
    text.textContent = '';
    text.append(
      'Install flawless: tap ',
      Object.assign(document.createElement('strong'), { textContent: 'Share' }),
      ' (on newer iPhones it\u2019s in the \u22EF menu), then ',
      Object.assign(document.createElement('strong'), { textContent: 'Add to Home Screen' }),
      '.');
    go.hidden = true;
    bar.hidden = false;
  }
})();
