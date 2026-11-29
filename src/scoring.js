// Scoring engine. Input: per-second measured signals (see features.js) and optional AI review.
// Every output states its basis. Retention and attention are ESTIMATES derived from measured signals;
// they are not platform analytics and must be presented as such.

export const WEIGHTS = {
  beginning: 20,  // first 3 seconds: measured attention
  retention: 20,  // mean estimated attention across the video
  content: 15,    // needs AI review; null without it
  pacing: 15,     // cut rhythm and longest static stretch
  audio: 10,      // silence share and loudness
  visual: 10,     // brightness and exposure
  ending: 10,     // last 3 seconds attention
};

export const GRADES = [
  [90, 'ممتاز'], [80, 'قوي'], [70, 'جيد'], [60, 'متوسط'], [40, 'ضعيف'], [-Infinity, 'غير جاهز للنشر'],
];

const BORING_BELOW = 35;     // attention below this for a run of seconds = boring
const BORING_MIN_RUN = 3;
const CUT_EXIT_BASE = 0.02;  // baseline per-second exit probability
const CUT_EXIT_SLOPE = 0.10; // extra exit probability at attention 0

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

// Attention for one second, 0..100, from measured visual change, audio level and exposure.
export function attentionOf(s) {
  const parts = [];
  parts.push({ w: 0.5, v: clamp((s.motion - 1) / 6) * 100 });
  if (s.audioDb != null) parts.push({ w: 0.35, v: s.silent ? 0 : clamp((s.audioDb + 45) / 30) * 100 });
  if (s.brightness != null) parts.push({ w: 0.15, v: lightScore(s.brightness) });
  const wsum = parts.reduce((a, p) => a + p.w, 0);
  return round(parts.reduce((a, p) => a + p.w * p.v, 0) / wsum, 1);
}

// Retention curve: R[s] = share of viewers still watching at the start of second s (estimate).
export function retentionCurve(attention) {
  const R = [1];
  for (let s = 0; s < attention.length; s++) {
    const hazard = CUT_EXIT_BASE + CUT_EXIT_SLOPE * ((100 - attention[s]) / 100) ** 2;
    R.push(R[s] * (1 - hazard));
  }
  return R; // length = attention.length + 1; R[N] = completion
}

export function findRuns(flags) {
  const runs = [];
  let start = null;
  flags.forEach((f, i) => {
    if (f && start === null) start = i;
    if (!f && start !== null) { runs.push([start, i - 1]); start = null; }
  });
  if (start !== null) runs.push([start, flags.length - 1]);
  return runs;
}

// Main evaluation. signals: per-second measured array. ai: optional { contentScore0to15, hookNote, endingNote } or null.
export function evaluate(signals, { ai = null, hasAudio = true } = {}) {
  const n = signals.length;
  const attention = signals.map(attentionOf);
  const R = retentionCurve(attention);
  const completion = R[n];
  const avgWatchSec = R.slice(0, n).reduce((a, b) => a + b, 0);

  // Hook: first three seconds.
  const hookSlice = attention.slice(0, Math.min(3, n));
  const hookScore = round(avg(hookSlice), 1);

  // Ending: last three seconds.
  const endSlice = attention.slice(Math.max(0, n - 3));
  const endingScore = round(avg(endSlice), 1);

  const weakFlags = attention.map((a) => a < BORING_BELOW);
  const weakRuns = findRuns(weakFlags).filter(([a, b]) => b - a + 1 >= BORING_MIN_RUN);
  const longestStatic = Math.max(0, ...findRuns(signals.map((s) => s.motion < 1.5)).map(([a, b]) => b - a + 1));
  const totalCuts = signals.reduce((a, s) => a + s.cuts, 0);
  const cutsPerSec = n ? totalCuts / n : 0;
  const silentShare = hasAudio ? signals.filter((s) => s.silent).length / n : null;
  const meanDb = hasAudio ? avg(signals.map((s) => s.audioDb)) : null;
  const meanBrightness = avg(signals.map((s) => s.brightness).filter((x) => x != null));

  // Rubric.
  const items = [];
  items.push({
    key: 'beginning', label: 'قوة البداية', max: WEIGHTS.beginning,
    score: round(hookScore / 100 * WEIGHTS.beginning, 1),
    basis: `متوسط انتباه أول 3 ثوانٍ = ${hookScore}/100 (من الحركة والصوت والإضاءة)`,
  });
  const meanAttention = round(avg(attention), 1);
  items.push({
    key: 'retention', label: 'الاحتفاظ المتوقع (تقدير)', max: WEIGHTS.retention,
    score: round(meanAttention / 100 * WEIGHTS.retention, 1),
    basis: `متوسط الانتباه عبر الفيديو = ${meanAttention}/100`,
  });
  items.push({
    key: 'content', label: 'جودة المحتوى', max: WEIGHTS.content,
    score: ai && typeof ai.contentScore === 'number' ? round(clamp(ai.contentScore / 15, 0, 1) * WEIGHTS.content, 1) : null,
    basis: ai ? 'من تحليل الذكاء الاصطناعي للإطارات' : 'غير متاح: يحتاج تحليل الذكاء الاصطناعي (لم يُفعَّل)',
  });
  let pacingFactor = cutsPerSec === 0 ? 0.5 : cutsPerSec > 1.2 ? 0.6 : 1;
  const staticPenalty = clamp(longestStatic / 8);
  items.push({
    key: 'pacing', label: 'الإيقاع والمونتاج', max: WEIGHTS.pacing,
    score: round(pacingFactor * (1 - staticPenalty) * WEIGHTS.pacing, 1),
    basis: `${totalCuts} تغيير مشهد (${round(cutsPerSec, 2)} في الثانية)، أطول مدة بلا حركة = ${longestStatic} ث`,
  });
  if (hasAudio) {
    const loudFactor = meanDb != null && meanDb < -30 ? 0.7 : 1;
    items.push({
      key: 'audio', label: 'الصوت', max: WEIGHTS.audio,
      score: round((1 - silentShare) * loudFactor * WEIGHTS.audio, 1),
      basis: `نسبة الصمت ${Math.round(silentShare * 100)}%، متوسط الشدة ${round(meanDb, 1)} dBFS`,
    });
  } else {
    items.push({ key: 'audio', label: 'الصوت', max: WEIGHTS.audio, score: 0, basis: 'لا يوجد مسار صوت في الملف' });
  }
  items.push({
    key: 'visual', label: 'الجاذبية البصرية', max: WEIGHTS.visual,
    score: meanBrightness == null ? null : round(lightScore(meanBrightness) / 100 * WEIGHTS.visual, 1),
    basis: meanBrightness == null ? 'لا توجد بيانات إضاءة' : `متوسط السطوع ${round(meanBrightness, 0)} من 255`,
  });
  items.push({
    key: 'ending', label: 'النهاية', max: WEIGHTS.ending,
    score: round(endingScore / 100 * WEIGHTS.ending, 1),
    basis: `متوسط انتباه آخر 3 ثوانٍ = ${endingScore}/100`,
  });

  const scored = items.filter((i) => i.score != null);
  const coverage = scored.reduce((a, i) => a + i.max, 0);
  const rawTotal = round(scored.reduce((a, i) => a + i.score, 0), 1);
  const partial = coverage < 100;
  const scaled = round(coverage ? (rawTotal / coverage) * 100 : 0, 1);
  const grade = GRADES.find(([min]) => scaled >= min)[1];

  const best = indexOfMax(attention);
  const worst = indexOfMin(attention);
  const errors = buildErrors({ signals, attention, R, weakRuns, hookScore, endingScore, n, hasAudio });
  const strengths = buildStrengths({ signals, attention, n });

  return {
    attention,
    retention: R,
    hook: { score: hookScore, seconds: hookSlice.length },
    ending: { score: endingScore },
    completion: round(completion, 4),
    avgWatchSec: round(avgWatchSec, 2),
    retentionAt: { s1: round(R[1], 4), s3: round(R[Math.min(3, n)], 4), s5: round(R[Math.min(5, n)], 4) },
    dangerSec: firstDrop(R, 0.85),
    best: { sec: best, attention: attention[best] },
    worst: { sec: worst, attention: attention[worst] },
    weakRuns: weakRuns.map(([a, b]) => ({ start: a, end: b, avgAttention: round(avg(attention.slice(a, b + 1)), 1) })),
    longestStatic,
    cutsPerSec: round(cutsPerSec, 3),
    rubric: { items, rawTotal, coverage, scaled, grade, partial },
    errors,
    strengths,
  };
}

// Exposure score 0..100: full marks for 60..220 (of 255), falling off toward black or blown-out frames.
function lightScore(b) {
  return 100 * (1 - clamp(clamp((60 - b) / 60) + clamp((b - 220) / 35)));
}

function firstDrop(R, threshold) {
  const i = R.findIndex((r) => r <= threshold);
  return i === -1 ? null : i;
}

// Candidate errors, each ranked by the estimated completion gain if the problem were fixed.
function buildErrors({ signals, attention, R, weakRuns, hookScore, endingScore, n, hasAudio }) {
  const candidates = [];
  const gainIfFixed = (start, end) => {
    const improved = attention.slice();
    for (let s = start; s <= end; s++) improved[s] = Math.max(improved[s], 60);
    return round(retentionCurve(improved)[n] - R[n], 4);
  };

  for (const [a, b] of weakRuns) {
    const avgAttention = round(avg(attention.slice(a, b + 1)), 1);
    candidates.push({
      start: a, end: b, type: 'boring',
      problem: `مشهد ضعيف الانتباه من الثانية ${a} إلى ${b} (متوسط الانتباه ${avgAttention}/100)`,
      why: 'لا توجد حركة كافية ولا صوت قوي؛ المشاهد يتوقع أن لا شيء سيحدث.',
      effect: `احتمال خروج المشاهد يرتفع في هذه المدة؛ الخسارة التقديرية ${round((R[a] - R[b + 1]) * 100, 1)}٪ من المشاهدين.`,
      fix: 'احذف هذا المقطع أو اختصره، أو أضف حركة (لقطة جديدة، نص، تغيير زاوية) أو صوتًا واضحًا.',
      gain: gainIfFixed(a, b),
    });
  }

  if (hookScore < 50) {
    candidates.push({
      start: 0, end: Math.min(2, n - 1), type: 'hook',
      problem: `بداية ضعيفة: انتباه أول 3 ثوانٍ = ${hookScore}/100`,
      why: 'أول ثلاث ثوانٍ هي التي تقرر إن كان المشاهد سيستمر.',
      effect: 'أعلى نسبة خروج تحدث في البداية عادة؛ فقدان هنا يضعف كل ما بعده.',
      fix: 'ابدأ بالنتيجة أو بسؤال أو بحركة/صوت في الثانية الأولى، واحذف أي تمهيد.',
      gain: gainIfFixed(0, Math.min(2, n - 1)),
    });
  }

  const silentRuns = hasAudio ? findRuns(signals.map((s) => s.silent)).filter(([a, b]) => b - a + 1 >= 2) : [];
  for (const [a, b] of silentRuns) {
    candidates.push({
      start: a, end: b, type: 'silence',
      problem: `صمت متواصل من الثانية ${a} إلى ${b}`,
      why: 'لا يوجد صوت أو موسيقى في هذه المدة.',
      effect: 'الصمت الطويل يقلل الانتباه، خاصة على الهاتف بدون صوت مفعّل.',
      fix: 'أضف تعليقًا أو موسيقى أو مؤثرًا صوتيًا، أو احذف الصمت.',
      gain: gainIfFixed(a, b),
    });
  }

  for (const [a, b] of findRuns(signals.map((s) => s.brightness != null && s.brightness < 40))) {
    if (b - a + 1 < 2) continue;
    candidates.push({
      start: a, end: b, type: 'dark',
      problem: `إضاءة معتمة من الثانية ${a} إلى ${b}`,
      why: 'متوسط السطوع أقل من 40 من 255، والتفاصيل غير واضحة.',
      effect: 'المشاهد لا يرى ما يحدث بوضوح، فيتخطى المقطع.',
      fix: 'زد الإضاءة أو قرّب الكاميرا من المصدر الضوئي.',
      gain: gainIfFixed(a, b),
    });
  }

  if (n > 10) {
    const noCut = findRuns(signals.map((s) => s.cuts === 0 && s.motion < 1.5));
    for (const [a, b] of noCut) {
      if (b - a + 1 < 8) continue;
      candidates.push({
        start: a, end: b, type: 'pacing',
        problem: `لا تغيير مشهد ولا حركة تُذكر لمدة ${b - a + 1} ثوانٍ (من ${a} إلى ${b})`,
        why: 'إيقاع المونتاج بطيء في هذه المدة.',
        effect: 'الإيقاع البطيء الطويل يدفع المشاهد للتمرير.',
        fix: 'قسّم المقطع إلى لقطات أقصر، أو أضف لقطات مكملة (B-roll).',
        gain: gainIfFixed(a, b),
      });
    }
  }

  if (endingScore < 40) {
    candidates.push({
      start: Math.max(0, n - 3), end: n - 1, type: 'ending',
      problem: `نهاية ضعيفة: انتباه آخر 3 ثوانٍ = ${endingScore}/100`,
      why: 'النهاية لا تعطي المشاهد سببًا للبقاء أو للعودة.',
      effect: 'المشاهد الذي وصل إلى هنا قريب من الإكمال، لكن النهاية الباهتة تقلل المشاركة والتكرار.',
      fix: 'انهِ على سؤال أو مفاجأة أو عودة إلى بداية المقطع (loop).',
      gain: gainIfFixed(Math.max(0, n - 3), n - 1),
    });
  }

  // Drop non-boring findings that sit entirely inside a boring run: the boring finding already covers them.
  const boringRuns = candidates.filter((c) => c.type === 'boring');
  const deduped = candidates.filter((c) => c.type === 'boring' || !boringRuns.some((b) => c.start >= b.start && c.end <= b.end));

  return deduped
    .sort((x, y) => y.gain - x.gain || x.start - y.start)
    .slice(0, 10)
    .map((c, i) => ({
      rank: i + 1,
      ...c,
      timestamp: c.start === c.end ? `${c.start} ث` : `${c.start}–${c.end} ث`,
      gainNote: `تقدير داخلي: لو رُفع انتباه هذه المدة إلى 60/100 يتحسن إكمال المشاهدة بنحو ${round(c.gain * 100, 1)} نقطة مئوية (ليس وعدًا).`,
    }));
}

function buildStrengths({ signals, attention, n }) {
  const order = attention.map((a, i) => i).sort((a, b) => attention[b] - attention[a]);
  const picked = [];
  for (const i of order) {
    if (picked.every((p) => Math.abs(p - i) >= 2)) picked.push(i);
    if (picked.length === 5) break;
  }
  return picked.map((i) => {
    const s = signals[i];
    const reasons = [];
    if (s.motion >= 7) reasons.push(`حركة عالية (${s.motion})`);
    if (s.cuts > 0) reasons.push('تغيير مشهد');
    if (s.audioDb != null && !s.silent && s.audioDb > -25) reasons.push(`صوت واضح (${round(s.audioDb, 1)} dBFS)`);
    if (s.brightness != null && s.brightness >= 60 && s.brightness <= 200) reasons.push('إضاءة متوازنة');
    return {
      sec: i,
      attention: attention[i],
      reasons: reasons.length ? reasons : ['انتباه أعلى من متوسط الفيديو'],
      evidence: `الثانية ${i} بانتباه ${attention[i]}/100`,
    };
  }).filter(Boolean);
}

// Simulate edits on the measured timeline. Edits: { type:'remove', start, end } or { type:'move_start', sec, length }.
// Returns the new per-second signals (the timeline is re-indexed). Nothing is changed in the video file.
export function applyEdits(signals, edits) {
  let timeline = signals.map((s) => ({ ...s }));
  for (const e of edits) {
    if (e.type === 'remove') {
      timeline = timeline.filter((_, i) => i < e.start || i > e.end);
    } else if (e.type === 'move_start') {
      const block = timeline.slice(e.sec, e.sec + e.length);
      if (block.length) {
        timeline = [...block, ...timeline.slice(0, e.sec), ...timeline.slice(e.sec + e.length)];
      }
    }
    timeline = timeline.map((s, i) => ({ ...s, sec: i }));
  }
  return timeline;
}

// Suggests edits from the measured timeline: remove boring runs (not the final 3 seconds),
// and if the hook is weak, move the strongest 3-second block to the start.
export function suggestEdits(signals, evalResult) {
  const n = signals.length;
  const edits = [];
  for (const r of evalResult.weakRuns) {
    if (r.end >= n - 3) continue;
    edits.push({ type: 'remove', start: r.start, end: r.end, reason: `حذف مشهد الانتباه الضعيف ${r.start}–${r.end} ث` });
  }
  if (evalResult.hook.score < 50 && n > 6) {
    let bestStart = 0, bestAvg = -1;
    for (let s = 0; s + 3 <= n; s++) {
      const a = avg(evalResult.attention.slice(s, s + 3));
      if (a > bestAvg) { bestAvg = a; bestStart = s; }
    }
    if (bestStart > 0) {
      edits.push({ type: 'move_start', sec: bestStart, length: 3, reason: `نقل أقوى 3 ثوانٍ (${bestStart}–${bestStart + 2} ث) إلى البداية` });
    }
  }
  return edits;
}

// Before/after comparison: evaluates the original and the simulated timeline with the same engine.
export function simulateImprovement(signals, opts = {}) {
  const before = evaluate(signals, opts);
  const edits = suggestEdits(signals, before);
  const afterSignals = applyEdits(signals, edits);
  const after = afterSignals.length ? evaluate(afterSignals, opts) : null;
  return {
    edits,
    before: summarize(before),
    after: after ? summarize(after) : null,
    note: 'محاكاة على القياسات الحالية فقط. الفيديو الأصلي لم يُعدَّل، والنتائج تقديرية.',
  };
}

function summarize(r) {
  return {
    grade: r.rubric.grade,
    scaled: r.rubric.scaled,
    partial: r.rubric.partial,
    hookScore: r.hook.score,
    completion: r.completion,
    avgWatchSec: r.avgWatchSec,
    durationSec: r.attention.length,
  };
}

function indexOfMax(arr) { return arr.reduce((bi, v, i) => (v > arr[bi] ? i : bi), 0); }
function indexOfMin(arr) { return arr.reduce((bi, v, i) => (v < arr[bi] ? i : bi), 0); }
function round(n, d = 2) {
  if (n == null || Number.isNaN(n)) return null;
  const p = 10 ** d;
  return Math.round(n * p) / p;
}
