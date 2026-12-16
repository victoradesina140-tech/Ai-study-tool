// answer-input.js — two more ways to fill the theory answer box (quiz.html):
//  1) Photos of a handwritten answer: the AI copies the handwriting into the box (mode 'transcribe'),
//     so the student can check and fix it before submitting. Marking is unchanged.
//  2) Voice typing with the browser's own speech recognition (free; Chrome, Edge, Safari; not Firefox).
// Text always goes in through an 'input' event, so quiz.js updates the word count and saves the draft as usual.
document.addEventListener('DOMContentLoaded', () => {

  const $ = id => document.getElementById(id)
  const textarea   = $('student-answer')
  const photoBtn   = $('photo-btn')
  const photoInput = $('photo-input')
  const micBtn     = $('mic-btn')
  const status     = $('tool-status')
  if (!textarea || !photoBtn || !micBtn) return

  const MAX_PHOTOS = 3
  const MAX_B64    = 1.2 * 1024 * 1024   // per photo; 3 photos stay under the AI's 4MB request cap
  let statusKind   = ''

  function setStatus(msg, kind = '') {
    statusKind = msg ? kind : ''
    status.textContent = msg
    status.className = 'tool-status' + (kind ? ' ' + kind : '') + (msg ? '' : ' hidden')
  }

  function changed() {
    textarea.dispatchEvent(new Event('input'))   // quiz.js: word count + draft save
  }

  // ════════════════ 1) Photo of a handwritten answer ════════════════

  photoBtn.addEventListener('click', () => {
    if (textarea.readOnly) return
    photoInput.click()
  })

  photoInput.addEventListener('change', async () => {
    const files = [...photoInput.files]
    photoInput.value = ''   // lets the same photo be chosen again
    if (!files.length) return

    const photos = files.filter(f => (f.type || '').startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name))
    if (!photos.length) {
      setStatus('Please choose a photo of your answer (JPG or PNG).', 'error')
      return
    }
    const pages = photos.slice(0, MAX_PHOTOS)
    const extra = photos.length > MAX_PHOTOS ? ` Only the first ${MAX_PHOTOS} photos were used.` : ''

    stopDictation()
    setBusy(true)
    setStatus(`Reading your handwriting (${pages.length} page${pages.length > 1 ? 's' : ''})… this can take up to a minute.`, 'live')

    try {
      const images = []
      for (const f of pages) images.push({ type: 'image/jpeg', data: await compressPhoto(f) })

      const res = await fetch('/api/claude', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'transcribe', images, question: localStorage.getItem('currentQuestion') || '' })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || typeof data.text !== 'string' || !data.text.trim()) {
        throw new Error(data.error || 'Could not read your handwriting. Please try again.')
      }
      if (textarea.readOnly) return   // the timer submitted while the photo was being read

      // Added after anything already typed, never replacing it
      const current = textarea.value.replace(/\s+$/, '')
      textarea.value = current ? `${current}\n\n${data.text.trim()}` : data.text.trim()
      changed()
      setStatus(`✓ Your handwritten answer was added to the box. Check it and fix any misread words before you submit.${extra}`, 'ok')
      textarea.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } catch (err) {
      setStatus(err.message === 'Failed to fetch'
        ? 'Network problem. Check your connection and try again.'
        : err.message, 'error')
    } finally {
      setBusy(false)
    }
  })

  function setBusy(on) {
    photoBtn.disabled = on
    micBtn.disabled   = on
    photoBtn.textContent = on ? '⏳ Reading handwriting…' : '📷 Upload handwritten answer'
  }

  // Phone photos are large. Handwriting needs enough pixels to stay readable, so shrink only as far as needed.
  function compressPhoto(file) {
    const fail = () => new Error('Could not open this photo. Please take it again or use JPG/PNG.')
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file)
      const img = new Image()
      img.onload = () => {
        URL.revokeObjectURL(url)
        for (const [maxSide, quality] of [[2000, 0.85], [1600, 0.8], [1300, 0.75], [1000, 0.7]]) {
          const scale  = Math.min(1, maxSide / Math.max(img.width, img.height))
          const canvas = document.createElement('canvas')
          canvas.width  = Math.max(1, Math.round(img.width * scale))
          canvas.height = Math.max(1, Math.round(img.height * scale))
          const ctx = canvas.getContext('2d')
          ctx.fillStyle = '#fff'   // transparent PNGs would otherwise turn black in a JPEG
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          const data = canvas.toDataURL('image/jpeg', quality).split(',')[1]
          if (data && data.length <= MAX_B64) return resolve(data)
        }
        reject(fail())
      }
      img.onerror = () => { URL.revokeObjectURL(url); reject(fail()) }
      img.src = url
    })
  }

  // ════════════════ 2) Voice typing ════════════════

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition
  const HINT = 'Say “comma”, “full stop” or “new paragraph” for punctuation. Tap Stop when you finish.'
  let rec       = null
  let listening = false   // true while the student wants dictation on (it restarts after pauses)
  let lang      = 'en-NG' // Nigerian English; falls back to British English where the browser lacks it
  let restarts  = []

  if (SR) micBtn.classList.remove('hidden')

  micBtn.addEventListener('click', () => (listening ? stopDictation() : startDictation()))

  function startDictation() {
    if (!SR || textarea.readOnly || listening) return
    rec = new SR()
    rec.lang = lang
    rec.interimResults = true
    // Android Chrome repeats words in continuous mode, so there it listens per phrase and restarts
    rec.continuous = !/Android/i.test(navigator.userAgent)
    rec.onresult = onResult
    rec.onerror  = onError
    rec.onend    = onEnd
    listening = true
    restarts  = []
    try {
      rec.start()
    } catch {
      listening = false
      setStatus('Voice typing could not start. Please try again.', 'error')
      return
    }
    micBtn.classList.add('recording')
    micBtn.setAttribute('aria-pressed', 'true')
    micBtn.textContent = '⏹ Stop speaking'
    setStatus(`🎤 Listening… ${HINT}`, 'listening')
  }

  // Stops after the current phrase is finished (its last words are still added)
  function stopDictation() {
    if (!listening) return
    listening = false
    try { rec.stop() } catch { finish() }
  }

  function onResult(e) {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]
      if (r.isFinal) addSpoken(r[0].transcript)
      else interim += r[0].transcript
    }
    if (listening) setStatus(interim.trim() ? `🎤 “${interim.trim()}”` : `🎤 Listening… ${HINT}`, 'listening')
  }

  function onError(e) {
    if (e.error === 'no-speech' || e.error === 'aborted') return   // a pause: onEnd carries on
    if (e.error === 'language-not-supported' && lang !== 'en-GB') { lang = 'en-GB'; return }   // onEnd restarts in en-GB
    const messages = {
      'not-allowed':         'Microphone access is blocked. Allow the microphone for this site in your browser settings, then try again.',
      'service-not-allowed': 'Voice typing is not available in this browser. Try Chrome, or type your answer.',
      'audio-capture':       'No microphone was found. Check your microphone and try again.',
      'network':             'Voice typing needs an internet connection. Check your connection and try again.',
      'language-not-supported': 'Voice typing is not available in this browser. Try Chrome, or type your answer.'
    }
    listening = false
    setStatus(messages[e.error] || 'Voice typing stopped unexpectedly. Tap the microphone to try again.', 'error')
  }

  function onEnd() {
    if (listening && !textarea.readOnly) {
      // Browsers end recognition after a pause; keep going until the student taps Stop.
      // Guard against a browser that ends straight away every time.
      const now = Date.now()
      restarts = restarts.filter(t => now - t < 4000)
      restarts.push(now)
      if (restarts.length <= 5) {
        try { rec.lang = lang; rec.start(); return } catch {}
      }
      listening = false
      setStatus('Voice typing stopped. Tap the microphone to carry on.', 'error')
    }
    finish()
  }

  function finish() {
    listening = false
    rec = null
    micBtn.classList.remove('recording')
    micBtn.setAttribute('aria-pressed', 'false')
    micBtn.textContent = '🎤 Speak your answer'
    if (statusKind === 'listening') setStatus('')   // only clears its own message, never the photo one
  }

  // Spoken words → text: punctuation commands, capitals at sentence starts, sensible spacing
  function addSpoken(raw) {
    if (textarea.readOnly) return
    let t = String(raw).trim()
      .replace(/\s*\bnew paragraph\b\s*/gi, '\n\n')
      .replace(/\s*\bnew line\b\s*/gi, '\n')
      .replace(/\s*\bfull stop\b/gi, '.')
      .replace(/\s*\bquestion mark\b/gi, '?')
      .replace(/\s*\bcomma\b/gi, ',')
      .replace(/([.?]\s+|\n)([a-z])/g, (m, p, c) => p + c.toUpperCase())
    if (!t.trim()) return

    const v       = textarea.value
    const focused = document.activeElement === textarea
    const start   = focused ? textarea.selectionStart : v.length
    const end     = focused ? textarea.selectionEnd   : v.length
    let   before  = v.slice(0, start)
    const after   = v.slice(end)
    if (t.startsWith('\n')) before = before.replace(/[ \t]+$/, '')   // no stray space before a new line

    // Capital letter at the start of a sentence
    if (!before.trim() || /[.?!]\s*$|\n\s*$/.test(before)) t = t.replace(/^(\s*)([a-z])/, (m, s, c) => s + c.toUpperCase())
    const gapBefore = before && !/\s$/.test(before) && !/^[.,?\n]/.test(t) ? ' ' : ''
    const gapAfter  = after && !/^\s/.test(after) && !/\n$/.test(t) ? ' ' : ''

    textarea.value = before + gapBefore + t + gapAfter + after
    if (focused) {
      const caret = (before + gapBefore + t).length
      textarea.setSelectionRange(caret, caret)
    }
    changed()
  }

  // Stop listening when the answer is cleared or submitted, and when leaving the page
  $('clear-btn').addEventListener('click', stopDictation)
  $('submit-btn').addEventListener('click', () => { listening = false; try { rec && rec.abort() } catch {} })
  window.addEventListener('pagehide', () => { listening = false; try { rec && rec.abort() } catch {} })

})
