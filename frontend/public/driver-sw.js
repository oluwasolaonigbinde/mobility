/**
 * Cardvert Driver service worker — deliberately minimal and auth-safe.
 *
 * - Immutable Next.js static assets: cache-first (hashed filenames).
 * - Navigations & API calls: network-only. NEVER cached — responses are
 *   authenticated and personal; caching them would leak data across
 *   sessions and serve stale trip/earnings state.
 * - Offline navigation gets a tiny inline fallback telling the driver
 *   tracking needs a connection.
 */
const CACHE_PREFIX = "cardvert-driver-";
const release = new URL(self.location.href).searchParams.get("release") ?? "local";
const STATIC_CACHE = `${CACHE_PREFIX}static-v5-${/^[a-zA-Z0-9._-]{1,80}$/.test(release) ? release : "local"}`;
const MAX_STATIC_ENTRIES = 64;
let staticWrite = Promise.resolve();

// Serialize writes so simultaneous chunk requests cannot exceed the bound.
function rememberStatic(cache, request, response) {
  staticWrite = staticWrite
    .catch(() => undefined)
    .then(async () => {
      await cache.put(request, response);
      const keys = await cache.keys();
      await Promise.all(
        keys
          .slice(0, Math.max(0, keys.length - MAX_STATIC_ENTRIES))
          .map((key) => cache.delete(key)),
      );
    });
  return staticWrite;
}

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline · Cardvert Driver</title>
<style>body{margin:0;min-height:100dvh;box-sizing:border-box;display:grid;place-items:center;background:#faf7ef;color:#0a1c09;font-family:system-ui,sans-serif;text-align:center;padding:24px}
b{color:#256f1a;font-size:20px}h1{font-size:24px;margin:24px 0 8px}p{color:#46543f;font-size:14px;margin:0 0 24px;line-height:1.6}
button{height:44px;padding:0 20px;border:0;border-radius:8px;background:#256f1a;color:#fff;font:500 14px system-ui,sans-serif;cursor:pointer}</style></head><body><div>
<b>Cardvert</b>
<h1>You're offline</h1>
<p>Reconnect to open Cardvert.</p>
<button type="button" onclick="location.reload()">Try again</button>
</div></body></html>`;

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Hashed, immutable build assets → cache-first
  if (
    event.request.method === "GET" &&
    url.origin === self.location.origin &&
    url.pathname.startsWith("/_next/static/")
  ) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const hit = await cache.match(event.request);
        if (hit) return hit;
        const res = await fetch(event.request);
        // A full/unavailable cache must never turn a successful network read into an outage.
        if (res.ok) await rememberStatic(cache, event.request, res.clone()).catch(() => undefined);
        return res;
      }),
    );
    return;
  }

  // Navigations → network, with offline fallback. Everything else untouched.
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            status: 503,
            headers: {
              "cache-control": "no-store",
              "content-type": "text/html",
            },
          }),
      ),
    );
  }
});
