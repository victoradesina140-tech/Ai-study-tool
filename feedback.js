// feedback.js — marks a theory answer against a fixed rubric and shows every section from that one result
document.addEventListener('DOMContentLoaded', async () => {

  const question = localStorage.getItem('currentQuestion')  || ''
  const keywords = JSON.parse(localStorage.getItem('currentKeywords') || '[]')
  const marks    = parseInt(localStorage.getItem('currentMarks')) || 6
  const tone     = localStorage.getItem('currentTone')      || 'friendly'
  const subject  = localStorage.getItem('currentSubject')   || ''
  const topic    = localStorage.getItem('currentTopic')     || ''
  const words    = localStorage.getItem('currentWords')     || ''
  const answer   = localStorage.getItem('studentAnswer')    || ''
  const attempt  = localStorage.getItem('theoryAttempt')    || ''   // set by quiz.js on each submit
  const $ = id => document.getElementById(id)

  // The same question is always marked with the same rubric (Try Again, refresh, model answer)
  const rubricKey = 'rubric:' + Session.hash(question + '|' + marks)
  const cachedRubric = () => { try { return JSON.parse(localStorage.getItem(rubricKey)) } catch { return null } }
  const saveRubric = r => { try { if (Array.isArray(r)) localStorage.setItem(rubricKey, JSON.stringify(r)) } catch {} }
  const base = () => ({ question, marks, keywords, subject, topic, tone, words, rubric: cachedRubric() || undefined })

  setVisible(false)

  // Answers the timer submitted get a "Time's up" label
  const clockState = Session.get(Session.KEYS.clock)
  if (attempt && clockState && clockState.autoAttempt === attempt) $('score-label').textContent = '⏰ Time’s up · Your Score'

  try {
    // A refresh shows the result this submission already got: no second AI call, no duplicate score
    const saved = Session.get(Session.KEYS.result)
    if (attempt && saved && saved.attempt === attempt && saved.result && Array.isArray(saved.result.points)) {
      show(saved.result)
    } else {
      const data = await api({ mode: 'mark', ...base(), answer })
      saveRubric(data.rubric)
      if (attempt) Session.set(Session.KEYS.result, { attempt, result: data.result })
      show(data.result)
      saveScore(data.result.score, data.result.marks)
    }
    if (!answer) $('model-answer-btn').click()   // blank answer: show the model answer straight away
  } catch (err) {
    console.error('Feedback API error:', err)
    setVisible(true)
    $('feedback-correct').innerHTML = `<p style="color:var(--red)">⚠️ ${esc(err.message || 'Could not load feedback. Please try again.')}</p>`
  }

  function show(r) {
    const full    = r.points.filter(p => p.status === 'full')
    const partial = r.points.filter(p => p.status === 'partial')
    const zero    = r.points.filter(p => p.status === 'missing' || p.status === 'wrong')
    const fmt = n => String(n).replace(/\.0$/, '')
    const line = (p, extra = '') => `<p style="padding-left:1.2rem">• <strong>${esc(p.point)}</strong> <span style="opacity:.75">(${fmt(p.earned)}/${p.marks})</span>${p.comment ? `<br>${esc(p.comment)}` : ''}${extra}</p>`
    const none = t => `<p style="opacity:.75">${t}</p>`

    $('feedback-correct').innerHTML = full.length
      ? full.map(p => line(p, p.evidence ? `<br><em style="opacity:.75">You wrote: “${esc(p.evidence)}”</em>` : '')).join('')
      : none('No marking point was fully met yet.')

    const errHtml = r.errors.map(e =>
      `<p style="padding-left:1.2rem">• <strong>${e.severity === 'major' ? 'Error' : 'Imprecise'}:</strong> ${esc(e.text)}${e.correction ? `<br>Correct: ${esc(e.correction)}` : ''}${e.deducted ? ' <span style="opacity:.75">(−1 mark)</span>' : ''}</p>`
    ).join('')
    $('feedback-missed').innerHTML = (errHtml + zero.map(p => line(p)).join('')) || none('Nothing major missed.')

    $('feedback-vague').innerHTML = partial.length ? partial.map(p => line(p)).join('') : none('Nothing vague. Every point you made was complete.')

    // Mark breakdown: every rubric point with what was earned, so the student sees exactly where marks went
    const icon = p => p.status === 'full' ? '✅' : p.status === 'partial' ? '⚠️' : '❌'
    $('concept-checklist').innerHTML =
      r.points.map(p => `<li>${icon(p)} <strong>${fmt(p.earned)}/${p.marks}</strong> ${esc(p.point)}</li>`).join('') +
      (r.deduction ? `<li>❗ <strong>−${r.deduction}</strong> major error${r.deduction > 1 ? 's' : ''} (see What You Missed)</li>` : '') +
      `<li><strong>Total: ${fmt(r.score)}/${r.marks}</strong></li>`

    $('motivation-line').textContent = [r.summary, r.motivation].filter(Boolean).join(' ')
    displayScore(r.score, r.marks)
    setVisible(true)
  }

  function displayScore(earned, total) {
    const pct = Math.round((earned / total) * 100)
    $('score-earned').textContent = String(earned).replace(/\.0$/, '')
    $('score-total').textContent  = total
    const [summary, color] =
      pct >= 90 ? ['Excellent — exam ready 🌟',           '#22c55e'] :
      pct >= 70 ? ['Good — minor gaps to address',        '#3b82f6'] :
      pct >= 50 ? ['Fair — significant concepts missing', '#f97316'] :
                  ['Needs revision — revisit this topic', '#ef4444']
    $('score-summary').textContent      = summary
    $('score-banner').style.borderColor = color
  }

  $('model-answer-btn').addEventListener('click', async () => {
    const section = $('model-answer-section')
    const btn     = $('model-answer-btn')
    if (!section.classList.contains('hidden')) {
      section.classList.add('hidden')
      btn.textContent = 'Show Model Answer'
      return
    }
    btn.textContent = 'Loading…'
    try {
      // The model answer belongs to the question, so it is fetched once and reused after a refresh or Try Again
      const qid   = Session.questionId()
      const saved = Session.get(Session.KEYS.model)
      let text
      if (saved && saved.qid === qid && typeof saved.text === 'string' && saved.text) {
        text = saved.text
      } else {
        const data = await api({ mode: 'model', ...base() })
        saveRubric(data.rubric)
        text = data.modelAnswer
        Session.set(Session.KEYS.model, { qid, text })
      }
      $('model-answer-content').innerHTML = toHTML(text)
      section.classList.remove('hidden')
      section.scrollIntoView({ behavior: 'smooth', block: 'start' })
      btn.textContent = 'Hide Model Answer'
    } catch {
      btn.textContent = 'Show Model Answer'
      alert('Could not load model answer. Please try again.')
    }
  })

  $('try-again-btn').addEventListener('click', () => {
    localStorage.removeItem('studentAnswer')
    Session.clear(Session.KEYS.draft)   // a fresh attempt starts with an empty answer box
    Session.clear(Session.KEYS.clock)   // ...and a fresh timer
    window.location.href = 'quiz.html'
  })

  function saveScore(earned, total) {
    const pct = Math.round((earned / total) * 100)
    const scores = JSON.parse(localStorage.getItem('scores') || '[]')
    scores.unshift({ subject, topic, score: `${earned}/${total}`, percent: pct, date: new Date().toLocaleDateString() })
    localStorage.setItem('scores', JSON.stringify(scores))
    localStorage.setItem('totalAttempted', (+localStorage.getItem('totalAttempted') || 0) + 1)
    const avg = Math.round(scores.reduce((a, s) => a + s.percent, 0) / scores.length)
    localStorage.setItem('avgScore', `${avg}%`)
  }

})

function setVisible(show) {
  document.getElementById('loading').classList.toggle('hidden', show)
  document.getElementById('score-banner').classList.toggle('hidden', !show)
  document.getElementById('feedback-body').classList.toggle('hidden', !show)
  document.getElementById('feedback-actions').classList.toggle('hidden', !show)
}

async function api(payload) {
  const res  = await fetch('/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.error) throw new Error(typeof data.error === 'string' ? data.error : 'Could not load feedback. Please try again.')
  return data
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

// Converts plain text to simple HTML (escaped first) — no markdown library needed
function toHTML(text) {
  return String(text)
    .split('\n')
    .filter(l => l.trim())
    .map(line => {
      line = esc(line.trim())
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>')
        .replace(/^#+\s*/, '')
      if (/^[-•*]\s/.test(line)) return `<p style="padding-left:1.2rem">• ${line.replace(/^[-•*]\s*/, '')}</p>`
      if (/^\d+\./.test(line)) return `<p style="padding-left:1.2rem">${line}</p>`
      return `<p>${line}</p>`
    })
    .join('')
}
