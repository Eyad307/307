// View forecasting. Numbers are produced ONLY from this account's own past videos where the real view counts were recorded.
// With fewer than MIN_SAMPLES such videos, the forecast refuses to give numbers and says so.
export const MIN_SAMPLES = 5;
export const RELIABLE_SAMPLES = 10;
const SIGMA_FLOOR = 0.25; // in log10 units: never claim tighter precision than this

// history: [{ quality: 0..100 (scaled score), views: number }]
// current: { quality: 0..100 }
export function forecastViews(history, current) {
  const usable = history.filter((h) => Number.isFinite(h.quality) && Number.isFinite(h.views) && h.views >= 0);
  const n = usable.length;
  if (n < MIN_SAMPLES) {
    return {
      status: 'insufficient_data',
      samples: n,
      needed: MIN_SAMPLES,
      qualityIndex: current.quality,
      message: `البيانات غير كافية لتوقع موثوق. تحتاج ${MIN_SAMPLES} فيديوهات على الأقل مع عدد المشاهدات الفعلي، ولديك ${n}. أدخل نتائج الفيديوهات المنشورة سابقًا لتفعيل التوقع.`,
    };
  }

  const xs = usable.map((h) => h.quality);
  const ys = usable.map((h) => Math.log10(h.views + 1));
  const mx = mean(xs);
  const my = mean(ys);
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  if (sxx === 0) {
    return {
      status: 'insufficient_data',
      samples: n,
      needed: MIN_SAMPLES,
      qualityIndex: current.quality,
      message: 'كل الفيديوهات السابقة لها نفس درجة الجودة تقريبًا، لذلك لا يمكن قياس أثر الجودة على المشاهدات.',
    };
  }
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / sxx;
  const intercept = my - slope * mx;
  const sse = xs.reduce((a, x, i) => a + (ys[i] - (intercept + slope * x)) ** 2, 0);
  const residualSd = n > 2 ? Math.sqrt(sse / (n - 2)) : SIGMA_FLOOR;
  const sigma = Math.max(SIGMA_FLOOR, residualSd) * Math.sqrt(1 + 1 / n);

  const mu = intercept + slope * current.quality;
  const toViews = (logv) => Math.round(10 ** logv - 1);
  const prob = (threshold) => round(1 - normalCdf((Math.log10(threshold) - mu) / sigma), 3);

  const warnings = [];
  if (n < RELIABLE_SAMPLES) warnings.push(`العينة صغيرة (${n} فيديوهات). النتائج أقل دقة وستتحسن مع إضافة المزيد.`);
  if (slope <= 0) warnings.push('في بياناتك لا توجد علاقة إيجابية واضحة بين الجودة والمشاهدات، والتوقع يعتمد على المتوسط فقط.');

  return {
    status: 'ok',
    samples: n,
    qualityIndex: current.quality,
    min: toViews(mu - 1.2816 * sigma),   // ~10th percentile
    avg: toViews(mu),                    // median of the fitted log-normal
    max: toViews(mu + 1.2816 * sigma),   // ~90th percentile
    probabilities: {
      atLeast1k: prob(1_000),
      atLeast10k: prob(10_000),
      atLeast100k: prob(100_000),
      wideReach: prob(100_000),          // "الانتشار الواسع" defined as 100k+ views
    },
    model: {
      type: 'log-linear regression on this account\'s own recorded videos',
      slopePerQualityPoint: round(slope, 4),
      residualSdLog10: round(residualSd, 3),
    },
    warnings,
    disclaimer: 'توقع إحصائي تقديري من تاريخ هذا الحساب فقط. ليس ضمانًا، ولا يأخذ في الاعتبار توقيت النشر أو الخوارزمية أو الترند.',
  };
}

function mean(a) { return a.reduce((x, y) => x + y, 0) / a.length; }

// Standard normal CDF (Abramowitz & Stegun 7.1.26 erf approximation; max error ~1.5e-7).
export function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

function round(n, d) {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}
