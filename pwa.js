// pwa.js — app support on every page:
//  - registers the service worker (sw.js), which saves the site so it opens offline
//  - keeps the phone's status-bar colour in step with dark/light mode
//  - on the home page, offers "Install MedEssay" (Android/desktop button, or iPhone instructions)
;(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(err => console.warn('Offline support unavailable:', err))
    })
  }

  // Status-bar colour follows the theme
  const meta = document.querySelector('meta[name="theme-color"]')
  const paint = () => {
    if (meta) meta.content = document.documentElement.getAttribute('data-theme') === 'light' ? '#F4F6F9' : '#050E1A'
  }
  paint()
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  // ── Install offer (home page only: it has #install-app) ──
  const HIDE_KEY  = 'installHiddenUntil'
  const HIDE_DAYS = 14
  const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
  const isIOS     = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  let prompt = null

  function box() { return document.getElementById('install-app') }
  function hiddenByStudent() { return Date.now() < Number(localStorage.getItem(HIDE_KEY) || 0) }

  function show(mode) {
    const el = box()
    if (!el || installed() || hiddenByStudent()) return
    const btn  = document.getElementById('install-btn')
    const hint = document.getElementById('install-hint')
    if (mode === 'ios') {
      btn.classList.add('hidden')
      hint.textContent = 'On iPhone: tap the Share button in Safari, then “Add to Home Screen”.'
    } else {
      btn.classList.remove('hidden')
      hint.textContent = 'Add it to your home screen and open it like an app.'
    }
    el.classList.remove('hidden')
  }
  function hide() { const el = box(); if (el) el.classList.add('hidden') }

  // Chrome / Edge / Samsung Internet: keep the browser's own prompt for our button (home page only)
  window.addEventListener('beforeinstallprompt', e => {
    if (!box()) return
    e.preventDefault()
    prompt = e
    show('prompt')
  })
  window.addEventListener('appinstalled', () => { prompt = null; hide() })

  function wire() {
    const el = box()
    if (!el) return
    document.getElementById('install-btn').addEventListener('click', async () => {
      if (!prompt) return
      prompt.prompt()
      const choice = await prompt.userChoice.catch(() => null)
      prompt = null
      if (choice && choice.outcome === 'accepted') hide()
    })
    document.getElementById('install-close').addEventListener('click', () => {
      localStorage.setItem(HIDE_KEY, String(Date.now() + HIDE_DAYS * 86400000))
      hide()
    })
    // Safari on iPhone has no install prompt, so explain the manual way
    if (isIOS && !installed()) show('ios')
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire)
  else wire()
})()
