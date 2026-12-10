// timer.js — countdown timer shared by the MCQ and theory pages, plus the "choose a timer" buttons on the setup pages
// A timer is stored as its end time (not seconds left), so it keeps running while the page is closed
// and is still correct after a refresh.
const Timer = {
  MAX_MINUTES: 300,

  // Minutes for a saved setting: { mode: 'off' } | { mode: 'fixed', minutes } | { mode: 'perq' } (1 min per question)
  // Returns 0 for no timer or a damaged setting.
  minutes(setting, questionCount) {
    if (!setting) return 0
    const m = setting.mode === 'perq' ? Number(questionCount)
            : setting.mode === 'fixed' ? Number(setting.minutes)
            : 0
    return Number.isInteger(m) && m >= 1 ? Math.min(m, Timer.MAX_MINUTES) : 0
  },

  format(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000))
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    const pad = n => String(n).padStart(2, '0')
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
  },

  // Short "time left" text for the home page cards
  leftText(end) {
    const left = end - Date.now()
    return left > 0 ? `${Math.ceil(left / 60000)} min left` : 'time is up'
  },

  // Shows the countdown in `bar` (label inside `label`) until `end`, then calls onEnd once.
  // If the time has already run out (student came back late), onEnd runs straight away.
  run(bar, label, end, onEnd) {
    let finished = false
    let id = null
    const stop = () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
    function tick() {
      if (finished) return
      const left = end - Date.now()
      label.textContent = Timer.format(left)
      bar.classList.toggle('timer-warn', left <= 60000)
      if (left <= 0) {
        finished = true
        stop()
        onEnd()
      }
    }
    bar.classList.remove('hidden')
    id = setInterval(tick, 500)
    document.addEventListener('visibilitychange', tick)   // phones pause intervals in the background
    tick()
    return { stop() { finished = true; stop() } }
  },

  // Builds the timer choice buttons on a setup page.
  // els: { options, customBox, customInput, error }
  // opts: { suggestedLabel, suggestedSetting, suggestedMinutes, presets, max, onPick }
  // Returns { get() } which gives the chosen setting, or null (showing an error) when the choice is not valid yet.
  picker(els, opts) {
    const { options, customBox, customInput, error } = els
    const max = opts.max || Timer.MAX_MINUTES
    const choices = [
      { label: 'No timer', setting: { mode: 'off' } },
      { label: opts.suggestedLabel, setting: opts.suggestedSetting },
      ...opts.presets.filter(m => m !== opts.suggestedMinutes)
        .map(m => ({ label: `${m} min`, setting: { mode: 'fixed', minutes: m } })),
      { label: 'Custom', custom: true }
    ]
    let picked = null

    const showError = msg => {
      error.textContent = msg
      error.classList.toggle('hidden', !msg)
    }

    options.innerHTML = ''
    customBox.classList.add('hidden')
    customInput.value = ''
    showError('')

    choices.forEach(choice => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'mark-btn timer-btn'
      btn.textContent = choice.label
      btn.addEventListener('click', () => {
        options.querySelectorAll('.timer-btn').forEach(b => b.classList.toggle('selected', b === btn))
        picked = choice
        showError('')
        customBox.classList.toggle('hidden', !choice.custom)
        if (choice.custom) customInput.focus()
        opts.onPick()
      })
      options.appendChild(btn)
    })

    customInput.max = String(max)
    customInput.oninput = () => showError('')

    return {
      get() {
        if (!picked) { showError('Choose a timer option.'); return null }
        if (!picked.custom) return picked.setting
        const v = Number(customInput.value)
        if (!Number.isInteger(v) || v < 1 || v > max) {
          showError(`Enter whole minutes between 1 and ${max}.`)
          customInput.focus()
          return null
        }
        return { mode: 'fixed', minutes: v }
      }
    }
  }
}
