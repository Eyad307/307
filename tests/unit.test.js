import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSignals, audioDbPerSecond, meanStd } from '../src/features.js';
import { attentionOf, evaluate, retentionCurve, applyEdits, suggestEdits, simulateImprovement, WEIGHTS } from '../src/scoring.js';
import { forecastViews, normalCdf, MIN_SAMPLES } from '../src/forecast.js';
import { parseCookies } from '../src/auth.js';

const sig = (over = {}) => ({ sec: 0, motion: 8, brightness: 120, contrast: 40, cuts: 0, audioDb: -20, silent: false, ...over });
const lively = (n) => Array.from({ length: n }, (_, i) => sig({ sec: i }));
const dead = (n) => Array.from({ length: n }, (_, i) => sig({ sec: i, motion: 0, audioDb: -120, silent: true, brightness: 120 }));

test('normalCdf matches known values', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-3);
  assert.ok(Math.abs(normalCdf(-1.2816) - 0.1) < 1e-3);
});

test('attention: lively loud well-lit second scores high; dead silent gray second scores low', () => {
  assert.ok(attentionOf(sig()) > 80);
  assert.ok(attentionOf(sig({ motion: 0, audioDb: -120, silent: true })) < 35, 'below the boring threshold');
});

test('attention ignores missing audio and renormalises weights', () => {
  const a = attentionOf(sig({ audioDb: null, silent: null }));
  assert.ok(a > 80 && a <= 100);
});

test('retention curve is non-increasing and starts at 1', () => {
  const R = retentionCurve([90, 20, 20, 90]);
  assert.equal(R[0], 1);
  for (let i = 1; i < R.length; i++) assert.ok(R[i] <= R[i - 1]);
});

test('evaluate: boring run is detected with correct bounds and partial rubric without AI', () => {
  const signals = [...lively(4), ...dead(6), ...lively(4)];
  const r = evaluate(signals, { hasAudio: true });
  assert.deepEqual(r.weakRuns.map((w) => [w.start, w.end]), [[4, 9]]);
  assert.equal(r.rubric.partial, true);
  assert.equal(r.rubric.coverage, 100 - WEIGHTS.content);
  assert.equal(r.rubric.items.find((i) => i.key === 'content').score, null);
  const boring = r.errors.find((e) => e.type === 'boring');
  assert.ok(boring, 'boring error present');
  assert.equal(boring.start, 4);
  assert.equal(boring.end, 9);
  assert.ok(!/undefined/.test(boring.problem));
});

test('evaluate: AI content score completes the rubric to 100 coverage', () => {
  const r = evaluate(lively(10), { hasAudio: true, ai: { contentScore: 15 } });
  assert.equal(r.rubric.partial, false);
  assert.equal(r.rubric.coverage, 100);
  assert.equal(r.rubric.items.find((i) => i.key === 'content').score, 15);
});

test('grades follow the agreed thresholds', () => {
  // A cut every 3 seconds keeps the pacing criterion at full marks.
  const cut = Array.from({ length: 10 }, (_, i) => sig({ sec: i, cuts: i % 3 === 0 ? 1 : 0 }));
  const strong = evaluate(cut, { hasAudio: true, ai: { contentScore: 15 } });
  assert.equal(strong.rubric.grade, 'ممتاز');
  // The same clip with no cuts loses half of the pacing marks, so it cannot reach the top band.
  const noCuts = evaluate(lively(10), { hasAudio: true, ai: { contentScore: 15 } });
  assert.equal(noCuts.rubric.grade, 'قوي');
  const weak = evaluate(dead(10), { hasAudio: true, ai: { contentScore: 0 } });
  assert.equal(weak.rubric.grade, 'غير جاهز للنشر');
});

test('evaluate: no audio track is scored as zero audio and flagged', () => {
  const r = evaluate(lively(8).map((s) => ({ ...s, audioDb: null, silent: null })), { hasAudio: false });
  assert.equal(r.rubric.items.find((i) => i.key === 'audio').score, 0);
});

test('applyEdits: remove re-indexes and move_start moves the block', () => {
  const s = Array.from({ length: 6 }, (_, i) => sig({ sec: i, motion: i }));
  const removed = applyEdits(s, [{ type: 'remove', start: 2, end: 3 }]);
  assert.deepEqual(removed.map((x) => x.motion), [0, 1, 4, 5]);
  assert.deepEqual(removed.map((x) => x.sec), [0, 1, 2, 3]);
  const moved = applyEdits(s, [{ type: 'move_start', sec: 3, length: 2 }]);
  assert.deepEqual(moved.map((x) => x.motion), [3, 4, 0, 1, 2, 5]);
});

test('simulateImprovement never reports a worse completion than the original for removing a dead run', () => {
  const signals = [...lively(4), ...dead(8), ...lively(4)];
  const sim = simulateImprovement(signals, { hasAudio: true });
  assert.ok(sim.edits.some((e) => e.type === 'remove'));
  assert.ok(sim.after.completion > sim.before.completion);
  assert.equal(sim.before.durationSec, 16);
  assert.equal(sim.after.durationSec, 8);
});

test('suggestEdits does not remove the final seconds', () => {
  const signals = [...lively(10), ...dead(4)];
  const ev = evaluate(signals, { hasAudio: true });
  const edits = suggestEdits(signals, ev);
  assert.ok(!edits.some((e) => e.type === 'remove' && e.end >= signals.length - 3));
});

test('computeSignals counts a hard cut and measures motion per second', () => {
  const size = 8;
  const a = new Uint8Array(size).fill(20);
  const b = new Uint8Array(size).fill(220);
  const frames = [a, a, a, b, b, b, a, a, a, a];
  const out = computeSignals({ frames, fps: 10, samples: null, sampleRate: 16000, durationSec: 1 });
  assert.equal(out.length, 1);
  assert.equal(out[0].cuts, 2);
  assert.equal(out[0].audioDb, null);
  assert.ok(out[0].motion > 0);
});

test('audioDbPerSecond: silence is -120 dB and a full-scale sine is about -3 dB RMS', () => {
  const rate = 16000;
  const silence = new Float32Array(rate);
  assert.equal(audioDbPerSecond(silence, rate, 1)[0], -120);
  const sine = new Float32Array(rate);
  for (let i = 0; i < rate; i++) sine[i] = Math.sin((2 * Math.PI * 440 * i) / rate);
  assert.ok(Math.abs(audioDbPerSecond(sine, rate, 1)[0] + 3.01) < 0.2);
});

test('meanStd on constant data has zero deviation', () => {
  assert.deepEqual(meanStd(new Uint8Array([5, 5, 5])), { mean: 5, std: 0 });
});

test('forecast refuses numbers below the minimum sample size', () => {
  const f = forecastViews(
    Array.from({ length: MIN_SAMPLES - 1 }, (_, i) => ({ quality: 50 + i, views: 100 * (i + 1) })),
    { quality: 60 });
  assert.equal(f.status, 'insufficient_data');
  assert.equal(f.min, undefined);
  assert.equal(f.samples, MIN_SAMPLES - 1);
  assert.match(f.message, /البيانات غير كافية/);
});

test('forecast refuses when all past videos share the same quality', () => {
  const f = forecastViews(Array.from({ length: 6 }, () => ({ quality: 50, views: 1000 })), { quality: 60 });
  assert.equal(f.status, 'insufficient_data');
});

test('forecast with enough data returns ordered bands and monotone probabilities', () => {
  const history = [
    { quality: 40, views: 500 }, { quality: 50, views: 1500 }, { quality: 55, views: 3000 },
    { quality: 60, views: 6000 }, { quality: 70, views: 15000 }, { quality: 80, views: 40000 },
  ];
  const f = forecastViews(history, { quality: 65 });
  assert.equal(f.status, 'ok');
  assert.ok(f.min <= f.avg && f.avg <= f.max);
  const p = f.probabilities;
  assert.ok(p.atLeast1k >= p.atLeast10k && p.atLeast10k >= p.atLeast100k);
  for (const v of Object.values(p)) assert.ok(v >= 0 && v <= 1);
  assert.ok(f.disclaimer.length > 0);
  assert.ok(f.warnings.some((w) => /العينة صغيرة/.test(w)));
});

test('forecast ignores entries with missing views', () => {
  const f = forecastViews([
    { quality: 40, views: null }, { quality: 40, views: undefined }, { quality: 50, views: 1000 },
    { quality: 60, views: 2000 }, { quality: 70, views: 4000 }, { quality: 80, views: 8000 },
  ], { quality: 65 });
  assert.equal(f.samples, 4);
});

test('parseCookies reads named cookies', () => {
  assert.deepEqual(parseCookies('a=1; x3o7a_session=abc%3D; b=2'), { a: '1', x3o7a_session: 'abc=', b: '2' });
});
