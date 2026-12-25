const CACHE_VERSION = '26.12.25';
const CACHE_NAME = `kana-${CACHE_VERSION}`;
const FONT_CACHE_NAME = `kana-fonts-${CACHE_VERSION}`;
const CORE_ASSETS = [
    './',
    './index.html',
    './line.html',
    './kana-core.js',
    './manifest.json',
    './icon.png',
    './icon-192.png',
    './mode.svg',
    './mic.jpg'
];

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return Promise.allSettled(
                CORE_ASSETS.map((asset) =>
                    cache.add(new Request(asset, { cache: 'reload' })).catch((err) => {
                        console.warn(`[SW] Failed to cache asset: ${asset}`, err);
                    })
                )
            );
        })
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames.map((cacheName) => {
                    if (cacheName.startsWith('kana-') && cacheName !== CACHE_NAME && cacheName !== FONT_CACHE_NAME) {
                        console.log('[SW] Removing expired caches:', cacheName);
                        return caches.delete(cacheName);
                    }
                })
            );
        })
    );
});

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;

    const url = new URL(event.request.url);
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
        event.respondWith(
            caches.open(FONT_CACHE_NAME).then((cache) =>
                cache.match(event.request).then((cachedResponse) => {
                    if (cachedResponse) return cachedResponse;
                    return fetch(event.request).then((response) => {
                        // エラー応答や中身を確認できない不透明応答は保存しない
                        if (response.ok) cache.put(event.request, response.clone());
                        return response;
                    }).catch(() => cachedResponse);
                })
            )
        );
        return;
    }

    // HTML と kana-core.js は必ず同じ版で動くよう、どちらもネットワーク優先（HTTP キャッシュも再検証）
    const isCoreScript = url.origin === self.location.origin && url.pathname.endsWith('/kana-core.js');
    if (isCoreScript || event.request.headers.get('accept')?.includes('text/html')) {
        event.respondWith(
            fetch(event.request, { cache: 'no-cache' })
                .then((response) => {
                    // 正常な応答のみキャッシュ（404/500 で既存の離線ページを上書きしない）
                    if (response && response.ok) {
                        const responseClone = response.clone();
                        caches.open(CACHE_NAME).then((cache) => {
                            cache.put(event.request, responseClone);
                        });
                    }
                    return response;
                })
                .catch(() => {
                    return caches.match(event.request, { ignoreSearch: true });
                })
        );
        return;
    }

    event.respondWith(
        caches.match(event.request).then((cachedResponse) => {
            if (cachedResponse) {
                return cachedResponse;
            }

            return fetch(event.request).then((response) => {
                if (!response || response.status !== 200 || response.type !== 'basic') {
                    return response;
                }

                const responseClone = response.clone();
                caches.open(CACHE_NAME).then((cache) => {
                    cache.put(event.request, responseClone);
                });

                return response;
            });
        })
    );
});
