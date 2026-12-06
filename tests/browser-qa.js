/*
 * Browser QA for Canotto Lab.
 *
 * Executes tests/qa-plan.md against the running app, in a real browser, driving
 * the same events a person's fingers produce. Model behaviour is covered by
 * tests/run.mjs; this covers the things only a browser can tell you, which is
 * where nearly every defect in this app has actually been.
 *
 * Load it into the page and call:  await window.canottoQA()
 * It returns { passed, failed, lines }.
 */
(function () {
  /*
   * The app renders synchronously: an input event updates the model, which
   * re-renders before the handler returns. So yielding a microtask is enough
   * between steps, and using real timers would be actively harmful, since a
   * background tab has its timers clamped to one per second and the run would
   * take minutes instead of milliseconds.
   */
  const sleep = () => Promise.resolve();

  /*
   * Leaving a text field no longer redraws synchronously. The app waits a
   * moment so that focusin, and any click, are dispatched first: rebuilding
   * inside focusout destroys whatever is being tapped. Nothing here uses real
   * pointer events, so the redraw lands on the next microtask, and a task
   * boundary is enough to see it.
   */
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

  /*
   * Only for a simulated tap. The app waits for pointerup before redrawing,
   * and that wait is a real task, so this is the one place a timer is needed.
   * A backgrounded tab clamps timers to a second, which is why everything
   * else stays on microtasks.
   */
  const settleTap = () => new Promise((r) => setTimeout(r, 0));
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];

  const tabs = () => $$('#tabs .tab');
  const tabName = () => $('#tabs .tab.active').textContent.replace(/^[a-z_]+/, '');
  const cards = () => $$('#main .card, #main .phase');
  const stored = () => JSON.parse(localStorage.getItem('canotto-lab/v1') || 'null');

  const labelled = (name, exact = true) =>
    $$('#main label.field').find((l) => {
      const t = l.querySelector('.field-label').textContent.trim();
      return exact ? t === name : t.startsWith(name);
    });

  const numberFields = () => $$('#main input[type=number]');
  const byKey = (k) => $$('#main input, #main textarea, #main select').find((e) => e.dataset.k === k);
  const button = (text) => $$('#main button').find((b) => b.textContent.includes(text));
  const statValue = (name) =>
    $$('#main .stat').find((s) => s.querySelector('.stat-label').textContent === name)?.querySelector('.stat-value').textContent;

  /*
   * By name, not by position. The Bake tab was removed when it turned out to
   * be a second place the same bake was recorded, and every index after it
   * shifted: a suite that counts tabs silently tests the wrong screen.
   */
  const tabNames = () => tabs().map((t) => t.textContent.replace(/^[a-z_]+/, '').trim());

  async function goTab(name) {
    const tab = tabs().find((t) => t.textContent.replace(/^[a-z_]+/, '').trim() === name);
    if (!tab) throw new Error(`no tab called ${name}`);
    tab.click();
    await sleep(120);
  }

  /** Type into a field the way a keyboard does: focus, then one key at a time. */
  async function typeInto(el, text, { clearFirst = true } = {}) {
    // A field inside a closed foldout cannot be focused, and a hidden input is
    // not something a person can type into. Open the way to it first.
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    el.focus();
    if (clearFirst) {
      el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(10);
    }
    const cleared = el.value === '';
    const survived = [];
    /*
     * Build the text locally rather than reading value back between keys.
     * A number input reports an empty value for an intermediate state like
     * "0.", so appending to el.value would silently drop the "0." and turn
     * 0.3 into 3. A keyboard types into the raw buffer, and so does this.
     */
    let buffer = cleared ? '' : el.value;
    for (const ch of text) {
      survived.push(document.activeElement === el || byKey(el.dataset.k) === el);
      buffer += ch;
      el.value = buffer;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(6);
    }
    const typed = el.value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    /*
     * Blur for real, not just in name.
     *
     * The app holds off redrawing while a text field has the keyboard, and it
     * checks that by asking whether the field is still the active element. A
     * dispatched focusout does not change that, so in a window that actually
     * has focus the field stayed active, redraws stayed suspended, and every
     * later journey read a screen that had stopped updating. In a window
     * without focus the active element was already the body, so the same suite
     * passed. That is a difference between two browsers, not two builds, and
     * it made the whole run depend on which window happened to be in front.
     */
    el.blur();
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    await sleep(45);
    return { cleared, typed, nodeSurvived: survived.every(Boolean) };
  }

  window.canottoQA = async function canottoQA() {
    const lines = [];
    // Exposed live so a long run can be watched rather than waited on.
    window.canottoQAProgress = lines;
    let passed = 0;
    let failed = 0;
    const check = (id, ok, detail = '') => {
      if (ok) passed += 1;
      else failed += 1;
      lines.push(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${detail}`);
      return ok;
    };

    /* -------------------------------- J1 -------------------------------- */
    /*
     * Must start from a freshly loaded page. Clearing storage here would not
     * help: the app holds its state in memory from load, so a dirty session
     * would produce failures that look like regressions and are not.
     */
    /*
     * Read what the app is actually showing, not what is in storage. The app
     * holds its state in memory from load, so clearing storage without a
     * reload leaves it running on the old data and every check downstream
     * fails for the wrong reason.
     */
    await goTab('Recipe');
    const opening = stored();
    if ((opening && opening.recipes.length > 1) || (opening && opening.bakes.length)) {
      return {
        passed: 0,
        failed: 1,
        lines: ['FAIL  precondition: run this on a fresh page. Do localStorage.clear() then reload, then run again.'],
      };
    }
    location.hash = '#recipe';
    await goTab('Recipe');

    const confirmOpenDialog = async (match) => {
      const dlg = document.querySelector('dialog.modal[open]');
      if (!dlg) return false;
      const btn = [...dlg.querySelectorAll('button')].find((b) => match.test(b.textContent));
      if (btn) {
        btn.click();
        await settleTap();
        await settle();
        return true;
      }
      return false;
    };
    const openLibrary = async () => {
      const btn = $$('#main button').find((b) => /Library \(/.test(b.textContent));
      if (btn && btn.getAttribute('aria-expanded') !== 'true') {
        btn.click();
        await sleep();
      }
    };
    const closeLibrary = async () => {
      const btn = $$('#main button').find((b) => /Library \(/.test(b.textContent));
      if (btn && btn.getAttribute('aria-expanded') === 'true') {
        btn.click();
        await sleep();
      }
    };

    const names = [];
    for (const name of tabNames()) {
      await goTab(name);
      const broke = $$('#main .note.bad').some((n) => /went wrong/.test(n.textContent));
      names.push(tabName());
      check(`J1.1 ${tabName()} renders`, !broke && cards().length > 0, `${cards().length} cards`);
    }
    check('J1.1 four tabs, one of them the whole run',
      names.length === 4 && names.includes('Protocol') && !names.includes('Bake'),
      names.join(', '));

    await goTab('Recipe');
    const recSel = $('#main select.recipe-select');
    check('J1.2 one recipe, the house protocol',
      !!recSel && recSel.options.length === 1 && /house/i.test(recSel.options[0].textContent),
      recSel ? [...recSel.options].map((o) => o.textContent).join(', ') : 'no switcher');

    const fridge = labelled('Cold ferment temperature');
    const room = labelled('Room temperature');
    check('J1.3 defaults',
      fridge?.querySelector('input').value === '37' && room?.querySelector('input').value === '70',
      `fridge ${fridge?.querySelector('input').value}, room ${room?.querySelector('input').value}`);
    check('J1.4 build id shown', /Build \w+/.test($('.foot p').textContent), $('.foot p').textContent.split('Build ')[1] || '');

    /* -------------------------------- J2 -------------------------------- */
    for (const name of tabNames()) {
      await goTab(name);
      const tab = tabName();
      const keys = numberFields().map((e) => e.dataset.k);
      for (const key of keys) {
        const el = byKey(key);
        if (!el) continue;
        const step = parseFloat(el.step) || 1;
        const min = el.min === '' ? null : parseFloat(el.min);
        const max = el.max === '' ? null : parseFloat(el.max);
        let target = step < 1 ? (min ?? 0) + step * 3 : (min !== null ? min + step : 12);
        if (max !== null && target > max) target = max;
        target = Math.round(target * 1000) / 1000;
        const text = String(target);

        const r = await typeInto(el, text);
        const settled = byKey(key)?.value;
        check(`J2 ${tab}/${key}`,
          r.cleared && r.typed === text && r.nodeSurvived && Number(settled) === target,
          `clear:${r.cleared ? 'y' : 'N'} node:${r.nodeSurvived ? 'kept' : 'REPLACED'} "${text}"->"${r.typed}"->"${settled}"`);
      }
    }

    // J2.5 decimals, on the field with the finest step
    await goTab('Recipe');
    const yeast = byKey('Inoculation');
    if (yeast) {
      const r = await typeInto(yeast, '0.085');
      check('J2.5 decimals can be typed', r.typed === '0.085' && Number(byKey('Inoculation').value) === 0.085, `got "${r.typed}"`);
    }

    // J2.6 out of range is corrected on leaving, not while typing
    const salt = byKey('Salt');
    if (salt) {
      const r = await typeInto(salt, '99');
      const after = Number(byKey('Salt').value);
      check('J2.6 bounds applied on leaving', r.typed === '99' && after <= Number(salt.max || 99), `typed 99, settled ${after}`);
    }

    /* -------------------------------- J3 -------------------------------- */
    await goTab('Setup');
    const make = labelled('Make')?.querySelector('input');
    const r3 = await typeInto(make, 'Gozney');
    check('J3.1 capitals survive, element kept', r3.typed === 'Gozney' && r3.nodeSurvived, `"${r3.typed}" node ${r3.nodeSurvived ? 'kept' : 'REPLACED'}`);
    check('J3.3 derived summary catches up', statValue('Oven') === 'Gozney', `summary "${statValue('Oven')}"`);

    await goTab('Recipe');
    button('Rename')?.click();
    await sleep();
    const nameField = byKey('Recipe name');
    const r3b = await typeInto(nameField, 'Friday Dough');
    check('J3.2 name persists', byKey('Recipe name')?.value === 'Friday Dough', `"${r3b.typed}"`);
    check('J3.3 header follows the name', $('#brand-sub').textContent === 'Friday Dough', `"${$('#brand-sub').textContent}"`);
    button('Done')?.click();
    await sleep();

    /* -------------------------------- J4 -------------------------------- */
    $$('#main .recipe-bar button').find((b) => b.textContent.replace(/^[a-z_]+/, '').trim() === 'New')?.click();
    await sleep(150);
    const steps = $$('#main h3').map((h) => h.textContent);
    check('J4.1 three step form', steps.length >= 3, steps.join(' / '));
    const newName = labelled('Recipe name')?.querySelector('input');
    await typeInto(newName, 'Nuvola test');
    const flourSel = $$('#main select')[0];
    flourSel.value = 'caputo-nuvola-super';
    flourSel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(120);
    check('J4.2 inputs take', byKey('Recipe name')?.value === 'Nuvola test', byKey('Recipe name')?.value);
    button('Create recipe').click();
    await sleep(100);
    await confirmOpenDialog(/Create & load/);
    await sleep(150);
    const activeOpt = $('#main select.recipe-select')?.selectedOptions?.[0]?.textContent || '';
    check('J4.3 created and loaded', /Nuvola test/.test(activeOpt), activeOpt);

    await goTab('Protocol');
    const bigaStep = $('#main .step-body')?.textContent || '';
    check('J4.4 protocol reflects the recipe', /Nuvola Super/.test(bigaStep), bigaStep.slice(0, 80));

    /* -------------------------------- J5 -------------------------------- */
    await goTab('Recipe');
    await openLibrary();
    const beforeCount = $$('#main .item').length;
    button('Duplicate').click();
    await sleep(200);
    await openLibrary();
    check('J5.1 duplicate', $$('#main .item').length === beforeCount + 1, `${beforeCount} -> ${$$('#main .item').length}`);
    const houseRow = $$('#main .item').find((i) => /house/i.test(i.textContent));
    check('J5.3 house is protected (no Delete, no redundant Restore)',
      !!houseRow && !/Delete/.test(houseRow.textContent) && !/Restore/.test(houseRow.textContent),
      houseRow ? [...houseRow.querySelectorAll('.item-actions button')].map((b) => b.textContent.replace(/^[a-z_]+/, '')).join(',') : 'no house row');
    await closeLibrary();
    button('Done')?.click();
    await sleep();

    lines.push('     (J14 needs the shipped protocol loaded; run canottoQAHouse() on a fresh page)');

    /* -------------------------------- J6 -------------------------------- */
    // Auto-fit preview + Apply, plus live gauge updates while typing in a numeric field.
    button('Auto-fit')?.click();
    await sleep();
    if (button('Apply changes')) {
      button('Apply changes').click();
      await sleep();
    } else {
      button('Hide auto-fit')?.click();
      await sleep();
    }
    const f = byKey('Cold ferment temperature');
    const matBeforeLive = $$('#main .gauge-card')[0]?.querySelector('.gauge-value')?.textContent || '';
    f.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    f.focus();
    f.value = '42';
    f.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep();
    const matDuringLive = $$('#main .gauge-card')[0]?.querySelector('.gauge-value')?.textContent || '';
    check('J6.0 gauges update live while typing in a number field',
      matDuringLive !== matBeforeLive && document.body.contains(f),
      `${matBeforeLive} -> ${matDuringLive}`);
    f.dispatchEvent(new Event('change', { bubbles: true }));
    f.blur();
    f.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();

    button('Auto-fit')?.click();
    await sleep();
    check('J6.2 temperature change offers Auto-fit changes', !!button('Apply changes'), $$('#main .autofit-box tbody tr').length + ' rows');
    button('Apply changes')?.click();
    await sleep();
    button('Auto-fit')?.click();
    await sleep();
    check('J6.3 auto-fit settles cleanly', !button('Apply changes') || button('Apply changes').disabled, $$('#main .autofit-box')[0]?.textContent.slice(0, 60));
    button('Hide auto-fit')?.click();
    await sleep();

    /* -------------------------------- J7 -------------------------------- */
    await goTab('Protocol');
    const firstTime = () => $('#main .step-time')?.textContent;
    const t0 = firstTime();
    const launch = $('#main input[type="datetime-local"]');
    launch.value = '2026-10-02T18:00';
    launch.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(150);
    check('J7.1 times follow the launch time', firstTime() !== t0, `${t0} -> ${firstTime()}`);

    // A mobile date picker commits with change, not input. Both must work.
    const t1 = firstTime();
    launch.value = '2026-10-03T12:30';
    launch.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep();
    check('J7.1 a date picker commit is honoured', firstTime() !== t1, `${t1} -> ${firstTime()}`);

    // And the phases drive the start time.
    await goTab('Recipe');
    const proof = byKey('Cold proof');
    const startBefore = () => { const c = $$('#main .stat').find((x) => x.querySelector('.stat-label').textContent === 'Start mixing'); return c?.querySelector('.stat-value').textContent; };
    await typeInto(proof, String(Number(proof.value) - 24));
    await goTab('Protocol');
    const startAfter = startBefore();
    await goTab('Recipe');
    await typeInto(byKey('Cold proof'), String(Number(byKey('Cold proof').value) + 24));
    await goTab('Protocol');
    check('J7.2 shortening the cold proof moves the first mix later',
      startAfter !== startBefore(), `${startAfter} with 24 h less, ${startBefore()} with it back`);

    const beforeChecks = $('#progress-text').textContent;
    $('#main .step-check').click();
    await sleep(150);
    check('J7.3 progress counts', $('#progress-text').textContent !== beforeChecks, `${beforeChecks} -> ${$('#progress-text').textContent}`);

    /* ------------------------------- J12 -------------------------------- */
    await goTab('Recipe');
    const grams = (label) => {
      const row = $$('#main table tr').find((r) => r.textContent.trim().startsWith(label));
      return row ? [...row.children].map((c) => parseFloat(c.textContent)) : null;
    };
    const water = grams('Water');
    check('J12.1 water columns add up', water && Math.abs(water[3] + water[4] - water[2]) < 0.01, water ? `${water[3]} + ${water[4]} = ${water[2]}` : 'no row');
    const bass = parseFloat(statValue('Bassinage'));
    const wash = parseFloat(statValue('Salt wash'));
    check('J12.2 bassinage plus salt wash is the final mix water', Math.abs(bass + wash - water[4]) < 0.01, `${bass} + ${wash} vs ${water[4]}`);
    const doseText = $$('#main .stat').find((s) => s.querySelector('.stat-label').textContent === 'Bassinage')?.querySelector('.stat-sub').textContent;
    /*
     * Two forms: "3 doses of 66 g" when they divide evenly, and
     * "doses of 8, 8, 7 g" when they do not. Read them differently.
     */
    const evenly = doseText.match(/^(\d+) doses of ([\d.]+) g$/);
    const doseSum = evenly
      ? Number(evenly[1]) * Number(evenly[2])
      : (doseText.match(/[\d.]+/g) || []).map(Number).reduce((a, b) => a + b, 0);
    check('J12.3 doses sum to the bassinage', Math.abs(doseSum - bass) < 0.01, `${doseText} -> ${doseSum} vs ${bass}`);

    /* ------------------------------- J15 -------------------------------- */
    await goTab('Protocol');
    const targetField = $$('#main label.field').find((l) => l.querySelector('.field-label').textContent.trim() === 'Biga water temperature');
    const hintText = targetField?.querySelector('.hint')?.textContent || '';
    const bounds = (hintText.match(/-?\d+/g) || []).map(Number);
    for (const [end, value] of [['low', bounds[0]], ['high', bounds[1]]]) {
      const el = targetField.querySelector('input');
      await typeInto(el, String(value));
      const verdict = $$('#main label.field')
        .find((l) => l.querySelector('.field-label').textContent.trim() === 'Biga water temperature')
        ?.querySelector('.pill')?.textContent;
      check(`J15.1 the ${end} end of "${hintText.trim()}" reads as on target`, verdict === 'On target', `${value} -> ${verdict}`);
    }

    // Enter must finish the field, not hand focus to whatever comes next.
    const enterField = $$('#main input[type=number]')[0];
    enterField.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    enterField.focus();
    const scrollBefore = window.scrollY;
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    enterField.dispatchEvent(ev);
    await sleep();
    check('J15.3 Enter finishes the field and stays put',
      ev.defaultPrevented && document.activeElement !== enterField && window.scrollY === scrollBefore,
      `prevented ${ev.defaultPrevented}, focus left ${document.activeElement !== enterField}, scroll ${scrollBefore} -> ${window.scrollY}`);

    // A foldout must survive a redraw, or it snaps shut mid-edit.
    await goTab('Recipe');
    const fold = $$('#main details')[0];
    fold.open = true;
    const summary = fold.querySelector('summary').textContent;
    await typeInto(byKey('Salt'), '2.9');
    const still = $$('#main details').find((d) => d.querySelector('summary').textContent === summary);
    check('J15.4 an open foldout stays open through a redraw', !!still?.open, `"${summary}" ${still?.open ? 'still open' : 'CLOSED'}`);

    /* ------------------------------- J13 -------------------------------- */
    await goTab('Recipe');
    const slider = $$('#main input[type=range]').find((e) => e.dataset.k === 'Hydration');
    check('J13.1 sliders leave vertical gestures to the page',
      getComputedStyle(slider).touchAction.includes('pan-y'),
      `touch-action: ${getComputedStyle(slider).touchAction}`);

    // Mid-drag, something else asks for a redraw. The thumb must not move.
    slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    slider.value = String(Number(slider.value) + 4);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    const held = slider.value;
    const other = byKey('Salt');
    other.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    other.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    await sleep();
    const stillThere = $$('#main input[type=range]').find((e) => e.dataset.k === 'Hydration');
    check('J13.2 a redraw mid-drag does not move the thumb',
      stillThere === slider && stillThere.value === held,
      `element ${stillThere === slider ? 'kept' : 'REPLACED'}, thumb ${held} -> ${stillThere?.value}`);

    // Releasing commits and lets the screen catch up.
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await settleTap();
    await sleep();
    check('J13.3 releasing commits the value',
      Number(stored().current.recipe.hydrationPct) === Number(held),
      `model ${stored().current.recipe.hydrationPct}, thumb ${held}`);

    /* -------------------------------- J8 -------------------------------- */
    /*
     * The whole of a bake, recorded in the one place it happens: a condition
     * measured at the step it is taken at, the mark given at the end, and the
     * filing, without ever leaving the run.
     */
    await goTab('Protocol');
    const ambient = labelled('Ambient temperature')?.querySelector('input');
    await typeInto(ambient, '64');
    check('J8.1 a condition is recorded at the step it is taken at',
      Number(byKey('Ambient temperature')?.value) === 64
        && !!labelled('Ambient temperature')?.closest('.step'),
      `${byKey('Ambient temperature')?.value}, on ${labelled('Ambient temperature')?.closest('.step') ? 'a step' : 'no step'}`);
    const closing = () => cards().find((c) => /How it came out/.test(c.textContent));
    const score = $$('select', closing()).find((el) => el.closest('label')?.textContent.includes('Canotto height'));
    score.value = '4';
    score.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(120);
    check('J8.1b and the mark is given at the end of the same run',
      stored().current.scores.canotto === 4 && !!closing(),
      `canotto ${stored().current.scores.canotto}`);
    button('File this bake in the log').click();
    await sleep(250);
    check('J8.2 filed and shown in the log', tabName() === 'Log' && stored().bakes.length === 1, `${stored().bakes.length} bakes, on ${tabName()}`);

    /* -------------------------------- J9 -------------------------------- */
    const files = [];
    const realCreate = URL.createObjectURL;
    const realClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (b) => { files.push(b); return realCreate(b); };
    HTMLAnchorElement.prototype.click = function () { if (files.length) files[files.length - 1].fname = this.download; };
    button('Export JSON').click();
    await sleep(120);
    button('Export CSV').click();
    await sleep(120);
    URL.createObjectURL = realCreate;
    HTMLAnchorElement.prototype.click = realClick;
    const jsonText = await files[0].text();
    const csvText = await files[1].text();
    let parsed = null;
    try { parsed = JSON.parse(jsonText); } catch (e) { /* reported below */ }
    check('J9.1 log JSON valid and self-describing',
      !!parsed && /log\.schema\.json$/.test(parsed.$schema) && parsed.bakes.length === 1,
      parsed ? parsed.$schema.split('/').pop() : 'unparseable');
    check('J9.2 log CSV has a header and a row', csvText.split('\n').length === 2 && csvText.startsWith('id,'), `${csvText.split('\n').length} lines`);

    /* ------------------------------- J10 -------------------------------- */
    await goTab('Setup');
    const beforeUnit = byKey('Cold ferment temperature')?.value;
    $('#unit-toggle').click();
    await sleep(150);
    const afterUnit = byKey('Cold ferment temperature')?.value;
    check('J10.1 units convert, not reinterpret',
      Math.abs(Number(afterUnit) - ((Number(beforeUnit) - 32) * 5) / 9) < 0.2,
      `${beforeUnit} °F -> ${afterUnit} °C`);
    $('#unit-toggle').click();
    await sleep(150);

    const themes = [];
    for (let i = 0; i < 3; i += 1) { $('#theme-toggle').click(); await sleep(80); themes.push(document.documentElement.dataset.theme); }
    check('J10.2 theme cycles and sets color-scheme',
      new Set(themes).size >= 2 && getComputedStyle(document.documentElement).colorScheme === document.documentElement.dataset.theme,
      themes.join(' -> '));

    /* ------------------------------- J16 -------------------------------- */
    /*
     * The advice the app exists to give. Everything here is read off the
     * screen, because the point is what the pizzaiolo is told, not what the
     * model computes.
     */
    await goTab('Recipe');
    const setNum = async (label, v) => {
      const el = labelled(label, false)?.querySelector('input[type=number]');
      if (!el) return false;
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await settle();
      await sleep();
      return true;
    };
    const setFlour = async (match) => {
      const sel = $$('#main select').find((x) => [...x.options].some((o) => match.test(o.text)));
      if (!sel) return false;
      sel.value = [...sel.options].find((o) => match.test(o.text)).value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep();
      return true;
    };
    const matGauge = () => $$('#main .gauge-card')[0];
    const fermGauge = () => $$('#main .gauge-card')[1];
    const matVerdict = () => matGauge()?.querySelector('.pill')?.textContent.trim() || '';
    const fermVerdictText = () => fermGauge()?.querySelector('.pill')?.textContent.trim() || '';
    const matSub = () => matGauge()?.querySelector('.gauge-sub')?.textContent.trim() || '';

    /*
     * Earlier journeys leave the recipe forked and the schedule deliberately
     * mangled, so reset the model on Setup and switch back to the pristine
     * house protocol via the recipe switcher.
     */
    await goTab('Setup');
    button('Reset to defaults')?.click();
    await sleep();
    await goTab('Recipe');
    const switcher = $('#main select.recipe-select');
    const houseOpt = [...switcher.options].find((o) => /house/i.test(o.textContent));
    switcher.value = houseOpt.value;
    switcher.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep();
    await confirmOpenDialog(/Switch recipe/);
    await sleep();
    check('J16.0 the house protocol loads cleanly as shipped',
      /W 320/.test($('.flour-meta')?.textContent || '') && Number(byKey('Cold proof')?.value) === 66,
      `${$('.flour-meta')?.textContent}, ${byKey('Cold proof')?.value} h`);
    check('J16.0b the fermentation model is back to defaults',
      Math.abs(stored().settings.model.q10Enzyme - 1.65) < 0.001,
      `enzyme Q10 ${stored().settings.model.q10Enzyme}`);
    const at37 = matVerdict();
    const window37 = matSub();
    check('J16.1 66 h at 37 F on Nuvola Super is in range', at37 === 'In range', `${window37} -> ${at37}`);

    await setNum('Cold ferment temperature', 46);
    const at46 = matVerdict();
    check('J16.2 the same 66 h at 46 F is called long',
      /long|over/i.test(at46 || ''), `${matSub()} -> ${at46}`);

    await setNum('Cold ferment temperature', 34);
    const hoursIn = (t) => (t || '').match(/\d+/g)?.map(Number) || [];
    const cold34 = hoursIn(matSub());
    await setNum('Cold ferment temperature', 37);
    const cold37 = hoursIn(window37);
    check('J16.3 a colder fridge widens the window',
      cold34[1] > cold37[1],
      `34 F: ${cold34.join('-')} vs 37 F: ${cold37.join('-')}`);

    await setFlour(/Polselli Super/);
    const strongWindow = hoursIn(matSub());
    await setFlour(/Caputo Nuvola\b/);
    const weakWindow = hoursIn(matSub());
    check('J16.4 flour strength moves the window smoothly',
      strongWindow[1] > weakWindow[1] && weakWindow[1] >= 30,
      `strong ${strongWindow.slice(0, 2).join('-')} vs nuvola ${weakWindow.slice(0, 2).join('-')}`);

    await setFlour(/Whole wheat/);
    check('J16.5 a flour too weak for the biga is told so in those terms',
      /shorten biga|stronger flour/i.test(matSub()),
      matSub().slice(0, 90));

    await setFlour(/Cuoco/);
    await setNum('Cold proof', 8);
    check('J16.6 8 h is called short', /short/i.test(matVerdict() || ''), `${matSub()} -> ${matVerdict()}`);

    const fixBtn = button('Fit cold time to');
    const asked = Number((fixBtn?.textContent.match(/\d+/) || [0])[0]);
    fixBtn?.click();
    await sleep();
    const proofNow = Number(byKey('Cold proof')?.value);
    check('J16.7 taking the maturation suggestion satisfies the app',
      asked > 0 && proofNow === asked && matVerdict() === 'In range',
      `set ${asked} h, field reads ${proofNow}, verdict ${matVerdict()}`);

    // Fermentation gauge: doubling yeast triggers Over-yeasted and Match yeast restores Balanced.
    await setNum('Inoculation', 0.25);
    check('J16.7b high yeast flags Fermentation gauge', /high|over/i.test(fermVerdictText()), fermVerdictText());
    button('Match yeast to')?.click();
    await sleep();
    check('J16.7c Match yeast restores Balanced', fermVerdictText() === 'Balanced', fermVerdictText());

    // Yeast type conversion must convert BOTH baseYeastPct and freezeBufferPct.
    const yeastSel = byKey('Yeast');
    const bufBefore = stored().current.recipe.freezeBufferPct;
    yeastSel.value = 'fresh';
    yeastSel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep();
    check('J16.7d switching yeast type converts freeze buffer too',
      Math.abs(stored().current.recipe.freezeBufferPct - bufBefore * 3) < 0.002,
      `${bufBefore} -> ${stored().current.recipe.freezeBufferPct}`);
    byKey('Yeast').value = 'idy';
    byKey('Yeast').dispatchEvent(new Event('change', { bubbles: true }));
    await sleep();

    const phaseFold = $$('#main details').find((d) => d.dataset.foldout === 'phase-breakdown');
    if (phaseFold) phaseFold.open = true;
    await sleep();
    const proofRow = $$('#main tbody tr').find((r) => /Cold proof/.test(r.children[0]?.textContent));
    const rowFU = Number(proofRow?.children[4]?.textContent);
    const rowMU = Number(proofRow?.children[5]?.textContent);
    check('J16.8 the cold proof matures far more than it ferments',
      rowMU > rowFU * 3, `${rowFU} FU against ${rowMU} MU`);

    await setFlour(/Nuvola Super/);
    await setNum('Cold proof', 66);
    await setNum('Cold ferment temperature', 37);

    /* ------------------------------- J17 -------------------------------- */
    /*
     * Real times. A plan is wrong the moment something runs late, and the
     * whole point of ticking a box is that the app records when it actually
     * happened rather than when it was supposed to.
     */
    await goTab('Protocol');
    const stepBy = (re) => $$('#main .step').find((el) => re.test(el.querySelector('.step-title')?.textContent || ''));
    const tick = async (re) => { stepBy(re)?.querySelector('.step-check')?.click(); await sleep(); };

    const before = Date.now();
    await tick(/Ambient yeast awakening rest/);
    const stamped = stored()?.current?.doneAt?.['p1-3'];
    check('J17.1 checking a step records the wall clock',
      Number.isFinite(stamped) && stamped >= before && stamped <= Date.now() + 1000,
      stamped ? new Date(stamped).toISOString() : 'nothing recorded');

    await tick(/Cold ferment at/);
    await tick(/Tear the biga/);
    const marks = stored()?.current?.doneAt || {};
    check('J17.2 each timed step gets its own stamp',
      ['p1-3', 'p1-4', 'p2-1'].every((id) => Number.isFinite(marks[id])),
      Object.keys(marks).join(', '));

    const actualCardEl = cards().find((c) => /Where you actually are/.test(c.textContent));
    check('J17.3 the actual-times card appears once something is timed', !!actualCardEl,
      actualCardEl ? 'shown' : 'MISSING');

    /*
     * Rewrite one stamp through the editor the way a person correcting a late
     * tick would, and check the phase length follows it.
     *
     * Backwards, because that is the correction people actually make: the
     * biga went in at nine and was ticked off at one. Pushing a stamp past the
     * step after it is the contradiction the ordering rule now refuses, so it
     * cannot be used to stretch a phase.
     */
    const editor = $$('#main input[type=datetime-local]').find((i) => i.dataset.k === 'stamp-p1-3');
    if (editor) {
      const end = marks['p1-4'];
      const target = new Date(end - 4 * 3600000 - new Date(end).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      editor.value = target;
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep();
    }
    const rows = $$('#main tbody tr').filter((r) => /Biga ambient rest/.test(r.children[0]?.textContent || ''));
    /*
     * The picker only has minute precision, so an edited stamp lands within a
     * minute of the target rather than exactly on it, either side: the seconds
     * on the stamp being corrected decide which. Allowing only one of the two
     * made this pass or fail on what time of the minute the suite was run.
     */
    check('J17.4 correcting a stamp changes the phase it bounds',
      !!editor && /^(4 h|4 h 1 m|3 h 59 m)$/.test((rows[0]?.children[2]?.textContent || '').trim()),
      rows[0] ? [...rows[0].children].map((c) => c.textContent.trim()).join(' | ') : 'no row');

    check('J17.5 an untimed phase is not claimed as measured',
      $$('#main tbody tr').some((r) => /Cold proof/.test(r.children[0]?.textContent || '') && /\u2014/.test(r.children[2]?.textContent || '')),
      'cold proof shows a dash');

    /* Unticking must take the stamp with it, or a stale time survives. */
    await tick(/Tear the biga/);
    check('J17.6 unchecking a step drops its recorded time',
      !Number.isFinite(stored()?.current?.doneAt?.['p2-1']),
      JSON.stringify(Object.keys(stored()?.current?.doneAt || {})));

    /* ------------------------------- J23 -------------------------------- */
    /*
     * The clock does not run backwards. A step cannot be recorded as done
     * before the step before it, however the time gets there: typed into the
     * editor, or stamped by ticking an earlier step off after a later one.
     */
    const stampIn = (id) => $$('#main input[type=datetime-local]').find((i) => i.dataset.k === `stamp-${id}`);
    const asLocal = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);

    const at13 = stored().current.doneAt['p1-3'];
    const later = stampIn('p1-4');
    check('J23.1 the picker is given the window, not just the value',
      !!later && later.min === asLocal(at13),
      later ? `min ${later.min || 'none'}, against ${asLocal(at13)}` : 'no editor');

    if (later) {
      later.value = asLocal(at13 - 3 * 3600000);
      later.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep();
    }
    check('J23.2 a time before the step before it is held there, not taken',
      stored().current.doneAt['p1-4'] === at13,
      `${new Date(stored().current.doneAt['p1-4']).toISOString()} against ${new Date(at13).toISOString()}`);

    /*
     * And the same by ticking. p1-2 comes before both and is ticked off last,
     * so the clock says now, which is after everything already recorded.
     */
    await tick(/Coarse cluster mix/);
    const early = stored().current.doneAt['p1-2'];
    check('J23.3 ticking an earlier step off later cannot jump the ones after it',
      !Number.isFinite(early) || early <= stored().current.doneAt['p1-3'],
      Number.isFinite(early)
        ? `${new Date(early).toISOString()} against p1-3 at ${new Date(at13).toISOString()}`
        : 'that step is not on this protocol');

    const order = ['p1-1', 'p1-2', 'p1-3', 'p1-4', 'p2-1'].map((id) => stored().current.doneAt[id]).filter(Number.isFinite);
    check('J23.4 so the run never reads backwards',
      order.every((t, i) => i === 0 || t >= order[i - 1]),
      order.map((t) => new Date(t).toISOString().slice(11, 19)).join(' , '));

    await goTab('Recipe');

    /* ------------------------------- J20 -------------------------------- */
    /*
     * Splitting the cold ferment. The dough is divided partway through, so
     * balling has to move between the two cold phases rather than before both.
     */
    await goTab('Recipe');
    const numIn = (label) => labelled(label, false)?.querySelector('input[type=number]');
    const setNumber = async (label, v) => {
      const el = numIn(label);
      if (!el) return false;
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await settle();
      return true;
    };

    check('J20.1 a bulk cold ferment can be set', !!numIn('Bulk cold ferment'), 'the field is there');
    const matGaugeVal = () => $$('#main .gauge-card')[0]?.querySelector('.gauge-value')?.textContent || '';
    const maturationBefore = matGaugeVal();

    await setNumber('Bulk cold ferment', 48);
    await setNumber('Balled cold proof', 18);

    check('J20.2 the balled phase renames itself once the ferment is split',
      !!labelled('Balled cold proof', false) && byKey('Cold proof')?.value === '18', 'reads "Balled cold proof" with stable key');
    check('J20.3 the same total cold time gives the same maturation',
      matGaugeVal() === maturationBefore,
      `${maturationBefore} -> ${matGaugeVal()}`);
    check('J20.4 the target is judged on the two together',
      /total/.test($$('#main .gauge-card')[0]?.querySelector('.gauge-sub')?.textContent || ''),
      $$('#main .gauge-card')[0]?.querySelector('.gauge-sub')?.textContent);

    await goTab('Protocol');
    const stepTitles = $$('#main .step .step-title').map((t) => t.textContent);
    const iVeil = stepTitles.findIndex((t) => /oil veil/i.test(t));
    const iBulk = stepTitles.findIndex((t) => /Bulk cold ferment/i.test(t));
    const iBall = stepTitles.findIndex((t) => /Ball on a dry counter/i.test(t));
    const iProof = stepTitles.findIndex((t) => /Balled cold proof|balls into the/i.test(t));
    check('J20.5 balling sits between the two cold phases',
      iVeil < iBulk && iBulk < iBall && iBall < iProof,
      `veil ${iVeil}, bulk ${iBulk}, ball ${iBall}, proof ${iProof}`);

    const when = (i) => $$('#main .step .step-time')[i]?.textContent || '';
    check('J20.6 the bulk ferment actually takes the time asked for',
      when(iBulk) !== when(iBall) && when(iBulk) !== '',
      `${when(iBulk)} -> ${when(iBall)}`);

    /* Back to one cold phase, and the protocol must read as it always did. */
    await goTab('Recipe');
    await setNumber('Bulk cold ferment', 0);
    await goTab('Protocol');
    const after = $$('#main .step .step-title').map((t) => t.textContent);
    const skipped = $$('#main .step').find((el) => /Bulk cold ferment/i.test(el.querySelector('.step-title')?.textContent || ''));
    check('J20.7 with no bulk phase the step drops out',
      !skipped || /SKIPPED/i.test(skipped.textContent),
      skipped ? 'shown as skipped' : 'not shown');

    /*
     * The step has to be live when it is in use, not merely present. It read
     * as skipped whatever the schedule said, which also left it impossible to
     * tick, and every check above still passed because they only looked at
     * order and timing.
     */
    await goTab('Recipe');
    await setNumber('Bulk cold ferment', 48);
    await goTab('Protocol');
    const bulkStep = $$('#main .step').find((el) => /Bulk cold ferment/i.test(el.querySelector('.step-title')?.textContent || ''));
    const bulkBadge = bulkStep?.querySelector('.pill')?.textContent || '';
    check('J20.9 the bulk step is live, not faded, when it is in use',
      !/SKIPPED/i.test(bulkBadge) && (bulkStep?.style.opacity || '1') === '1',
      `badge "${bulkBadge}", opacity ${bulkStep?.style.opacity || '1'}`);

    const countBefore = $('#progress-text')?.textContent;
    bulkStep?.querySelector('.step-check')?.click();
    await settle();
    check('J20.10 and can be ticked off like any other step',
      stored()?.current?.done?.includes('p3-bulk'),
      `progress ${countBefore} -> ${$('#progress-text')?.textContent}`);

    await goTab('Recipe');
    await setNumber('Bulk cold ferment', 0);
    await goTab('Recipe');
    check('J20.8 and balling runs straight into the cold proof',
      after.findIndex((t) => /Ball on a dry counter/i.test(t)) < after.findIndex((t) => /balls into the/i.test(t)),
      'order restored');
    await goTab('Recipe');

    /* ------------------------------- J18 -------------------------------- */
    /*
     * Tapping straight from one field to the next. This is the sequence that
     * used to throw the page: focusout fired, the screen was rebuilt, and the
     * field being tapped was destroyed before it could take focus, so focus
     * snapped back to the field just left and took the keyboard with it.
     *
     * Focus is asserted through node survival rather than activeElement. A
     * browser window without OS focus fires no focus events for a programmatic
     * focus() call, so the events are dispatched by hand here, and the thing
     * that matters is whether the tapped field is still the same node.
     */
    await goTab('Recipe');
    const nameOf = (el) => el?.closest?.('label')?.querySelector('.field-label')?.textContent || '(none)';
    const nums = () => $$('#main label.field input[type=number]');
    const from = nums()[0];
    const to = nums()[1];

    /*
     * Focus for real as well as dispatching the event. The app checks that the
     * field it is protecting is still the active element, so a synthetic
     * focusin on its own is correctly ignored.
     */
    from.focus();
    from.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    from.value = String(Number(from.value) + 1);
    from.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep();
    check('J18.1 a redraw is held off while a field has the keyboard',
      document.body.contains(from), `"${nameOf(from)}" survived its own keystroke`);

    const tapScrollY = window.scrollY;
    to.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    from.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    to.focus();
    to.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    to.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    to.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settleTap();
    await settle();

    check('J18.2 tapping a second field does not destroy it mid-tap',
      document.body.contains(to), `"${nameOf(to)}" is still the node that was tapped`);
    check('J18.3 and leaves the page where it was',
      Math.abs(window.scrollY - tapScrollY) < 2,
      `${Math.round(tapScrollY)} -> ${Math.round(window.scrollY)}`);

    /* Leaving for good must still refresh the screen. */
    to.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    check('J18.4 leaving the last field still redraws',
      cards().length > 0 && !$$('#main .note.bad').some((n) => /went wrong/.test(n.textContent)),
      `${cards().length} cards, redraw ${document.body.contains(to) ? 'did not happen' : 'happened'}`);

    /* ------------------------------- J21 -------------------------------- */
    /*
     * Opening an old run. A score says a bake was good; this says which bake
     * it was, and lets a picture of it sit alongside.
     */
    await goTab('Log');
    /*
     * Find the button, not a card that mentions bakes. The first attempt
     * matched the summary card headed "1 bake" and then looked inside it for a
     * button that was never there.
     */
    const openBtn = $$('#main button').find((b) => /Open the run/.test(b.textContent));
    check('J21.1 a filed bake can be opened', !!openBtn, openBtn ? 'has an Open the run button' : 'no bake filed to open');

    if (openBtn) {
      openBtn.click();
      await sleep();
      await settle();
      const opened = cards().find((c) => /Photographs/.test(c.textContent));
      check('J21.2 the run shows how it actually went',
        !!opened && /Planned/i.test(opened.textContent) && /Actual/i.test(opened.textContent),
        'planned against actual is shown');
      check('J21.3 and offers somewhere for photographs',
        !!opened && $$('button', opened).some((b) => /Add photograph|Add more/.test(b.textContent)),
        'an add control is there');
      check('J21.4 and says where photographs go and do not go',
        !!opened && /sync to your Google account/i.test(opened.textContent)
          && /not in the JSON export/i.test(opened.textContent),
        'they follow you between devices, and the export stays small');
      check('J21.5 the scores are still editable from the same place',
        !!opened && /Canotto height/.test(opened.textContent),
        'scoring is in the run view');
    }
    await goTab('Recipe');

    /* ------------------------------- J25 -------------------------------- */
    /*
     * A recipe crossing between two people. The file is the format meant to
     * travel, so opening one has to add it to the library rather than replace
     * the library with it, which is what the only way in used to do.
     */
    const j25Build = (document.querySelector('script[type=module]')?.src.match(/\?v=([0-9a-f]+)/) || [])[1];
    const j25Store = await import(`/src/lib/store.js?v=${j25Build}`);

    const mine = j25Store.load().recipes[0];
    const sent = j25Store.exportRecipeJSON({ ...mine, id: 'r-from-a-friend', name: 'Friend 75%', recipe: { ...mine.recipe, hydrationPct: 75 } });
    const had = j25Store.load().recipes.length;
    const opened = j25Store.openShared(sent);
    await settle();

    check('J25.1 a shared recipe file is recognised', opened.kind === 'recipe', `read as ${opened.kind}`);
    check('J25.2 and is added to the library rather than replacing it',
      j25Store.load().recipes.length === had + 1 && j25Store.load().recipes.some((r) => r.id === mine.id),
      `${had} before, ${j25Store.load().recipes.length} after, mine still here`);
    const landed = j25Store.load().recipes.find((r) => r.id === 'r-from-a-friend');
    check('J25.3 the dough and the protocol came with it',
      !!landed && landed.recipe.hydrationPct === 75 && !!landed.schedule.coldProofHours,
      landed ? `${landed.recipe.hydrationPct}% and a schedule` : 'not found');

    await goTab('Recipe');
    await openLibrary();
    check('J25.4 and it is on the Recipes screen, ready to load',
      $$('#main .item-title').some((t) => /Friend 75%/.test(t.textContent)),
      $$('#main .item-title').map((t) => t.textContent.trim()).join(', ').slice(0, 70));
    await closeLibrary();

    // Put the library back, so later journeys count what they expect.
    j25Store.deleteRecipe('r-from-a-friend');
    await settle();

    /* ------------------------------- J24 -------------------------------- */
    /*
     * Putting a filed bake right. Noticing a step was ticked an hour late, or
     * a dome temperature typed wrong, usually happens after filing, when the
     * table of what actually ran is in front of you.
     */
    await goTab('Log');
    const openRun = $$('#main button').find((b) => /Open the run/.test(b.textContent));
    if (openRun) { openRun.click(); await sleep(); await settle(); }

    const titleIn = $$('#main input[type=text]').find((i) => i.dataset.k === 'What this bake is called');
    if (titleIn) await typeInto(titleIn, 'Friday test bake');
    check('J24.1 a filed run can be renamed',
      stored().bakes[0]?.title === 'Friday test bake', stored().bakes[0]?.title || 'unchanged');

    const measured = $$('#main .field-label').filter((l) => /temperature|Humidity|cold hold|Bake time|Floor|Dome/i.test(l.textContent));
    check('J24.2 every measurement is offered, not a chosen few',
      measured.length >= 10, `${measured.length} measurement fields`);

    /*
     * Give the record several times to correct. The bake filed earlier in this
     * sweep carries one, which would make the ordering check below pass
     * without ever testing anything.
     */
    const j24Build = (document.querySelector('script[type=module]')?.src.match(/\?v=([0-9a-f]+)/) || [])[1];
    const j24Store = await import(`/src/lib/store.js?v=${j24Build}`);
    const bakeBefore = stored().bakes[0];
    const base = Date.parse('2026-09-18T09:00:00Z');
    j24Store.updateBake(bakeBefore.id, {
      doneAt: { 'p1-1': base, 'p1-3': base + 3600000, 'p1-4': base + 2 * 3600000 },
    });
    await settle();

    // Open the step list and correct a time, the way a late tick is fixed.
    const j24Fold = $$('#main details').find((d) => /Every step, as it happened/.test(d.textContent));
    if (j24Fold) { j24Fold.open = true; await settle(); }
    const stamps = $$('#main .step-log-edit input[type=datetime-local]');
    const recorded = Object.values(stored().bakes[0].doneAt || {}).filter(Number.isFinite).length;
    check('J24.3 every recorded time is correctable where it is shown',
      stamps.length === recorded && recorded >= 3, `${stamps.length} controls for ${recorded} recorded times`);

    if (stamps.length >= 2) {
      const asLocal = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      // The middle one, backwards past the step before it: the correction the
      // order refuses, now attempted on a bake filed rather than in progress.
      stamps[1].value = asLocal(base - 2 * 3600000);
      stamps[1].dispatchEvent(new Event('change', { bubbles: true }));
      await sleep();
      await settle();
    }
    const j24After = stored().bakes[0].doneAt;
    check('J24.4 and a correction that would run backwards is held, on a filed bake too',
      j24After['p1-3'] === base && j24After['p1-1'] === base,
      `${new Date(j24After['p1-3']).toISOString()} against ${new Date(base).toISOString()}`);

    check('J24.5 correcting a filed run does not create a second one',
      stored().bakes.length === 1 && stored().bakes[0].id === bakeBefore.id,
      `${stored().bakes.length} bakes`);

    /* ------------------------------- J22 -------------------------------- */
    /*
     * One run, photographed from end to end. A bake is a week long and is
     * pictured while it happens, so the pictures hang off the run rather than
     * off the record it becomes, and the run is the only place they are added.
     */
    const build = (document.querySelector('script[type=module]')?.src.match(/\?v=([0-9a-f]+)/) || [])[1];
    const store = await import(`/src/lib/store.js?v=${build}`);

    await goTab('Protocol');
    const runEnd = () => cards().find((c) => /How it came out/.test(c.textContent));
    check('J22.1 the run ends with somewhere for photographs',
      !!runEnd() && $$('button', runEnd()).some((b) => /Add photograph|Add more/.test(b.textContent)),
      'an add control closes the run');
    check('J22.2 and says they belong to the whole week, not the moment of filing',
      !!runEnd() && /at any point in the week/i.test(runEnd().textContent),
      'anything added at any point is filed with the bake');
    check('J22.3 judging and picturing the bake are the same act',
      !!runEnd() && /Canotto height/.test(runEnd().textContent)
        && $$('button', runEnd()).some((b) => /File this bake/.test(b.textContent)),
      'score, photographs and filing in one card');

    // Added through the store, because clicking the control opens a file
    // dialog the harness cannot answer. The bytes are absent on purpose: this
    // is also the placeholder shown for a picture that has not synced yet.
    store.addPhotoRecord({ id: 'qa-photo', bakeId: store.load().current.id, bytes: 1, addedAt: new Date().toISOString() });
    await settle();
    check('J22.4 a picture taken during the run shows on it',
      !!runEnd() && !!$$('.photo', runEnd()).length,
      `${$$('.photo', runEnd()).length} on the run`);

    const resetBtn = $$('button', runEnd()).find((b) => /Start a new run/.test(b.textContent));
    resetBtn?.click();
    await sleep();
    const dialog = document.querySelector('dialog.modal[open]');
    check('J22.5 and starting over warns it will take the photographs with it',
      !!dialog && /1 photograph/.test(dialog.textContent),
      dialog ? dialog.textContent.slice(0, 80) : 'no dialog');
    [...(dialog?.querySelectorAll('button') || [])].find((b) => /Cancel/.test(b.textContent))?.click();
    await settleTap();
    await settle();

    /* ------------------------------- J26 -------------------------------- */
    // Discard in #save-bar preserves active Protocol run; cancelling a dirty switch reverts <select>.
    await goTab('Recipe');
    const doneBeforeDiscard = [...(stored().current.done || [])];
    await typeInto(byKey('Salt'), '3.4');
    const discardBtn = $$('#save-bar button').find((b) => /Discard/.test(b.textContent));
    discardBtn?.click();
    await settle();
    check('J26.1 Discard in save-bar preserves active Protocol run',
      JSON.stringify(stored().current.done || []) === JSON.stringify(doneBeforeDiscard) && doneBeforeDiscard.length > 0,
      `done kept: ${doneBeforeDiscard.length} steps`);

    await typeInto(byKey('Salt'), '3.3');
    const sw26 = $('#main select.recipe-select');
    const curId26 = sw26.value;
    const altOpt = [...sw26.options].find((o) => o.value !== curId26);
    if (altOpt) {
      sw26.value = altOpt.value;
      sw26.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep();
      const cancelDlg = document.querySelector('dialog.modal[open]');
      check('J26.2 switching recipes while dirty prompts confirmation', !!cancelDlg, cancelDlg ? 'dialog shown' : 'NO DIALOG');
      [...(cancelDlg?.querySelectorAll('button') || [])].find((b) => /Cancel/.test(b.textContent))?.click();
      await settleTap();
      await settle();
      check('J26.3 cancelling switch keeps switcher synced to active recipe',
        $('#main select.recipe-select')?.value === curId26 && stored().current.recipeId === curId26,
        `select=${$('#main select.recipe-select')?.value}, active=${stored().current.recipeId}`);
    }
    $$('#save-bar button').find((b) => /Discard/.test(b.textContent))?.click();
    await settle();

    /*
     * The point of the redesign, checked rather than asserted: no other screen
     * records or scores a bake in progress. The log scores filed bakes, which
     * is editing history, and only when one is opened.
     */
    const elsewhere = [];
    for (const name of tabNames().filter((n) => n !== 'Protocol')) {
      await goTab(name);
      // A filed bake opened for editing is history being corrected, not a
      // second place to record the run, so close it before looking.
      const open = $$('#main button').find((b) => /^\s*(expand_less)?Close$/.test(b.textContent.trim()));
      if (open) { open.click(); await settle(); }
      const scoring = cards().some((c) => /Canotto height/.test(c.textContent));
      const adding = $$('#main button').some((b) => /Add photograph/.test(b.textContent));
      if (scoring || adding) elsewhere.push(`${name}${scoring ? ' scores' : ''}${adding ? ' takes photographs' : ''}`);
    }
    check('J22.6 and no other screen records the bake in progress',
      elsewhere.length === 0, elsewhere.join('; ') || 'the run is the only one');

    await goTab('Protocol');
    store.removePhotoRecord('qa-photo');
    await settle();
    await goTab('Log');

    /* ------------------------------- J11 -------------------------------- */
    const snapshot = stored();
    check('J11.1 state persisted', !!snapshot && snapshot.recipes.length >= 2 && snapshot.bakes.length === 1,
      `${snapshot?.recipes.length} recipes, ${snapshot?.bakes.length} bakes`);

    const broken = JSON.parse(JSON.stringify(snapshot));
    broken.current.schedule.roomTempC = -14.44;
    localStorage.setItem('canotto-lab/v1', JSON.stringify(broken));
    lines.push('     (reload required for J11.2, run canottoQAAfterReload() next)');

    return { passed, failed, lines };
  };

  /**
   * J14, which has to begin with the shipped protocol loaded, so it runs on a
   * fresh page rather than after the rest of the sweep.
   */
  window.canottoQAHouse = async function () {
    const out = [];
    const say = (id, ok, detail) => out.push(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${detail}`);
    const st = () => JSON.parse(localStorage.getItem('canotto-lab/v1') || 'null');
    const field = (n) => [...document.querySelectorAll('#main label.field')]
      .find((l) => l.querySelector('.field-label').textContent.trim() === n)?.querySelector('input');
    const bar = () => document.getElementById('save-bar');
    const barButton = (t) => [...bar().querySelectorAll('button')].find((b) => b.textContent.includes(t));
    const type = async (el, value) => {
      el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await settle();
      await Promise.resolve();
    };
    const savedRecipe = () => { const s = st(); return s.recipes.find((r) => r.id === s.current.recipeId); };

    // Something has to be written before there is anything to compare against.
    document.getElementById('unit-toggle').click();
    document.getElementById('unit-toggle').click();
    await Promise.resolve();

    say('J14.0 the shipped protocol is loaded', savedRecipe().origin === 'house', savedRecipe().name);
    say('J14.2a no bar until something changes', bar().hidden, 'bar hidden');

    await type(field('Inoculation'), '0.09');
    say('J14.1 editing does not touch the stored recipe', savedRecipe().recipe.baseYeastPct === 0.1, `stored ${savedRecipe().recipe.baseYeastPct}%, draft ${st().current.recipe.baseYeastPct}%`);
    say('J14.2 the bar names the recipe and offers a way out',
      !bar().hidden && bar().textContent.includes(savedRecipe().name) && !!barButton('Discard'),
      bar().textContent.replace(/\s+/g, ' ').trim());
    say('J14.5a it offers a copy rather than an overwrite', !!barButton('Save as a copy'), barButton('Save as a copy') ? 'Save as a copy' : 'plain Save');

    const houseId = savedRecipe().id;
    const before = st().recipes.length;
    barButton('Save as a copy').click();
    await Promise.resolve();
    const after = st();
    const house = after.recipes.find((r) => r.id === houseId);
    say('J14.5 saving on the shipped protocol copies it',
      after.recipes.length === before + 1 && after.current.recipeId !== houseId && house.recipe.baseYeastPct === 0.1,
      `${before} -> ${after.recipes.length}, house still ${house.recipe.baseYeastPct}%, working on "${savedRecipe().name}"`);
    say('J14.3 the copy holds the edit and the bar goes', savedRecipe().recipe.baseYeastPct === 0.09 && bar().hidden, `copy ${savedRecipe().recipe.baseYeastPct}%`);

    // A plain save on a recipe of one's own.
    await type(field('Inoculation'), '0.12');
    say('J14.3a a normal recipe saves in place', !!barButton('Save') && !barButton('Save as a copy'), 'plain Save offered');
    barButton('Save').click();
    await Promise.resolve();
    say('J14.3b saved', savedRecipe().recipe.baseYeastPct === 0.12 && bar().hidden, `stored ${savedRecipe().recipe.baseYeastPct}%`);

    // Discard.
    await type(field('Inoculation'), '0.30');
    barButton('Discard').click();
    await Promise.resolve();
    say('J14.4 discard puts the draft back', field('Inoculation').value === '0.12' && savedRecipe().recipe.baseYeastPct === 0.12, `field reads ${field('Inoculation').value}`);

    return out.join('\n');
  };

  /** J14.6, the rescue, which needs a damaged saved state and a reload. */
  window.canottoQARescueSetup = function () {
    localStorage.setItem('canotto-lab/v1', JSON.stringify({
      version: 1,
      recipes: [{
        id: 'house-canotto', name: 'Contemporary Canotto (first run)', origin: 'house',
        createdAt: '2026-09-01T00:00:00.000Z',
        recipe: { hydrationPct: 70, baseYeastPct: 0.11, saltPct: 2.8, oilPct: 0.9, balls: 8, ballWeight: 275, yeastType: 'idy', prefermentFlourPct: 100, prefermentHydrationPct: 45, flours: [{ id: 'caputo-cuoco', pct: 100, stage: 'blend' }] },
        schedule: { coldProofHours: 66, fridgeTempC: 2.8, roomTempC: 21.1, bigaRestHours: 3.75, bigaColdHours: 17, temperHours: 4 },
      }],
      bakes: [],
      current: { recipeId: 'house-canotto' },
    }));
    return 'seeded a house protocol edited in place; reload and run canottoQARescueCheck()';
  };

  /*
   * Running late, and the two ways out of it. Kept separate because it needs
   * the session put into a specific mid-bake state, and a reload to pick it up.
   */
  window.canottoQALateSetup = async function () {
    const st = JSON.parse(localStorage.getItem('canotto-lab/v1'));
    const { solveSchedule } = await import('/src/model/protocol.js');
    const sched = solveSchedule(st.current.schedule);
    const now = Date.now();
    // The cold proof starts now, two hours behind, because the mix ran long.
    const launchMs = now - sched.at['p4-1'] * 60000 - 120 * 60000;
    st.current.launchISO = new Date(launchMs - new Date(launchMs).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    st.current.done = ['p1-3', 'p1-4', 'p2-1', 'p4-1'];
    st.current.doneAt = {
      'p1-3': launchMs + sched.at['p1-3'] * 60000,
      'p1-4': launchMs + sched.at['p1-4'] * 60000,
      'p2-1': launchMs + sched.at['p2-1'] * 60000 + 28 * 60000,
      'p4-1': now,
    };
    localStorage.setItem('canotto-lab/v1', JSON.stringify(st));
    return 'set up; reload then run canottoQALateCheck()';
  };

  window.canottoQALateCheck = function () {
    const out = [];
    let ok = 0;
    let bad = 0;
    const check = (id, pass, detail = '') => {
      pass ? (ok += 1) : (bad += 1);
      out.push(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${detail}`);
    };
    const card = cards().find((c) => /Where you actually are/.test(c.textContent));
    const titles = () => $$('.choice-title', card).map((t) => t.textContent);
    const hours = (t) => {
      const h = Number((t.match(/(\d+)\s*h/) || [])[1] || 0);
      const m = Number((t.match(/(\d+)\s*m/) || [])[1] || 0);
      return h + m / 60;
    };

    check('J19.1 both ways out are offered', titles().length >= 2, titles().join(' / '));
    check('J19.2 one moves the launch', titles().some((t) => /^Move the launch/.test(t)), '');
    check('J19.3 one holds it and cuts a phase', titles().some((t) => /^Hold .* and cut/.test(t)), '');

    const picker = $$('select', card).find((s2) => s2.closest('label')?.textContent.includes('Take the time out of'));
    const names = picker ? [...picker.options].map((o) => o.text) : [];
    check('J19.4 only unfinished phases with one knob are offered',
      names.some((n) => /Cold proof/.test(n)) && !names.some((n) => /Mix & bench|Biga/.test(n)),
      names.join(', '));

    const cutTitle = titles().find((t) => /^Hold .* and cut/.test(t)) || '';
    const note = $$('.choice-note', card)[1]?.textContent || '';
    const shed = Number((note.match(/sheds ([\d.]+) MU/) || [])[1]);
    check('J19.5 the cut sheds less maturation than the delay added',
      shed > 0 && shed < 1.5, `cutting ${hours(cutTitle).toFixed(1)} h sheds ${shed} MU`);

    const before = JSON.parse(localStorage.getItem('canotto-lab/v1')).current.schedule.coldProofHours;
    const btn = $$('.choice button', card)[1];
    btn?.click();
    const after = JSON.parse(localStorage.getItem('canotto-lab/v1')).current.schedule.coldProofHours;
    check('J19.6 taking the cut shortens the phase',
      after < before && Math.abs((before - after) - hours(cutTitle)) < 0.2,
      `${before} h -> ${after} h`);

    const anchored = cards().find((c) => /Where you actually are/.test(c.textContent))?.textContent || '';
    check('J19.7 maturation is judged against the flour, not the plan',
      /this flour takes/.test(anchored), 'budget is the anchor');

    out.push(`${ok} passed, ${bad} failed`);
    return out.join('\n');
  };

  window.canottoQARescueCheck = function () {
    const s = JSON.parse(localStorage.getItem('canotto-lab/v1'));
    const house = s.recipes.find((r) => r.origin === 'house');
    const mine = s.recipes.find((r) => r.name === 'Contemporary Canotto (first run)');
    const ok = house && mine && house.recipe.baseYeastPct === 0.1 && mine.recipe.baseYeastPct === 0.11
      && mine.origin === 'user' && s.current.recipeId === mine.id;
    return `${ok ? 'PASS' : 'FAIL'}  J14.6 an edited shipped protocol is rescued  house back to ${house?.recipe.baseYeastPct}%, work kept as "${mine?.name}" at ${mine?.recipe.baseYeastPct}%, loaded ${s.recipes.find((r) => r.id === s.current.recipeId)?.name}`;
  };

  /** The half of J11 that needs a fresh load. */
  window.canottoQAAfterReload = function () {
    const room = [...document.querySelectorAll('#main label.field')]
      .find((l) => l.querySelector('.field-label').textContent.trim() === 'Room temperature')
      ?.querySelector('input');
    const ok = room && Math.abs(Number(room.value) - 70) < 1;
    return `${ok ? 'PASS' : 'FAIL'}  J11.2 impossible saved values repaired on load  room reads ${room?.value}`;
  };
})();
