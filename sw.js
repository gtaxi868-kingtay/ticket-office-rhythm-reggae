// G Pass service worker — caches the app shell so the app OPENS
// offline after the first load (venue Wi-Fi is not required to open it).
// Live data still needs a connection; sales/check-ins are never faked offline.
//
// Precache is only what a first visit needs plus the offline guarantee:
// the shell text, the header/mark artwork in the sizes phones actually
// fetch, and BOTH vendor QR libraries — they are lazy-loaded by the page
// (never parser-blocking), but precaching them in the background is what
// keeps a ticket QR and the door scanner working offline even if neither
// was ever opened online — and they are served cache-first below, so
// that first use is instant even on slow venue Wi-Fi. The 724KB header PNG fallback, the 512/apple
// install icons and the mark/stub SVGs are runtime-cached on first use
// instead of taxing every install.
const CACHE = "g-pass-v48";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./config.js",
  "./manifest.webmanifest",
  "./assets/g-pass-ticket-floating-header-680.webp",
  "./assets/g-pass-ticket-floating-header.webp",
  "./assets/g-pass-mark-504.webp",
  "./assets/g-pass-mark.png",
  "./assets/g-pass-icon.svg",
  "./icons/icon-192.png",
  "./vendor/qrcode.min.js",
  "./vendor/jsQR.min.js"
];
// Static assets whose bytes only change with a cache-version bump:
// cache-first (stale-while-revalidate refreshes them in the background).
// The vendor QR scripts are static in the same sense — pinned library
// bytes that only change when the cache version bumps — so they ride
// cache-first too: a first ticket/door use on slow-but-alive venue
// Wi-Fi serves the precached copy at once instead of waiting on the
// network. Only vendor/*.js qualifies; app.js/config.js stay
// network-first below, so the app itself can never go stale.
const STATIC_RE = /\.(?:webp|png|svg|jpg|jpeg|gif|ico|woff2?)$/i;
const VENDOR_RE = /\/vendor\/[^/]+\.js$/i;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // NEVER cache API calls — ticket data must always be live.
  if (url.pathname.includes("/rest/v1/") || url.hostname.endsWith("supabase.co")) return;
  if (e.request.method !== "GET") return;
  if (url.origin === location.origin && (STATIC_RE.test(url.pathname) || VENDOR_RE.test(url.pathname))) {
    // CACHE-FIRST for artwork/icons/vendor scripts: instant repeat
    // loads, refreshed behind the scenes; a version bump still
    // replaces them wholesale. A vendor cache miss falls through to
    // the refresh fetch, which also runtime-caches the library.
    e.respondWith(
      caches.match(e.request, { ignoreSearch: true }).then((hit) => {
        const refresh = fetch(e.request).then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        }).catch(() => hit);
        return hit || refresh;
      })
    );
    return;
  }
  // NETWORK-FIRST for the shell (HTML/app/css/config/manifest): an
  // update can never serve a stale/mixed copy of the app (the
  // mixed-version trap). Cache is the offline fallback only — the app
  // needs a connection for live data anyway. Vendor scripts are the
  // one script exception, cache-first above: their bytes are pinned
  // to the cache version, unlike the shell's.
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res && res.status === 200 && url.origin === location.origin) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
