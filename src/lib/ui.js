// Small DOM helpers. No framework: the app is a handful of screens that each
// re-render themselves, and a 60-line hyperscript is enough for that.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(4)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const icon = (name, cls = '') => h('span', { class: `msym ${cls}`, 'aria-hidden': 'true' }, name);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function card(title, subtitle, ...body) {
  return h(
    'section',
    { class: 'card' },
    title ? h('header', { class: 'card-head' }, h('h2', {}, title), subtitle ? h('p', { class: 'sub' }, subtitle) : null) : null,
    h('div', { class: 'card-body' }, ...body)
  );
}

/**
 * Labelled number input.
 *
 * A half-typed number is not a number, and the field must not fight the person
 * typing it. An empty box, a lone minus sign and "0." are all states on the way
 * to a value, so nothing is committed until the text parses. Callers used to
 * substitute a fallback for empty, which wrote that fallback straight back into
 * the box: clearing a field left a digit behind that could not be deleted, and
 * "0." could never become "0.05" because each keystroke round-tripped through
 * the model and came back as "0".
 *
 * `allowEmpty` is for fields where blank is a real value, such as a measurement
 * that was not taken. Those report null. Everywhere else, blank reports nothing
 * and the last good value stays in the model until something valid replaces it.
 *
 * Bounds are applied when the field is left, not per keystroke, so typing 7 on
 * the way to 70 is not clamped up to the minimum.
 */
export function numberField({ label, key, value, min, max, step = 1, suffix, onInput, hint, hintTone, id, allowEmpty = false }) {
  const commit = (raw, clamp) => {
    if (raw === '') {
      if (allowEmpty) onInput(null);
      return;
    }
    let n = Number(raw);
    if (!Number.isFinite(n)) return;
    if (clamp) {
      if (min !== undefined && min !== null) n = Math.max(Number(min), n);
      if (max !== undefined && max !== null) n = Math.min(Number(max), n);
    }
    onInput(n);
  };

  const input = h('input', {
    type: 'number',
    inputmode: Number(step) < 1 ? 'decimal' : 'numeric',
    value: value ?? '',
    min,
    max,
    step,
    id,
    dataset: { k: String(key || label) },
    onInput: (e) => commit(e.target.value, false),
    onChange: (e) => commit(e.target.value, true),
  });
  return h(
    'label',
    { class: 'field' },
    h('span', { class: 'field-label' }, label),
    h('span', { class: 'field-input' }, input, suffix ? h('span', { class: 'suffix' }, suffix) : null),
    hint ? h('span', { class: `hint${hintTone ? ` ${hintTone}` : ''}` }, hint) : null
  );
}

export function selectField({ label, key, value, options, onChange, hint, groups }) {
  const sel = h('select', { dataset: { k: String(key || label) }, onChange: (e) => onChange(e.target.value) });
  if (groups) {
    for (const g of groups) {
      const og = h('optgroup', { label: g.label });
      for (const o of g.options) og.appendChild(h('option', { value: o.value, selected: String(o.value) === String(value) }, o.label));
      sel.appendChild(og);
    }
  } else {
    for (const o of options) sel.appendChild(h('option', { value: o.value, selected: String(o.value) === String(value) }, o.label));
  }
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('span', { class: 'field-input' }, sel), hint ? h('span', { class: 'hint' }, hint) : null);
}

export function sliderField({ label, key, value, min, max, step = 1, onInput, format, hint }) {
  const formatted = (v) => (format ? format(v) : String(v));
  const out = h('output', {}, formatted(value));
  const input = h('input', {
    type: 'range',
    min,
    max,
    step,
    value,
    'aria-valuetext': formatted(value),
    dataset: { k: String(key || label) },
    onInput: (e) => {
      const n = Number(e.target.value);
      out.textContent = formatted(n);
      input.setAttribute('aria-valuetext', formatted(n));
      syncSlider(input);
      // Full DOM redraw is held off while draggingSlider is active; calling
      // onInput live lets in-place [data-live] readouts follow the thumb.
      onInput(n);
    },
    onChange: (e) => {
      const n = Number(e.target.value);
      out.textContent = formatted(n);
      input.setAttribute('aria-valuetext', formatted(n));
      syncSlider(input);
      onInput(n);
    },
  });
  syncSlider(input);
  return h(
    'label',
    { class: 'field slider' },
    h('span', { class: 'field-label' }, label, out),
    input,
    hint ? h('span', { class: 'hint' }, hint) : null
  );
}

function syncSlider(el) {
  el.style.setProperty('--attr-min', el.min || '0');
  el.style.setProperty('--attr-max', el.max || '100');
  el.style.setProperty('--control-value', el.value || '0');
}

export function textField({ label, value, onInput, placeholder, rows }) {
  const key = { k: String(label) };
  const input = rows
    ? h('textarea', { rows, placeholder, dataset: key, onInput: (e) => onInput(e.target.value) }, value || '')
    : h('input', { type: 'text', value: value || '', placeholder, dataset: key, onInput: (e) => onInput(e.target.value) });
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('span', { class: 'field-input' }, input));
}

export function chip(label, active, onClick) {
  return h('button', { class: `chip${active ? ' active' : ''}`, type: 'button', onClick }, label);
}

export function pill(text, tone = 'neutral') {
  return h('span', { class: `pill ${tone}` }, text);
}

export function stat(label, value, sub) {
  return h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value), sub ? h('span', { class: 'stat-sub' }, sub) : null);
}

export function note(tone, text) {
  return h('p', { class: `note ${tone}` }, text);
}

let toastTimer = null;
export function toast(message) {
  let el = $('#toast');
  if (!el) {
    el = h('div', { id: 'toast', class: 'toast' });
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

export function confirmDialog(message, onConfirm, confirmLabel = 'Confirm', { tone = 'danger', onCancel, cancelLabel = 'Cancel' } = {}) {
  const cancelBtn = h('button', { class: 'btn ghost', value: 'cancel', autofocus: true }, cancelLabel);
  const okBtn = h('button', { class: `btn ${tone === 'primary' ? '' : tone}`.trim(), value: 'confirm' }, confirmLabel);
  const dlg = h(
    'dialog',
    { class: 'modal', 'aria-label': 'Confirmation', closedby: 'any' },
    h(
      'form',
      { method: 'dialog', class: 'modal-form' },
      h('p', {}, message),
      h('div', { class: 'modal-actions' }, cancelBtn, okBtn)
    )
  );

  // Light-dismiss backdrop click fallback for browsers without `closedby`.
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dlg.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    dlg.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) dlg.close('cancel'); });
  }

  dlg.addEventListener('close', () => {
    const result = dlg.returnValue;
    dlg.returnValue = '';
    dlg.remove();
    if (result === 'confirm') onConfirm();
    else onCancel?.();
  });

  document.body.appendChild(dlg);
  dlg.showModal();
}

/** Format a minutes-from-launch offset against a launch Date. */
export function clockAt(launchDate, offsetMin) {
  return new Date(launchDate.getTime() + offsetMin * 60000);
}

export function fmtClock(d) {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function fmtDay(d) {
  return d.toLocaleDateString([], { weekday: 'short' });
}

export function fmtDateTime(d) {
  return `${fmtDay(d)} ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${fmtClock(d)}`;
}
