// Recipe: pick or create a dough, tune its formula and timing, and read the weights.
//
// Everything on this screen mutates the working draft directly (one source of
// truth, no preview-vs-live split). Saved recipes stay untouched until Save in
// the bottom bar, and switching away while dirty or mid-run asks first.

import { h, card, numberField, selectField, sliderField, textField, pill, stat, toast, icon, confirmDialog } from '../lib/ui.js?v=f78b6251';
import { update, editCurrent, addRecipe, deleteRecipe, activateRecipe, isDirty, hasActiveRun, photosForBake, download, exportRecipesJSON, exportRecipeJSON } from '../lib/store.js?v=f78b6251';
import { ingredientRows, YEAST_LABEL, effectiveYeastPct, convertYeast, computeRecipe } from '../model/dough.js?v=f78b6251';
import { floursByCountry, blendStats, blendLabel, hydrationRangeForBlend, maturationCeilingForW } from '../model/flours.js?v=f78b6251';
import { scheduleStages } from '../model/protocol.js?v=f78b6251';
import { fermentUnits, maturationUnits, stageBreakdown, yeastForFU, doughTempFrom, doughTempVerdict, frictionFrom } from '../model/ferment.js?v=f78b6251';
import { suggestPlan, reviewPlan, coldProofVerdict, fermentVerdict, referenceFor } from '../model/advisor.js?v=f78b6251';
import { recipeFromBlend, deriveRecipe, recipeRating } from '../model/recipes.js?v=f78b6251';
import { fmtGrams, fmtTemp, fmtTempDelta, fmtDuration, round } from '../model/units.js?v=f78b6251';
import { recipeLink, copyText } from '../lib/share.js?v=f78b6251';
import { openSharedButton } from './open-ui.js?v=f78b6251';
import { findMixer, mixerLabel } from '../model/equipment.js?v=f78b6251';
import { tempField, tempDeltaField, ratingBadge, stars } from './common.js?v=f78b6251';
import { go, registerLivePatch } from '../app.js?v=f78b6251';

const setRecipe = (patch) => editCurrent((c) => Object.assign(c.recipe, patch));
const setSchedule = (patch) => editCurrent((c) => Object.assign(c.schedule, patch));

const YEAST_SHORT = { idy: 'IDY', ady: 'ADY', fresh: 'Fresh' };

export default function renderRecipe(ctx) {
  if (ctx.s.ui?.creating) {
    registerLivePatch(null);
    return [createCard(ctx)];
  }
  registerLivePatch(patchRecipeLive);
  return [
    recipeBar(ctx),
    h(
      'div',
      { class: 'recipe-layout' },
      h('div', { class: 'recipe-editor' }, doughCard(ctx), fermentCard(ctx)),
      h(
        'div',
        { class: 'recipe-side' },
        weighCard(ctx),
        h(
          'div',
          { class: 'recipe-next' },
          h('button', { class: 'btn', onClick: () => go('protocol') }, icon('checklist'), 'Open protocol')
        )
      )
    ),
  ];
}

function recipeFileName(r) {
  return `${(r.name || 'recipe').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.json`;
}

const flourGroups = () =>
  floursByCountry().map((g) => ({
    label: g.label,
    options: g.list.map((f) => ({ value: f.id, label: `${f.brand} ${f.name}${f.w ? ` · W ${f.w}` : ''}` })),
  }));

/** Snapshot representing a recipe, using the live draft when it is the active one. */
function liveSnapshot(ctx, r) {
  if (r.id !== ctx.s.current.recipeId) return r;
  return {
    ...r,
    name: ctx.s.current.title || r.name,
    recipe: JSON.parse(JSON.stringify(ctx.s.current.recipe)),
    schedule: JSON.parse(JSON.stringify(ctx.s.current.schedule)),
  };
}

/**
 * Protect unsaved recipe edits and active Protocol progress before switching
 * away to another recipe.
 */
function guardSwitch(s, onProceed, opts) {
  const { onCancel, actionLabel = 'Switch recipe' } = opts || {};
  const dirty = isDirty(s);
  const running = hasActiveRun(s);
  if (!dirty && !running) {
    onProceed();
    return;
  }
  const bits = [];
  if (dirty) bits.push('your unsaved recipe changes');
  if (running) {
    const shots = photosForBake(s, s.current.id).length;
    bits.push(shots
      ? `your active Protocol run (including ${shots} photograph${shots === 1 ? '' : 's'})`
      : 'your active Protocol run');
  }
  confirmDialog(
    `Switching recipes will clear ${bits.join(' and ')}. Save or file first if you want to keep it.`,
    onProceed,
    actionLabel,
    { tone: 'danger', onCancel }
  );
}

/** Total hours across all scheduled phases, for the schedule summary. */
function totalScheduleHours(S) {
  const bench = (S.finalMixMin + S.benchRest1Min + S.benchRest2Min + 5 + S.oilRestMin + S.ballingMin) / 60;
  return (S.bigaRestHours || 0) + (S.bigaColdHours || 0) + bench + (S.bulkColdHours || 0) + (S.coldProofHours || 0) + (S.temperHours || 0);
}

/** Shared fermentation + maturation calculations used by both initial render and live patching. */
function analyzeFerment(ctx) {
  const { s, S, c } = ctx;
  const r = s.current.recipe;
  const stages = scheduleStages(S, r);
  const fu = fermentUnits(stages, ctx.model);
  const mu = maturationUnits(stages, ctx.model);
  const baseIdy = convertYeast(r.baseYeastPct, r.yeastType || 'idy', 'idy');
  const effIdy = convertYeast(effectiveYeastPct(r), r.yeastType || 'idy', 'idy');
  const reference = referenceFor(s, ctx.model);
  const review = reviewPlan({ blend: c.blend, stages, schedule: S, recipe: r, idyPct: baseIdy, reference, model: ctx.model });
  const win = review.window;
  const mVerdict = coldProofVerdict(win);
  const needIdy = yeastForFU(fu, { refYeastPct: reference.yeastPct, refFU: reference.fu });
  const needDisplay = Number.isFinite(needIdy) ? convertYeast(needIdy, 'idy', r.yeastType || 'idy') : NaN;
  const baseLoad = Number.isFinite(needIdy) && needIdy > 0 ? baseIdy / needIdy : NaN;
  const effLoad = Number.isFinite(needIdy) && needIdy > 0 ? effIdy / needIdy : NaN;
  const fVerdict = fermentVerdict(baseLoad);
  return { stages, fu, mu, baseIdy, effIdy, reference, review, win, mVerdict, needIdy, needDisplay, baseLoad, effLoad, fVerdict };
}

/* ----------------------------- live in-place patch ---------------------- */

function patchZone(name, nodes) {
  const host = document.querySelector(`#main [data-live="${name}"]`);
  if (!host) return;
  const frag = document.createDocumentFragment();
  for (const n of [nodes].flat()) {
    if (n !== null && n !== undefined && n !== false) {
      frag.appendChild(n instanceof Node ? n : document.createTextNode(String(n)));
    }
  }
  host.replaceChildren(frag);
}

/**
 * Update derived readouts in place while the user types in a numeric field or
 * drags the hydration slider, so gauges and weights stay live without ever
 * destroying the focused control.
 */
function patchRecipeLive(ctx) {
  if (ctx.s.ui?.creating) return;
  const a = analyzeFerment(ctx);
  patchZone('dirty-badge', dirtyBadge(ctx.s));
  patchZone('flour-meta', flourMetaLine(ctx.c.blend));
  patchZone('blend-status', !ctx.c.blend.valid ? pill(`Shares total ${ctx.c.blend.total}%`, 'warn') : null);
  patchZone('flour-bridge', flourBridge(ctx, a));
  patchZone('batch-summary', batchSummaryLine(ctx.c));
  patchZone('dough-warnings', ctx.c.warnings.map((w) => h('p', { class: 'note warn' }, w)));
  patchZone('schedule-total', `· ${fmtDuration(totalScheduleHours(ctx.S))} total`);
  patchZone('bulk-note', bulkSplitNote(ctx.S));
  patchZone('yeast-note', yeastFreezeNote(ctx.s.current.recipe));
  patchZone('gauges', gaugeGrid(ctx, a));
  patchZone('phase-table', phaseTableBody(ctx, a));
  patchZone('weigh', weighContents(ctx));
  patchZone('mix-water-out', mixWaterOutputs(ctx));
}

/* ------------------------------ recipe bar ------------------------------ */

function dirtyBadge(s) {
  return isDirty(s) ? pill('Unsaved', 'warn') : null;
}

function recipeBar(ctx) {
  const { s, u } = ctx;
  const active = s.recipes.find((r) => r.id === s.current.recipeId) || s.recipes[0];
  const isHouse = active?.origin === 'house';
  const renaming = Boolean(s.ui?.renaming);
  const libraryOpen = Boolean(s.ui?.libraryOpen);

  const switcher = h(
    'select',
    {
      class: 'recipe-select',
      'aria-label': 'Active recipe',
      dataset: { k: 'Active recipe' },
      onChange: (e) => {
        const nextId = e.target.value;
        if (nextId === s.current.recipeId) return;
        const target = s.recipes.find((r) => r.id === nextId);
        if (!target) return;
        // Revert visually immediately until confirmed so Cancel never desyncs.
        e.target.value = s.current.recipeId;
        guardSwitch(
          s,
          () => {
            activateRecipe(nextId);
            update((st) => { st.ui = { ...(st.ui || {}), renaming: false, autoFitOpen: false }; });
            toast(`${target.name} loaded`);
          },
          { onCancel: () => { e.target.value = s.current.recipeId; } }
        );
      },
    },
    ...s.recipes.map((r) => {
      const rating = recipeRating(r.id, s.bakes);
      const isCur = r.id === s.current.recipeId;
      const suffix = [
        r.origin === 'house' && !/\(house\)/i.test(r.name) ? 'House' : null,
        rating.average ? `${rating.average.toFixed(1)}★` : null,
      ].filter(Boolean).join(' · ');
      const label = isCur ? (s.current.title || r.name) : r.name;
      return h('option', { value: r.id, selected: isCur }, suffix ? `${label} (${suffix})` : label);
    })
  );

  const renameInput = h('input', {
    type: 'text',
    class: 'recipe-rename-input',
    value: s.current.title || '',
    placeholder: 'Recipe name',
    'aria-label': 'Recipe name',
    dataset: { k: 'Recipe name' },
    onInput: (e) => editCurrent((cc) => { cc.title = e.target.value; }),
  });

  const primaryControl = renaming
    ? h(
        'div',
        { class: 'recipe-rename-wrap' },
        renameInput,
        h('button', {
          class: 'btn tonal small',
          type: 'button',
          onClick: () => update((st) => { st.ui = { ...(st.ui || {}), renaming: false }; }),
        }, icon('check'), 'Done')
      )
    : h('div', { class: 'recipe-select-wrap' }, switcher, h('span', { dataset: { live: 'dirty-badge' } }, dirtyBadge(s)));

  return h(
    'section',
    { class: 'card recipe-bar' },
    h(
      'div',
      { class: 'card-body' },
      h(
        'div',
        { class: 'recipe-bar-row' },
        primaryControl,
        h(
          'div',
          { class: 'recipe-bar-actions' },
          !renaming
            ? h('button', {
                class: 'btn ghost small',
                type: 'button',
                title: 'Rename recipe',
                onClick: () => {
                  update((st) => { st.ui = { ...(st.ui || {}), renaming: true }; });
                  requestAnimationFrame(() => document.querySelector('#main .recipe-rename-input')?.focus());
                },
              }, icon('edit'), 'Rename')
            : null,
          h('button', {
            class: 'btn small',
            type: 'button',
            onClick: () => update((st) => { st.ui = { ...(st.ui || {}), creating: true, draft: null, renaming: false, autoFitOpen: false }; }),
          }, icon('add'), 'New'),
          h('button', {
            class: `btn ghost small${libraryOpen ? ' active-toggle' : ''}`,
            type: 'button',
            'aria-expanded': String(libraryOpen),
            onClick: () => update((st) => { st.ui = { ...(st.ui || {}), libraryOpen: !st.ui?.libraryOpen }; }),
          }, icon(libraryOpen ? 'expand_less' : 'menu_book'), `Library (${s.recipes.length})`)
        )
      ),
      renaming && isHouse
        ? h('p', { class: 'hint', style: { margin: 0 } }, 'The house protocol stays untouched — saving creates a copy under this new name.')
        : null,
      libraryOpen ? libraryDrawer(ctx, u) : null
    )
  );
}

function libraryDrawer(ctx, u) {
  const { s } = ctx;
  return h(
    'div',
    { class: 'library-drawer' },
    h(
      'div',
      { class: 'row tight' },
      openSharedButton('Open shared file'),
      h('button', { class: 'btn ghost small', type: 'button', onClick: () => download('canotto-recipes.json', exportRecipesJSON()) }, icon('download'), 'Download all')
    ),
    h('div', { class: 'list' }, ...s.recipes.map((r) => recipeRow(ctx, r, u)))
  );
}

function recipeRow(ctx, r, u) {
  const { s } = ctx;
  const isActive = r.id === s.current.recipeId;
  const isHouse = r.origin === 'house';
  const rating = recipeRating(r.id, s.bakes);
  const shown = liveSnapshot(ctx, r);
  const c = computeRecipe(shown.recipe);

  return h(
    'div',
    { class: `item${isActive ? ' active' : ''}` },
    h(
      'div',
      { class: 'item-head' },
      h(
        'div',
        {},
        h('div', { class: 'item-title' }, shown.name),
        h('div', { class: 'item-sub' }, `${c.flourLabel}${c.blend.w ? ` · W ${c.blend.w}` : ''}`)
      ),
      h(
        'div',
        { style: { textAlign: 'right' } },
        isActive ? pill('Loaded', 'accent') : ratingBadge(rating),
        rating.average ? h('div', {}, stars(rating.average)) : null
      )
    ),
    h(
      'div',
      { class: 'item-sub' },
      `${shown.recipe.hydrationPct}% hydration · ${shown.recipe.baseYeastPct}% ${(shown.recipe.yeastType || 'idy').toUpperCase()} · ${fmtDuration((shown.schedule.bulkColdHours || 0) + shown.schedule.coldProofHours)} cold at ${fmtTemp(shown.schedule.fridgeTempC, u)} · ${shown.recipe.balls} × ${shown.recipe.ballWeight} g`
    ),
    isHouse ? h('div', {}, pill('House reference', 'neutral')) : null,
    h(
      'div',
      { class: 'item-actions' },
      !isActive
        ? h('button', {
            class: 'btn small',
            type: 'button',
            onClick: () => guardSwitch(s, () => {
              activateRecipe(r.id);
              update((st) => { st.ui = { ...(st.ui || {}), libraryOpen: false, renaming: false, autoFitOpen: false }; });
              toast(`${r.name} loaded`);
            }),
          }, icon('play_arrow'), 'Load')
        : null,
      h('button', { class: 'btn ghost small', type: 'button', onClick: () => duplicate(ctx, r) }, icon('content_copy'), 'Duplicate'),
      h('button', { class: 'btn ghost small', type: 'button', onClick: () => download(recipeFileName(shown), exportRecipeJSON(shown)) }, icon('download'), 'Save file'),
      h('button', {
        class: 'btn ghost small',
        type: 'button',
        onClick: async () => {
          const ok = await copyText(recipeLink(shown));
          toast(ok ? 'Link copied' : 'Could not copy');
        },
      }, icon('link'), 'Copy link'),
      !isHouse
        ? h('button', {
            class: 'btn ghost small',
            type: 'button',
            onClick: () => confirmDialog(
              `Delete "${r.name}"? Bakes logged against it are kept.`,
              () => { deleteRecipe(r.id); toast('Deleted'); },
              'Delete'
            ),
          }, icon('delete'), 'Delete')
        : null
    )
  );
}

function duplicate(ctx, source) {
  const base = source || ctx.s.recipes.find((r) => r.id === ctx.s.current.recipeId);
  if (!base) return;
  const isActive = base.id === ctx.s.current.recipeId;

  const runDuplicate = () => {
    const copy = deriveRecipe(base, { name: `${isActive ? (ctx.s.current.title || base.name) : base.name} v2` });
    if (isActive) {
      copy.recipe = JSON.parse(JSON.stringify(ctx.s.current.recipe));
      copy.schedule = JSON.parse(JSON.stringify(ctx.s.current.schedule));
    }
    addRecipe(copy);
    // Keep any active run when duplicating the recipe you are already running.
    activateRecipe(copy.id, { resetRun: !isActive });
    update((st) => { st.ui = { ...(st.ui || {}), libraryOpen: false, renaming: true, autoFitOpen: false }; });
    toast('Duplicated and loaded. Name it or tweak anything.');
  };

  if (isActive) runDuplicate();
  else guardSwitch(ctx.s, runDuplicate, { actionLabel: 'Duplicate & load' });
}

/* ------------------------------ new recipe ------------------------------ */

function blank(s) {
  return {
    name: '',
    flours: [{ id: 'caputo-nuvola-super', pct: 100, stage: 'blend' }],
    balls: s.current.recipe.balls,
    ballWeight: s.current.recipe.ballWeight,
    fridgeTempC: s.current.schedule.fridgeTempC,
    roomTempC: s.current.schedule.roomTempC,
  };
}

function draft(s) {
  if (!s.ui) s.ui = {};
  if (!s.ui.draft) s.ui.draft = blank(s);
  return s.ui.draft;
}

function createCard(ctx) {
  const { s, u } = ctx;
  const d = draft(s);
  const blend = blendStats(d.flours);
  const reference = referenceFor(s, ctx.model);
  const plan = suggestPlan(blend, {
    flours: d.flours,
    roomTempC: d.roomTempC,
    fridgeTempC: d.fridgeTempC,
    benchTempC: d.roomTempC,
    reference,
    model: ctx.model,
  });
  const setDraft = (patch) => update((st) => Object.assign(draft(st), patch));
  const multi = d.flours.length > 1;

  const flourRows = d.flours.map((entry, i) =>
    h(
      'div',
      { class: 'row tight flour-row', style: { alignItems: 'flex-end' } },
      h('div', { style: { flex: '1 1 200px' } }, selectField({
        label: i === 0 ? 'Flour' : `Flour ${i + 1}`,
        value: entry.id,
        groups: flourGroups(),
        onChange: (v) => update((st) => { draft(st).flours[i].id = v; }),
      })),
      multi
        ? h('div', { style: { flex: '0 0 88px' } }, numberField({
            label: 'Share', value: entry.pct, min: 0, max: 100, suffix: '%',
            onInput: (v) => update((st) => { draft(st).flours[i].pct = v; }),
          }))
        : null,
      multi
        ? h('div', { style: { flex: '0 0 auto' } }, h('button', {
            class: 'btn ghost small',
            type: 'button',
            'aria-label': 'Remove flour',
            onClick: () => update((st) => {
              const list = draft(st).flours;
              list.splice(i, 1);
              if (list.length === 1) list[0].pct = 100;
            }),
          }, icon('close')))
        : null
    )
  );

  return card(
    'New recipe',
    'Pick your flour and kitchen temperatures. Everything below is solved from them, and every number stays editable afterwards.',

    h('h3', { class: 'section-label' }, '1. Name & flour'),
    textField({
      label: 'Recipe name',
      value: d.name,
      placeholder: `${blendLabel(d.flours)}, ${Math.round(plan.totalHours)} h`,
      onInput: (v) => setDraft({ name: v }),
    }),
    ...flourRows,
    h(
      'div',
      { class: 'row tight' },
      h('button', {
        class: 'btn ghost small',
        type: 'button',
        onClick: () => update((st) => {
          const list = draft(st).flours;
          if (list.length === 1 && list[0].pct === 100) list[0].pct = 90;
          list.push({ id: 'caputo-semola', pct: 10, stage: 'blend' });
        }),
      }, icon('add'), 'Blend another flour'),
      !blend.valid ? pill(`Shares total ${blend.total}%`, 'warn') : null
    ),

    h('h3', { class: 'section-label' }, '2. Batch & kitchen'),
    h(
      'div',
      { class: 'row row-2' },
      numberField({ label: 'Dough balls', value: d.balls, min: 1, max: 60, onInput: (v) => setDraft({ balls: v }) }),
      numberField({ label: 'Ball weight', value: d.ballWeight, min: 100, max: 500, step: 5, suffix: 'g', onInput: (v) => setDraft({ ballWeight: v }) })
    ),
    h(
      'div',
      { class: 'row row-2' },
      tempField({ label: 'Cold ferment temperature', valueC: d.fridgeTempC, unit: u, step: 1, hint: 'Whatever your fridge holds', onChange: (v) => setDraft({ fridgeTempC: v }) }),
      tempField({ label: 'Room temperature', valueC: d.roomTempC, unit: u, step: 1, hint: 'Where the biga rests and balls temper', onChange: (v) => setDraft({ roomTempC: v }) })
    ),

    h('h3', { class: 'section-label' }, '3. Starting plan'),
    h(
      'div',
      { class: 'stats' },
      stat('Strength', blend.w ? `W ${blend.w}` : '—', blend.estimated ? 'estimated' : 'published'),
      stat('Hydration', `${plan.hydration ? plan.hydration.recommended : 70}%`, plan.hydration ? `${plan.hydration.low}–${plan.hydration.high}% guide` : ''),
      stat('Inoculation', `${plan.idyPct.toFixed(3)}%`, 'instant dry'),
      stat('Cold proof', fmtDuration(plan.schedule.coldProofHours), `at ${fmtTemp(d.fridgeTempC, u)}`)
    ),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Phase'), h('th', { class: 'num' }, 'Hours'), h('th', { class: 'num' }, 'Temp'))),
        h('tbody', {}, ...plan.stages.filter((st) => st.hours > 0).map((st) =>
          h('tr', {}, h('td', {}, st.name), h('td', { class: 'num' }, fmtDuration(st.hours)), h('td', { class: 'num' }, fmtTemp(st.tempC, u)))
        ))
      )
    ),

    h(
      'div',
      { class: 'row tight' },
      h('button', { class: 'btn', type: 'button', onClick: () => create(ctx, d, reference) }, icon('check'), 'Create recipe'),
      h('button', { class: 'btn ghost', type: 'button', onClick: () => update((st) => { st.ui.creating = false; st.ui.draft = null; }) }, 'Cancel')
    )
  );
}

function create(ctx, d, reference) {
  const blend = blendStats(d.flours);
  if (!blend.valid) {
    toast('Flour shares need to add up to 100%');
    return;
  }
  const finish = () => {
    const recipe = recipeFromBlend(d.flours, {
      name: d.name.trim() || undefined,
      balls: d.balls,
      ballWeight: d.ballWeight,
      frozenBalls: 0,
      roomTempC: d.roomTempC,
      fridgeTempC: d.fridgeTempC,
      benchTempC: d.roomTempC,
      reference,
      model: ctx.model,
      origin: 'user',
    });
    addRecipe(recipe);
    activateRecipe(recipe.id);
    update((st) => { st.ui.creating = false; st.ui.draft = null; st.ui.libraryOpen = false; });
    toast(`${recipe.name} created and loaded.`);
  };
  guardSwitch(ctx.s, finish, { actionLabel: 'Create & load' });
}

/* ------------------------- Card 1: Dough & Batch ------------------------ */

function flourMetaLine(blend) {
  if (!blend.w) return null;
  const ceiling = maturationCeilingForW(blend.w);
  const src = blend.estimated ? 'estimated' : 'published';
  return h('p', { class: 'hint flour-meta' }, `Strength W ${blend.w} (${src}) · ~${ceiling} MU maturation ceiling`);
}

function flourBridge(ctx, a) {
  if (!a.win || a.mVerdict.key === 'on') return null;
  return h(
    'div',
    { class: 'flour-bridge' },
    pill(`Schedule is ${a.mVerdict.label.toLowerCase()} for W ${ctx.c.blend.w}`, a.mVerdict.tone),
    h('button', {
      class: 'link-btn',
      type: 'button',
      onClick: () => document.getElementById('ferment-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    }, 'Adjust in Schedule ↓')
  );
}

function batchSummaryLine(c) {
  const r = c.recipe;
  const split = r.frozenBalls > 0 ? ` · ${c.freshBalls} fresh, ${r.frozenBalls} frozen` : '';
  return `${fmtGrams(c.totalDough)} total dough · ${r.balls} × ${r.ballWeight} g${split}`;
}

function doughCard(ctx) {
  const { s, c } = ctx;
  const r = s.current.recipe;
  const a = analyzeFerment(ctx);
  const hyd = hydrationRangeForBlend(c.blend, r.flours, 2);
  const multi = r.flours.length > 1;

  const flourRows = r.flours.map((entry, i) =>
    h(
      'div',
      { class: 'row tight flour-row', style: { alignItems: 'flex-end' } },
      h('div', { style: { flex: '1 1 200px' } }, selectField({
        label: i === 0 ? 'Flour' : `Flour ${i + 1}`,
        value: entry.id,
        groups: flourGroups(),
        onChange: (v) => editCurrent((cc) => { cc.recipe.flours[i].id = v; }),
      })),
      multi
        ? h('div', { style: { flex: '0 0 88px' } }, numberField({
            label: 'Share', value: entry.pct, min: 0, max: 100, suffix: '%',
            onInput: (v) => editCurrent((cc) => { cc.recipe.flours[i].pct = v; }),
          }))
        : null,
      multi
        ? h('div', { style: { flex: '0 0 auto' } }, h('button', {
            class: 'btn ghost small',
            type: 'button',
            'aria-label': 'Remove flour',
            onClick: () => editCurrent((cc) => {
              cc.recipe.flours.splice(i, 1);
              if (cc.recipe.flours.length === 1) cc.recipe.flours[0].pct = 100;
            }),
          }, icon('close')))
        : null
    )
  );

  return card(
    'Dough & Batch',
    'Flour, batch size, and baker’s percentages against total flour.',
    ...flourRows,
    h('div', { dataset: { live: 'flour-meta' } }, flourMetaLine(c.blend)),
    h(
      'div',
      { class: 'row tight' },
      h('button', {
        class: 'btn ghost small',
        type: 'button',
        onClick: () => editCurrent((cc) => {
          if (cc.recipe.flours.length === 1 && cc.recipe.flours[0].pct === 100) cc.recipe.flours[0].pct = 90;
          cc.recipe.flours.push({ id: 'caputo-semola', pct: 10, stage: 'blend' });
        }),
      }, icon('add'), 'Blend another flour'),
      h('span', { dataset: { live: 'blend-status' } }, !c.blend.valid ? pill(`Shares total ${c.blend.total}%`, 'warn') : null)
    ),
    h('div', { dataset: { live: 'flour-bridge' } }, flourBridge(ctx, a)),

    h(
      'div',
      { class: 'row row-2' },
      numberField({
        label: 'Dough balls',
        value: r.balls,
        min: 1,
        max: 60,
        onInput: (v) => setRecipe({ balls: v, frozenBalls: Math.min(r.frozenBalls || 0, v) }),
      }),
      numberField({
        label: 'Ball weight',
        value: r.ballWeight,
        min: 100,
        max: 500,
        step: 5,
        suffix: 'g',
        onInput: (v) => setRecipe({ ballWeight: v }),
      })
    ),
    h('p', { class: 'hint batch-summary', dataset: { live: 'batch-summary' } }, batchSummaryLine(c)),

    sliderField({
      label: 'Hydration',
      value: r.hydrationPct,
      min: 55,
      max: 85,
      step: 0.5,
      format: (v) => `${v}%`,
      hint: hyd ? `Guide for this flour: ${hyd.low}–${hyd.high}%` : undefined,
      onInput: (v) => setRecipe({ hydrationPct: v }),
    }),
    h(
      'div',
      { class: 'row row-2' },
      numberField({ label: 'Salt', value: r.saltPct, min: 0, max: 5, step: 0.1, suffix: '%', onInput: (v) => setRecipe({ saltPct: v }) })
    ),

    h('div', { class: 'live-stack', dataset: { live: 'dough-warnings' } }, ...c.warnings.map((w) => h('p', { class: 'note warn' }, w))),

    h(
      'details',
      { class: 'foldout', dataset: { foldout: 'dough-advanced' } },
      h('summary', {}, 'Biga & advanced'),
      h(
        'div',
        { class: 'row row-2' },
        numberField({ label: 'Biga flour', value: r.prefermentFlourPct, min: 10, max: 100, step: 5, suffix: '%', hint: 'Share of total flour in the biga', onInput: (v) => setRecipe({ prefermentFlourPct: v }) }),
        numberField({ label: 'Biga hydration', value: r.prefermentHydrationPct, min: 35, max: 60, step: 1, suffix: '%', hint: 'Traditionally 44–45%', onInput: (v) => setRecipe({ prefermentHydrationPct: v }) })
      ),
      h(
        'div',
        { class: 'row row-3', style: { marginTop: '10px' } },
        numberField({ label: 'Olive oil', value: r.oilPct, min: 0, max: 5, step: 0.1, suffix: '%', hint: '0 = oil containers as needed', onInput: (v) => setRecipe({ oilPct: v }) }),
        numberField({ label: 'For the freezer', value: r.frozenBalls, min: 0, max: r.balls, hint: '0 for an all-fresh batch', onInput: (v) => setRecipe({ frozenBalls: Math.min(v, r.balls) }) }),
        numberField({
          label: 'Freeze buffer',
          value: r.freezeBufferPct,
          min: 0,
          max: r.yeastType === 'fresh' ? 0.6 : 0.25,
          step: 0.005,
          suffix: '%',
          hint: 'Only applied when freezing balls',
          onInput: (v) => setRecipe({ freezeBufferPct: v }),
        })
      )
    )
  );
}

/* ------------------- Card 2: Fermentation & Schedule -------------------- */

function bulkSplitNote(S) {
  if (!(S.bulkColdHours > 0)) return null;
  const total = (S.bulkColdHours || 0) + (S.coldProofHours || 0);
  return h(
    'p',
    { class: 'hint', style: { margin: 0 } },
    `${fmtDuration(S.bulkColdHours)} in bulk + ${fmtDuration(S.coldProofHours)} balled = ${fmtDuration(total)} cold total. Maturation counts both together; note that a larger undivided bulk cools slightly more slowly in the fridge, giving a modest early boost.`
  );
}

function yeastFreezeNote(r) {
  if (!(r.frozenBalls > 0) || !(r.freezeBufferPct > 0)) return null;
  const eff = effectiveYeastPct(r);
  const tag = YEAST_SHORT[r.yeastType || 'idy'] || 'IDY';
  return h(
    'p',
    { class: 'hint', style: { margin: 0 } },
    `${round(r.baseYeastPct, 3)}% base + ${round(r.freezeBufferPct, 3)}% freeze buffer = ${round(eff, 3)}% ${tag} weighed into the shared biga.`
  );
}

function fermentCard(ctx) {
  const { s, u, S } = ctx;
  const r = s.current.recipe;
  const a = analyzeFerment(ctx);
  const autoFitOpen = Boolean(s.ui?.autoFitOpen);

  const el = card(
    'Fermentation & Schedule',
    'Temperatures, phase lengths, and yeast — every lever that drives maturation and gas lives here.',
    h(
      'div',
      { class: 'row row-2' },
      tempField({
        label: 'Cold ferment temperature',
        valueC: S.fridgeTempC,
        unit: u,
        step: 1,
        hint: 'Measured fridge temp',
        onChange: (v) => setSchedule({ fridgeTempC: v, bigaFridgeTempC: v }),
      }),
      tempField({
        label: 'Room temperature',
        valueC: S.roomTempC,
        unit: u,
        step: 1,
        hint: 'Biga rest, bench, and temper',
        onChange: (v) => setSchedule({ roomTempC: v, bigaRoomTempC: v, benchTempC: v }),
      })
    ),

    h(
      'div',
      { class: 'subhead-row' },
      h('h3', { class: 'section-label' }, 'Phase durations'),
      h('span', { class: 'subhead-meta', dataset: { live: 'schedule-total' } }, `· ${fmtDuration(totalScheduleHours(S))} total`)
    ),
    h(
      'div',
      { class: 'row row-2' },
      numberField({ label: 'Biga ambient rest', value: S.bigaRestHours, min: 0, max: 24, step: 0.25, suffix: 'h', onInput: (v) => setSchedule({ bigaRestHours: v }) }),
      numberField({ label: 'Biga cold hold', value: S.bigaColdHours, min: 0, max: 48, step: 1, suffix: 'h', onInput: (v) => setSchedule({ bigaColdHours: v }) })
    ),
    h(
      'div',
      { class: 'row row-3' },
      numberField({
        label: 'Bulk cold ferment',
        value: S.bulkColdHours,
        min: 0,
        max: 240,
        step: 1,
        suffix: 'h',
        hint: S.bulkColdHours > 0 ? 'In one piece before balling' : '0 = ball straight off bench',
        onInput: (v) => setSchedule({ bulkColdHours: v }),
      }),
      numberField({
        label: S.bulkColdHours > 0 ? 'Balled cold proof' : 'Cold proof',
        key: 'Cold proof',
        value: S.coldProofHours,
        min: 0,
        max: 240,
        step: 1,
        suffix: 'h',
        onInput: (v) => setSchedule({ coldProofHours: v }),
      }),
      numberField({ label: 'Counter temper', value: S.temperHours, min: 0, max: 12, step: 0.25, suffix: 'h', onInput: (v) => setSchedule({ temperHours: v }) })
    ),
    h('div', { dataset: { live: 'bulk-note' } }, bulkSplitNote(S)),

    h('h3', { class: 'section-label' }, 'Yeast'),
    h(
      'div',
      { class: 'row row-2' },
      selectField({
        label: 'Yeast',
        value: r.yeastType,
        options: Object.entries(YEAST_LABEL).map(([k, v]) => ({ value: k, label: v })),
        onChange: (v) => setRecipe({
          yeastType: v,
          baseYeastPct: round(convertYeast(r.baseYeastPct, r.yeastType, v), 3),
          freezeBufferPct: round(convertYeast(r.freezeBufferPct || 0, r.yeastType, v), 3),
        }),
      }),
      numberField({
        label: 'Inoculation',
        value: r.baseYeastPct,
        min: 0,
        max: r.yeastType === 'fresh' ? 9 : 3,
        step: 0.005,
        suffix: '%',
        onInput: (v) => setRecipe({ baseYeastPct: v }),
      })
    ),
    h('div', { dataset: { live: 'yeast-note' } }, yeastFreezeNote(r)),

    h('div', { dataset: { live: 'gauges' } }, gaugeGrid(ctx, a)),

    h(
      'div',
      { class: 'autofit-wrap' },
      h(
        'div',
        { class: 'row tight' },
        h('button', {
          class: `btn ghost small${autoFitOpen ? ' active-toggle' : ''}`,
          type: 'button',
          'aria-expanded': String(autoFitOpen),
          onClick: () => update((st) => { st.ui = { ...(st.ui || {}), autoFitOpen: !st.ui?.autoFitOpen }; }),
        }, icon('auto_awesome'), autoFitOpen ? 'Hide auto-fit' : 'Auto-fit schedule & yeast…')
      ),
      autoFitOpen ? autoFitPanel(ctx, a) : null
    ),

    h(
      'details',
      { class: 'foldout', dataset: { foldout: 'phase-breakdown' } },
      h('summary', {}, 'Phase by phase'),
      h('div', { dataset: { live: 'phase-table' } }, phaseTableBody(ctx, a)),
      h('p', { class: 'hint', style: { fontSize: '.72rem', margin: '8px 0 0' } }, 'Two clocks run at once. Yeast makes gas and slows steeply in the cold (~10% at 39 °F). Flour enzymes soften gluten and free sugar, keeping ~45% speed in the fridge — that gap is what a cold proof buys, and what eventually slackens the dough.')
    )
  );
  el.id = 'ferment-card';
  return el;
}

function gaugeMeter({ pct, max, safeLow, safeHigh, refMark, tone, label }) {
  const clamped = Math.max(0, Math.min(max, Number.isFinite(pct) ? pct : 0));
  const pos = (v) => `${Math.max(0, Math.min(100, (v / max) * 100)).toFixed(1)}%`;
  const overflow = Number.isFinite(pct) && pct > max;

  return h(
    'div',
    {
      class: 'meter',
      role: 'meter',
      'aria-label': label,
      'aria-valuemin': '0',
      'aria-valuemax': String(max),
      'aria-valuenow': String(Math.round(Number.isFinite(pct) ? pct : 0)),
      'aria-valuetext': `${Math.round(Number.isFinite(pct) ? pct : 0)}%`,
    },
    h('div', { class: 'meter-track' },
      h('div', { class: 'meter-safe', style: { left: pos(safeLow), width: `${(((safeHigh - safeLow) / max) * 100).toFixed(1)}%` } }),
      refMark ? h('div', { class: 'meter-ref', style: { left: pos(refMark) }, title: `${refMark}% reference` }) : null,
      h('div', { class: `meter-fill ${tone}`, style: { width: pos(clamped) } }),
      h('div', { class: `meter-pin ${tone}${overflow ? ' overflow' : ''}`, style: { left: pos(clamped) } })
    ),
    h(
      'div',
      { class: 'meter-scale' },
      h('span', {}, '0%'),
      h('span', {}, `${safeLow}–${safeHigh}% target`),
      h('span', {}, overflow ? `${Math.round(pct)}%+` : `${max}%`)
    )
  );
}

function gaugeGrid(ctx, a) {
  const { s, u, S, c } = ctx;
  const r = s.current.recipe;
  const { fu, mu, reference, win, mVerdict, needDisplay, baseLoad, effLoad, fVerdict } = a;
  const tag = YEAST_SHORT[r.yeastType || 'idy'] || 'IDY';

  // ---- Gauge 1: Maturation (Gluten / Enzymes) ----
  const matPct = win ? win.load * 100 : null;
  const freezingFridge = S.fridgeTempC <= -2 || (win && win.ideal > 240);
  const canFitCold = Boolean(win && mVerdict.key !== 'on' && !freezingFridge && !(win.crowded && win.ideal < 1));
  const matSub = !win
    ? 'No strength figure for this flour.'
    : freezingFridge
      ? 'Near freezing, enzymes nearly stop — warm the fridge above freezing for cold maturation.'
      : win.crowded
        ? `Biga & bench use ${win.spentElsewhere.toFixed(0)} of ${win.ceiling} MU — shorten biga or use stronger flour.`
        : `${win.low < 1 ? `Up to ${Math.round(win.high)} h` : `${Math.round(win.low)}–${Math.round(win.high)} h`} cold at ${fmtTemp(S.fridgeTempC, u)}${win.split ? ` (now ${Math.round(win.actual)} h total)` : ''}.`;

  const matCard = h(
    'div',
    { class: `gauge-card ${mVerdict.tone}` },
    h(
      'div',
      { class: 'gauge-head' },
      h('span', { class: 'gauge-title' }, 'Maturation · Gluten'),
      pill(mVerdict.label, mVerdict.tone)
    ),
    h('div', { class: 'gauge-value' }, win ? `${mu.toFixed(0)} / ${win.ceiling} MU` : `${mu.toFixed(0)} MU`,
      matPct !== null ? h('span', { class: 'gauge-pct' }, `${Math.round(matPct)}%`) : null),
    win
      ? gaugeMeter({ pct: matPct, max: 140, safeLow: 60, safeHigh: 100, tone: mVerdict.tone, label: 'Maturation load' })
      : null,
    h('p', { class: 'gauge-sub' }, matSub),
    canFitCold
      ? h('button', {
          class: 'btn tonal small',
          type: 'button',
          onClick: () => applyIdealCold(S, win),
        }, icon('schedule'), `Fit cold time to ${Math.round(win.ideal)} h`)
      : null
  );

  // ---- Gauge 2: Fermentation (Yeast / Gas) ----
  const fermPct = Number.isFinite(baseLoad) ? baseLoad * 100 : null;
  const fuRatio = reference.fu > 0 ? fu / reference.fu : 1;
  const nonlinear = fuRatio < 0.5 || fuRatio > 2.0;
  const splitBatchAlert = r.frozenBalls > 0 && c.freshBalls > 0 && Number.isFinite(effLoad) && effLoad > baseLoad + 0.05;
  const canMatchYeast = Number.isFinite(needDisplay) && fVerdict.key !== 'on';

  const fermCard = h(
    'div',
    { class: `gauge-card ${fVerdict.tone}` },
    h(
      'div',
      { class: 'gauge-head' },
      h('span', { class: 'gauge-title' }, 'Fermentation · Gas'),
      pill(fVerdict.label, fVerdict.tone)
    ),
    h('div', { class: 'gauge-value' }, fermPct !== null ? `${Math.round(fermPct)}%` : '—',
      h('span', { class: 'gauge-pct' }, `${fu.toFixed(1)} FU`)),
    fermPct !== null
      ? gaugeMeter({ pct: fermPct, max: 180, safeLow: 80, safeHigh: 125, refMark: 100, tone: fVerdict.tone, label: 'Fermentation load' })
      : null,
    h('p', { class: 'gauge-sub' }, `${round(r.baseYeastPct, 3)}% ${tag} × ${fu.toFixed(1)} FU · vs ${reference.label}`),
    splitBatchAlert
      ? h('p', { class: 'gauge-warn' }, `Fresh balls carry ${round(effectiveYeastPct(r), 3)}% ${tag} (${Math.round(effLoad * 100)}% load) from the shared biga — expect faster proofing.`)
      : null,
    nonlinear
      ? h('p', { class: 'gauge-hint' }, 'Far from the reference schedule, yeast growth is nonlinear — judge the dough by volume and poke test.')
      : null,
    canMatchYeast
      ? h('button', {
          class: 'btn tonal small',
          type: 'button',
          onClick: () => {
            setRecipe({ baseYeastPct: round(needDisplay, 3) });
            toast(`Yeast set to ${round(needDisplay, 3)}% ${tag}`);
          },
        }, icon('auto_fix_high'), `Match yeast to ${round(needDisplay, 3)}%`)
      : null
  );

  const softNote = a.review.notes.find((n) => n.key === 'soft-flour');
  return [
    h('div', { class: 'gauge-grid' }, matCard, fermCard),
    softNote ? h('p', { class: `note ${softNote.tone}`, style: { marginTop: '8px' } }, softNote.text) : null,
  ];
}

function autoFitPanel(ctx, a) {
  const { s, S, c } = ctx;
  const r = s.current.recipe;
  const plan = suggestPlan(c.blend, {
    flours: r.flours,
    roomTempC: S.roomTempC,
    fridgeTempC: S.fridgeTempC,
    benchTempC: S.benchTempC,
    prefermentFlourPct: r.prefermentFlourPct,
    yeastType: r.yeastType || 'idy',
    reference: a.reference,
    model: ctx.model,
  });

  // Preserve bulk/balled split cleanly rather than double-counting bulkColdHours.
  const bulkNow = S.bulkColdHours || 0;
  const targetCold = plan.schedule.coldProofHours;
  const nextBulk = bulkNow > 0 ? Math.min(bulkNow, targetCold) : 0;
  const nextBalled = round(Math.max(0, targetCold - nextBulk), 1);

  const rows = [
    { label: 'Biga ambient rest', from: S.bigaRestHours, to: plan.schedule.bigaRestHours, fmt: fmtDuration },
    { label: 'Biga cold hold', from: S.bigaColdHours, to: plan.schedule.bigaColdHours, fmt: fmtDuration },
    ...(bulkNow > 0
      ? [{ label: 'Bulk cold ferment', from: bulkNow, to: nextBulk, fmt: fmtDuration }]
      : []),
    { label: bulkNow > 0 ? 'Balled cold proof' : 'Cold proof', from: S.coldProofHours, to: nextBalled, fmt: fmtDuration },
    { label: 'Counter temper', from: S.temperHours, to: plan.schedule.temperHours, fmt: fmtDuration },
    { label: `Yeast (${YEAST_SHORT[r.yeastType || 'idy']})`, from: r.baseYeastPct, to: plan.baseYeastPct, fmt: (v) => `${round(v, 3)}%`, tol: 0.0005 },
  ].filter((row) => Math.abs(Number(row.from) - Number(row.to)) > (row.tol ?? 0.05));

  const hydOutOfGuide = plan.hydration && (r.hydrationPct < plan.hydration.low || r.hydrationPct > plan.hydration.high);
  const includeHyd = Boolean(s.ui?.autoFitHydration && hydOutOfGuide);

  if (!rows.length && !hydOutOfGuide) {
    return h('div', { class: 'autofit-box' }, h('p', { class: 'hint', style: { margin: 0 } }, 'Schedule and yeast already match this flour and your temperatures.'));
  }

  return h(
    'div',
    { class: 'autofit-box' },
    h('p', { class: 'autofit-title' }, `Proposed fit for ${c.flourLabel} at 85% maturation`),
    rows.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'compact' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Setting'), h('th', { class: 'num' }, 'Now'), h('th', { class: 'num' }, 'Proposed'))),
            h('tbody', {}, ...rows.map((row) =>
              h('tr', {}, h('td', {}, row.label), h('td', { class: 'num' }, row.fmt(row.from)), h('td', { class: 'num strong' }, row.fmt(row.to)))
            ))
          )
        )
      : null,
    hydOutOfGuide
      ? h(
          'label',
          { class: 'autofit-check' },
          h('input', {
            type: 'checkbox',
            checked: includeHyd,
            onChange: (e) => update((st) => { st.ui = { ...(st.ui || {}), autoFitHydration: e.target.checked }; }),
          }),
          ` Also set hydration from ${r.hydrationPct}% to ${plan.hydration.recommended}% (guide ${plan.hydration.low}–${plan.hydration.high}%)`
        )
      : null,
    h(
      'div',
      { class: 'row tight' },
      h('button', {
        class: 'btn small',
        type: 'button',
        disabled: !rows.length && !includeHyd,
        onClick: () => {
          editCurrent((cc) => {
            cc.schedule.bigaRestHours = plan.schedule.bigaRestHours;
            cc.schedule.bigaColdHours = plan.schedule.bigaColdHours;
            cc.schedule.bulkColdHours = nextBulk;
            cc.schedule.coldProofHours = nextBalled;
            cc.schedule.temperHours = plan.schedule.temperHours;
            cc.schedule.benchTempC = cc.schedule.roomTempC;
            cc.recipe.baseYeastPct = plan.baseYeastPct;
            if (includeHyd && plan.hydration) cc.recipe.hydrationPct = plan.hydration.recommended;
          });
          update((st) => { st.ui = { ...(st.ui || {}), autoFitOpen: false, autoFitHydration: false }; });
          toast('Schedule and yeast fitted to flour and temperatures.');
        },
      }, icon('check'), 'Apply changes'),
      h('button', {
        class: 'btn ghost small',
        type: 'button',
        onClick: () => update((st) => { st.ui = { ...(st.ui || {}), autoFitOpen: false, autoFitHydration: false }; }),
      }, 'Cancel')
    )
  );
}

function phaseTableBody(ctx, a) {
  const { u } = ctx;
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'compact' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Phase'), h('th', { class: 'num' }, 'Hours'), h('th', { class: 'num' }, 'Temp'), h('th', { class: 'num' }, 'Yeast'), h('th', { class: 'num' }, 'FU'), h('th', { class: 'num' }, 'MU'))),
      h('tbody', {}, ...stageBreakdown(a.stages, ctx.model).map((b) =>
        h('tr', {}, h('td', {}, b.name), h('td', { class: 'num' }, fmtDuration(b.hours)), h('td', { class: 'num' }, fmtTemp(b.tempC, u)), h('td', { class: 'num' }, `${(b.rate * 100).toFixed(0)}%`), h('td', { class: 'num' }, b.fu.toFixed(1)), h('td', { class: 'num' }, b.mu.toFixed(1)))
      ))
    )
  );
}

/** Take the maturation cold-proof suggestion while preserving any bulk split. */
function applyIdealCold(S, win) {
  const total = Math.round(win.ideal);
  const bulk = S.bulkColdHours || 0;
  if (!bulk) {
    setSchedule({ coldProofHours: total });
    toast(`Cold proof set to ${total} h`);
    return;
  }
  if (total >= bulk) {
    setSchedule({ coldProofHours: total - bulk });
    toast(`Balled proof set to ${total - bulk} h (${total} h cold total)`);
    return;
  }
  setSchedule({ bulkColdHours: total, coldProofHours: 0 });
  toast(`${total} h is shorter than bulk, so bulk was shortened to ${total} h`);
}

/* ------------------------- Card 3: What to weigh ------------------------ */

function weighContents(ctx) {
  const { c } = ctx;
  const rows = ingredientRows(c);
  const pref = c.preferment;

  return [
    h('p', { class: 'sub', style: { margin: '-4px 0 4px' } }, `${c.recipe.balls} balls × ${c.recipe.ballWeight} g = ${fmtGrams(c.totalDough)} of dough`),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'compact weigh-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Ingredient'), h('th', { class: 'num' }, '%'), h('th', { class: 'num' }, 'Total'), pref.active ? h('th', { class: 'num' }, 'Biga') : null, pref.active ? h('th', { class: 'num' }, 'Final') : null)),
        h('tbody', {}, ...rows.map((row) =>
          h(
            'tr',
            {},
            h('td', {}, row.label),
            h('td', { class: 'num' }, `${round(row.pct, 3)}%`),
            h('td', { class: 'num' }, fmtGrams(row.grams)),
            pref.active ? h('td', { class: 'num' }, fmtGrams(row.biga)) : null,
            pref.active ? h('td', { class: 'num' }, fmtGrams(row.final)) : null
          )
        ))
      )
    ),
    pref.active
      ? h(
          'div',
          { class: 'stats stats-3' },
          stat('Biga', fmtGrams(c.weigh.bigaMass), `${pref.flourPct}% flour at ${pref.hydrationPct}%`),
          stat('Bassinage', fmtGrams(c.weigh.water.bassinage), doseLabel(c)),
          stat('Salt wash', fmtGrams(c.weigh.water.saltWash), 'held back for salt')
        )
      : null,
  ];
}

function weighCard(ctx) {
  return card(
    'What to weigh',
    null,
    h('div', { class: 'live-stack', dataset: { live: 'weigh' } }, ...weighContents(ctx)),
    waterFoldout(ctx)
  );
}

function mixWaterOutputs(ctx) {
  const { s, u, S, E, c } = ctx;
  const w = s.current.water || {};
  const mixer = findMixer(E.mixerId);
  const flourTempC = w.flourTempC ?? S.roomTempC;
  const frictionC = w.frictionC ?? mixer.frictionC;
  const waterTempC = w.mixWaterTempC ?? 1;
  const prefTempC = S.bigaFridgeTempC ?? S.fridgeTempC;

  const landsAtC = doughTempFrom({
    weigh: c.weigh,
    prefermentTempC: prefTempC,
    flourTempC,
    waterTempC,
    frictionC,
  });
  const stopC = S.ddtC + 1.7;
  const verdict = doughTempVerdict(landsAtC, S.ddtC, stopC);

  // Use the last logged bake's own ambient/room and fridge temps (not biga water temp).
  const measured = [...s.bakes]
    .filter((b) => !b.planned && Number.isFinite(b.actuals?.fdtC))
    .sort((a, b) => String(b.bakedAt).localeCompare(String(a.bakedAt)))[0];
  const measuredFriction = measured
    ? frictionFrom({
        weigh: computeRecipe(measured.recipe).weigh,
        prefermentTempC: measured.actuals?.fridgeTempC ?? measured.schedule.bigaFridgeTempC ?? measured.schedule.fridgeTempC,
        flourTempC: measured.actuals?.ambientTempC ?? measured.schedule.roomTempC,
        waterTempC: 1,
        measuredDoughC: measured.actuals.fdtC,
      })
    : null;

  return [
    h(
      'div',
      { class: 'stats' },
      stat('Dough lands at', fmtTemp(landsAtC, u, 1), verdict.label),
      stat('Target ceiling', fmtTemp(S.ddtC, u), 'stay under this'),
      stat('Hard stop', fmtTemp(stopC, u), 'stop mixing here')
    ),
    h('p', { class: `note ${verdict.tone}` }, verdictWords(verdict, landsAtC, u, c)),
    measuredFriction !== null && Number.isFinite(measuredFriction)
      ? h(
          'div',
          { class: 'live-stack' },
          h(
            'p',
            { class: 'note neutral' },
            `Your last logged bake finished at ${fmtTemp(measured.actuals.fdtC, u, 1)}. Assuming ice water (${fmtTemp(1, u)}), your mixer added ${fmtTempDelta(measuredFriction, u)}.` +
              (measuredFriction > 16
                ? ' Above the usual 8–16 °C range, so either your mixer works hard or the biga warmed before mixing.'
                : measuredFriction < 1
                  ? ' Lower than typical mixer friction, usually meaning the dough was measured after sitting.'
                  : '')
          ),
          h('div', { class: 'row tight' }, h('button', {
            class: 'btn tonal small',
            type: 'button',
            onClick: () => {
              update((st) => { st.current.water = { ...st.current.water, frictionC: measuredFriction }; });
              toast('Friction taken from your logged bake');
            },
          }, icon('tune'), 'Use my measured friction'))
        )
      : h('p', { class: 'hint', style: { margin: 0 } }, 'Record final dough temperature on the Protocol screen once to calibrate friction to your own mixer.'),
  ];
}

function waterFoldout(ctx) {
  const { s, u, S, E, c } = ctx;
  const w = s.current.water || {};
  const mixer = findMixer(E.mixerId);
  const flourTempC = w.flourTempC ?? S.roomTempC;
  const frictionC = w.frictionC ?? mixer.frictionC;
  const waterTempC = w.mixWaterTempC ?? 1;
  const prefTempC = S.bigaFridgeTempC ?? S.fridgeTempC;

  return h(
    'details',
    { class: 'foldout', dataset: { foldout: 'mix-water' } },
    h('summary', {}, 'Mix water & dough landing temp'),
    h('p', { class: 'hint', style: { margin: '0 0 8px' } }, 'Mix-day kitchen calculator — does not alter your saved recipe.'),
    h(
      'div',
      { class: 'row' },
      tempField({ label: 'Mix water', valueC: waterTempC, unit: u, step: 1, hint: 'Ice water keeps the mix cool', onChange: (v) => update((st) => { st.current.water = { ...st.current.water, mixWaterTempC: v }; }) }),
      tempField({ label: 'Flour temperature', valueC: flourTempC, unit: u, onChange: (v) => update((st) => { st.current.water = { ...st.current.water, flourTempC: v }; }) }),
      tempDeltaField({ label: 'Friction allowance', valueC: frictionC, unit: u, step: 1, hint: `${mixerLabel(E)} starts at ${fmtTempDelta(mixer.frictionC, u)}`, onChange: (v) => update((st) => { st.current.water = { ...st.current.water, frictionC: v }; }) })
    ),
    h('div', { class: 'live-stack', style: { marginTop: '10px' }, dataset: { live: 'mix-water-out' } }, ...mixWaterOutputs(ctx)),
    h(
      'p',
      { class: 'hint', style: { fontSize: '.72rem', margin: '8px 0 0' } },
      `Mass & specific-heat balance over ${fmtGrams(c.weigh.bigaMass)} biga at ${fmtTemp(prefTempC, u)}, ${fmtGrams(c.weigh.water.final)} water, and mixer friction.`
    )
  );
}

function verdictWords(verdict, landsAtC, u, c) {
  const cold = `The chilled biga is ${fmtGrams(c.weigh.bigaMass)} of ${fmtGrams(c.totalDough)}, so it sets the floor and mixer friction is what raises it.`;
  switch (verdict.key) {
    case 'over':
      return `Finishes at ${fmtTemp(landsAtC, u, 1)}, past the hard stop. Use colder water or a shorter mix. ${cold}`;
    case 'warm':
      return `Finishes at ${fmtTemp(landsAtC, u, 1)}, above the target ceiling. Colder water brings it down. ${cold}`;
    case 'cold':
      return `Finishes cool at ${fmtTemp(landsAtC, u, 1)} — normal and safe for a fridge-cold biga, protecting gluten strength while the cold proof handles maturation. ${cold}`;
    default:
      return `Finishes at ${fmtTemp(landsAtC, u, 1)}, inside the window and under the hard stop. ${cold}`;
  }
}

/** Doses are whole grams that add up, so say so exactly. */
function doseLabel(c) {
  const doses = c.weigh.water.doses;
  if (!doses.length) return '';
  if (doses.every((x) => x === doses[0])) return `${doses.length} doses of ${doses[0]} g`;
  return `doses of ${doses.join(', ')} g`;
}
