// quiz.js — Answer a theory question that was set from the student's uploaded notes
document.addEventListener('DOMContentLoaded', () => {

  const question = localStorage.getItem('currentQuestion')
  if (!question) {
    window.location.href = 'upload.html'
    return
  }

  const marks = localStorage.getItem('currentMarks') || '6'
  const tone  = localStorage.getItem('currentTone')  || 'friendly'
  const words = localStorage.getItem('currentWords') || ''
  const $ = id => document.getElementById(id)

  $('display-subject').textContent = '📄 My Notes'
  $('display-topic').textContent   = (localStorage.getItem('currentTopic') || 'Uploaded File').slice(0, 30)
  $('display-tone').textContent    = tone === 'friendly' ? '😊 Friendly Mode' : '🎓 Strict Mode'
  $('display-marks').textContent   = `${marks} mark${marks === '1' ? '' : 's'}`
  $('question-text').textContent   = question
  if (words) $('answer-hint').textContent = `Aim for about ${words} words.`

  const summary  = localStorage.getItem('uploadSummary')  || ''
  const teaching = localStorage.getItem('uploadTeaching') || ''
  if (summary || teaching) {
    $('upload-summary').textContent  = summary
    $('upload-teaching').textContent = teaching
    $('upload-teaching-box').classList.remove('hidden')
  }

  $('loading').classList.add('hidden')
  ;['question-box', 'answer-area', 'quiz-actions'].forEach(id => $(id).classList.remove('hidden'))

  // ── Answer interactions ──
  const textarea  = $('student-answer')
  const wordCount = $('word-count')
  const qid       = Session.questionId()

  // The draft is saved on every keystroke and tied to this question, so a refresh restores it
  const saveDraft = (submitted = false) =>
    Session.set(Session.KEYS.draft, { qid, text: textarea.value, submitted, updated: Date.now() })

  function updateCount() {
    const n = textarea.value.trim() ? textarea.value.trim().split(/\s+/).length : 0
    wordCount.textContent = `${n} word${n !== 1 ? 's' : ''}`
  }

  const draft = Session.draft()
  if (draft) {
    textarea.value = draft.text
    updateCount()
  }

  textarea.addEventListener('input', () => {
    updateCount()
    saveDraft()
  })

  $('clear-btn').addEventListener('click', () => {
    textarea.value = ''
    updateCount()
    Session.clear(Session.KEYS.draft)
    textarea.focus()
  })

  // ── Timer ──
  // One clock per attempt at this question: created the first time the question appears, kept across
  // refreshes (it keeps running while the page is closed), finished on submit, reset by Try Again or a new question.
  let timerState = Session.get(Session.KEYS.clock)
  if (!timerState || timerState.qid !== qid) {
    let setting = null
    try { setting = JSON.parse(localStorage.getItem('theoryTimer')) } catch {}
    const mins = Timer.minutes(setting)
    timerState = { qid, end: mins ? Date.now() + mins * 60000 : null, done: false }
    Session.set(Session.KEYS.clock, timerState)
  }

  let clock = null
  let submitted = false

  // auto = true when the timer ran out: whatever is in the box is submitted as it is
  function submit(auto) {
    if (submitted) return
    submitted = true
    if (clock) clock.stop()
    if (auto) textarea.readOnly = true

    localStorage.setItem('studentAnswer', textarea.value.trim())
    // A new id per submission: feedback.html marks it once, and a refresh there reuses that result
    const attempt = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    localStorage.setItem('theoryAttempt', attempt)
    saveDraft(true)
    Session.set(Session.KEYS.clock, { ...timerState, done: true, autoAttempt: auto ? attempt : null })
    window.location.href = 'feedback.html'
  }

  $('submit-btn').addEventListener('click', () => submit(false))

  // If the time ran out while the page was closed, this submits straight away
  if (Number.isFinite(timerState.end) && !timerState.done) {
    clock = Timer.run($('timer-bar'), $('timer'), timerState.end, () => submit(true))
  }

})
