// sub.js — Subject selection flow
document.addEventListener('DOMContentLoaded', () => {

  const TOPICS = {
    anatomy: [
      'Upper Limb','Lower Limb','Thorax','Abdomen',
      'Pelvis & Perineum','Head & Neck','Back & Spine',
      'Neuroanatomy','Histology','Embryology','General Anatomy'
    ],
    physiology: [
      'Cell Physiology','Blood & Immunology','Cardiovascular',
      'Respiratory','Renal','Gastrointestinal','Endocrine',
      'Neurophysiology','Reproductive Physiology'
    ],
    biochemistry: [
      'Amino Acids & Proteins','Carbohydrates','Lipids',
      'Nucleotides & Nucleic Acids','Enzymes',
      'Glycolysis & Gluconeogenesis','TCA Cycle',
      'Oxidative Phosphorylation','Fatty Acid Metabolism',
      'Amino Acid Catabolism & Urea Cycle','Vitamins & Nutrition',
      'Molecular Biology','Haem Synthesis & Bilirubin'
    ]
  }

  const sel = { subject: null, topic: null, size: null }
  const steps = {
    topic: document.getElementById('step-topic'),
    size:  document.getElementById('step-size'),
    timer: document.getElementById('step-timer')
  }
  const proceedBtn = document.getElementById('proceed-btn')
  const topicList  = document.getElementById('topic-list')
  let timerPicker  = null

  function showStep(el) {
    el.classList.remove('hidden')
    setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  function hideFrom(key) {
    const order = ['topic', 'size', 'timer']
    order.slice(order.indexOf(key)).forEach(k => steps[k].classList.add('hidden'))
    proceedBtn.classList.add('hidden')
  }

  // Step 1 — Subject
  document.querySelectorAll('.subject-card').forEach(card => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.subject-card').forEach(c => c.classList.remove('selected'))
      card.classList.add('selected')
      sel.subject = card.dataset.subject
      sel.topic = sel.size = null

      topicList.innerHTML = TOPICS[sel.subject].map(t =>
        `<button class="topic-btn" data-topic="${t}">${t}</button>`
      ).join('')

      hideFrom('topic')
      showStep(steps.topic)
    })
  })

  // Step 2 — Topic (delegated)
  topicList.addEventListener('click', e => {
    const btn = e.target.closest('.topic-btn')
    if (!btn) return
    topicList.querySelectorAll('.topic-btn').forEach(b => b.classList.remove('selected'))
    btn.classList.add('selected')
    sel.topic = btn.dataset.topic
    sel.size = null
    hideFrom('size')
    showStep(steps.size)
  })

  // Step 3 — Number of questions
  document.querySelectorAll('[data-size]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-size]').forEach(b => b.classList.remove('selected'))
      btn.classList.add('selected')
      sel.size = btn.dataset.size
      hideFrom('timer')

      // Step 4 — Timer (rebuilt each time, because the suggested time follows the number of questions)
      const n = parseInt(sel.size)
      timerPicker = Timer.picker({
        options:     document.getElementById('timer-options'),
        customBox:   document.getElementById('custom-time'),
        customInput: document.getElementById('custom-minutes'),
        error:       document.getElementById('timer-error')
      }, {
        suggestedLabel:   `${n} min (1 per question)`,
        suggestedSetting: { mode: 'perq' },
        suggestedMinutes: n,
        presets:          [10, 15, 30, 45, 60],
        max:              Timer.MAX_MINUTES,
        onPick:           () => proceedBtn.classList.remove('hidden')
      })
      showStep(steps.timer)
    })
  })

  // Proceed
  proceedBtn.addEventListener('click', () => {
    if (!sel.subject || !sel.topic || !sel.size || !timerPicker) return
    const timer = timerPicker.get()
    if (!timer) return

    // Starting here always begins a new set, so warn before replacing one the student has started answering
    const open = Session.mcq()
    if (open && !open.marked) {
      const done = open.answers.filter(a => a !== null).length
      if (done && !confirm(`You have an unfinished ${open.topic} set (${done} of ${open.questions.length} answered). Start a new set and lose it?`)) return
    }
    Session.clear(Session.KEYS.mcq)

    localStorage.setItem('mcqSubject', sel.subject)
    localStorage.setItem('mcqTopic',   sel.topic)
    localStorage.setItem('mcqSize',    sel.size)
    localStorage.setItem('mcqTimer',   JSON.stringify(timer))
    window.location.href = 'mcq.html'
  })

})
