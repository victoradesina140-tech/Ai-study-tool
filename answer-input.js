// answer-input.js — two more ways to fill the theory answer box (quiz.html):
//  1) Up to 5 files of a written answer — photos of handwritten pages, a PDF or a Word file.
//     Photos (and scanned PDF pages) are copied into the box by the AI (mode 'transcribe'); typed PDFs and
//     Word files are read in the browser. The student checks and fixes the text before submitting. Marking is unchanged.
//  2) Voice typing with the browser's own speech recognition (free; Chrome, Edge, Safari; not Firefox).
// Text always goes in through an 'input' event, so quiz.js updates the word count and saves the draft as usual.
document.addEventListener('DOMContentLoaded', () => {

  const $ = id => document.getElementById(id)
  const textarea   = $('student-answer')
  const photoBtn   = $('photo-btn')
  const photoInput = $('photo-input')
  const micBtn     = $('mic-btn')
  const status     = $('tool-status')
  const pagesBox   = $('answer-pages')
  const pageList   = $('page-list')
  const moreBtn    = $('pages-more')
  const addBtn     = $('pages-add')
  const cancelBtn  = $('pages-cancel')
  if (!textarea || !photoBtn || !micBtn) return

  const MAX_FILES  = 5
  const MAX_PAGES  = 10                                     // photos + scanned pages the AI reads per upload
  const PAGE_B64   = 1.2 * 1024 * 1024   // per page to start with; ImageTools.fit() shrinks a group of pages only if it must
  const MAX_BYTES  = 50 * 1024 * 1024
  const DOCX_TYPE  = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  let statusKind   = ''
  let staged       = []      // chosen files, in page order
  let busy         = false

  function setStatus(msg, kind = '') {
    statusKind = msg ? kind : ''
    status.textContent = msg
    status.className = 'tool-status' + (kind ? ' ' + kind : '') + (msg ? '' : ' hidden')
  }

  function changed() {
    textarea.dispatchEvent(new Event('input'))   // quiz.js: word count + draft save
  }

  // ════════════════ 1) Files of a written answer ════════════════

  function kindOf(file) {
    const type = file.type || ''
    if (type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) return 'image'
    if (type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf'
    if (type === DOCX_TYPE || /\.docx$/i.test(file.name)) return 'docx'
    return ''
  }

  photoBtn.addEventListener('click', () => {
    if (textarea.readOnly || busy) return
    photoInput.click()
  })
  moreBtn.addEventListener('click', () => { if (!busy) photoInput.click() })
  cancelBtn.addEventListener('click', () => {
    if (busy) return
    staged = []
    renderStaged()
    setStatus('')
  })

  photoInput.addEventListener('change', () => {
    const files = [...photoInput.files]
    photoInput.value = ''   // lets the same file be chosen again
    if (!files.length || textarea.readOnly) return

    const notes = []
    const ok    = []
    for (const f of files) {
      if (!kindOf(f))              notes.push(`${f.name} is not a photo, PDF or Word (.docx) file.`)
      else if (f.size > MAX_BYTES) notes.push(`${f.name} is over 50MB.`)
      else ok.push(f)
    }
    const room = MAX_FILES - staged.length
    if (ok.length > room) notes.push(`Only ${MAX_FILES} files can be used at once, so ${ok.length - room} ${ok.length - room > 1 ? 'were' : 'was'} left out.`)
    staged.push(...ok.slice(0, Math.max(0, room)))
    renderStaged()
    setStatus(notes.join(' '), notes.length ? 'error' : '')
  })

  function renderStaged() {
    pageList.innerHTML = ''
    staged.forEach((f, i) => {
      const row = document.createElement('div')
      row.className = 'page-row'
      row.innerHTML = `
        <span class="page-num">${i + 1}</span>
        <span class="file-icon">${kindOf(f) === 'image' ? '📷' : '📄'}</span>
        <span class="page-name"></span>
        <button type="button" class="page-btn" data-act="up"   title="Move up"   aria-label="Move up">↑</button>
        <button type="button" class="page-btn" data-act="down" title="Move down" aria-label="Move down">↓</button>
        <button type="button" class="page-btn btn-remove" data-act="remove" title="Remove" aria-label="Remove">✕</button>`
      // Phone photos share long name starts (IMG_2026…), so keep the end that tells them apart
      const nameEl = row.querySelector('.page-name')
      nameEl.textContent = f.name.length > 16 ? f.name.slice(0, 4) + '…' + f.name.slice(-10) : f.name
      nameEl.title = f.name
      row.querySelector('[data-act="up"]').disabled   = i === 0
      row.querySelector('[data-act="down"]').disabled = i === staged.length - 1
      row.querySelectorAll('.page-btn').forEach(b => b.addEventListener('click', () => {
        if (busy) return
        const act = b.dataset.act
        if (act === 'remove') staged.splice(i, 1)
        else {
          const j = act === 'up' ? i - 1 : i + 1
          ;[staged[i], staged[j]] = [staged[j], staged[i]]
        }
        renderStaged()
      }))
      pageList.appendChild(row)
    })
    pagesBox.classList.toggle('hidden', !staged.length)
    moreBtn.classList.toggle('hidden', staged.length >= MAX_FILES)
  }

  addBtn.addEventListener('click', async () => {
    if (busy || !staged.length || textarea.readOnly) return
    stopDictation()
    setBusy(true)
    try {
      const text = await readAnswer(staged)
      if (textarea.readOnly) return   // the timer submitted while the files were being read

      // Added after anything already typed, never replacing it
      const current = textarea.value.replace(/\s+$/, '')
      textarea.value = current ? `${current}\n\n${text.body}` : text.body
      changed()
      staged = []
      renderStaged()
      setStatus(`✓ Your answer was added to the box. Check it and fix any misread words before you submit.${text.note}`, 'ok')
      textarea.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } catch (err) {
      // Nothing is added; the chosen files stay so the student can try again
      console.warn('Answer upload failed:', err)
      setStatus(err.message === 'Failed to fetch'
        ? 'Network problem. Check your connection and try again.'
        : (err.userMessage || err.message || 'Could not read your answer. Please try again.'), 'error')
    } finally {
      setBusy(false)
    }
  })

  // Files (in order) → one block of answer text. Runs of photos/scanned pages go to the AI 5 at a time.
  async function readAnswer(files) {
    const parts = []          // { text } or { images: [...] }, in page order
    let pages   = 0
    let skipped = 0
    const progress = msg => setStatus(msg, 'live')

    for (let i = 0; i < files.length; i++) {
      const f    = files[i]
      const kind = kindOf(f)
      progress(`Preparing file ${i + 1} of ${files.length}…`)
      const fail = msg => Object.assign(new Error(`${f.name}: ${msg}`), { userMessage: `${f.name}: ${msg}` })

      if (kind === 'image') {
        if (pages >= MAX_PAGES) { skipped++; continue }
        let data
        try { data = await ImageTools.fromFile(f, PAGE_B64, 2000) } catch { throw fail('could not open this photo. Please take it again or use JPG/PNG.') }
        parts.push({ images: [{ type: 'image/jpeg', data }] })
        pages++
      }

      if (kind === 'docx') {
        let text = ''
        try {
          await loadScript('vendor/mammoth.browser.min.js')
          text = (await window.mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() })).value.trim()
        } catch { throw fail('could not read this Word file. If it is damaged or password-protected, try another copy.') }
        if (!text) throw fail('this Word file has no text in it.')
        parts.push({ text })
      }

      if (kind === 'pdf') {
        let pdf
        try {
          await loadScript('vendor/pdf.min.js')
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js'
          pdf = await window.pdfjsLib.getDocument({ data: await f.arrayBuffer() }).promise
        } catch { throw fail('could not open this PDF. If it is damaged or password-protected, try another copy.') }

        // Typed PDF: use its text. Keeps line breaks where the PDF has them.
        let text = ''
        for (let p = 1; p <= pdf.numPages; p++) {
          const content = await (await pdf.getPage(p)).getTextContent()
          text += content.items.map(it => it.str + (it.hasEOL ? '\n' : '')).join('').replace(/[ \t]+/g, ' ') + '\n\n'
        }
        if (text.replace(/\s/g, '').length >= 100) {
          parts.push({ text: text.replace(/\n{3,}/g, '\n\n').trim() })
          continue
        }

        // Scanned PDF (no text layer): each page becomes an image for the AI
        const images = []
        for (let p = 1; p <= pdf.numPages; p++) {
          if (pages >= MAX_PAGES) { skipped += pdf.numPages - p + 1; break }
          progress(`Preparing file ${i + 1} of ${files.length} (page ${p} of ${pdf.numPages})…`)
          const page   = await pdf.getPage(p)
          const base   = page.getViewport({ scale: 1 })
          const vp     = page.getViewport({ scale: Math.min(2.5, 2000 / Math.max(base.width, base.height)) })
          const canvas = document.createElement('canvas')
          canvas.width  = Math.round(vp.width)
          canvas.height = Math.round(vp.height)
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise
          const data = ImageTools.encode(canvas, PAGE_B64, 2000)
          if (data) { images.push({ type: 'image/jpeg', data }); pages++ }
        }
        if (!images.length && !skipped) throw fail('could not read any pages in this PDF.')
        if (images.length) parts.push({ images })
      }
    }

    // Join neighbouring photos/pages into groups of up to 5 (one AI request each), keeping the order
    const blocks = []
    for (const part of parts) {
      const last = blocks[blocks.length - 1]
      if (part.images && last && last.images) last.images.push(...part.images)
      else blocks.push(part.images ? { images: [...part.images] } : part)
    }
    const jobs = []
    for (const b of blocks) {
      if (!b.images) { jobs.push(b); continue }
      for (let k = 0; k < b.images.length; k += ImageTools.MAX_IMAGES) jobs.push({ images: b.images.slice(k, k + ImageTools.MAX_IMAGES) })
    }
    if (!jobs.length) throw Object.assign(new Error('x'), { userMessage: `Only ${MAX_PAGES} photos or scanned pages can be read at once. Remove some and try again.` })

    const asks  = jobs.filter(j => j.images).length
    let   asked = 0
    const texts = []
    for (const job of jobs) {
      if (job.text) { texts.push(job.text); continue }
      asked++
      const n = job.images.length
      progress(`Reading your handwriting${asks > 1 ? ` (part ${asked} of ${asks})` : ''}, ${n} page${n > 1 ? 's' : ''}… this can take up to a minute.`)
      const res = await fetch('/api/claude', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'transcribe',
          images: await ImageTools.fit(job.images),
          question: localStorage.getItem('currentQuestion') || ''
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || typeof data.text !== 'string' || !data.text.trim()) {
        throw new Error(data.error || 'Could not read your handwriting. Please try again.')
      }
      texts.push(data.text.trim())
    }

    const note = skipped
      ? ` Only the first ${MAX_PAGES} photos or scanned pages were read, so ${skipped} page${skipped > 1 ? 's were' : ' was'} left out.`
      : ''
    return { body: texts.join('\n\n'), note }
  }

  function setBusy(on) {
    busy = on
    photoBtn.disabled = on
    micBtn.disabled   = on
    addBtn.disabled   = on
    moreBtn.disabled  = on
    cancelBtn.disabled = on
    pageList.querySelectorAll('button').forEach(b => { b.disabled = on })
    if (!on) renderStaged()   // puts back the right ↑/↓ states
    addBtn.textContent   = on ? '⏳ Reading…' : 'Add to my answer'
    photoBtn.textContent = on ? '⏳ Reading your answer…' : '📷 Upload written answer'
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve()
      const el = document.createElement('script')
      el.src = src
      el.onload = resolve
      el.onerror = () => { el.remove(); reject(new Error('Could not load ' + src)) }   // a later try loads it again
      document.head.appendChild(el)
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
