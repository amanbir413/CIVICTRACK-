const CACHE_PREFIX = "civictrack-shell-";
const CACHE_NAME = `${CACHE_PREFIX}v17`;
const SHELL = ["/", "/index.html", "/style.css", "/i18n.js", "/script.js", "/manifest.webmanifest", "/offline.html", "/icons/civictrack.svg", "/icons/civictrack-192.png", "/icons/civictrack-512.png", "/icons/apple-touch-icon.png", "/images/websiteLogo.jpeg", "/images/ludhiana-boundary.json"];
self.addEventListener("install", event => {
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
    const navigation = request.mode === "navigate";
    if (!navigation && !SHELL.includes(url.pathname)) return;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        let response;
        try {
            response = await fetch(request);
        } catch {
            if (navigation) return await cache.match("/offline.html") || Response.error();
            return await cache.match(request) || await cache.match(url.pathname) || Response.error();
        }
        if (response.ok && response.type === "basic") cache.put(request, response.clone()).catch(() => {});
        return response;
    })());
});
