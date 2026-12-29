(() => {
  'use strict';
  const people = [
    { id: 'maya', name: 'Maya Chen', org: 'Harbor Demo' },
    { id: 'eli', name: 'Eli Park', org: 'Harbor Demo' },
    { id: 'ava', name: 'Ava Reed', org: 'Ridge Demo' }
  ];
  const team = people.filter(person => person.org === 'Harbor Demo');
  const lesson = 'Match a package to its lab report';
  const questions = [
    ['Do these batch IDs match?',
      ['Accept the report because the digits are similar.', 'Flag the mismatch and request the correct report.'],
      1, 'H-204 and H-240 identify different batches. Flag the mismatch before linking the report.'],
    ['What does a missing test value mean?',
      ['The value is unknown.', 'The result is zero.'],
      0, 'A blank field does not establish a result. Treat the missing value as unknown.'],
    ['A corrected report arrives. What should you keep?',
      ['Replace the original with the correction.', 'Keep both the original and corrected reports.'],
      1, 'Retain both versions so the team can trace what changed.']
  ];
  const byId = id => document.getElementById(id);
  const stage = byId('stage');
  const role = byId('role');
  const views = byId('views');
  const completed = new Set();
  let assigned = false;
  let overdue = false;
  let view = 'Overview';
  let reviewing = false;

  for (const person of team) role.add(new Option(person.name + ' · Employee', person.id));
  function employee() {
    return team.find(person => person.id === role.value);
  }
  function status(person) {
    if (!assigned) return 'Not assigned';
    if (completed.has(person.id)) return 'Completed';
    return overdue ? 'Overdue' : 'Assigned';
  }
  function render(message = '', focus = true) {
    const person = employee();
    reviewing = false;
    views.hidden = Boolean(person);
    byId('notice').textContent = message;
    for (const button of views.children) {
      button.setAttribute('aria-pressed', String(button.dataset.view === view));
    }
    stage.replaceChildren();
    if (person) showLesson(person);
    else showManager();
    if (focus) stage.focus();
  }
  function showManager() {
    const roster = team.map(p => `<li class="biz-line"><strong>${p.name}</strong><span class="tag">${status(p)}</span></li>`).join('');
    const panel = `<article class="biz-card">
      <p class="eyebrow">Academy</p><h3>${lesson}</h3>
      ${assigned ? `<p><strong>${completed.size} of ${team.length} completed</strong></p>
        <progress max="${team.length}" value="${completed.size}" aria-label="Staff completed"></progress>
        <p>Choose an employee under Demo role to take the lesson.</p>` :
        `<p>No assignments yet. Assign this lesson to both Harbor employees.</p>
         <button class="biz-primary" data-action="assign">Assign to both employees</button>`}
      </article>`;
    const staff = `<article class="biz-card"><p class="eyebrow">Team</p><h3>Harbor staff</h3><ul class="roster">${roster}</ul></article>`;
    const content = view === 'Team' ? staff : view === 'Academy' ? panel : panel + staff;
    stage.innerHTML = `<h2>${view}</h2>
      <div class="manager-grid">${content}</div>
      <div class="examples"><strong>Load an example</strong>
        <p>Replaces the current demo progress.</p>
        <div class="biz-actions">
          <button data-action="empty">Empty</button>
          <button data-action="overdue">Overdue</button>
          <button data-action="completed">Completed</button>
        </div>
      </div>`;
  }
  function showLesson(person) {
    stage.innerHTML = `<p class="eyebrow">Academy · ${person.name}</p><h2>${lesson}</h2>`;
    if (!assigned) {
      stage.insertAdjacentHTML('beforeend', '<p>No lesson assigned. Switch to Manager to assign the lesson.</p>');
      return;
    }
    stage.insertAdjacentHTML('beforeend', `<p>${status(person)} · 3 questions</p>`);
    stage.append(byId('comparison').content.cloneNode(true));
    // No form action, personal fields or network submission.
    const fields = questions.map(([prompt, choices], i) =>
      `<fieldset><legend>${i + 1}. ${prompt}</legend>
        ${choices.map((choice, j) => `<label><input type="radio" name="q${i}" value="${j}">${choice}</label>`).join('')}
      </fieldset>`).join('');
    stage.insertAdjacentHTML('beforeend', `<div class="quiz">${fields}
      <div id="feedback" tabindex="-1" role="status"></div>
      <button class="biz-primary" data-action="check">Check answers</button></div>`);
  }
  function grade(person) {
    const missing = [];
    const mistakes = [];
    questions.forEach(([, , correct, reason], i) => {
      const answer = stage.querySelector(`input[name="q${i}"]:checked`);
      if (!answer) missing.push(i + 1);
      else if (Number(answer.value) !== correct) mistakes.push(`<li>Question ${i + 1}: ${reason}</li>`);
    });
    const feedback = byId('feedback');
    if (missing.length) {
      feedback.textContent = 'Choose an answer for question ' + missing.join(', ') + '.';
    } else {
      const passed = !mistakes.length;
      if (passed) completed.add(person.id);
      reviewing = true;
      stage.querySelectorAll('fieldset').forEach(field => field.disabled = true);
      feedback.innerHTML = passed
        ? '<strong>3/3 · Completed</strong><p>Switch to Manager to see team progress.</p>'
        : `<strong>${questions.length - mistakes.length}/3 · Try again</strong><ul>${mistakes.join('')}</ul>`;
      stage.querySelector('[data-action="check"]').textContent = passed ? 'Practice again' : 'Retry';
    }
    feedback.focus();
  }
  function example(kind) {
    completed.clear();
    assigned = kind !== 'empty';
    overdue = kind === 'overdue';
    if (kind === 'completed') team.forEach(p => completed.add(p.id));
    role.value = 'manager';
    view = 'Overview';
    render(kind === 'empty' ? 'Demo reset. No assignments.' : 'Example loaded: ' + kind + '.');
  }
  byId('reset').addEventListener('click', () => example('empty'));
  role.value = 'manager';
  role.addEventListener('change', () => render('', false));
  views.addEventListener('click', event => {
    if (!event.target.dataset.view || employee()) return;
    view = event.target.dataset.view;
    render('', false);
  });
  stage.addEventListener('click', event => {
    const action = event.target.dataset.action;
    if (!action) return;
    const person = employee();
    if (person) {
      if (assigned && action === 'check') reviewing ? render() : grade(person);
    } else if (action === 'assign' && !assigned) {
      assigned = true;
      render('Assigned to both Harbor employees.');
    } else if (['empty', 'overdue', 'completed'].includes(action)) example(action);
  });
  render('', false);
})();
