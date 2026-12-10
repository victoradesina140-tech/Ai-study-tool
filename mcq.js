// mcq.js — Topic MCQs: generate N questions in batches, answer, mark locally
// The set, the answers and the marked state are saved after every change (session.js),
// so a refresh or "Continue" from the home page carries on exactly where the student left off.
document.addEventListener('DOMContentLoaded', () => {

  const SIZES   = [20, 40, 60, 80, 100]
  const BATCH   = 10

  // A saved set always wins over the selection from sub.html (sub.html clears it when a new set is started)
  const saved   = (s => (s && SIZES.includes(s.size) ? s : null))(Session.mcq())
  const subject = saved ? saved.subject : localStorage.getItem('mcqSubject')
  const topic   = saved ? saved.topic   : localStorage.getItem('mcqTopic')
  const size    = saved ? saved.size    : parseInt(localStorage.getItem('mcqSize'))

  if (!subject || !topic || !SIZES.includes(size)) {
    window.location.href = 'sub.html'
    return
  }

  // Spread batches across different angles so parallel batches don't overlap
  const FOCUS = [
    'definitions and key facts', 'mechanisms and processes', 'clinical correlations',
    'structure, relations and components', 'regulation and control', 'values, numbers and classifications',
    'classic exam favourites', 'development, histology or molecular basis', 'disorders and their basis',
    'integration with related topics'
  ]

  const $ = id => document.getElementById(id)
  $('display-subject').textContent = cap(subject)
  $('display-topic').textContent   = topic
  $('display-marks').textContent   = `${size} marks`

  const historyKey = `mcq_asked_${subject}_${topic}`.replace(/\s+/g, '_').toLowerCase()
  let questions = []
  let answers   = []
  let marked    = false

  // Timer: the setting chosen on sub.html. The end time is fixed when a set is first shown and saved with it,
  // so the countdown keeps running while the page is closed and is still right after a refresh.
  const timerSetting = saved ? (saved.timer || { mode: 'off' }) : readJson('mcqTimer', { mode: 'off' })
  let timerEnd = saved && Number.isFinite(saved.timerEnd) ? saved.timerEnd : null
  let timedOut = saved ? saved.timedOut === true : false
  let clock    = null

  $('retry-btn').addEventListener('click', start)
  $('partial-btn').addEventListener('click', begin)
  $('new-set-btn').addEventListener('click', start)
  $('submit-btn').addEventListener('click', () => mark(false))

  if (saved) {
    questions = saved.questions
    answers   = saved.answers.map(a => (Number.isInteger(a) && a >= 0 && a <= 3 ? a : null))
    marked    = saved.marked === true
    render()
    if (marked) showMarks()
    else startClock()   // if the time ran out while the page was closed, this submits straight away
  } else {
    start()
  }

  function persist() {
    Session.set(Session.KEYS.mcq, {
      subject, topic, size, questions, answers, marked,
      timer: timerSetting, timerEnd, timedOut,
      updated: Date.now()
    })
  }

  function startClock() {
    stopClock()
    if (!timerEnd) return
    clock = Timer.run($('timer-bar'), $('timer'), timerEnd, () => mark(true))
  }

  function stopClock() {
    if (clock) clock.stop()
    clock = null
    $('timer-bar').classList.add('hidden')
  }

  async function start() {
    stopClock()
    Session.clear(Session.KEYS.mcq)   // a new set replaces the old one
    show('loading')
    window.scrollTo(0, 0)
    questions = []
    const asked = readJson(historyKey, [])
    const seen  = new Set(asked.map(norm))
    const setId = Math.random().toString(36).slice(2) + Date.now().toString(36)
    let stopReason = null

    // Batches go out 2 at a time. A busy AI gets retried with growing waits instead of failing the set.
    let attempts = 0
    while (questions.length < size && attempts < Math.ceil(size / BATCH) + 6 && !stopReason) {
      const missing = size - questions.length
      const jobs = [0, 1].slice(0, Math.ceil(missing / BATCH)).map(k => {
        const n = Math.min(BATCH, missing - k * BATCH + (attempts >= Math.ceil(size / BATCH) ? 2 : 0))
        return fetchWithRetry(n, FOCUS[(attempts + k) % FOCUS.length], asked.slice(0, 30), setId)
      })
      attempts += jobs.length
      const results = await Promise.allSettled(jobs)
      for (const r of results) {
        if (r.status !== 'fulfilled') {
          if (r.reason && r.reason.final) stopReason = r.reason
          continue
        }
        for (const q of r.value) {
          const key = norm(q.question)
          if (seen.has(key) || questions.length >= size) continue
          seen.add(key)
          questions.push(q)
        }
      }
      $('loading-text').textContent = `Setting your questions… ${questions.length}/${size}`
    }

    if (questions.length) {
      localStorage.setItem(historyKey, JSON.stringify(questions.map(q => q.question).concat(asked).slice(0, 200)))
    }
    if (questions.length >= size) return begin()

    // Partial set: let the student start with what we have instead of losing it
    $('mcq-error-text').textContent = questions.length >= 5
      ? `We could only set ${questions.length} of ${size} questions right now (the free AI is busy). You can start with these, or try again in a minute.`
      : (stopReason && stopReason.userMessage) || 'The AI is busy right now. Please wait a minute and try again.'
    $('partial-btn').textContent = `Start with ${questions.length} questions`
    $('partial-btn').classList.toggle('hidden', questions.length < 5)
    show('error')
  }

  async function fetchWithRetry(count, focus, avoid, setId) {
    const waits = [3000, 8000, 15000]
    for (let i = 0; ; i++) {
      try {
        return await fetchBatch(count, focus, avoid, setId)
      } catch (err) {
        // Our own budget limit (429) won't clear in seconds, so stop; anything else is worth a retry
        if (err.status === 429 || err.status === 400) { err.final = true; throw err }
        if (i >= waits.length) throw err
        $('loading-text').textContent = `AI is busy, retrying… ${questions.length}/${size}`
        await new Promise(r => setTimeout(r, waits[i]))
      }
    }
  }

  async function fetchBatch(count, focus, avoid, setId) {
    const res = await fetch('/api/claude', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'mcq', subject: cap(subject), topic, count, focus, avoid, setId })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !Array.isArray(data.questions)) {
      const err = new Error(data.error || `HTTP ${res.status}`)
      err.status = res.status
      err.userMessage = data.error
      throw err
    }
    return data.questions
  }

  // A freshly generated set: nothing answered yet. Saved straight away so a refresh never regenerates it.
  // The clock starts here, once the questions are on screen (not while they are being generated).
  function begin() {
    answers  = new Array(questions.length).fill(null)
    marked   = false
    timedOut = false
    const mins = Timer.minutes(timerSetting, questions.length)
    timerEnd = mins ? Date.now() + mins * 60000 : null
    persist()
    render()
    startClock()
  }

  // Draws the questions, with any saved answers already selected
  function render() {
    $('display-marks').textContent = `${questions.length} marks`
    $('mcq-list').innerHTML = questions.map((q, i) => `
      <li class="mcq-item" data-i="${i}">
        <p class="mcq-stem"><span class="mcq-num">${i + 1}.</span> ${esc(q.question)}</p>
        <div class="mcq-options">
          ${q.options.map((o, j) => `
            <button type="button" class="mcq-option${answers[i] === j ? ' selected' : ''}" data-q="${i}" data-o="${j}">
              <span class="mcq-letter">${'ABCD'[j]}</span><span>${esc(o)}</span>
            </button>`).join('')}
        </div>
        <p class="mcq-explain hidden"></p>
      </li>`).join('')
    updateProgress()
    show('list')
  }

  $('mcq-list').addEventListener('click', e => {
    const btn = e.target.closest('.mcq-option')
    if (!btn || btn.disabled) return
    const qi = +btn.dataset.q
    answers[qi] = +btn.dataset.o
    btn.parentElement.querySelectorAll('.mcq-option').forEach(b => b.classList.toggle('selected', b === btn))
    updateProgress()
    persist()
  })

  function updateProgress() {
    const done = answers.filter(a => a !== null).length
    $('mcq-progress').textContent = `${done} of ${questions.length} answered`
  }

  // auto = true when the timer ran out: no confirmation, unanswered questions just score 0
  function mark(auto) {
    if (marked) return
    if (!auto) {
      const unanswered = answers.filter(a => a === null).length
      if (unanswered && !confirm(`You have ${unanswered} unanswered question${unanswered > 1 ? 's' : ''}. Submit anyway?`)) return
      if (marked) return   // the timer may have submitted while the confirm box was open
    }
    stopClock()

    // Saved as marked before the score is recorded, so a refresh shows the result without counting it twice
    marked   = true
    timedOut = auto === true
    persist()
    const score = showMarks()
    saveScore(score, questions.length, Math.round((score / questions.length) * 100))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // Colours every answer and shows the score banner. Also redraws a set that was marked before a refresh.
  function showMarks() {
    let score = 0
    document.querySelectorAll('.mcq-item').forEach(item => {
      const i = +item.dataset.i
      const q = questions[i]
      const right = answers[i] === q.answerIndex
      if (right) score++
      item.classList.add(right ? 'is-right' : 'is-wrong')
      item.querySelectorAll('.mcq-option').forEach(b => {
        const j = +b.dataset.o
        b.disabled = true
        if (j === q.answerIndex) b.classList.add('correct')
        else if (j === answers[i]) b.classList.add('wrong')
      })
      const ex = item.querySelector('.mcq-explain')
      ex.textContent = `${right ? '✅' : '❌'} Answer: ${'ABCD'[q.answerIndex]}. ${q.explanation}`
      ex.classList.remove('hidden')
    })

    const pct = Math.round((score / questions.length) * 100)
    $('score-label').textContent  = timedOut ? '⏰ Time’s up · Your Score' : 'Your Score'
    $('score-earned').textContent = score
    $('score-total').textContent  = questions.length
    $('score-summary').textContent =
      pct >= 90 ? 'Excellent — exam ready 🌟' :
      pct >= 70 ? 'Good — minor gaps to address' :
      pct >= 50 ? 'Fair — review the ones you missed' :
                  'Needs revision — revisit this topic'

    $('score-banner').classList.remove('hidden')
    $('mcq-actions').classList.add('hidden')
    $('after-actions').classList.remove('hidden')
    return score
  }

  function saveScore(score, total, pct) {
    const scores = readJson('scores', [])
    scores.unshift({ subject, topic: `${topic} (MCQ)`, score: `${score}/${total}`, percent: pct, date: new Date().toLocaleDateString() })
    localStorage.setItem('scores', JSON.stringify(scores))
    localStorage.setItem('totalAttempted', (+localStorage.getItem('totalAttempted') || 0) + 1)
    const avg = Math.round(scores.reduce((a, s) => a + s.percent, 0) / scores.length)
    localStorage.setItem('avgScore', `${avg}%`)
  }

  function show(which) {
    $('loading').classList.toggle('hidden', which !== 'loading')
    $('mcq-error').classList.toggle('hidden', which !== 'error')
    $('mcq-list').classList.toggle('hidden', which !== 'list')
    $('mcq-actions').classList.toggle('hidden', which !== 'list')
    $('score-banner').classList.add('hidden')
    $('after-actions').classList.add('hidden')
    if (which === 'loading') $('loading-text').textContent = `Setting your questions… 0/${size}`
  }

})

function cap(s)  { return s ? s[0].toUpperCase() + s.slice(1) : '' }
function norm(s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, '') }
function esc(s)  { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) }
function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback } catch { return fallback }
}
