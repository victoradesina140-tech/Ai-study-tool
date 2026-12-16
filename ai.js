// ai.js — Home page stats + Daily Clinical Pearl
document.addEventListener('DOMContentLoaded', () => {

  // ── Stats ──
  const set = (id, val) => { document.getElementById(id).textContent = val }
  set('total-attempted', localStorage.getItem('totalAttempted') || '0')
  set('total-score',     localStorage.getItem('avgScore')       || '—')
  set('streak',          localStorage.getItem('streak')         || '0')

  // ── Continue where you left off ──
  const resumeList = document.getElementById('resume-list')

  // Built with textContent: topic names can come from uploaded file names
  function addResume(href, title, meta) {
    const card = document.createElement('a')
    card.className = 'resume-card'
    card.href = href
    const parts = [['section-label', 'Continue where you left off'], ['resume-title', title], ['resume-meta', meta]]
    parts.forEach(([cls, text]) => {
      const el = document.createElement('span')
      el.className = cls
      el.textContent = text
      card.appendChild(el)
    })
    resumeList.appendChild(card)
    resumeList.classList.remove('hidden')
  }

  const mcq = Session.mcq()
  if (mcq && !mcq.marked) {
    const done = mcq.answers.filter(a => a !== null).length
    const subj = mcq.subject ? mcq.subject[0].toUpperCase() + mcq.subject.slice(1) : ''
    const time = Number.isFinite(mcq.timerEnd) ? ` · ${Timer.leftText(mcq.timerEnd)}` : ''
    addResume('mcq.html', `${subj} MCQs · ${mcq.topic}`, `${done} of ${mcq.questions.length} answered${time}`)
  }

  // Theory: shown for an unsubmitted draft, or for a running timer even if nothing is typed yet
  const draft   = Session.draft()
  const tclock  = Session.get(Session.KEYS.clock)
  const running = tclock && tclock.qid === Session.questionId() && Number.isFinite(tclock.end) && !tclock.done
  const typing  = draft && !draft.submitted && draft.text.trim()
  if ((typing || running) && localStorage.getItem('currentQuestion')) {
    const n = typing ? draft.text.trim().split(/\s+/).length : 0
    const meta = [typing ? `${n} word${n !== 1 ? 's' : ''} written` : 'Not started', running ? Timer.leftText(tclock.end) : ''].filter(Boolean).join(' · ')
    addResume('quiz.html', `Theory answer · ${localStorage.getItem('currentTopic') || 'My Notes'}`, meta)
  }

  // ── Daily Clinical Pearl ──
  const SUBJECTS = [
    'Anatomy', 'Physiology', 'Biochemistry',
  ]

  let currentIndex = 0

  const pearlText    = document.getElementById('pearl-text')
  const pearlSubject = document.getElementById('pearl-subject')
  const pearlLoading = document.getElementById('pearl-loading')
  const pearlPrev    = document.getElementById('pearl-prev')
  const pearlNext    = document.getElementById('pearl-next')

  // Topics to rotate through, so the AI doesn't keep giving the same "famous" fact
  const TOPICS = {
    Anatomy: ['brachial plexus','rotator cuff','carpal tunnel','femoral triangle','inguinal canal','facial nerve','cavernous sinus','circle of Willis','coronary arteries','portal venous system','pelvic floor','knee ligaments','foot arches','thyroid gland and its blood supply','larynx','mediastinum','diaphragm','kidney relations','spermatic cord','cranial foramina','scalp layers','orbit and extraocular muscles','popliteal fossa','cubital fossa','axilla','hand muscles','spinal cord tracts','embryology of the heart','pharyngeal arches','lymphatic drainage of the breast','gluteal region','ankle joint','temporomandibular joint','parotid gland'],
    Physiology: ['cardiac cycle','action potential','renal clearance','oxygen-haemoglobin dissociation curve','Frank-Starling law','baroreceptor reflex','acid-base balance','countercurrent mechanism','thyroid hormones','cortisol and stress response','insulin and glucagon','menstrual cycle','pregnancy changes','lung compliance','ventilation-perfusion ratio','synaptic transmission','muscle contraction','pain pathways','sleep physiology','gastric acid secretion','bile and fat digestion','haemostasis and clotting cascade','erythropoiesis','thermoregulation','ADH and water balance','renin-angiotensin-aldosterone system','vision and the retina','hearing and the cochlea','cerebrospinal fluid','exercise physiology','neonatal physiology','calcium homeostasis'],
    Biochemistry: ['glycolysis','Krebs cycle','electron transport chain','gluconeogenesis','glycogen storage diseases','urea cycle disorders','fatty acid oxidation','ketone bodies','cholesterol synthesis and statins','lipoproteins','purine metabolism and gout','haem synthesis and porphyrias','bilirubin metabolism and jaundice','vitamin B12 and folate','fat-soluble vitamins','enzyme kinetics','DNA replication and repair','transcription and translation','lysosomal storage diseases','G6PD deficiency','sickle cell disease','collagen synthesis','iron metabolism','amino acid disorders such as PKU','insulin signalling','pentose phosphate pathway','alcohol metabolism','tumour markers','liver function tests','cytochrome P450 and drug metabolism','free radicals and antioxidants','hormone receptors and second messengers']
  }

  // Changes every hour. Everyone sees the same topic in the same hour.
  function hourSlot() { return Math.floor(Date.now() / 3600000) }
  function topicFor(subject) {
    const list = TOPICS[subject] || [subject]
    return list[hourSlot() % list.length]
  }
  function cacheKey(subject) {
    return `pearl_v2_${subject.replace(/\s+/g, '_').toLowerCase()}_h${hourSlot()}`
  }

  // About 1 in 3 facts is a fun one. Each hour a different subject gets it, so there is always one to find.
  const FUN_KINDS = [
    // narrow: tie it to the hour's topic. History and word origins are kept broad, because forcing a
    // narrow topic makes the AI invent dates and word origins.
    { kind: 'surprising trivia about the human body', narrow: true, example: 'Your stomach lining renews itself every few days so it does not digest itself.' },
    { kind: 'history of a famous discovery or of the person behind it', example: 'Insulin was first given to a patient in 1922, a 14-year-old boy in Toronto.',
      rule: 'Only use well-known, documented history and get names right. Leave out the year unless you are certain of it.' },
    { kind: 'origin of a well-known medical word', example: '"Muscle" comes from the Latin for "little mouse", because a flexing muscle looked like one moving.',
      rule: 'Only use a word whose origin is well documented in medical dictionaries, and name the source language correctly (Latin, Greek, Arabic…). Never guess an origin.' }
  ]
  function isFun(subject) { return (hourSlot() + SUBJECTS.indexOf(subject)) % 3 === 0 }
  function funKind() { return FUN_KINDS[Math.floor(hourSlot() / 3) % FUN_KINDS.length] }

  function promptFor(subject) {
    const topic = topicFor(subject)
    if (isFun(subject)) {
      const f = funKind()
      const link = f.narrow ? `${subject} (ideally ${topic}, otherwise anything in ${subject})` : subject
      return `Give one fun, surprising and TRUE fact for medical students: ${f.kind}, linked to ${link}. It does not need to be exam material. Example of the style: "${f.example}" Do not repeat the example. ${f.rule ? f.rule + ' ' : ''}Avoid popular myths (e.g. "we only use 10% of our brain"); if you are not sure it is true, pick another fact. No sources or citations. ONE sentence, at most 25 words. Respond with ONLY the fact. No title, no prefix, no markdown, no emoji.`
    }
    return `Give one clinically relevant fact about ${topic} (${subject}) for a medical student. Make it specific, memorable and useful in exams or clinic. Do NOT use the recurrent laryngeal nerve or other overused textbook trivia. ONE sentence, at most 25 words. Respond with ONLY the fact. No title, no prefix, no markdown, no bullet points.`
  }

  // Keeps the fact short even if the AI writes too much: first sentence only when it runs long
  function tidy(text) {
    let t = String(text).replace(/\*+/g, '').replace(/\s+/g, ' ').trim()
    // Remove quotes only when they wrap the whole reply (a quoted word at the start must keep its quote)
    const q = t[0]
    if (/["'“]/.test(q) && t.length > 1 && /["'”]$/.test(t) && t.slice(1, -1).split(/["“”]/).length === 1) t = t.slice(1, -1).trim()
    t = t.replace(/^(fun fact|fact)\s*:\s*([a-z])?/i, (m, p, c) => (c ? c.toUpperCase() : ''))
    if (t.split(' ').length > 35) {
      const first = t.match(/^.+?[.!?](?=\s+[A-Z(]|$)/)
      if (first && first[0].split(' ').length >= 8) t = first[0]
    }
    return t
  }

  const pearlLabel = document.getElementById('pearl-label')
  function showPearl(p) {
    pearlText.textContent = p.text
    pearlText.dataset.fun = p.fun ? '1' : ''
    pearlLabel.textContent = p.fun ? '✦ Fun Fact' : '✦ Daily Course Fact'
  }

  // Remove old cached pearls (old daily keys and past hours) so storage stays small
  Object.keys(localStorage).forEach(k => {
    if (k.startsWith('pearl_') && !k.endsWith(`_h${hourSlot()}`)) localStorage.removeItem(k)
  })

  async function loadPearl(subject) {
    pearlSubject.textContent = subject
    pearlLabel.textContent = isFun(subject) ? '✦ Fun Fact' : '✦ Daily Course Fact'

    let cached = null
    try { cached = JSON.parse(localStorage.getItem(cacheKey(subject))) } catch {}
    if (cached && cached.text) {
      showPearl(cached)
      return
    }

    // Show loading, hide text
    pearlText.classList.add('hidden')
    pearlLoading.classList.remove('hidden')

    try {
      const res = await fetch('/api/claude', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model:      'gemini-flash-lite-latest',
          max_tokens: 120,
          messages: [{ role: 'user', content: promptFor(subject) }]
        })
      })

      const data = await res.json()
      if (data.error) throw new Error(data.error)

      const pearl = { text: tidy(data.content[0].text), fun: isFun(subject) }
      if (!pearl.text) throw new Error('empty fact')
      localStorage.setItem(cacheKey(subject), JSON.stringify(pearl))
      if (pearlSubject.textContent === subject) showPearl(pearl)   // student may have moved to another subject meanwhile

    } catch (err) {
      console.error('Pearl fetch failed:', err)
      if (pearlSubject.textContent === subject) {
        pearlText.dataset.fun = ''
        pearlText.textContent = 'Could not load today\'s fact. Refresh to try again.'
      }
    } finally {
      pearlLoading.classList.add('hidden')
      pearlText.classList.remove('hidden')
    }
  }

  // ── Navigation ──
  pearlPrev.addEventListener('click', () => {
    currentIndex = (currentIndex - 1 + SUBJECTS.length) % SUBJECTS.length
    loadPearl(SUBJECTS[currentIndex])
  })
  pearlNext.addEventListener('click', () => {
    currentIndex = (currentIndex + 1) % SUBJECTS.length
    loadPearl(SUBJECTS[currentIndex])
  })

  // Load first pearl on page load
  loadPearl(SUBJECTS[currentIndex])

})