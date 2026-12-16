// pwa.js — app support on every page:
//  - registers the service worker (sw.js), which saves the site so it opens offline
//  - keeps the phone's status-bar colour in step with dark/light mode
//  - on the home page, the "📲 Install App" button (browser prompt, or the steps for that phone/browser)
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

  // ── "📲 Install App" button (home page only: it has #install-open) ──
  // Where the browser can install (Chrome, Edge, Samsung Internet) it opens the browser's own prompt;
  // everywhere else it shows the steps for that phone or browser.
  // The button disappears once the app is installed:
  //  - inside the installed app (any phone)
  //  - in the browser too on Android/computers, because the install is remembered on the device and
  //    Chrome is asked whether the app is installed. If Chrome offers to install again (it only does
  //    that when the app is not installed, e.g. after uninstalling), the button comes back.
  const FLAG      = 'appInstalled'
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
  const remembered = () => { try { return localStorage.getItem(FLAG) === '1' } catch { return false } }
  const remember   = on => { try { on ? localStorage.setItem(FLAG, '1') : localStorage.removeItem(FLAG) } catch {} }
  let prompt = null

  if (standalone()) remember(true)   // opened as the app: also covers installs made from the browser menu

  const $ = id => document.getElementById(id)

  function steps() {
    const ua = navigator.userAgent
    const iOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    if (iOS) return 'Tap the Share button (the square with an arrow ↑), then scroll down and tap “Add to Home Screen”. In Safari it is at the bottom of the screen; in Chrome it is at the top right.'
    if (/Android/i.test(ua)) return 'Open your browser menu (⋮ at the top right in Chrome, ≡ at the bottom in Samsung Internet) and tap “Install app” or “Add to Home screen”.'
    if (/Firefox\//.test(ua)) return 'Firefox on computers cannot install apps. Open medessay.netlify.app in Chrome or Edge, then click Install App.'
    if (/Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome\/|Edg\//.test(ua)) return 'In Safari, open the File menu and choose “Add to Dock”.'
    return 'Click the install icon at the right end of the address bar, or open the browser menu (⋮ or …) and choose “Install MedEssay”. If it is already installed, open it from your apps.'
  }

  function setButton(show) {
    if ($('install-open')) $('install-open').classList.toggle('hidden', !show)
    if (!show && $('install-app')) $('install-app').classList.add('hidden')
  }

  function markInstalled() {
    prompt = null
    remember(true)
    setButton(false)
  }

  // Keep the browser's own install prompt for our button (home page only; other pages leave it alone)
  window.addEventListener('beforeinstallprompt', e => {
    remember(false)   // the browser only offers this when the app is NOT installed
    if (!$('install-open')) return
    e.preventDefault()
    prompt = e
    if (!standalone()) setButton(true)
  })
  window.addEventListener('appinstalled', markInstalled)

  function wire() {
    const btn = $('install-open')
    if (!btn) return
    btn.addEventListener('click', async () => {
      if (prompt) {
        const p = prompt
        prompt = null   // a prompt can only be shown once
        p.prompt()
        const choice = await p.userChoice.catch(() => null)
        if (choice && choice.outcome === 'accepted') markInstalled()
        return
      }
      $('install-hint').textContent = steps()
      $('install-app').classList.remove('hidden')
      $('install-app').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
    $('install-close').addEventListener('click', () => $('install-app').classList.add('hidden'))

    if (standalone() || remembered()) return   // stays hidden
    setButton(true)

    // Ask Chrome (Android and computers) whether this app is installed; other browsers skip this
    if (navigator.getInstalledRelatedApps) {
      navigator.getInstalledRelatedApps()
        .then(apps => { if (apps && apps.length && !prompt) markInstalled() })
        .catch(() => {})
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire)
  else wire()
})()
