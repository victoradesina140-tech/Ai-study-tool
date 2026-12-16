// Netlify Function — AI proxy (Groq first, Gemini as automatic fallback)
// Keys live only in Netlify env vars: GROQ_API_KEY and/or GEMINI_API_KEY
const fetch = globalThis.fetch || require('node-fetch')

const GROQ_KEY      = process.env.GROQ_API_KEY
const GEMINI_KEY    = process.env.GEMINI_API_KEY
// Groq retires models often, so we pick the first one from these lists that the account can actually use
const GROQ_TEXT_PREFS   = [process.env.GROQ_MODEL, 'llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'qwen/qwen3-32b', 'llama-3.1-8b-instant'].filter(Boolean)
const GROQ_VISION_PREFS = [process.env.GROQ_VISION_MODEL, 'meta-llama/llama-4-scout-17b-16e-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct'].filter(Boolean)
// Any other model on the key whose name says it reads images (used when the preferred ones are retired)
const GROQ_VISION_HINT  = /llama-4|scout|maverick|vision|[-/]vl\b|-vl-|qwen.*vl|gemma-?3/i
let groqModels = null   // cached list of model ids available to this key
let groqModelsAt = 0    // when it was fetched; refreshed every 10 minutes because Groq retires models often
// Several Gemini models in turn: when one is overloaded ("high demand") the next usually is not.
// A model Google has retired (404) is skipped from then on.
const GEMINI_MODELS = [...new Set([process.env.GEMINI_MODEL, 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'].filter(Boolean))]
const geminiGone    = new Set()

// ── Question rules ──
const MCQ_BATCH_MAX = 10   // questions per request; the client sends several batches
// Fixed shape per mark value so a 2-mark question can never come back as a 10-mark essay
const THEORY_RULES = {
  2:  { maxParts: 1, words: '30-60',   style: 'a single, direct recall question (define, list or state). No sub-parts.' },
  4:  { maxParts: 2, words: '80-120',  style: 'a short-answer question with at most 2 sub-parts.' },
  6:  { maxParts: 2, words: '150-200', style: 'a short-answer question with at most 2 sub-parts.' },
  10: { maxParts: 3, words: '300-400', style: 'a structured theory question with at most 3 sub-parts.' },
  15: { maxParts: 3, words: '450-600', style: 'a long theory question with at most 3 sub-parts.' },
  20: { maxParts: 4, words: '600-900', style: 'a full essay question with at most 4 sub-parts.' }
}
const IMAGE_TYPES   = ['image/jpeg', 'image/png', 'image/webp']
const MAX_IMAGES    = 5                  // Groq's vision models take at most 5 images per request
const MAX_IMAGE_B64 = 1.3 * 1024 * 1024  // per image
const MAX_TOTAL_B64 = 3.6 * 1024 * 1024  // all images together: under Groq's 4MB image cap and Netlify's ~6MB request limit

// Returns an error message, or null when the images can be sent to the AI
function imagesProblem(images) {
  if (!Array.isArray(images) || !images.length || images.length > MAX_IMAGES) return `Please use 1 to ${MAX_IMAGES} photos or scanned pages at a time.`
  const ok = images.every(im => im && IMAGE_TYPES.includes(im.type) && typeof im.data === 'string' && im.data.length > 0 && im.data.length <= MAX_IMAGE_B64)
  if (!ok) return 'Could not read this photo. Please take it again or use JPG/PNG.'
  if (images.reduce((a, im) => a + im.data.length, 0) > MAX_TOTAL_B64) return 'These photos are too large to send together. Please use fewer photos.'
  return null
}

// Simple in-memory budget guard (per function instance; resets when Netlify recycles it).
// One MCQ set counts as one unit however many batches it needs, so students sharing campus Wi-Fi
// (same IP) still get plenty of room. Pearl, feedback, model answer and uploads count one each.
const LIMIT_PER_MIN  = 12              // bursts
const LIMIT_WINDOW   = 15 * 60 * 1000
const LIMIT_UNITS    = 60              // per 15 minutes
const LIMIT_PER_DAY  = 400             // per IP per day, protects the API budget
const MAX_SET_CALLS  = 70              // room for retries when the free AI tier is busy
const usage = new Map()   // ip -> { hits: [timestamps], day, dayCount, sets: Map(setId -> calls) }

// Returns null when allowed, or a friendly message saying when to try again
function checkRateLimit(ip, setId) {
  const now   = Date.now()
  const today = new Date(now + 3600000).toISOString().slice(0, 10)   // Lagos date
  const u     = usage.get(ip) || { hits: [], day: today, dayCount: 0, sets: new Map() }
  if (u.day !== today) { u.day = today; u.dayCount = 0; u.sets.clear() }
  u.hits = u.hits.filter(t => t > now - LIMIT_WINDOW)
  if (u.sets.size > 200) u.sets.clear()
  usage.set(ip, u)
  if (usage.size > 5000) usage.clear()

  if (setId && u.sets.has(setId)) {
    const calls = u.sets.get(setId)
    if (calls >= MAX_SET_CALLS) return 'This question set has hit its retry limit. Please start a new set in a minute.'
    u.sets.set(setId, calls + 1)
    return null
  }

  const mins = n => `${n} minute${n === 1 ? '' : 's'}`
  if (u.dayCount >= LIMIT_PER_DAY) {
    return 'You have reached today\'s practice limit. It resets at midnight, so come back tomorrow!'
  }
  const lastMinute = u.hits.filter(t => t > now - 60000)
  if (lastMinute.length >= LIMIT_PER_MIN) {
    return 'Slow down a little! Please try again in 1 minute.'
  }
  if (u.hits.length >= LIMIT_UNITS) {
    const wait = Math.max(1, Math.ceil((u.hits[0] + LIMIT_WINDOW - now) / 60000))
    return `You've practised a lot in the last 15 minutes. Please take a short break and try again in ${mins(wait)}.`
  }
  u.hits.push(now)
  u.dayCount++
  if (setId) u.sets.set(setId, 1)
  return null
}

// ── AI providers ──
class AIError extends Error {
  constructor(provider, status, detail) {
    super(`${provider} ${status}: ${String(detail).slice(0, 200)}`)
    this.status = status
  }
}

async function groqAvailable() {
  if (groqModels && Date.now() - groqModelsAt < 10 * 60 * 1000) return groqModels
  groqModels = null
  try {
    const res  = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${GROQ_KEY}` } })
    const data = await res.json()
    if (res.ok && Array.isArray(data.data)) { groqModels = data.data.map(m => m.id); groqModelsAt = Date.now() }
  } catch {}
  return groqModels || []
}

// rank 0 = best text model, 1 = next best (used as a backup when the first is rate-limited)
async function pickGroqModel(vision, rank) {
  const prefs     = vision ? GROQ_VISION_PREFS : GROQ_TEXT_PREFS
  const available = await groqAvailable()
  const usable    = available.length ? prefs.filter(m => available.includes(m)) : prefs
  if (vision) usable.push(...available.filter(m => GROQ_VISION_HINT.test(m) && !usable.includes(m) && !/guard|whisper|tts|orpheus/i.test(m)))
  return usable[rank] || null
}

async function callGroq({ prompt, images, json, maxTokens, temperature }, rank = 0) {
  const vision = !!(images && images.length)
  const model  = await pickGroqModel(vision, rank)
  if (!model) { groqModels = null; throw new AIError('groq', 404, `no usable ${vision ? 'photo-reading ' : ''}model for this key`) }   // look the list up again next time
  const content = vision
    ? [{ type: 'text', text: prompt }, ...images.map(im => ({ type: 'image_url', image_url: { url: `data:${im.type};base64,${im.data}` } }))]
    : prompt
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_KEY}` },
    body: JSON.stringify({
      model,
      messages:    [{ role: 'user', content }],
      // Reasoning models (gpt-oss, qwen3) think before answering; keep that short and leave room for the answer
      max_tokens:  /gpt-oss|qwen/.test(model) ? maxTokens + 1500 : maxTokens,
      ...(/gpt-oss/.test(model) && { reasoning_effort: 'low', include_reasoning: false }),
      ...(/qwen/.test(model) && { reasoning_format: 'hidden' }),
      temperature,
      ...(json && { response_format: { type: 'json_object' } })
    })
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 404) groqModels = null   // model list changed; look it up again next time
  if (!res.ok || data.error) throw new AIError('groq', res.status, `${model}: ${JSON.stringify(data.error || data)}`)
  const text = (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  if (!text) throw new AIError('groq', 200, `${model}: empty response`)
  return text
}

async function callGemini({ prompt, images, json, maxTokens, temperature }, model = GEMINI_MODELS[0]) {
  const parts = [
    ...(images || []).map(im => ({ inline_data: { mime_type: im.type, data: im.data } })),
    { text: prompt }
  ]
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_KEY}`,
    {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { maxOutputTokens: maxTokens, temperature, ...(json && { responseMimeType: 'application/json' }) }
      })
    }
  )
  const data = await res.json().catch(() => ({}))
  if (res.status === 404) geminiGone.add(model)
  if (!res.ok || data.error) throw new AIError('gemini', res.status, `${model}: ${JSON.stringify(data.error || data)}`)
  const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('')
  if (!text) throw new AIError('gemini', 200, `empty response (${data.candidates?.[0]?.finishReason || 'no candidate'})`)
  return text
}

// Tries each configured provider in turn; the first one that answers wins.
// opts.prefer = 'gemini' tries Gemini first (it reads handwriting better); the others stay as backups.
async function callAI(opts) {
  // Groq's free tier limits tokens per minute per model, so a second Groq model and Gemini act as backups
  const groq   = GROQ_KEY   ? [o => callGroq(o, 0), o => callGroq(o, 1)] : []
  const gemini = GEMINI_KEY ? GEMINI_MODELS.map(m => o => (geminiGone.has(m) ? Promise.reject(new AIError('gemini', 404, `${m}: retired`)) : callGemini(o, m))) : []
  const providers = opts.prefer === 'gemini' ? [...gemini, ...groq] : [...groq, ...gemini]
  if (!providers.length) throw new AIError('config', 500, 'No GROQ_API_KEY or GEMINI_API_KEY set on the server')
  let lastErr
  for (const call of providers) {
    try {
      return await call(opts)
    } catch (err) {
      console.error('AI provider failed:', err.message)
      // Keep a 'busy' error (rate limit / overloaded) over a 'no model' one, so the student is told to try again shortly
      const busy = e => e && (e.status === 429 || e.status >= 500)
      if (!lastErr || busy(err) || !busy(lastErr)) lastErr = err
    }
  }
  throw lastErr
}

function parseJson(text) {
  const clean = text.replace(/```json|```/g, '').trim()
  try { return JSON.parse(clean) } catch {}
  const start = clean.search(/[[{]/)
  const end   = Math.max(clean.lastIndexOf('}'), clean.lastIndexOf(']'))
  return JSON.parse(clean.slice(start, end + 1))
}

// ── Validation ──
function shuffleOptions(q) {
  const order = [0, 1, 2, 3].sort(() => Math.random() - 0.5)
  return {
    question:    q.question.trim(),
    options:     order.map(i => q.options[i].trim()),
    answerIndex: order.indexOf(q.answerIndex),
    explanation: q.explanation.trim()
  }
}

function validMcq(q) {
  if (!q || typeof q.question !== 'string' || q.question.trim().length < 10) return false
  if (!Array.isArray(q.options) || q.options.length !== 4) return false
  const opts = q.options.map(o => (typeof o === 'string' ? o.trim() : ''))
  if (opts.some(o => !o) || new Set(opts.map(o => o.toLowerCase())).size !== 4) return false
  if (!Number.isInteger(q.answerIndex) || q.answerIndex < 0 || q.answerIndex > 3) return false
  if (typeof q.explanation !== 'string' || !q.explanation.trim()) return false
  return true
}

// Returns an error string, or null when the theory question obeys its mark rules
function theoryProblem(t, marks) {
  const rule = THEORY_RULES[marks]
  if (!t || Number(t.marks) !== marks) return 'wrong total marks'
  if (!Array.isArray(t.parts) || t.parts.length < 1 || t.parts.length > rule.maxParts) return 'wrong number of parts'
  if (t.parts.some(p => typeof p.text !== 'string' || !p.text.trim() || !Number.isInteger(Number(p.marks)) || Number(p.marks) < 1)) return 'bad part'
  if (t.parts.reduce((a, p) => a + Number(p.marks), 0) !== marks) return 'part marks do not add up'
  if (!Array.isArray(t.markingPoints) || t.markingPoints.length < marks) return 'too few marking points'
  if (marks <= 2 && t.parts[0].text.length > 220) return 'question too long for 2 marks'
  return null
}

// ── Theory marking ──
// 1) build a rubric once per question (cached by the browser so re-marks use the same one)
// 2) mark the answer against it as JSON at temperature 0
// 3) the score, the right/missed/vague lists and the breakdown are all computed here from that one JSON,
//    so the sections can never contradict each other or the score
const ACCURACY_RULES = `Scientific accuracy rules (follow standard textbooks: Rang & Dale, Katzung, Lippincott, Guyton, Snell, Harper):
- Classify precisely. Do not invent categories. Where textbooks genuinely differ, say so in a few words instead of presenting one scheme as universal.
- Example for drug routes: enteral = oral, sublingual, buccal, rectal. Parenteral = injections and infusions (IV, IM, SC, intradermal, intrathecal, epidural, intra-arterial, intra-articular, intraosseous); intrathecal IS parenteral, not topical. Transdermal patches are topical/transdermal delivery with systemic effect, NOT parenteral. Inhalation can act locally (bronchodilators) or systemically (volatile anaesthetics); explain rather than force it into one box.
- Do not give universal rankings (e.g. absorption speed of routes, potency) unless they are textbook-standard; say that it depends on the drug and formulation.
- Drug examples must be precise and correct (e.g. acid-labile in the stomach: benzylpenicillin/penicillin G; aspirin is about gastric irritation, not acid destruction; high first-pass: glyceryl trinitrate, propranolol, lidocaine).`

function rubricPrompt({ question, marks, keywords, subject, topic }) {
  const n = marks <= 4 ? `${marks}` : marks <= 6 ? '3-6' : marks <= 10 ? '5-8' : marks <= 15 ? '6-10' : '7-12'
  return `You are a senior medical examiner writing the marking scheme for a ${marks}-mark theory question for Nigerian MBBS/BPharm students.
${subject || topic ? `Subject/topic: ${[subject, topic].filter(Boolean).join(' / ')}\n` : ''}Question: """${question}"""
${keywords.length ? `Suggested key points from the lecture notes (use them, regroup or correct them as needed): ${keywords.join('; ')}\n` : ''}
${ACCURACY_RULES}

Write ${n} marking points that together cover everything the question asks for. Each point:
- "point": exactly what the student must state to earn it, specific and checkable (not "discusses X well").
- "marks": a whole number of marks, 1-4. All marks MUST add up to exactly ${marks}. A point worth N marks should need about 2N distinct correct facts or explanations (e.g. a 2-mark route point = about two advantages and two disadvantages), so depth is rewarded.
- "accept": a short note of acceptable alternatives (other correct examples, synonyms, equivalent explanations).
Give marks in proportion to what the question stresses (e.g. if it asks for advantages AND disadvantages of three routes, those get most of the marks). Every separately requested part (e.g. each of absorption, first-pass metabolism and compliance) gets its own point. Keep each point under 40 words.
When the question lets the student choose ("at least three routes", "any two examples"), NEVER tie a point to one specific example: write it as "First chosen systemic route: one correct advantage and one disadvantage" and put example routes only in "accept".

Respond with ONLY this JSON: {"points":[{"point":"...","marks":2,"accept":"..."}]}`
}

// Makes the rubric safe to use: whole marks, summing exactly to the total
function normalizeRubric(raw, marks, keywords) {
  let points = (raw && Array.isArray(raw.points) ? raw.points : [])
    .filter(p => p && typeof p.point === 'string' && p.point.trim())
    .slice(0, 14)
    .map(p => ({ point: p.point.trim().slice(0, 400), marks: Math.max(1, Math.round(Number(p.marks) || 1)), accept: String(p.accept || '').trim().slice(0, 300) }))
  if (!points.length || points.length > marks) {
    // fall back to the notes' marking points, one mark each
    const kw = (keywords || []).filter(Boolean).slice(0, marks)
    if (!kw.length) return null
    points = kw.map(k => ({ point: String(k).slice(0, 300), marks: 1, accept: '' }))
  }
  let sum = points.reduce((a, p) => a + p.marks, 0)
  if (sum !== marks) {
    // scale to the total with largest remainders, keeping every point at least 1 mark
    const scaled = points.map(p => (p.marks * marks) / sum)
    points.forEach((p, i) => { p.marks = Math.max(1, Math.floor(scaled[i])) })
    sum = points.reduce((a, p) => a + p.marks, 0)
    const order = scaled.map((s, i) => [s - Math.floor(s), i]).sort((a, b) => b[0] - a[0]).map(x => x[1])
    for (let k = 0; sum < marks; k++) { points[order[k % order.length]].marks++; sum++ }
    for (let k = order.length - 1; sum > marks; k--) {
      const i = order[((k % order.length) + order.length) % order.length]
      if (points[i].marks > 1) { points[i].marks--; sum-- }
    }
  }
  return points.map((p, i) => ({ id: i + 1, ...p }))
}

function markPrompt({ question, marks, rubric, answer, tone }) {
  return `You are a fair, consistent medical examiner marking a ${marks}-mark theory answer against a fixed marking scheme.
Question: """${question}"""

Marking scheme (the total is exactly ${marks}):
${rubric.map(p => `[${p.id}] (${p.marks} mark${p.marks > 1 ? 's' : ''}) ${p.point}${p.accept ? ` | Also accept: ${p.accept}` : ''}`).join('\n')}

Student answer:
"""
${answer}
"""

How to mark:
- Judge MEANING, not wording. Give full credit for any scientifically correct statement that meets the point, even with different words, different correct examples or a different (but valid) textbook classification.
- For each point give "earned" from 0 up to that point's marks, in steps of 0.5. Full marks only when the point is clearly and correctly made. Partial when it is mentioned but vague, incomplete, only half there, or shallower than the point asks for (e.g. one fact where it asks for several, or a statement with no explanation). 0 when absent.
- "evidence": a short quote or close paraphrase from the student answer that earned the credit; "" if nothing.
- "comment": one sentence: why that mark, and what exactly was missing if not full.
- A point the student got factually WRONG earns 0 on that point; set "wrong": true.
- "errors": only statements the student actually wrote that are WRONG. Missing content is never an error (it just earns 0 on its point).
  Types: "major" = a misconception an examiner would penalise (e.g. calling a route by the wrong class, a wrong mechanism, a dangerous drug fact). "minor" = imprecise wording or a weak example. If the error already cost marks on a point, set "point" to that point's id, otherwise null.
- Do not penalise the same thing twice. Do not reward length or padding. Mark the same answer the same way every time.
- ${tone === 'friendly' ? 'Write comments warmly, like a supportive senior colleague.' : 'Write comments like a precise, direct examiner.'} Never change the marks because of tone.

${ACCURACY_RULES}

Respond with ONLY this JSON:
{"points":[{"id":1,"earned":2,"evidence":"...","comment":"...","wrong":false}],"errors":[{"severity":"major","text":"what the student said","correction":"what is correct","point":null}],"summary":"one-line overall verdict","motivation":"one short personal motivating sentence"}`
}

// Turns the marker's JSON into the score and every feedback section, all from the same data
function scoreMarking(raw, rubric, marks) {
  const byId = new Map((raw && Array.isArray(raw.points) ? raw.points : []).map(p => [Number(p && p.id), p]))
  const half = x => Math.round(x * 2) / 2
  const points = rubric.map(r => {
    const m = byId.get(r.id) || {}
    let earned = half(Math.min(r.marks, Math.max(0, Number(m.earned) || 0)))
    if (m.wrong === true) earned = 0
    const status = earned >= r.marks ? 'full' : earned > 0 ? 'partial' : (m.wrong === true ? 'wrong' : 'missing')
    return { id: r.id, point: r.point, marks: r.marks, earned, status, evidence: String(m.evidence || '').slice(0, 300), comment: String(m.comment || '').slice(0, 400) }
  })
  const errors = (raw && Array.isArray(raw.errors) ? raw.errors : [])
    .filter(e => e && typeof e.text === 'string' && e.text.trim())
    .slice(0, 8)
    .map(e => ({
      severity:   e.severity === 'major' ? 'major' : 'minor',
      text:       e.text.trim().slice(0, 300),
      correction: String(e.correction || '').trim().slice(0, 300),
      // only counts as already costed if that point was zeroed for it; otherwise a major error still costs a mark
      point:      points.some(p => p.id === Number(e.point) && p.earned === 0) ? Number(e.point) : null
    }))
  // Major errors not already costed on a rubric point lose 1 mark each, capped at 20% of the total
  const deduction = Math.min(errors.filter(e => e.severity === 'major' && e.point === null).length, Math.floor(marks * 0.2))
  errors.forEach(e => { e.deducted = e.severity === 'major' && e.point === null })
  let seen = 0
  errors.forEach(e => { if (e.deducted && ++seen > deduction) e.deducted = false })
  const subtotal = points.reduce((a, p) => a + p.earned, 0)
  const score = Math.max(0, half(subtotal - deduction))
  return { score, marks, subtotal, deduction, points, errors, summary: String(raw && raw.summary || '').slice(0, 300), motivation: String(raw && raw.motivation || '').slice(0, 300) }
}

function modelAnswerPrompt({ question, marks, rubric, words }) {
  return `Write a model answer to this ${marks}-mark medical exam question for a Nigerian preclinical MBBS/BPharm student.
Question: """${question}"""
It must earn full marks on this marking scheme, covering every point:
${rubric.map(p => `- (${p.marks}) ${p.point}`).join('\n')}

${ACCURACY_RULES}

Length: about ${words || '400-600'} words. Plain text only, no HTML and no markdown tables. Short numbered headings, then short paragraphs or "-" bullets. Be exam-ready and precise rather than long.`
}

function selfCheckPrompt(question, answer) {
  return `You are a pharmacology/medical sciences professor checking a model answer before students memorise it.
Question: """${question}"""
Model answer:
"""
${answer}
"""
${ACCURACY_RULES}

Find only real factual or classification errors (wrong category, wrong mechanism, wrong or imprecise drug example, over-general ranking presented as universal). Ignore style.
Respond with ONLY JSON: {"fixes":[{"wrong":"exact text copied from the answer","right":"corrected replacement text"}]}  Use {"fixes":[]} if there are no errors.`
}

exports.marking = { rubricPrompt, normalizeRubric, markPrompt, scoreMarking, modelAnswerPrompt, selfCheckPrompt, ACCURACY_RULES }

exports.handler = async (event) => {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Content-Type-Options': 'nosniff'
  }
  const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) })

  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }

  // Health check: open /api/claude in a browser to see which AI keys work (never shows the keys)
  // Groq-only test: /api/claude?groq=test sets 5 real MCQs with Groq alone (no Gemini fallback)
  if (event.httpMethod === 'GET' && (event.queryStringParameters || {}).groq === 'test') {
    if (!GROQ_KEY) return reply(200, { groq: 'no key set' })
    const t0 = Date.now()
    try {
      const text = await callGroq({
        prompt: 'Write exactly 5 single-best-answer anatomy MCQs on the brachial plexus. Respond with ONLY JSON: {"questions":[{"question":"...","options":["...","...","...","..."],"answerIndex":0,"explanation":"..."}]}',
        json: true, maxTokens: 1200, temperature: 0.7
      })
      const list = (parseJson(text).questions || []).map(q => ({ ...q, answerIndex: Number(q.answerIndex) })).filter(validMcq)
      return reply(200, { groq: 'working', model: await pickGroqModel(false, 0), valid_questions: list.length, seconds: (Date.now() - t0) / 1000, sample: list[0] })
    } catch (err) {
      return reply(200, { groq: 'failed', reason: String(err.message).slice(0, 300) })
    }
  }

  if (event.httpMethod === 'GET') {
    const check = async (name, key, call) => {
      if (!key) return [name, 'no key set']
      try {
        await call({ prompt: 'Reply with OK', maxTokens: 20, temperature: 0 })
        return [name, 'working']
      } catch (err) {
        return [name, `failed (HTTP ${err.status}) ${String(err.message).slice(0, 120)}`]
      }
    }
    const results = Object.fromEntries(await Promise.all([check('groq', GROQ_KEY, callGroq), check('gemini', GEMINI_KEY, callGemini)]))
    // Which model would read photos, so a broken photo reader shows up here too
    if (GROQ_KEY) {
      const vision = await pickGroqModel(true, 0)
      results.groq_photo_model = vision || 'none'
      if (!vision) results.groq_models = await groqAvailable()
    }
    if (GEMINI_KEY) results.gemini_models = GEMINI_MODELS.map(m => (geminiGone.has(m) ? m + ' (retired)' : m))
    return reply(200, results)
  }

  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' })

  let body
  try {
    body = JSON.parse(event.body)
  } catch {
    return reply(400, { error: 'Invalid JSON' })
  }

  const clientIp = event.headers['x-nf-client-connection-ip'] || event.headers['client-ip'] || String(event.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim()
  const setId    = body.mode === 'mcq' && typeof body.setId === 'string' ? body.setId.slice(0, 40) : null
  const limited = checkRateLimit(clientIp, setId)
  if (limited) return reply(429, { error: limited })

  const { system, messages, max_tokens, mode } = body

  try {
    // ── MCQ MODE — one batch of 1-mark MCQs for a topic ──
    if (mode === 'mcq') {
      const subject = String(body.subject || '').slice(0, 60)
      const topic   = String(body.topic || '').slice(0, 80)
      const count   = parseInt(body.count)
      const focus   = String(body.focus || '').slice(0, 120)
      const avoid   = Array.isArray(body.avoid) ? body.avoid.slice(0, 40).map(s => String(s).slice(0, 200)) : []
      if (!subject || !topic || !Number.isInteger(count) || count < 1 || count > MCQ_BATCH_MAX) {
        return reply(400, { error: 'Invalid request' })
      }

      const prompt = `You are a medical examiner setting single-best-answer MCQs for Nigerian preclinical medical and pharmacy students (MBBS/BPharm level).
Subject: ${subject}
Topic: ${topic}
${focus ? `Focus for this set: ${focus}\n` : ''}
Write exactly ${count} multiple choice questions. Rules:
- Each question is worth 1 mark and has ONE correct answer.
- "options" has exactly 4 distinct answer choices with no letter prefixes (no "A.", "B)").
- "answerIndex" is the 0-based index (0-3) of the correct option.
- "explanation" is ONE short sentence saying why the answer is correct.
- Stems are a single sentence or a short clinical vignette. No "all of the above" or "none of the above".
- Every question tests a different fact and is accurate to standard textbooks (e.g. Snell, Guyton, Lippincott).${avoid.length ? `\n- Do NOT repeat or rephrase these questions:\n${avoid.map(q => `  * ${q}`).join('\n')}` : ''}

Respond with ONLY this JSON object:
{"questions":[{"question":"...","options":["...","...","...","..."],"answerIndex":0,"explanation":"..."}]}`

      const text = await callAI({ prompt, json: true, maxTokens: 300 + count * 170, temperature: 0.8 })
      let parsed
      try { parsed = parseJson(text) } catch { parsed = {} }
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.questions) ? parsed.questions : [])
      const questions = list
        .map(q => ({ ...q, answerIndex: Number(q && q.answerIndex) }))
        .filter(validMcq).slice(0, count).map(shuffleOptions)
      if (!questions.length) return reply(502, { error: 'Could not generate questions. Please try again.' })
      return reply(200, { questions })
    }

    // ── TRANSCRIBE MODE — photos of a handwritten answer → text the student checks before submitting ──
    if (mode === 'transcribe') {
      const images = body.images
      const bad = imagesProblem(images)
      if (bad) return reply(400, { error: bad })
      const question = String(body.question || '').slice(0, 2000).trim()

      const prompt = `You are transcribing a medical student's HANDWRITTEN exam answer from ${images.length > 1 ? `${images.length} photos (pages in the order given)` : 'a photo'}.
${question ? `The question they were answering (for context only, to help you read medical terms; do NOT answer it): """${question}"""\n` : ''}
Rules:
- Copy exactly what the student wrote, in order. Do not correct facts, grammar or spelling, do not add anything, do not summarise.
- Keep their structure: headings, numbered or lettered points, bullet points and paragraph breaks (use "\\n" for new lines).
- Write a word you cannot read as [unclear]. Ignore crossed-out text, page numbers and anything that is not part of the answer.
- Describe a drawn diagram in one short line, e.g. [diagram: labelled sketch of the brachial plexus], without inventing its labels.
- If there is no handwritten answer in the photos, return an empty "text".

Respond with ONLY this JSON object: {"text":"the transcribed answer"}`

      let text = ''
      try {
        const out = parseJson(await callAI({ prompt, images, json: true, maxTokens: 1500 + images.length * 1000, temperature: 0, prefer: 'gemini' }))
        text = typeof out.text === 'string' ? out.text.trim() : ''
      } catch (e) {
        if (e instanceof AIError) throw e
        return reply(502, { error: 'Could not read your handwriting this time. Please try again.' })
      }
      if (!text || /^\[unclear\]$/i.test(text)) {
        return reply(422, { error: 'We could not find a handwritten answer in this photo. Try a clearer, well-lit photo of the page.' })
      }
      return reply(200, { text: text.slice(0, 12000) })
    }

    // ── UPLOAD MODE — one theory question from the student's notes, fixed marks ──
    if (mode === 'upload') {
      // The browser reads the files and sends their text, up to 5 page photos, or both (several files at once)
      const marks = parseInt(body.marks)
      if (!THEORY_RULES[marks]) return reply(400, { error: 'Invalid request' })

      const fileText = typeof body.fileText === 'string' ? body.fileText.trim() : ''
      const hasImages = Array.isArray(body.images) && body.images.length > 0
      let images = null
      if (hasImages) {
        const bad = imagesProblem(body.images)
        if (bad) return reply(400, { error: bad })
        images = body.images
      }
      // Text alone must be long enough to set a question from; with photos, any text is extra material
      if (!images && fileText.length < 100) return reply(400, { error: 'This file has too little text to set a question from.' })
      const notes = fileText ? `Notes:\n"""\n${fileText.slice(0, 24000)}\n"""\n\n` : ''
      const several = /^=== File: /m.test(fileText) || (images && images.length > 1)
      const source  = notes && images ? 'notes above and the attached photo(s) of notes' : images ? 'attached photo(s) of notes' : 'notes above'

      const rule   = THEORY_RULES[marks]
      const prompt = `${notes}You are a medical examiner. Using ONLY the ${source}, set ONE theory question worth exactly ${marks} marks.${several ? '\nThe notes come from several files or pages. Base the question on the most important material; it may combine them if they cover related topics.' : ''}
It must be ${rule.style}
A full-mark answer should be about ${rule.words} words, so the question must not ask for more than that.

Respond with ONLY this JSON object:
{"marks":${marks},"parts":[{"text":"question part","marks":${marks}}],"markingPoints":["point 1","point 2"],"summary":"...","teaching":"..."}
- "parts": the question split into 1 to ${rule.maxParts} sub-parts. Part marks must add up to exactly ${marks}.
- "markingPoints": exactly ${marks} specific points from the notes, one per mark, that an examiner would look for.
- "summary": a 2-3 paragraph summary of what the notes cover.
- "teaching": a short, simplified explanation of the most important points.
If the notes are not readable or not study material, return {"marks":${marks},"parts":[],"markingPoints":[],"summary":"","teaching":""}.`

      // One retry if the model breaks the mark rules
      let theory, problem
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          theory  = parseJson(await callAI({ prompt, images, json: true, maxTokens: 900 + marks * 60, temperature: 0.5 }))
          problem = theoryProblem(theory, marks)
        } catch (e) {
          if (e instanceof AIError) throw e
          problem = 'unparseable'
        }
        if (!problem) break
        if (theory && Array.isArray(theory.parts) && theory.parts.length === 0) break
      }

      if (problem) {
        if (theory && Array.isArray(theory.parts) && theory.parts.length === 0) {
          return reply(422, { error: 'We could not find readable study notes in this file. Try a clearer photo or a text-based PDF.' })
        }
        return reply(502, { error: 'Could not set a question from this file. Please try again.' })
      }

      const parts    = theory.parts.map(p => ({ text: p.text.trim(), marks: Number(p.marks) }))
      const question = parts.length > 1
        ? parts.map((p, i) => `(${'abcd'[i]}) ${p.text} [${p.marks} mark${p.marks > 1 ? 's' : ''}]`).join('\n')
        : parts[0].text

      return reply(200, {
        theory: {
          question,
          marks,
          expectedWords: rule.words,
          keywords:  theory.markingPoints.slice(0, marks).map(String),
          summary:   String(theory.summary || ''),
          teaching:  String(theory.teaching || '')
        }
      })
    }

    // ── MARK / MODEL MODES — theory marking against a fixed rubric ──
    if (mode === 'mark' || mode === 'model') {
      const marks    = parseInt(body.marks)
      const question = String(body.question || '').slice(0, 2000).trim()
      const keywords = Array.isArray(body.keywords) ? body.keywords.slice(0, 20).map(k => String(k).slice(0, 200)) : []
      if (!question || !Number.isInteger(marks) || marks < 1 || marks > 30) return reply(400, { error: 'Invalid request' })

      // Reuse the rubric the browser cached for this question, otherwise build one
      let rubric = Array.isArray(body.rubric) ? normalizeRubric({ points: body.rubric }, marks, keywords) : null
      if (!rubric) {
        let raw = null
        try {
          raw = parseJson(await callAI({ prompt: rubricPrompt({ question, marks, keywords, subject: String(body.subject || '').slice(0, 60), topic: String(body.topic || '').slice(0, 80) }), json: true, maxTokens: 1200, temperature: 0.2 }))
        } catch (e) { if (e instanceof AIError) throw e }
        rubric = normalizeRubric(raw, marks, keywords)
        if (!rubric) return reply(502, { error: 'Could not build a marking scheme for this question. Please try again.' })
      }

      if (mode === 'model') {
        let text = await callAI({ prompt: modelAnswerPrompt({ question, marks, rubric, words: String(body.words || '').slice(0, 20) }), maxTokens: 1800, temperature: 0.3 })
        // Cheap second pass that only returns corrections; skipped silently if it fails
        try {
          const check = parseJson(await callAI({ prompt: selfCheckPrompt(question, text), json: true, maxTokens: 600, temperature: 0 }))
          for (const f of (check.fixes || []).slice(0, 8)) {
            if (f && typeof f.wrong === 'string' && f.wrong.length > 3 && typeof f.right === 'string' && text.includes(f.wrong)) text = text.replace(f.wrong, f.right)
          }
        } catch (e) { console.error('Self-check skipped:', e.message) }
        return reply(200, { rubric, modelAnswer: text })
      }

      const answer = String(body.answer || '').slice(0, 12000).trim()
      if (!answer) return reply(200, { rubric, result: scoreMarking({ points: [], errors: [], summary: 'No answer was submitted.' }, rubric, marks) })

      let raw
      for (let attempt = 0; attempt < 2 && !raw; attempt++) {
        try {
          const r = parseJson(await callAI({ prompt: markPrompt({ question, marks, rubric, answer, tone: body.tone }), json: true, maxTokens: 600 + rubric.length * 120, temperature: 0 }))
          if (r && Array.isArray(r.points) && r.points.length) raw = r
        } catch (e) { if (e instanceof AIError) throw e }
      }
      if (!raw) return reply(502, { error: 'Could not mark this answer. Please try again.' })
      return reply(200, { rubric, result: scoreMarking(raw, rubric, marks) })
    }

    // ── NORMAL TEXT MODE — pearl, feedback, model answer ──
    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return reply(400, { error: 'Invalid request' })
    }
    const userText = messages[messages.length - 1].content
    if (typeof userText !== 'string' || userText.length > 8000) return reply(400, { error: 'Input too long' })
    if (system && system.length > 5000) return reply(400, { error: 'System prompt too long' })

    const maxTokens = Math.min(parseInt(max_tokens) || 1500, 2000)
    const prompt    = system ? `${system}\n\n${userText}` : userText
    const text      = await callAI({ prompt, maxTokens, temperature: 0.7 })
    return reply(200, { content: [{ text }] })

  } catch (err) {
    console.error('Function error:', err.message)
    // 429 = rate limit, 5xx = provider overloaded ("high demand"): both pass in a minute or two
    if (err.status === 429 || (err.status >= 500 && !/^config /.test(err.message))) return reply(503, { error: 'MedEssay is busy right now. Please try again in a minute.', detail: String(err.message).slice(0, 300) })
    // detail is the provider's error text (never contains the key); helps debug from the browser
    return reply(500, { error: 'Service temporarily unavailable. Please try again.', detail: String(err.message).slice(0, 300) })
  }
}
