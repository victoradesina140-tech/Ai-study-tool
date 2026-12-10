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
    return `pearl_${subject.replace(/\s+/g, '_').toLowerCase()}_h${hourSlot()}`
  }

  // Remove old cached pearls (old daily keys and past hours) so storage stays small
  Object.keys(localStorage).forEach(k => {
    if (k.startsWith('pearl_') && !k.endsWith(`_h${hourSlot()}`)) localStorage.removeItem(k)
  })

  async function loadPearl(subject) {
    pearlSubject.textContent = subject

    const cached = localStorage.getItem(cacheKey(subject))
    if (cached) {
      pearlText.textContent = cached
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
          max_tokens: 200,
          messages: [{
            role:    'user',
            content: `Give one fascinating, clinically relevant fact about ${topicFor(subject)} (${subject}) for a medical student. Make it specific, memorable, and useful in exams or clinic. Do NOT use the recurrent laryngeal nerve or other overused textbook trivia. Respond with ONLY the fact itself in 2-3 sentences. No title, no prefix, no markdown, no bullet points.`
          }]
        })
      })

      const data = await res.json()
      if (data.error) throw new Error(data.error)

      const pearl = data.content[0].text.trim()
      localStorage.setItem(cacheKey(subject), pearl)
      pearlText.textContent = pearl

    } catch (err) {
      console.error('Pearl fetch failed:', err)
      pearlText.textContent = 'Could not load today\'s pearl. Refresh to try again.'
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