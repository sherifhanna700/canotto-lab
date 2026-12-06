// Suggestions for a biga canotto dough.
//
// Two questions, answered by two different things.
//
//   How long?        Set by maturation. A flour's W value is a budget of enzyme
//                    work before the gluten gives out, so the durations are
//                    solved to spend most of that budget with margin for fridge
//                    drift, at the baker's own fridge temperature.
//
//   How much yeast?  Set by fermentation, scaled from a dough that came out
//                    right. Yeast quantity and yeast work trade off inversely
//                    near the reference schedule, so a reference bake is all
//                    that is needed and no invented constant is involved.

import { maturationUnits, fermentUnits, maturationRateAt, yeastForFU, DEFAULT_MODEL } from './ferment.js?v=127ad322';
import { maturationCeilingForW, hydrationRangeForBlend } from './flours.js?v=127ad322';
import { convertYeast, effectiveYeastPct } from './dough.js?v=127ad322';
import { DEFAULT_SCHEDULE, scheduleStages } from './protocol.js?v=127ad322';
import { projectedStages, hasTimings } from './timeline.js?v=127ad322';

/** Share of total maturation time biga phases take before capping at practical biga limits. */
const TIME_SHARES = { bigaRest: 0.043, bigaCold: 0.192 };

/** Canotto runs wetter than the conservative published hydration guide. */
const CANOTTO_HYDRATION_SHIFT = 2;

/** Aim to spend 85% of a flour's maturation budget, leaving margin for home-fridge drift. */
export const MATURATION_TARGET = 0.85;

/** The band inside which maturation is neither short nor overlong. */
export const MATURATION_WINDOW = { low: 0.6, high: 1.0, badLow: 0.45, badHigh: 1.15 };

/** The symmetric band inside which fermentation load (yeast × FU vs ref) is balanced. */
export const FERMENT_WINDOW = { low: 0.8, high: 1.25, badLow: 0.65, badHigh: 1.5 };

/** Minimum overall score required before a logged bake becomes the yeast reference. */
export const MIN_REFERENCE_SCORE = 4.0;

/**
 * The dough the app scales yeast from until the baker has logged a strong bake
 * of their own (>= 4.0 / 5). These are the house protocol's all-fresh figures.
 */
export const HOUSE_REFERENCE = { label: 'the house protocol', yeastPct: 0.1, fu: 17.2 };

const SCORE_FIELDS = ['canotto', 'honeycomb', 'blistering', 'flavour', 'base'];

function bakeOverallScore(scores) {
  const vals = SCORE_FIELDS.map((k) => Number(scores?.[k])).filter((v) => Number.isFinite(v) && v > 0);
  if (!vals.length) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100;
}

/**
 * The bake this app scales yeast from: the baker's own best scored bake
 * (>= 4.0 / 5), evaluated with the active fermentation model and real recorded
 * timings/fridge temp where available, or the house protocol otherwise.
 */
export function referenceFor(s, model = DEFAULT_MODEL) {
  const candidates = (s?.bakes || [])
    .filter((b) => !b.planned && Number(b.recipe?.baseYeastPct) > 0)
    .map((b) => ({ bake: b, score: bakeOverallScore(b.scores) }))
    .filter((x) => x.score !== null && x.score >= MIN_REFERENCE_SCORE)
    .sort((a, b) => (b.score - a.score) || String(b.bake.bakedAt || '').localeCompare(String(a.bake.bakedAt || '')));

  const top = candidates[0]?.bake;
  if (!top) return HOUSE_REFERENCE;

  const sched = {
    ...DEFAULT_SCHEDULE,
    ...top.schedule,
    ...(Number.isFinite(top.actuals?.fridgeTempC) ? { fridgeTempC: top.actuals.fridgeTempC } : {}),
  };
  const planned = scheduleStages(sched, top.recipe);
  const stages = hasTimings(top.doneAt)
    ? projectedStages({ doneAt: top.doneAt, schedule: sched, planned })
    : planned;
  const fu = fermentUnits(stages, model);
  const idy = convertYeast(effectiveYeastPct(top.recipe), top.recipe.yeastType || 'idy', 'idy');
  if (!(fu > 0) || !(idy > 0)) return HOUSE_REFERENCE;
  return { label: `your best bake, ${top.title || top.recipeName}`, yeastPct: idy, fu };
}

export function strengthBand(w) {
  if (!Number.isFinite(w)) return { key: 'unknown', label: 'Unknown strength', blurb: '' };
  if (w < 260) return { key: 'weak', label: 'Soft for a biga', blurb: 'Keep the maturation short, or blend in something stronger.' };
  if (w < 300) return { key: 'strong', label: 'Strong', blurb: 'Comfortable for a medium cold ferment.' };
  if (w < 340) return { key: 'very-strong', label: 'Very strong', blurb: 'Built for biga and a long cold proof.' };
  return { key: 'extra-strong', label: 'Extra strong', blurb: 'Takes more maturation than most schedules will give it.' };
}

/** Bench handling time before balling, computed from a schedule object. */
function benchHoursOf(S = DEFAULT_SCHEDULE) {
  return (
    (S.finalMixMin ?? DEFAULT_SCHEDULE.finalMixMin) +
    (S.benchRest1Min ?? DEFAULT_SCHEDULE.benchRest1Min) +
    (S.benchRest2Min ?? DEFAULT_SCHEDULE.benchRest2Min) +
    5 +
    (S.oilRestMin ?? DEFAULT_SCHEDULE.oilRestMin)
  ) / 60;
}

function ballingHoursOf(S = DEFAULT_SCHEDULE) {
  return (S.ballingMin ?? DEFAULT_SCHEDULE.ballingMin) / 60;
}

function tempsFrom(opts) {
  const roomC = opts.roomTempC ?? DEFAULT_SCHEDULE.roomTempC;
  return {
    roomC,
    fridgeC: opts.fridgeTempC ?? DEFAULT_SCHEDULE.fridgeTempC,
    benchC: opts.benchTempC ?? roomC,
  };
}

/**
 * Counter temper is governed by heat transfer into the dough ball, not by flour
 * strength W: ~4 h at 21 °C, shorter in a warm kitchen, longer in a cool one.
 */
function thermalTemperHours(roomC) {
  const raw = 4.0 - (roomC - 21.1) * 0.15;
  const quartered = Math.round(raw * 4) / 4;
  return Math.min(5.0, Math.max(2.5, quartered));
}

/** Lay a practical biga schedule over a given total, at given temperatures. */
function stagesFor(totalHours, temps, { bigaShare = 1 } = {}) {
  const bench = benchHoursOf(DEFAULT_SCHEDULE);
  const balling = ballingHoursOf(DEFAULT_SCHEDULE);
  const spread = Math.max(2, totalHours - bench - balling);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const bigaRestHours = clamp(spread * TIME_SHARES.bigaRest, 1.5, 4.0);
  const bigaColdHours = clamp(spread * TIME_SHARES.bigaCold, 4.0, 18.0);
  const temperHours = Math.min(thermalTemperHours(temps.roomC), Math.max(1.5, spread * 0.12));
  const coldProofHours = clamp(spread - bigaRestHours - bigaColdHours - temperHours, 2, 240);

  return {
    hours: { bigaRestHours, bigaColdHours, coldProofHours, temperHours },
    stages: [
      { name: 'Biga ambient rest', hours: bigaRestHours, tempC: temps.roomC, flourShare: bigaShare },
      { name: 'Biga cold hold', hours: bigaColdHours, tempC: temps.fridgeC, flourShare: bigaShare },
      { name: 'Mix & bench', hours: bench, tempC: temps.benchC },
      { name: 'Bulk cold ferment', hours: 0, tempC: temps.fridgeC },
      { name: 'Balling', hours: balling, tempC: temps.benchC },
      { name: 'Cold proof', hours: coldProofHours, tempC: temps.fridgeC },
      { name: 'Counter temper', hours: temperHours, tempC: temps.roomC },
    ],
  };
}

/**
 * Total hours that spend a given share of the flour's maturation budget.
 *
 * Solved rather than assumed. A colder fridge needs more hours to reach the
 * same maturation, which is the answer a pizzaiolo actually wants from their
 * own kitchen rather than from a recipe written in someone else's.
 */
export function hoursForMaturation(blend, opts = {}) {
  const model = opts.model || DEFAULT_MODEL;
  const ceiling = maturationCeilingForW(blend?.w);
  if (!ceiling) return null;
  const target = ceiling * (opts.fraction ?? MATURATION_TARGET);
  const temps = tempsFrom(opts);
  const bigaShare = Number.isFinite(Number(opts.prefermentFlourPct))
    ? Math.max(0, Math.min(1, Number(opts.prefermentFlourPct) / 100))
    : 1;

  // Maturation rises with total time, so bisect for the total that reaches it.
  let lo = benchHoursOf(DEFAULT_SCHEDULE) + ballingHoursOf(DEFAULT_SCHEDULE) + 2;
  let hi = 600;
  for (let i = 0; i < 60; i += 1) {
    const mid = (lo + hi) / 2;
    if (maturationUnits(stagesFor(mid, temps, { bigaShare }).stages, model) < target) lo = mid;
    else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * 10) / 10;
}

/** Unified maturation verdict from MU load (totalMU / ceiling). */
export function maturationVerdict(load) {
  if (!Number.isFinite(load)) return { key: 'unknown', tone: 'neutral', label: 'No strength figure for this flour' };
  if (load < MATURATION_WINDOW.badLow) return { key: 'far-short', tone: 'bad', label: 'Much too short' };
  if (load < MATURATION_WINDOW.low) return { key: 'short', tone: 'warn', label: 'Short' };
  if (load > MATURATION_WINDOW.badHigh) return { key: 'far-long', tone: 'bad', label: 'Over-matured' };
  if (load > MATURATION_WINDOW.high) return { key: 'long', tone: 'warn', label: 'Long' };
  return { key: 'on', tone: 'good', label: 'In range' };
}

/** Unified fermentation verdict from relative fermentation load ((idy * fu) / (refIdy * refFu)). */
export function fermentVerdict(load) {
  if (!Number.isFinite(load)) return { key: 'unknown', tone: 'neutral', label: 'Unknown' };
  if (load < FERMENT_WINDOW.badLow) return { key: 'far-low', tone: 'bad', label: 'Under-yeasted' };
  if (load < FERMENT_WINDOW.low) return { key: 'low', tone: 'warn', label: 'Slightly low' };
  if (load > FERMENT_WINDOW.badHigh) return { key: 'far-high', tone: 'bad', label: 'Over-yeasted' };
  if (load > FERMENT_WINDOW.high) return { key: 'high', tone: 'warn', label: 'Slightly high' };
  return { key: 'on', tone: 'good', label: 'Balanced' };
}

/**
 * How long the cold proof itself should run, for this flour at this fridge
 * temperature, holding the rest of the schedule as it stands.
 */
export function coldProofWindow({ blend, schedule, recipe = null, model = DEFAULT_MODEL }) {
  const ceiling = maturationCeilingForW(blend?.w);
  if (!ceiling || !schedule) return null;

  const S = { ...DEFAULT_SCHEDULE, ...schedule };
  const bigaShare = recipe && Number.isFinite(Number(recipe.prefermentFlourPct))
    ? Math.max(0, Math.min(1, Number(recipe.prefermentFlourPct) / 100))
    : 1;

  const others = [
    { hours: S.bigaRestHours, tempC: S.bigaRoomTempC, flourShare: bigaShare },
    { hours: S.bigaColdHours, tempC: S.bigaFridgeTempC, flourShare: bigaShare },
    { hours: benchHoursOf(S), tempC: S.benchTempC },
    { hours: ballingHoursOf(S), tempC: S.benchTempC },
    { hours: S.temperHours, tempC: S.roomTempC },
  ];
  const spentElsewhere = maturationUnits(others, model);
  const perHour = maturationRateAt(S.fridgeTempC, model);
  if (!(perHour > 0)) return null;

  const hoursFor = (fraction) => Math.max(0, (ceiling * fraction - spentElsewhere) / perHour);
  const low = hoursFor(MATURATION_WINDOW.low);
  const ideal = hoursFor(MATURATION_TARGET);
  const high = hoursFor(MATURATION_WINDOW.high);
  // Crowded means the biga and bench have already eaten so much of the
  // maturation budget that less than a day of cold proof remains.
  const crowded = spentElsewhere >= ceiling * MATURATION_WINDOW.low && high <= 24;
  const actual = (S.bulkColdHours || 0) + (S.coldProofHours || 0);
  const totalMu = spentElsewhere + actual * perHour;

  return {
    ceiling,
    fridgeTempC: S.fridgeTempC,
    spentElsewhere,
    perHour,
    crowded,
    headroom: Math.max(0, ceiling - spentElsewhere),
    low,
    ideal,
    high,
    actual,
    totalMu,
    load: totalMu / ceiling,
    bulkHours: S.bulkColdHours || 0,
    balledHours: S.coldProofHours || 0,
    split: (S.bulkColdHours || 0) > 0,
  };
}

/** Is the cold proof too short, in range, or too long? */
export function coldProofVerdict(window) {
  if (!window) return { key: 'unknown', tone: 'neutral', label: 'No strength figure for this flour' };
  const load = Number.isFinite(window.load)
    ? window.load
    : (window.spentElsewhere + window.actual * window.perHour) / window.ceiling;
  return maturationVerdict(load);
}

/** The published maturation window for a blend, as hours. */
export function defaultLeadHours(blend) {
  const f = blend?.ferment;
  if (!f) return 48;
  return Math.round((f[0] + f[1]) / 2);
}

/**
 * A full proposal for a blend at a baker's temperatures.
 * `reference` is a dough that came out right: {label, yeastPct, fu}.
 */
export function suggestPlan(blend, opts = {}) {
  const model = opts.model || DEFAULT_MODEL;
  const w = blend?.w;
  const temps = tempsFrom(opts);
  const bigaShare = Number.isFinite(Number(opts.prefermentFlourPct))
    ? Math.max(0, Math.min(1, Number(opts.prefermentFlourPct) / 100))
    : 1;

  const solvedHours = hoursForMaturation(blend, { ...opts, model });
  const totalHours = Number.isFinite(opts.totalHours) ? opts.totalHours : (solvedHours ?? 72);
  const laid = stagesFor(totalHours, temps, { bigaShare });

  const fu = fermentUnits(laid.stages, model);
  const mu = maturationUnits(laid.stages, model);
  const ceiling = maturationCeilingForW(w);
  const reference = opts.reference || HOUSE_REFERENCE;
  const idyPct = yeastForFU(fu, { refYeastPct: reference.yeastPct, refFU: reference.fu });
  const yeastType = opts.yeastType || 'idy';
  const baseYeastPct = Number.isFinite(idyPct)
    ? Math.round(convertYeast(idyPct, 'idy', yeastType) * 1000) / 1000
    : 0.1;

  const hydration = hydrationRangeForBlend(blend, opts.flours, CANOTTO_HYDRATION_SHIFT);

  return {
    band: strengthBand(w),
    totalHours,
    solvedHours,
    fu,
    mu,
    maturationCeiling: ceiling,
    maturationLoad: ceiling ? mu / ceiling : null,
    idyPct,
    baseYeastPct,
    yeastType,
    reference,
    hydration,
    stages: laid.stages,
    schedule: {
      bigaRestHours: round1(laid.hours.bigaRestHours),
      bigaColdHours: round1(laid.hours.bigaColdHours),
      bulkColdHours: 0,
      coldProofHours: round1(laid.hours.coldProofHours),
      temperHours: round1(laid.hours.temperHours),
      bigaRoomTempC: temps.roomC,
      bigaFridgeTempC: temps.fridgeC,
      fridgeTempC: temps.fridgeC,
      roomTempC: temps.roomC,
      benchTempC: temps.benchC,
    },
    recipePatch: {
      hydrationPct: hydration ? hydration.recommended : 70,
      baseYeastPct,
    },
  };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/** Notes on a schedule the baker has already built. */
export function reviewPlan({ blend, stages, schedule, recipe = null, idyPct, reference = HOUSE_REFERENCE, model = DEFAULT_MODEL }) {
  const notes = [];
  const mu = maturationUnits(stages, model);
  const fu = fermentUnits(stages, model);
  const ceiling = maturationCeilingForW(blend?.w);

  if (Number.isFinite(ceiling)) {
    const load = mu / ceiling;
    const mv = maturationVerdict(load);
    if (mv.key === 'far-long') {
      notes.push({ key: 'maturation', tone: 'bad', text: `This asks ${mu.toFixed(0)} units of maturation from a flour good for about ${ceiling}. The enzymes will have gone too far: expect a slack dough that tears when you open it.` });
    } else if (mv.key === 'long') {
      notes.push({ key: 'maturation', tone: 'warn', text: `Maturation is past the ${ceiling} MU ceiling for W ${blend.w}. Shorten the cold time or run the fridge colder.` });
    } else if (mv.key === 'short' || mv.key === 'far-short') {
      notes.push({ key: 'maturation', tone: mv.tone, text: `This flour can take more maturation (${mu.toFixed(0)} of about ${ceiling} MU). A longer cold proof buys flavour and extensibility.` });
    } else {
      notes.push({ key: 'maturation', tone: 'good', text: `Maturation is at ${(load * 100).toFixed(0)}% of what this blend can take, which is a comfortable place to be.` });
    }
  }

  const suggested = yeastForFU(fu, { refYeastPct: reference.yeastPct, refFU: reference.fu });
  const fermentLoad = Number.isFinite(suggested) && Number.isFinite(idyPct) && suggested > 0 ? idyPct / suggested : NaN;
  const fv = fermentVerdict(fermentLoad);
  if (Number.isFinite(suggested) && Number.isFinite(idyPct) && idyPct > 0) {
    if (fermentLoad > FERMENT_WINDOW.high) {
      notes.push({ key: 'yeast', tone: fv.tone, text: `Against ${reference.label}, this carries ${(fermentLoad * 100 - 100).toFixed(0)}% more yeast than the timing needs. Nearer ${suggested.toFixed(3)}%.` });
    } else if (fermentLoad < FERMENT_WINDOW.low) {
      notes.push({ key: 'yeast', tone: fv.tone, text: `Against ${reference.label}, this carries ${(100 - fermentLoad * 100).toFixed(0)}% less yeast than the timing needs. Nearer ${suggested.toFixed(3)}%.` });
    }
  }

  if (Number.isFinite(blend?.w) && blend.w < 260) {
    notes.push({ key: 'soft-flour', tone: 'warn', text: `W ${blend.w} is soft for a biga. Blend in a stronger flour, or keep the maturation short.` });
  }

  return {
    fu,
    mu,
    ceiling,
    fermentLoad,
    fermentVerdict: fv,
    suggestedIdyPct: suggested,
    window: coldProofWindow({ blend, schedule, recipe, model }),
    notes,
  };
}
