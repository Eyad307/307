// Orchestrates one analysis: probe -> decode -> measure -> score -> optional AI review -> store.
// Jobs run one at a time so a single small server does not decode several videos at once.
import fs from 'node:fs';
import path from 'node:path';
import { probe, readMotionFrames, readAudioSamples, extractFrames, LIMITS } from './media.js';
import { computeSignals, SILENCE_DB } from './features.js';
import { evaluate, simulateImprovement } from './scoring.js';
import { reviewFrames } from './ai.js';

let chain = Promise.resolve();

export function enqueueAnalysis(db, id, dataDir) {
  chain = chain.then(() => runAnalysis(db, id, dataDir)).catch(() => {});
  return chain;
}

export async function runAnalysis(db, id, dataDir) {
  const row = db.prepare('SELECT * FROM analyses WHERE id = ?').get(id);
  if (!row) return;
  const setStage = (stage) => db.prepare('UPDATE analyses SET stage = ?, updated_at = ? WHERE id = ?')
    .run(stage, new Date().toISOString(), id);
  db.prepare('UPDATE analyses SET status = ?, updated_at = ? WHERE id = ?').run('processing', new Date().toISOString(), id);

  const framesDir = path.join(dataDir, 'frames', id);
  try {
    setStage('قراءة بيانات الملف');
    const media = await probe(row.file_path);
    if (media.durationSec <= 0) throw new Error('مدة الفيديو غير معروفة أو صفر');
    if (media.durationSec > LIMITS.maxDurationSec) {
      throw new Error(`مدة الفيديو ${Math.round(media.durationSec)} ثانية، والحد الأقصى ${LIMITS.maxDurationSec} ثانية`);
    }

    setStage('تحليل الحركة والإضاءة لكل ثانية');
    const frames = await readMotionFrames(row.file_path);
    if (frames.length === 0) throw new Error('لم يتم استخراج أي إطار من الفيديو');

    setStage('تحليل الصوت');
    const sampleRate = LIMITS.audioRate;
    const samples = await readAudioSamples(row.file_path, media.hasAudio);

    const signals = computeSignals({
      frames, fps: LIMITS.motionFps, samples, sampleRate, durationSec: media.durationSec,
    });

    setStage('حساب التقييم والاحتفاظ');
    const hasAudio = media.hasAudio;
    const evaluation = evaluate(signals, { hasAudio });
    const improvement = simulateImprovement(signals, { hasAudio });

    setStage('الذكاء الاصطناعي لمراجعة الإطارات');
    let ai = { available: false, reason: 'غير مفعّل' };
    const extracted = await extractFrames(row.file_path, framesDir);
    try {
      ai = await reviewFrames(extracted, { title: row.title });
    } finally {
      fs.rmSync(framesDir, { recursive: true, force: true });
    }

    // Feed the AI score into the rubric when it is available, then re-evaluate.
    const finalEval = ai.available ? evaluate(signals, { hasAudio, ai }) : evaluation;

    const perSecond = buildPerSecond(signals, finalEval, ai);
    const result = {
      scaled: finalEval.rubric.scaled,
      grade: finalEval.rubric.grade,
      partial: finalEval.rubric.partial,
      rubric: finalEval.rubric,
      hook: finalEval.hook,
      ending: finalEval.ending,
      completion: finalEval.completion,
      avgWatchSec: finalEval.avgWatchSec,
      retentionAt: finalEval.retentionAt,
      dangerSec: finalEval.dangerSec,
      best: finalEval.best,
      worst: finalEval.worst,
      weakRuns: finalEval.weakRuns,
      longestStatic: finalEval.longestStatic,
      cutsPerSec: finalEval.cutsPerSec,
      errors: finalEval.errors,
      strengths: finalEval.strengths,
      perSecond,
      improvement,
      silenceDb: SILENCE_DB,
      measuredAt: new Date().toISOString(),
      method: 'قياسات حسابية من الملف (حركة، سطوع، صوت) + تقدير الاحتفاظ بنموذج داخلي. التوقع الإحصائي يعتمد على نتائجك الفعلية فقط.',
    };

    db.prepare(`UPDATE analyses SET status = 'done', stage = 'اكتمل', error = NULL,
      media_json = ?, signals_json = ?, result_json = ?, ai_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(media),
      JSON.stringify(signals),
      JSON.stringify(result),
      JSON.stringify(ai),
      new Date().toISOString(),
      id,
    );
  } catch (err) {
    fs.rmSync(framesDir, { recursive: true, force: true });
    db.prepare(`UPDATE analyses SET status = 'failed', stage = 'فشل', error = ?, updated_at = ? WHERE id = ?`)
      .run(String(err.message || err).slice(0, 500), new Date().toISOString(), id);
  }
}

// Per-second table: every measured value and flag, plus the nearest AI note when available.
function buildPerSecond(signals, ev, ai) {
  const aiBySec = new Map();
  if (ai && ai.available) for (const f of ai.frames) aiBySec.set(Math.floor(f.sec), f);
  return signals.map((s, i) => {
    const a = ev.attention[i];
    const flags = [];
    if (a < 35) flags.push('لحظة مملة');
    if (s.silent) flags.push('صمت');
    if (s.brightness != null && s.brightness < 40) flags.push('معتم');
    if (s.cuts > 0) flags.push('تغيير مشهد');
    const aiFrame = aiBySec.get(i) || null;
    return {
      sec: i,
      attention: a,
      retentionStart: round(ev.retention[i], 4),
      motion: s.motion,
      audioDb: s.audioDb,
      brightness: s.brightness,
      contrast: s.contrast,
      cuts: s.cuts,
      flags,
      ai: aiFrame ? { description: aiFrame.description, dropRisk: aiFrame.dropRisk, note: aiFrame.note } : null,
    };
  });
}

function round(n, d) {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}
