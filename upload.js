// upload.js — Up to 5 files/photos of notes → one fixed-mark theory question set from all of them
document.addEventListener('DOMContentLoaded', () => {

  // Files are read in the browser and only text (or small page images) is sent,
  // so big lecture files work. The cap just protects the phone's memory.
  const MAX_BYTES   = 50 * 1024 * 1024
  const MAX_CHARS   = 30000
  const MAX_FILES   = 5
  const MAX_IMAGES  = ImageTools.MAX_IMAGES   // photos + scanned pages the AI reads per question
  const TEXT_BUDGET = 23000                    // characters of notes sent per question, shared between files
  const SCAN_PAGES  = 3                        // pages kept as images when a PDF has no text layer
  const PHOTO_B64   = 1.2 * 1024 * 1024
  const DOC_TYPES = {
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx'
  }
  const EXT_TYPES = {
    pdf:  'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  }

  // files: the chosen files, each { name, size, isImage, date, payload: { fileText } | { images } }
  const sel = { files: [], tone: null, marks: null }
  let reading = false

  const steps = {
    tone:  document.getElementById('step-tone'),
    marks: document.getElementById('step-marks'),
    timer: document.getElementById('step-timer')
  }
  let timerPicker = null
  const proceedBtn  = document.getElementById('proceed-btn')
  const uploadZone  = document.getElementById('upload-zone')
  const fileInput   = document.getElementById('file-input')
  const fileList    = document.getElementById('file-list')
  const fileCount   = document.getElementById('file-count')
  const uploadError = document.getElementById('upload-error')
  const genError    = document.getElementById('generate-error')
  const zoneTitle   = uploadZone.querySelector('.upload-title')

  function showError(el, msg) {
    el.textContent = msg
    el.classList.toggle('hidden', !msg)
  }

  // ── File zone interactions ──
  document.getElementById('browse-btn').addEventListener('click', (e) => {
    e.stopPropagation()
    fileInput.click()
  })
  uploadZone.addEventListener('click', () => fileInput.click())
  uploadZone.addEventListener('dragover', (e) => {
    e.preventDefault()
    uploadZone.classList.add('dragover')
  })
  uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('dragover'))
  uploadZone.addEventListener('drop', (e) => {
    e.preventDefault()
    uploadZone.classList.remove('dragover')
    handleFiles(e.dataTransfer.files)
  })
  fileInput.addEventListener('change', () => handleFiles(fileInput.files))

  // Reads each new file in turn (up to the 5-file limit) and adds it to the chosen list
  async function handleFiles(list) {
    const files = [...(list || [])]
    fileInput.value = ''   // lets the same file be chosen again later
    if (!files.length) return
    showError(uploadError, '')
    showError(genError, '')

    const room = MAX_FILES - sel.files.length
    if (room <= 0) {
      showError(uploadError, `You can use up to ${MAX_FILES} files at once. Remove one to add another.`)
      return
    }
    const take = files.slice(0, room)
    const problems = []
    if (files.length > room) problems.push(`Only ${room} more file${room > 1 ? 's were' : ' was'} added (${MAX_FILES} at most).`)

    reading = true
    for (let i = 0; i < take.length; i++) {
      zoneTitle.textContent = take.length > 1 ? `Reading file ${i + 1} of ${take.length}…` : 'Reading your file…'
      try {
        const record = await readFile(take[i])
        if (!addRecord(record)) { problems.push(`${record.name} was not added (${MAX_FILES} files at most).`); continue }
        saveFile(record).then(renderSaved).catch(err => console.warn('Could not save file:', err))
      } catch (err) {
        console.warn('File read failed:', err)
        problems.push(`${take[i].name}: ${err.userMessage || 'could not be read. If it is password-protected or damaged, try another copy.'}`)
      }
    }
    reading = false
    zoneTitle.textContent = 'Drop your files here or click to browse'
    showError(uploadError, problems.join(' '))
  }

  async function readFile(file) {
    // Some phones/browsers leave file.type empty, so fall back to the extension
    const ext  = (file.name.split('.').pop() || '').toLowerCase()
    const type = file.type || EXT_TYPES[ext] || ''
    const isImage = type.startsWith('image/')
    const fail = msg => Object.assign(new Error(msg), { userMessage: msg })

    if (!isImage && !DOC_TYPES[type]) throw fail('unsupported file. Please use a PDF, DOCX, PPTX or a photo (JPG/PNG).')
    if (file.size > MAX_BYTES) throw fail(`this file is ${(file.size / 1048576).toFixed(0)}MB. Please use a file under 50MB, or split it into smaller parts.`)

    const payload = isImage
      ? { images: [{ type: 'image/jpeg', data: await ImageTools.fromFile(file, PHOTO_B64, 1600) }] }
      : await readDocument(file, DOC_TYPES[type])
    return { name: file.name, size: file.size, isImage, date: Date.now(), payload }
  }

  // Adds a file (fresh or saved) to the chosen list; a file with the same name replaces the old one
  function addRecord(record) {
    const at = sel.files.findIndex(f => f.name === record.name)
    if (at >= 0) sel.files[at] = record
    else if (sel.files.length >= MAX_FILES) return false
    else sel.files.push(record)
    renderSelected()
    return true
  }

  function removeFile(name) {
    sel.files = sel.files.filter(f => f.name !== name)
    showError(genError, '')
    renderSelected()
  }

  function renderSelected() {
    fileList.innerHTML = ''
    sel.files.forEach(f => {
      const row = document.createElement('div')
      row.className = 'file-preview'
      row.innerHTML = `
        <div class="file-preview-inner">
          <span class="file-icon">${f.isImage ? '📷' : '📄'}</span>
          <div class="file-info">
            <p class="file-name"></p>
            <p class="file-size"></p>
          </div>
          <button class="btn-remove" type="button" title="Remove file">✕</button>
        </div>`
      row.querySelector('.file-name').textContent = f.name
      row.querySelector('.file-size').textContent = f.size >= 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB'
      row.querySelector('.btn-remove').addEventListener('click', () => removeFile(f.name))
      fileList.appendChild(row)
    })

    const n = sel.files.length
    fileList.classList.toggle('hidden', !n)
    uploadZone.classList.toggle('hidden', n >= MAX_FILES)
    const skipped = n ? combine(sel.files).skipped : 0
    fileCount.textContent = !n ? '' :
      `${n} of ${MAX_FILES} files${n >= MAX_FILES ? ' (the most you can use at once)' : ''}.` +
      (skipped ? ` Only ${MAX_IMAGES} photos or scanned pages can be read per question, so ${skipped} will be left out.` : '')
    fileCount.classList.toggle('hidden', !n)
    renderSaved()

    if (!n) {
      Object.values(steps).forEach(s => s.classList.add('hidden'))
      proceedBtn.classList.add('hidden')
      showError(genError, '')
    } else if (steps.tone.classList.contains('hidden')) {
      showStep(steps.tone)
    }
  }

  // Everything the chosen files hold, ready to send:
  //  - text: shares the budget fairly, so one long file cannot crowd out the others (short files keep all of theirs)
  //  - images: at most 5, the first page of each file before any second pages
  function combine(records) {
    const texts = records.filter(r => r.payload && typeof r.payload.fileText === 'string')
    const share = new Map()
    let left = TEXT_BUDGET
    let n    = texts.length
    ;[...texts].sort((a, b) => a.payload.fileText.length - b.payload.fileText.length).forEach(r => {
      const take = Math.min(r.payload.fileText.length, Math.floor(left / n))
      share.set(r, take)
      left -= take
      n--
    })
    const fileText = texts.map(r => {
      const t = r.payload.fileText.slice(0, share.get(r))
      return records.length > 1 ? `=== File: ${r.name} ===\n${t}` : t
    }).join('\n\n')

    const perFile = records.map(r => (r.payload && Array.isArray(r.payload.images) ? r.payload.images : []))
    const images  = []
    for (let i = 0; images.length < MAX_IMAGES && perFile.some(p => p[i]); i++) {
      for (const p of perFile) if (p[i] && images.length < MAX_IMAGES) images.push(p[i])
    }
    const total = perFile.reduce((a, p) => a + p.length, 0)
    return { fileText, images, skipped: total - images.length }
  }

  // ── Saved files: kept in IndexedDB on this device (no accounts yet) ──
  const MAX_SAVED = 10
  const savedBox  = document.getElementById('saved-files')
  const savedList = document.getElementById('saved-list')

  function openDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB not available'))
      const req = indexedDB.open('medessay', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'name' })
      req.onsuccess = () => resolve(req.result)
      req.onerror   = () => reject(req.error)
    })
  }

  async function store(mode, fn) {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const tx  = db.transaction('files', mode)
      const req = fn(tx.objectStore('files'))
      tx.oncomplete = () => { db.close(); resolve(req && req.result) }
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error) }
    })
  }

  const listFiles  = () => store('readonly', s => s.getAll()).then(all => (all || []).sort((a, b) => b.date - a.date))
  const deleteFile = name => store('readwrite', s => s.delete(name))

  async function saveFile(record) {
    await store('readwrite', s => s.put(record))   // same file name replaces the old copy
    const all = await listFiles()
    for (const old of all.slice(MAX_SAVED)) await deleteFile(old.name)
  }

  let renderToken = 0
  async function renderSaved() {
    const token = ++renderToken
    let files = []
    try { files = await listFiles() } catch (err) { console.warn('Saved files unavailable:', err) }
    if (token !== renderToken) return   // a newer render started while this one was loading
    savedList.innerHTML = ''
    files.forEach(f => {
      const chosen = sel.files.some(s => s.name === f.name)
      const full   = sel.files.length >= MAX_FILES
      const row = document.createElement('div')
      row.className = 'file-preview'
      row.innerHTML = `
        <div class="file-preview-inner">
          <span class="file-icon">${f.isImage ? '📷' : '📄'}</span>
          <div class="file-info">
            <p class="file-name"></p>
            <p class="file-size">Saved ${new Date(f.date).toLocaleDateString()}</p>
          </div>
          <button class="btn btn-secondary btn-use" type="button"></button>
          <button class="btn-remove" type="button" title="Delete saved file">✕</button>
        </div>`
      row.querySelector('.file-name').textContent = f.name
      const use = row.querySelector('.btn-use')
      use.textContent = chosen ? 'Added ✓' : 'Add'
      use.disabled    = chosen || full
      use.addEventListener('click', () => {
        showError(uploadError, '')
        if (!addRecord(f)) showError(uploadError, `You can use up to ${MAX_FILES} files at once. Remove one to add another.`)
      })
      row.querySelector('.btn-remove').addEventListener('click', async () => {
        try { await deleteFile(f.name) } catch (err) { console.warn('Delete failed:', err) }
        renderSaved()
      })
      savedList.appendChild(row)
    })
    savedBox.classList.toggle('hidden', !files.length)
  }

  renderSaved()

  // ── Reading documents in the browser ──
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

  function tooLittleText() {
    const err = new Error('no text')
    err.userMessage = 'this file has almost no readable text. Try a text-based file or a photo of your notes.'
    return err
  }

  async function readDocument(file, kind) {
    const buffer = await file.arrayBuffer()
    let text = ''

    if (kind === 'pdf') {
      await loadScript('vendor/pdf.min.js')
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js'
      const pdf = await window.pdfjsLib.getDocument({ data: buffer }).promise
      for (let i = 1; i <= pdf.numPages && text.length < MAX_CHARS; i++) {
        const page    = await pdf.getPage(i)
        const content = await page.getTextContent()
        text += content.items.map(it => it.str).join(' ') + '\n'
      }
      // Scanned PDF (no text layer): keep the first pages as images instead
      if (text.replace(/\s/g, '').length < 100) {
        const images = []
        for (let i = 1; i <= Math.min(pdf.numPages, SCAN_PAGES); i++) {
          const page     = await pdf.getPage(i)
          const viewport = page.getViewport({ scale: 1 })
          const scale    = Math.min(2, 1400 / Math.max(viewport.width, viewport.height))
          const vp       = page.getViewport({ scale })
          const canvas   = document.createElement('canvas')
          canvas.width   = Math.round(vp.width)
          canvas.height  = Math.round(vp.height)
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise
          const data = ImageTools.encode(canvas, PHOTO_B64, 1600)
          if (data) images.push({ type: 'image/jpeg', data })
        }
        if (!images.length) throw tooLittleText()
        return { images }
      }
    }

    if (kind === 'docx') {
      await loadScript('vendor/mammoth.browser.min.js')
      text = (await window.mammoth.extractRawText({ arrayBuffer: buffer })).value
    }

    if (kind === 'pptx') {
      await loadScript('vendor/jszip.min.js')
      const zip    = await window.JSZip.loadAsync(buffer)
      const slides = Object.keys(zip.files)
        .filter(p => /^ppt\/slides\/slide\d+\.xml$/.test(p))
        .sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))
      for (const p of slides) {
        const xml = await zip.file(p).async('string')
        const doc = new DOMParser().parseFromString(xml, 'application/xml')
        text += Array.from(doc.getElementsByTagName('a:t')).map(n => n.textContent).join(' ') + '\n'
      }
    }

    text = text.replace(/[ \t]+/g, ' ').trim()
    if (text.length < 100) throw tooLittleText()
    return { fileText: text.slice(0, MAX_CHARS) }
  }

  // ── Step 2: Tone ──
  document.querySelectorAll('[data-tone]').forEach(card => {
    card.addEventListener('click', () => {
      document.querySelectorAll('[data-tone]').forEach(c => c.classList.remove('selected'))
      card.classList.add('selected')
      sel.tone = card.dataset.tone
      sel.marks = null
      document.querySelectorAll('[data-marks]').forEach(b => b.classList.remove('selected'))
      steps.timer.classList.add('hidden')
      proceedBtn.classList.add('hidden')
      showStep(steps.marks)
    })
  })

  // ── Step 3: Marks ──
  document.querySelectorAll('[data-marks]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-marks]').forEach(b => b.classList.remove('selected'))
      btn.classList.add('selected')
      sel.marks = btn.dataset.marks
      proceedBtn.classList.add('hidden')
      showError(genError, '')

      // ── Step 4: Timer (rebuilt each time, because the suggested time follows the marks: 1.5 min per mark) ──
      const suggested = Math.ceil(parseInt(sel.marks) * 1.5)
      timerPicker = Timer.picker({
        options:     document.getElementById('timer-options'),
        customBox:   document.getElementById('custom-time'),
        customInput: document.getElementById('custom-minutes'),
        error:       document.getElementById('timer-error')
      }, {
        suggestedLabel:   `${suggested} min (suggested)`,
        suggestedSetting: { mode: 'fixed', minutes: suggested },
        suggestedMinutes: suggested,
        presets:          [5, 10, 15, 20, 30, 45],
        max:              180,
        onPick:           () => proceedBtn.classList.remove('hidden')
      })
      showStep(steps.timer)
    })
  })

  // ── Proceed — send all chosen files to the API ──
  proceedBtn.addEventListener('click', async () => {
    if (!sel.files.length || !sel.tone || !sel.marks || !timerPicker) return
    if (reading) { showError(genError, 'Please wait until your files have finished reading.'); return }
    const timer = timerPicker.get()
    if (!timer) return

    proceedBtn.textContent = 'Reading your notes…'
    proceedBtn.disabled    = true
    showError(genError, '')

    try {
      const { fileText, images } = combine(sel.files)
      const payload = { mode: 'upload', marks: sel.marks }
      if (fileText) payload.fileText = fileText
      if (images.length) payload.images = await ImageTools.fit(images)   // all photos together stay under the request limit

      const res = await fetch('/api/claude', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.theory) {
        throw new Error(data.error || 'Could not set a question from these files. Please try again.')
      }

      const first = sel.files[0].name.replace(/\.[^.]+$/, '')
      const topic = sel.files.length > 1 ? `${first} + ${sel.files.length - 1} more` : first

      const t = data.theory
      localStorage.setItem('currentQuestion', t.question)
      localStorage.setItem('currentKeywords', JSON.stringify(t.keywords || []))
      localStorage.setItem('currentMarks',    String(t.marks))
      localStorage.setItem('currentWords',    t.expectedWords || '')
      localStorage.setItem('currentTone',     sel.tone)
      localStorage.setItem('currentSubject',  'My Notes')
      localStorage.setItem('currentTopic',    topic)
      localStorage.setItem('uploadSummary',   t.summary || '')
      localStorage.setItem('uploadTeaching',  t.teaching || '')
      localStorage.removeItem('studentAnswer')
      localStorage.setItem('theoryTimer', JSON.stringify(timer))
      Session.clear(Session.KEYS.clock)   // a new question gets a fresh timer when it first appears

      window.location.href = 'quiz.html'

    } catch (err) {
      proceedBtn.textContent = 'Generate Question →'
      proceedBtn.disabled    = false
      showError(genError, err.message === 'Failed to fetch'
        ? 'Network problem. Check your connection and try again.'
        : (err.userMessage || err.message))
    }
  })

  function showStep(el) {
    el.classList.remove('hidden')
    setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

})
