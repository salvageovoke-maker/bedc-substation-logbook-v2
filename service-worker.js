const CACHE_NAME = "bedc-substation-logbook-pwa-v101";
const CACHE_PREFIX = "bedc-substation-logbook-pwa-";
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-192.svg",
  "./icon-512.png",
  "./icon-512.svg",
  "./icon-maskable-512.svg",
  "./apple-touch-icon.png",
  "./apple-touch-icon.svg"
];

function appUrl(path) {
  const scope = (self.registration && self.registration.scope) || self.location.href;
  return new URL(path, scope).href;
}

function isCacheable(response) {
  return response && response.ok && response.type === "basic";
}

async function putInCache(request, response, options) {
  if (!isCacheable(response)) return;
  // Background refreshes must not recreate this cache after a newer worker
  // has activated and deleted it. Only an awaited first-install response
  // (no cached shell yet) may create the cache here.
  if (!(options && options.createCache) && !(await caches.has(CACHE_NAME))) return;
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response.clone());
}

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(
      APP_SHELL.map(path => new Request(appUrl(path), { cache: "reload" }))
    ))
    // Do not skipWaiting here. An updated worker stays waiting until the
    // user accepts the update notice, so edits are not interrupted.
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting());
  }
  if (event.data && event.data.type === "GET_VERSION" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ type: "VERSION", cacheName: CACHE_NAME });
  }
});

// Only the most recently started navigation refresh may write the shell, so
// a slow earlier response cannot overwrite a newer cached page.
let navigationRefreshSequence = 0;

async function navigationResponse(request, event) {
  const cached = await caches.match(request, { ignoreSearch: true }) ||
    await caches.match(appUrl("./index.html"));
  const sequence = ++navigationRefreshSequence;
  const network = fetch(request).then(async response => {
    if (sequence === navigationRefreshSequence && isCacheable(response)) {
      const options = { createCache: !cached };
      await putInCache(request, response, options);
      // Keep the offline navigation fallback in step with the newest page.
      await putInCache(appUrl("./index.html"), response, options);
    }
    return response;
  });
  if (cached) {
    // Open instantly from the device copy. The newest page is fetched in
    // the background, and the in-page update check still prompts before a
    // newer worker takes over.
    event.waitUntil(network.catch(() => undefined));
    return cached;
  }
  // First install (or cleared cache): there is no shell to serve yet, so
  // wait for the network, then recheck the cache in case install finished.
  try {
    return await network;
  } catch (error) {
    const shell = await caches.match(appUrl("./index.html"));
    if (shell) return shell;
    throw error;
  }
}

async function staleWhileRevalidate(request, event) {
  const cached = await caches.match(request);
  const network = fetch(request)
    .then(async response => {
      await putInCache(request, response);
      return response;
    });
  if (cached) {
    // Refresh the cached copy in the background for the next visit.
    event.waitUntil(network.catch(() => undefined));
    return cached;
  }
  return network;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  const isPage = request.mode === "navigate" ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith("/index.html");

  event.respondWith(isPage ? navigationResponse(request, event) : staleWhileRevalidate(request, event));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = event.notification.data && event.notification.data.target;
  const url = appUrl("./index.html" + (target ? "#" + encodeURIComponent(target) : ""));
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(clients => {
      for (const client of clients) {
        if ("focus" in client) {
          if ("navigate" in client) client.navigate(url).catch(() => undefined);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
