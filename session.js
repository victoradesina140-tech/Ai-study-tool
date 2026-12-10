// session.js — keeps in-progress work in localStorage so a refresh never loses it
// Load this before any page script that uses it.
const Session = {
  KEYS: {
    mcq:    'mcqSession',     // current MCQ set: questions, answers, marked
    draft:  'theoryDraft',    // theory answer being typed, tied to its question
    result: 'theoryResult',   // marking result for the latest theory submission
    model:  'theoryModel',    // model answer for the current theory question
    clock:  'theoryClock'     // theory timer: end time for the current attempt at the current question
  },

  get(key) {
    try { return JSON.parse(localStorage.getItem(key)) } catch { return null }
  },

  // Returns false if storage is full or blocked, so callers can carry on without it
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true } catch { return false }
  },

  clear(key) {
    try { localStorage.removeItem(key) } catch {}
  },

  // Short, stable id for a string (same algorithm the rubric cache has always used)
  hash(s) {
    let h = 5381
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
    return (h >>> 0).toString(36)
  },

  // Identifies the current theory question, so a draft or model answer never shows on a different question
  questionId() {
    return Session.hash((localStorage.getItem('currentQuestion') || '') + '|' + (localStorage.getItem('currentMarks') || ''))
  },

  // The saved MCQ set, or null if there is none or it is damaged
  mcq() {
    const s = Session.get(Session.KEYS.mcq)
    const ok = s && typeof s.subject === 'string' && typeof s.topic === 'string'
      && Array.isArray(s.questions) && s.questions.length
      && Array.isArray(s.answers) && s.answers.length === s.questions.length
      && s.questions.every(q => q && typeof q.question === 'string' && Array.isArray(q.options) && q.options.length === 4)
    return ok ? s : null
  },

  // The saved theory draft for the current question, or null
  draft() {
    const d = Session.get(Session.KEYS.draft)
    return d && d.qid === Session.questionId() && typeof d.text === 'string' ? d : null
  }
}
