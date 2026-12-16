// sw.js — service worker: lets MedEssay be installed as an app and lets pages work offline.
// Always asks the network first, so students get new versions of the site straight away.
// The saved copy is used only when offline (or when the network is very slow).
// AI requests (/api/...) and other websites (Google Analytics, fonts) are never touched.
const CACHE   = 'medessay-v1'   // change this to drop every saved copy (old caches are deleted on activate)
const SLOW_MS = 5000            // on a very slow network, use the saved copy after this long

// Saved on install so the app opens offline even before each page has been visited
const CORE = [
  '/', '/index.html', '/sub.html', '/mcq.html', '/upload.html', '/quiz.html', '/feedback.html',
  '/scores.html', '/privacy.html', '/response.html', '/offline.html',
  '/ai.css', '/response.css',
  '/theme.js', '/pwa.js', '/session.js', '/timer.js', '/ai.js', '/pearl-share.js', '/sub.js', '/mcq.js',
  '/upload.js', '/quiz.js', '/feedback.js', '/scores.js', '/answer-input.js', '/image-tools.js',
  '/bg-muscles.webp', '/bg-muscle.svg',
  '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/favicon-32.png', '/icons/apple-touch-icon.png'
]

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    // One by one, so a single missing file cannot stop the app installing
    await Promise.all(CORE.map(url => cache.add(new Request(url, { cache: 'reload' })).catch(() => {})))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(k => k.startsWith('medessay-') && k !== CACHE).map(k => caches.delete(k)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET' || req.headers.has('range')) return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return
  event.respondWith(networkFirst(event))
})

async function networkFirst(event) {
  const req   = event.request
  const page  = req.mode === 'navigate'
  const cache = await caches.open(CACHE)

  const network = fetch(req).then(async res => {
    // A page reached through a redirect cannot be handed back as-is, so pass on a plain copy
    if (page && res.redirected) res = new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers })
    if (res.ok && (res.type === 'basic' || res.type === 'default')) await cache.put(req, res.clone())
    return res
  })
  event.waitUntil(network.catch(() => {}))   // keep saving the fresh copy even if the saved one was shown first

  const saved = () => cache.match(req, { ignoreSearch: page })
  const slow  = new Promise(resolve => setTimeout(async () => { const hit = await saved(); if (hit) resolve(hit) }, SLOW_MS))

  try {
    return await Promise.race([network, slow])
  } catch {
    const hit = await saved()
    if (hit) return hit
    if (page) {
      const offline = await cache.match('/offline.html')
      if (offline) return offline
    }
    return Response.error()
  }
}
