// Optional multimodal review of sampled frames through the Anthropic Messages API.
// Enabled only when ANTHROPIC_API_KEY is set. Without it, the result is { available: false } and nothing is invented.
import fs from 'node:fs';

const API_URL = process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1/messages';
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const MAX_FRAMES = 60;

export function aiEnabled() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function pickFrames(frames) {
  if (frames.length <= MAX_FRAMES) return frames;
  const step = frames.length / MAX_FRAMES;
  return Array.from({ length: MAX_FRAMES }, (_, i) => frames[Math.floor(i * step)]);
}

const SYSTEM = `أنت محلل محتوى فيديو قصير صارم. لا تجامل المستخدم ولا ترفع التقييم لإرضائه.
ستصلك صور لإطارات من فيديو، كل صورة تمثل لحظة زمنية محددة مذكورة بالثانية.
أجب بـ JSON فقط بالشكل التالي دون أي نص آخر:
{
  "contentScore": رقم من 0 إلى 15 يمثل جودة المحتوى ووضوح الفكرة,
  "hookNote": "جملة واحدة تصف قوة البداية بناءً على الإطارات الأولى",
  "endingNote": "جملة واحدة تصف النهاية",
  "frames": [ { "sec": رقم الثانية, "description": "ماذا يظهر", "dropRisk": "low|medium|high", "note": "سبب الخطر أو الجاذبية" } ]
}
قيّم فقط ما تراه في الصور. إذا لم تستطع الحكم على شيء فاكتب ذلك صراحة.`;

// frames: [{ index, timeSec, path }] from media.extractFrames.
export async function reviewFrames(frames, { title = '' } = {}) {
  if (!aiEnabled()) return { available: false, reason: 'لم يتم ضبط مفتاح الذكاء الاصطناعي (ANTHROPIC_API_KEY)' };
  const chosen = pickFrames(frames);
  if (chosen.length === 0) return { available: false, reason: 'لم يتم استخراج أي إطار' };

  const content = [];
  for (const f of chosen) {
    content.push({ type: 'text', text: `الثانية ${f.timeSec}:` });
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(f.path).toString('base64') },
    });
  }
  content.push({ type: 'text', text: `عنوان الفيديو (إن وُجد): ${title.slice(0, 200)}` });

  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 4000, system: SYSTEM, messages: [{ role: 'user', content }] }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    return { available: false, reason: `تعذر الاتصال بخدمة الذكاء الاصطناعي: ${e.message}` };
  }
  if (!res.ok) {
    return { available: false, reason: `خدمة الذكاء الاصطناعي رفضت الطلب (${res.status})` };
  }
  const body = await res.json();
  const text = (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = parseJsonLoose(text);
  if (!parsed) return { available: false, reason: 'تعذر قراءة رد الذكاء الاصطناعي كـ JSON' };
  return {
    available: true,
    model: MODEL,
    sampledSeconds: chosen.map((f) => f.timeSec),
    contentScore: clampNum(parsed.contentScore, 0, 15),
    hookNote: String(parsed.hookNote || '').slice(0, 500),
    endingNote: String(parsed.endingNote || '').slice(0, 500),
    frames: Array.isArray(parsed.frames) ? parsed.frames.slice(0, MAX_FRAMES).map((f) => ({
      sec: Number(f.sec),
      description: String(f.description || '').slice(0, 500),
      dropRisk: ['low', 'medium', 'high'].includes(f.dropRisk) ? f.dropRisk : 'medium',
      note: String(f.note || '').slice(0, 500),
    })) : [],
  };
}

function parseJsonLoose(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

function clampNum(x, lo, hi) {
  const n = Number(x);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null;
}
