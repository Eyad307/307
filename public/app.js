// X3O7A ANALYZER front end. Vanilla JS, no build step. All user-supplied text is inserted with textContent.
const app = document.getElementById('app');
const nav = document.getElementById('nav');
const account = document.getElementById('account');
const userEmail = document.getElementById('userEmail');
const logoutBtn = document.getElementById('logoutBtn');

let pollTimer = null;
let chart = null; // { canvas, attention, retention, cursor }

// ---------- helpers ----------
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

async function api(method, url, body, { form = false } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    if (form) opts.body = body;
    else { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const err = new Error(data?.error || `خطأ ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const n0 = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US'));
const n1 = (x, d = 1) => (x == null || Number.isNaN(x) ? '—' : Number(x).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }));
const pct = (x, d = 1) => (x == null ? '—' : `${n1(x * 100, d)}٪`);
const dt = (iso) => (iso ? new Date(iso).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const gradeClass = (g) => (g === 'ممتاز' || g === 'قوي' ? 'ok' : g === 'جيد' || g === 'متوسط' ? 'gold' : 'bad');

function setView(...nodes) {
  clearTimeout(pollTimer);
  chart = null;
  app.replaceChildren(...nodes);
}

function setActiveNav() {
  const hash = location.hash.split('/')[1] || 'dashboard';
  for (const a of nav.querySelectorAll('a')) {
    a.classList.toggle('active', a.getAttribute('href') === `#/${hash}`);
  }
}

// ---------- boot ----------
async function boot() {
  let me = null;
  try { me = (await api('GET', '/api/me')).user; } catch { me = null; }
  if (!me) {
    nav.classList.add('hidden');
    account.classList.add('hidden');
    return authView('login');
  }
  nav.classList.remove('hidden');
  account.classList.remove('hidden');
  userEmail.textContent = me.email;
  route();
}

window.addEventListener('hashchange', route);
logoutBtn.addEventListener('click', async () => {
  await api('POST', '/api/auth/logout').catch(() => {});
  location.hash = '';
  boot();
});

function route() {
  setActiveNav();
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const [page, id, tab] = parts;
  if (!page || page === 'dashboard') return dashboardView();
  if (page === 'new') return newView();
  if (page === 'history') return historyView();
  if (page === 'compare') return compareView();
  if (page === 'analysis' && id) return analysisView(id, tab || 'overview');
  return dashboardView();
}

// ---------- auth ----------
function authView(mode) {
  const isSignup = mode === 'signup';
  const err = el('p', { class: 'error' });
  const email = el('input', { type: 'email', required: true, autocomplete: 'email', dir: 'ltr' });
  const password = el('input', { type: 'password', required: true, minlength: 8, autocomplete: isSignup ? 'new-password' : 'current-password', dir: 'ltr' });
  const submit = el('button', { type: 'submit' }, isSignup ? 'إنشاء الحساب' : 'تسجيل الدخول');
  const form = el('form', {
    class: 'card auth',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      submit.disabled = true;
      try {
        await api('POST', isSignup ? '/api/auth/signup' : '/api/auth/login', { email: email.value, password: password.value });
        location.hash = '#/dashboard';
        boot();
      } catch (ex) {
        err.textContent = ex.message;
      } finally {
        submit.disabled = false;
      }
    },
  },
    el('h1', {}, isSignup ? 'حساب جديد' : 'تسجيل الدخول'),
    el('p', { class: 'muted' }, 'كل تحليل محفوظ لحسابك وحده.'),
    el('label', {}, 'البريد الإلكتروني', email),
    el('label', {}, 'كلمة المرور (8 أحرف على الأقل)', password),
    err,
    submit,
    el('p', { class: 'small muted' },
      isSignup ? 'لديك حساب؟ ' : 'ليس لديك حساب؟ ',
      el('a', { href: '#', onclick: (e) => { e.preventDefault(); authView(isSignup ? 'login' : 'signup'); } },
        isSignup ? 'سجّل الدخول' : 'أنشئ حسابًا')),
  );
  setView(form);
}

// ---------- dashboard ----------
async function dashboardView() {
  const d = await api('GET', '/api/dashboard');
  const stat = (label, value, plain = false) => el('div', { class: 'card stat' },
    el('div', { class: 'label' }, label), el('div', { class: `value${plain ? ' plain' : ''}` }, value));
  setView(
    el('h1', {}, 'لوحة التحكم'),
    el('p', { class: 'muted' }, 'ملخص تحليلاتك المكتملة.'),
    el('div', { class: 'grid' },
      stat('التحليلات المكتملة', n0(d.analysesDone)),
      stat('متوسط التقييم (من 100)', d.averageScore == null ? '—' : n1(d.averageScore)),
      stat('مع نتائج فعلية', n0(d.withActualResults)),
      stat('أفضل فيديو', d.best ? `${n1(d.best.scaled)}` : '—', true),
    ),
    d.analysesDone === 0
      ? el('div', { class: 'card' }, el('p', {}, 'لا توجد تحليلات بعد. '), el('a', { href: '#/new' }, 'ارفع أول فيديو للتحليل'))
      : el('div', { class: 'card' },
        el('h2', {}, 'آخر التحليلات'),
        recentTable(d.recent)),
    el('div', { class: 'notice' },
      'لعرض توقعات المشاهدات، أدخل عدد المشاهدات الفعلي لفيديوهاتك المنشورة (5 على الأقل).'),
  );
}

function recentTable(rows) {
  return el('div', { class: 'table-wrap' }, el('table', {},
    el('thead', {}, el('tr', {}, el('th', {}, 'العنوان'), el('th', {}, 'التقييم'), el('th', {}, 'التصنيف'), el('th', {}, 'المشاهدات الفعلية'), el('th', {}, 'التاريخ'))),
    el('tbody', {}, rows.map((r) => el('tr', { class: 'clickable', onclick: () => { location.hash = `#/analysis/${r.id}`; } },
      el('td', {}, r.title),
      el('td', {}, n1(r.scaled)),
      el('td', {}, el('span', { class: `badge ${gradeClass(r.grade)}` }, r.grade || '—')),
      el('td', {}, n0(r.views)),
      el('td', {}, dt(r.createdAt)))))));
}

// ---------- new analysis ----------
function newView() {
  let file = null;
  const titleInput = el('input', { type: 'text', maxlength: 120, placeholder: 'مثال: حزمة صوت ببجي - الجزء 2' });
  const fileInput = el('input', { type: 'file', accept: 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm' });
  const fileName = el('p', { class: 'muted' }, 'لم يتم اختيار ملف');
  const err = el('p', { class: 'error' });
  const submit = el('button', { type: 'button', disabled: true }, 'ابدأ التحليل');
  const zone = el('label', { class: 'dropzone' }, fileInput,
    el('h3', {}, 'اسحب الفيديو هنا أو اضغط للاختيار'),
    el('p', { class: 'muted small' }, 'mp4 أو mov أو m4v أو webm، حتى 200 ميغابايت، ومدة حتى 10 دقائق.'),
    fileName);
  zone.style.display = 'block';

  function pick(f) {
    file = f || null;
    fileName.textContent = file ? `${file.name} (${(file.size / 1048576).toFixed(1)} ميغابايت)` : 'لم يتم اختيار ملف';
    submit.disabled = !file;
  }
  fileInput.addEventListener('change', () => pick(fileInput.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('drag'); }));
  zone.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));

  submit.addEventListener('click', async () => {
    err.textContent = '';
    submit.disabled = true;
    submit.textContent = 'جارٍ الرفع…';
    try {
      const form = new FormData();
      form.append('video', file);
      form.append('title', titleInput.value.trim());
      const { id } = await api('POST', '/api/analyses', form, { form: true });
      location.hash = `#/analysis/${id}`;
    } catch (e) {
      err.textContent = e.message;
      submit.disabled = false;
      submit.textContent = 'ابدأ التحليل';
    }
  });

  setView(
    el('h1', {}, 'تحليل فيديو جديد'),
    el('p', { class: 'muted' }, 'يُحلَّل الفيديو ثانية بثانية: الحركة والإضاءة والصوت، ثم يُحسب التقييم وتقدير الاحتفاظ.'),
    el('div', { class: 'card' },
      el('label', {}, 'عنوان التحليل (اختياري)', titleInput),
      zone,
      err,
      el('div', { class: 'mt' }, submit)),
    el('div', { class: 'notice' },
      'التحليل يقيس ما في الملف فعلًا. أما نسبة الاحتفاظ والتوقعات فهي تقديرات، وتوقع المشاهدات يحتاج نتائجك الفعلية المنشورة.'),
  );
}

// ---------- history ----------
async function historyView() {
  const { analyses } = await api('GET', '/api/analyses');
  const rows = analyses.map((a) => el('tr', { class: a.status === 'done' ? 'clickable' : '', onclick: a.status === 'done' ? () => { location.hash = `#/analysis/${a.id}`; } : null },
    el('td', {}, a.title),
    el('td', {}, dt(a.createdAt)),
    el('td', {}, a.durationSec == null ? '—' : `${n1(a.durationSec, 0)} ث`),
    el('td', {}, a.status === 'done'
      ? el('span', {}, n1(a.scaled), ' ', el('span', { class: `badge ${gradeClass(a.grade)}` }, a.grade))
      : el('span', { class: `badge ${a.status === 'failed' ? 'bad' : ''}` }, a.status === 'failed' ? `فشل: ${a.error || ''}` : a.stage)),
    el('td', {}, n0(a.actualViews)),
    el('td', {}, el('button', {
      class: 'danger small-btn',
      onclick: async (e) => {
        e.stopPropagation();
        if (!confirm('حذف هذا التحليل نهائيًا؟')) return;
        try { await api('DELETE', `/api/analyses/${a.id}`); historyView(); } catch (ex) { alert(ex.message); }
      },
    }, 'حذف')),
  ));
  setView(
    el('h1', {}, 'سجل التحليلات'),
    analyses.length === 0
      ? el('p', { class: 'muted' }, 'لا توجد تحليلات بعد.')
      : el('div', { class: 'card table-wrap' }, el('table', {},
        el('thead', {}, el('tr', {}, el('th', {}, 'العنوان'), el('th', {}, 'التاريخ'), el('th', {}, 'المدة'), el('th', {}, 'التقييم'), el('th', {}, 'المشاهدات الفعلية'), el('th', {}, ''))),
        el('tbody', {}, rows))),
  );
  if (analyses.some((a) => a.status === 'queued' || a.status === 'processing')) {
    pollTimer = setTimeout(() => { if (location.hash.startsWith('#/history')) historyView(); }, 3000);
  }
}

// ---------- compare ----------
async function compareView() {
  const { analyses } = await api('GET', '/api/analyses');
  const done = analyses.filter((a) => a.status === 'done');
  const selected = new Set();
  const out = el('div');
  const boxes = done.map((a) => {
    const cb = el('input', { type: 'checkbox', value: a.id });
    cb.addEventListener('change', () => {
      if (cb.checked) { if (selected.size >= 4) { cb.checked = false; return; } selected.add(a.id); }
      else selected.delete(a.id);
      renderCompare();
    });
    return el('label', { class: 'check' }, cb, `${a.title} — ${n1(a.scaled)} (${a.grade})`);
  });

  async function renderCompare() {
    out.replaceChildren();
    if (selected.size < 2) { out.append(el('p', { class: 'muted' }, 'اختر فيديوين على الأقل (وحتى 4) للمقارنة.')); return; }
    const items = await Promise.all([...selected].map((id) => api('GET', `/api/analyses/${id}`)));
    const metric = (label, fn) => el('tr', {}, el('th', {}, label), ...items.map((it) => el('td', {}, fn(it))));
    out.append(el('div', { class: 'card table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'المقياس'), ...items.map((it) => el('th', {}, it.title)))),
      el('tbody', {},
        metric('التقييم من 100', (it) => n1(it.result.scaled)),
        metric('التصنيف', (it) => it.result.grade),
        metric('الانتباه في أول 3 ثوانٍ', (it) => n1(it.result.hook.score)),
        metric('الانتباه في آخر 3 ثوانٍ', (it) => n1(it.result.ending.score)),
        metric('الإكمال المتوقع (تقدير)', (it) => pct(it.result.completion)),
        metric('متوسط المشاهدة المتوقع (ث، تقدير)', (it) => n1(it.result.avgWatchSec)),
        metric('أطول مدة بلا حركة (ث)', (it) => n0(it.result.longestStatic)),
        metric('تغييرات المشهد في الثانية', (it) => n1(it.result.cutsPerSec, 2)),
        metric('عدد الأخطاء المرصودة', (it) => n0(it.result.errors.length)),
        metric('المشاهدات الفعلية', (it) => n0(it.actual?.views)),
        metric('الإكمال الفعلي', (it) => pct(it.actual?.completionRate)),
      ))));
  }

  setView(
    el('h1', {}, 'مقارنة الفيديوهات'),
    el('p', { class: 'muted' }, 'قارن النتائج القياسية مع الأرقام الفعلية حيث أُدخلت.'),
    el('div', { class: 'card' }, ...boxes),
    out,
  );
  if (done.length === 0) out.append(el('p', { class: 'muted' }, 'لا توجد تحليلات مكتملة للمقارنة.'));
}

// ---------- analysis page ----------
const TABS = [
  ['overview', 'الملخص'],
  ['forecast', 'توقع المشاهدات'],
  ['seconds', 'ثانية بثانية'],
  ['dropoff', 'نقاط الخروج'],
  ['strengths', 'القوة والضعف'],
  ['errors', 'تقرير الأخطاء'],
  ['improve', 'محاكي التحسين'],
  ['ai', 'مراجعة الذكاء الاصطناعي'],
  ['actual', 'النتائج الفعلية'],
];

async function analysisView(id, tab) {
  const a = await api('GET', `/api/analyses/${id}`);
  const head = el('div', { class: 'form-row' },
    el('h1', { class: 'grow' }, a.title),
    el('button', { class: 'danger small-btn', onclick: async () => {
      if (!confirm('حذف هذا التحليل نهائيًا؟')) return;
      await api('DELETE', `/api/analyses/${id}`).then(() => { location.hash = '#/history'; }).catch((e) => alert(e.message));
    } }, 'حذف'));
  const sub = el('p', { class: 'muted small' }, `أُنشئ ${dt(a.createdAt)}`);

  if (a.status === 'queued' || a.status === 'processing') {
    setView(head, sub,
      el('div', { class: 'card' },
        el('h3', {}, a.stage || 'جارٍ التحليل'),
        el('div', { class: 'progress' }, el('div')),
        el('p', { class: 'muted small' }, 'الصفحة تتحدث تلقائيًا.')));
    pollTimer = setTimeout(() => { if (location.hash === `#/analysis/${id}/${tab}` || location.hash === `#/analysis/${id}`) analysisView(id, tab); }, 2000);
    return;
  }
  if (a.status === 'failed') {
    setView(head, sub,
      el('div', { class: 'card' }, el('h3', { class: 'error' }, 'فشل التحليل'), el('p', {}, a.error || 'سبب غير معروف.')),
      el('p', { class: 'muted small' }, 'تأكد أن الملف فيديو سليم وأن مدته لا تتجاوز 10 دقائق، ثم ارفعه من جديد.'));
    return;
  }

  const r = a.result;
  const tabBar = el('nav', { class: 'tabs' }, TABS.map(([key, label]) =>
    el('a', { href: `#/analysis/${id}/${key}`, class: key === tab ? 'active' : '' }, label)));

  const video = el('video', { controls: true, preload: 'metadata', src: `/api/analyses/${id}/video` });
  const canvas = el('canvas', { class: 'timeline', height: 190 });
  const legend = el('div', { class: 'legend' },
    el('span', {}, el('i', { class: 'dot dot-gold' }), 'انتباه (تقدير)'),
    el('span', {}, el('i', { class: 'dot dot-bad' }), 'لحظة مملة (<35)'),
    el('span', {}, el('i', { class: 'dot dot-text' }), 'احتفاظ متوقع (يمين: 0–100٪)'));
  const player = el('div', { class: 'player-wrap' }, el('div', {}, video), el('div', {}, canvas, legend));

  setView(head, sub, player, tabBar, el('div', { id: 'tabContent' }, ...renderTab(tab, a, video)));
  chart = {
    canvas,
    attention: r.perSecond.map((s) => s.attention),
    retention: r.perSecond.map((s) => s.retentionStart),
    perSecond: r.perSecond,
    cursor: 0,
  };
  drawChart();
  video.addEventListener('timeupdate', () => {
    if (!chart) return;
    chart.cursor = Math.floor(video.currentTime);
    drawChart();
  });
  canvas.addEventListener('click', (e) => {
    const sec = secondAt(e);
    if (sec != null) { video.currentTime = sec; video.play().catch(() => {}); }
  });
  canvas.addEventListener('mousemove', (e) => showTip(e));
  canvas.addEventListener('mouseleave', hideTip);
}

function renderTab(tab, a, video) {
  const r = a.result;
  switch (tab) {
    case 'forecast': return [forecastPanel(a.id)];
    case 'seconds': return [secondsPanel(r, video)];
    case 'dropoff': return [dropoffPanel(r, video)];
    case 'strengths': return [strengthsPanel(r, video)];
    case 'errors': return [errorsPanel(r, video)];
    case 'improve': return [improvePanel(r)];
    case 'ai': return [aiPanel(a.ai)];
    case 'actual': return [actualPanel(a)];
    default: return [overviewPanel(a)];
  }
}

function overviewPanel(a) {
  const r = a.result;
  const m = a.media;
  const rows = r.rubric.items.map((it) => el('tr', {},
    el('td', {}, it.label),
    el('td', {}, it.score == null ? el('span', { class: 'badge' }, 'غير متاح') : `${n1(it.score)} / ${it.max}`),
    el('td', { class: 'small' }, it.basis)));
  return el('div', {},
    el('div', { class: 'grid' },
      stat('التقييم من 100', n1(r.scaled), false),
      stat('التصنيف', r.grade, true),
      stat('الإكمال المتوقع (تقدير)', pct(r.completion)),
      stat('متوسط المشاهدة المتوقع (تقدير)', `${n1(r.avgWatchSec)} ث`),
      stat('المدة', `${n1(m.durationSec, 1)} ث`),
    ),
    r.rubric.partial ? el('div', { class: 'notice' },
      `التقييم جزئي: يغطي ${r.rubric.coverage} من 100 نقطة. الجزء الناقص (جودة المحتوى) يحتاج تحليل الذكاء الاصطناعي، ولم يُفعَّل. التصنيف محسوب على الجزء المغطى فقط.`) : null,
    el('div', { class: 'card table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'المعيار'), el('th', {}, 'النتيجة'), el('th', {}, 'الأساس'))),
      el('tbody', {}, rows))),
    el('div', { class: 'card' },
      el('h3', {}, 'ملف الفيديو'),
      el('p', { class: 'small' }, `الأبعاد ${m.width}×${m.height}، ${n1(m.fps, 2)} إطار/ث، ترميز ${m.videoCodec}، ${m.hasAudio ? `صوت (${m.audioCodec})` : 'بدون صوت'}`),
      el('p', { class: 'small muted' }, r.method)),
  );
}

function stat(label, value, plain = false) {
  return el('div', { class: 'card stat' }, el('div', { class: 'label' }, label), el('div', { class: `value${plain ? ' plain' : ''}` }, value));
}

function forecastPanel(id) {
  const box = el('div', { class: 'card' }, el('p', { class: 'muted' }, 'جارٍ الحساب…'));
  loadForecast(id, box);
  return box;
}

async function loadForecast(id, box) {
  try {
    const f = await api('GET', `/api/forecast/${id}`);
    if (f.status !== 'ok') {
      box.replaceChildren(
        el('h3', {}, 'البيانات غير كافية لتوقع موثوق'),
        el('p', {}, f.message),
        el('p', { class: 'small' }, `الفيديوهات المسجلة بنتائجها الفعلية: ${f.samples} من ${f.needed} المطلوبة.`),
        el('p', { class: 'small muted' }, `درجة جودة هذا الفيديو: ${n1(f.qualityIndex)} من 100 (لا تعني عدد مشاهدات).`),
        el('a', { href: '#/analysis/' + id + '/actual' }, 'أدخل النتائج الفعلية لفيديو منشور'));
    } else {
      const p = f.probabilities;
      box.replaceChildren(
        el('h3', {}, 'توقع المشاهدات (إحصائي، من تاريخ هذا الحساب)'),
        el('div', { class: 'grid' },
          stat('الحد الأدنى المتوقع', n0(f.min), true),
          stat('التوقع المتوسط', n0(f.avg), true),
          stat('الحد الأعلى المحتمل', n0(f.max), true)),
        el('p', { class: 'small muted' }, 'الحد الأدنى والأعلى يمثلان الشريحة 10٪ و90٪ من التوزيع المتوقع.'),
        el('h3', {}, 'الاحتمالات'),
        el('table', {}, el('tbody', {},
          el('tr', {}, el('th', {}, '1,000 مشاهدة أو أكثر'), el('td', {}, pct(p.atLeast1k))),
          el('tr', {}, el('th', {}, '10,000 مشاهدة أو أكثر'), el('td', {}, pct(p.atLeast10k))),
          el('tr', {}, el('th', {}, '100,000 مشاهدة أو أكثر (الانتشار الواسع)'), el('td', {}, pct(p.wideReach))))),
        ...f.warnings.map((w) => el('div', { class: 'notice' }, w)),
        el('p', { class: 'small muted' }, `العينة: ${f.samples} فيديو. النموذج: ${f.model.type}. ميل العلاقة: ${f.model.slopePerQualityPoint} لكل نقطة جودة.`),
        el('p', { class: 'small muted' }, f.disclaimer));
    }
  } catch (e) {
    box.replaceChildren(el('p', { class: 'error' }, e.message));
  }
}

function secondsPanel(r, video) {
  const rows = r.perSecond.map((s) => el('tr', {
    class: 'clickable' + (s.attention < 35 ? ' bad' : s.attention >= 60 ? ' good' : ''),
    onclick: () => { video.currentTime = s.sec; video.play().catch(() => {}); },
  },
    el('td', { class: 'mono' }, s.sec),
    el('td', {}, n1(s.attention)),
    el('td', {}, pct(s.retentionStart)),
    el('td', {}, n1(s.motion, 2)),
    el('td', {}, s.audioDb == null ? '—' : `${n1(s.audioDb, 1)} dB`),
    el('td', {}, s.brightness == null ? '—' : n0(Math.round(s.brightness))),
    el('td', {}, s.cuts),
    el('td', {}, s.flags.map((f) => el('span', { class: 'badge flag' }, f))),
    el('td', { class: 'small' }, s.ai ? s.ai.description : '')));
  return el('div', { class: 'card table-wrap' },
    el('p', { class: 'small muted' }, 'اضغط أي ثانية للانتقال إليها في الفيديو. الانتباه والاحتفاظ تقديران من القياسات، ووصف المشهد يأتي من الذكاء الاصطناعي عند توفره فقط.'),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'الثانية'), el('th', {}, 'الانتباه /100'), el('th', {}, 'الاحتفاظ عند البداية'), el('th', {}, 'الحركة'), el('th', {}, 'الصوت'), el('th', {}, 'السطوع'), el('th', {}, 'قطع'), el('th', {}, 'ملاحظات'), el('th', {}, 'وصف المشهد (AI)'))),
      el('tbody', {}, rows)));
}

function dropoffPanel(r, video) {
  const seekBtn = (sec) => el('button', { class: 'ghost small-btn', onclick: () => { video.currentTime = sec; video.play().catch(() => {}); } }, `انتقل إلى ${sec} ث`);
  const rows = r.weakRuns.map((w) => el('tr', { class: 'bad' },
    el('td', {}, `${w.start}–${w.end} ث`),
    el('td', {}, `${w.end - w.start + 1} ث`),
    el('td', {}, n1(w.avgAttention)),
    el('td', {}, seekBtn(w.start))));
  return el('div', {},
    el('div', { class: 'grid' },
      stat('أول نقطة فقدان 15٪ (تقدير)', r.dangerSec == null ? 'لا توجد' : `${r.dangerSec} ث`, true),
      stat('أسوأ ثانية', `${r.worst.sec} ث (${n1(r.worst.attention)})`, true),
      stat('أفضل ثانية', `${r.best.sec} ث (${n1(r.best.attention)})`, true),
      stat('أطول مدة بلا حركة', `${r.longestStatic} ث`, true)),
    el('div', { class: 'card' },
      el('h3', {}, 'مشاهد مرشحة للحذف (انتباه ضعيف متواصل 3 ثوانٍ أو أكثر)'),
      r.weakRuns.length === 0
        ? el('p', { class: 'muted' }, 'لم يُرصد مشهد ضعيف متواصل.')
        : el('div', { class: 'table-wrap' }, el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'المدة'), el('th', {}, 'الطول'), el('th', {}, 'متوسط الانتباه'), el('th', {}, ''))),
          el('tbody', {}, rows))),
      el('h3', {}, 'مشهد يستحق التقديم'),
      el('p', {}, `الثانية ${r.best.sec} بانتباه ${n1(r.best.attention)}/100. `, seekBtn(r.best.sec)),
      el('h3', {}, 'هل تنتهي بنهاية تجعل المشاهد يكمل؟'),
      el('p', {}, `انتباه آخر 3 ثوانٍ: ${n1(r.ending.score)}/100. ${r.ending.score < 40 ? 'النهاية ضعيفة وتدفع المشاهد للخروج.' : 'النهاية مقبولة من ناحية القياسات.'}`)),
    el('p', { class: 'small muted' }, 'نقطة الخروج هنا مبنية على تقدير داخلي. لمعرفة متى يغادر المشاهدون فعلًا، أدخل منحنى الاحتفاظ من تيك توك ستوديو في تبويب النتائج الفعلية.'));
}

function strengthsPanel(r, video) {
  const weak = [...r.errors].slice(0, 5);
  return el('div', {},
    el('div', { class: 'card' },
      el('h3', {}, 'أقوى 5 لحظات (كل نقطة مدعومة بقياس)'),
      r.strengths.length === 0 ? el('p', { class: 'muted' }, 'لا توجد لحظات بارزة.') : el('ol', {},
        r.strengths.map((s) => el('li', { class: 'li-gap' },
          el('button', { class: 'ghost small-btn', onclick: () => { video.currentTime = s.sec; video.play().catch(() => {}); } }, `${s.sec} ث`),
          ' ', `انتباه ${n1(s.attention)}/100: ${s.reasons.join('، ')}`)))),
    el('div', { class: 'card' },
      el('h3', {}, 'أهم نقاط الضعف'),
      weak.length === 0 ? el('p', { class: 'muted' }, 'لم تُرصد نقاط ضعف واضحة من القياسات.') : el('ul', {},
        weak.map((w) => el('li', {}, `${w.timestamp}: ${w.problem}`)))),
  );
}

function errorsPanel(r) {
  if (r.errors.length === 0) return el('div', { class: 'card' }, el('p', {}, 'لم تُرصد أخطاء قياسية. هذا لا يعني أن الفيديو مثالي، فالقياسات لا تقيّم الفكرة والأداء.'));
  return el('div', {},
    el('h2', {}, 'الحقيقة بدون مجاملة'),
    el('p', { class: 'muted small' }, 'أهم الأخطاء المرتبة حسب الأثر التقديري على إكمال المشاهدة.'),
    ...r.errors.map((e) => el('div', { class: 'card' },
      el('h3', {}, `${e.rank}. ${e.problem}`),
      el('p', {}, el('span', { class: 'badge gold' }, `التوقيت: ${e.timestamp}`)),
      el('p', {}, el('b', {}, 'لماذا هو خطأ؟ '), e.why),
      el('p', {}, el('b', {}, 'أثره على المشاهد: '), e.effect),
      el('p', {}, el('b', {}, 'الحل: '), e.fix),
      el('p', { class: 'small muted' }, e.gainNote)))
  );
}

function improvePanel(r) {
  const imp = r.improvement;
  if (!imp) return el('p', { class: 'muted' }, 'لا توجد بيانات محاكاة.');
  const before = imp.before;
  const after = imp.after;
  const row = (label, f) => el('tr', {}, el('th', {}, label), el('td', {}, f(before)), el('td', {}, after ? f(after) : '—'));
  return el('div', {},
    el('div', { class: 'notice' }, imp.note),
    el('div', { class: 'card table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'المقياس'), el('th', {}, 'الحالي'), el('th', {}, 'بعد التعديلات المقترحة (محاكاة)'))),
      el('tbody', {},
        row('التصنيف', (s) => s.grade),
        row('التقييم من 100', (s) => n1(s.scaled)),
        row('انتباه أول 3 ثوانٍ', (s) => n1(s.hookScore)),
        row('الإكمال المتوقع (تقدير)', (s) => pct(s.completion)),
        row('المدة (ث)', (s) => n0(s.durationSec))))),
    el('div', { class: 'card' },
      el('h3', {}, 'التعديلات المقترحة'),
      imp.edits.length === 0 ? el('p', { class: 'muted' }, 'لا توجد تعديلات مقترحة من القياسات.') : el('ul', {},
        imp.edits.map((e) => el('li', {}, e.reason)))),
  );
}

function aiPanel(ai) {
  if (!ai || !ai.available) {
    return el('div', { class: 'card' },
      el('h3', {}, 'مراجعة الذكاء الاصطناعي غير متاحة'),
      el('p', {}, ai?.reason || 'غير مفعّل.'),
      el('p', { class: 'small muted' }, 'الأرقام المعروضة الأخرى قياسات مستقلة عنه. لتفعيل المراجعة، ضبط الخادم بمفتاح ANTHROPIC_API_KEY.'));
  }
  return el('div', {},
    el('div', { class: 'grid' }, stat('جودة المحتوى (من 15)', n1(ai.contentScore)), stat('النموذج', ai.model, true)),
    el('div', { class: 'card' },
      el('p', {}, el('b', {}, 'البداية: '), ai.hookNote),
      el('p', {}, el('b', {}, 'النهاية: '), ai.endingNote),
      el('p', { class: 'small muted' }, `أُخذت الإطارات كل ${2} ثوانٍ: ${ai.sampledSeconds.join('، ')}`)),
    el('div', { class: 'card table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'الثانية'), el('th', {}, 'ماذا يظهر'), el('th', {}, 'خطر الخروج'), el('th', {}, 'ملاحظة'))),
      el('tbody', {}, ai.frames.map((f) => el('tr', {}, el('td', { class: 'mono' }, f.sec), el('td', {}, f.description), el('td', {}, el('span', { class: `badge ${f.dropRisk === 'high' ? 'bad' : f.dropRisk === 'low' ? 'ok' : ''}` }, f.dropRisk)), el('td', { class: 'small' }, f.note)))))));
}

function actualPanel(a) {
  const act = a.actual || {};
  const fields = [
    ['views', 'المشاهدات', 'number', true],
    ['avg_watch_seconds', 'متوسط وقت المشاهدة (ث)', 'number'],
    ['completion_rate', 'نسبة الإكمال (0–1)', 'number', false, '0.01'],
    ['retention_1s', 'الاحتفاظ عند الثانية 1 (0–1)', 'number', false, '0.01'],
    ['retention_3s', 'الاحتفاظ عند الثانية 3 (0–1)', 'number', false, '0.01'],
    ['retention_5s', 'الاحتفاظ عند الثانية 5 (0–1)', 'number', false, '0.01'],
    ['likes', 'الإعجابات', 'number'],
    ['comments', 'التعليقات', 'number'],
    ['shares', 'المشاركات', 'number'],
    ['saves', 'الحفظ', 'number'],
    ['new_followers', 'متابعون جدد', 'number'],
  ];
  const keyMap = { avg_watch_seconds: 'avgWatchSeconds', completion_rate: 'completionRate', retention_1s: 'retention1s', retention_3s: 'retention3s', retention_5s: 'retention5s', new_followers: 'newFollowers' };
  const inputs = {};
  const err = el('p', { class: 'error' });
  const grid = fields.map(([key, label, type, required, step]) => {
    const current = act[keyMap[key] || key];
    inputs[key] = el('input', { type, min: 0, step: step || '1', value: current ?? '', required: Boolean(required), dir: 'ltr' });
    return el('label', {}, label, inputs[key]);
  });
  const form = el('form', {
    class: 'card',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const body = {};
      for (const [k, input] of Object.entries(inputs)) body[k] = input.value === '' ? null : Number(input.value);
      try {
        await api('PUT', `/api/analyses/${a.id}/actual`, body);
        analysisView(a.id, 'actual');
      } catch (ex) { err.textContent = ex.message; }
    },
  },
    el('h3', {}, 'أدخل الأرقام كما تظهر في تيك توك ستوديو'),
    el('p', { class: 'small muted' }, 'تُستخدم هذه الأرقام فقط لتحسين توقعات حسابك. لا تُرسل إلى أي جهة أخرى.'),
    el('div', { class: 'grid' }, grid),
    err,
    el('div', { class: 'mt' }, el('button', { type: 'submit' }, 'حفظ النتائج')));
  const cmp = act.views != null && a.result ? el('div', { class: 'notice' },
    `التقييم القياسي لهذا الفيديو ${n1(a.result.scaled)}، والمشاهدات الفعلية ${n0(act.views)}. الربط بين الاثنين يتحسن كلما زادت الفيديوهات المسجلة.`) : null;
  return el('div', {}, cmp, form);
}

// ---------- timeline canvas ----------
function drawChart() {
  if (!chart) return;
  const { canvas, attention, retention, cursor } = chart;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const n = attention.length;
  if (!n) return;
  const pad = 8;
  const bw = (w - pad * 2) / n;
  const plotH = h - pad * 2;
  attention.forEach((v, i) => {
    const bh = Math.max(2, (v / 100) * plotH);
    ctx.fillStyle = v < 35 ? '#b5523b' : '#8a7426';
    ctx.fillRect(pad + i * bw + 1, h - pad - bh, Math.max(1, bw - 2), bh);
  });
  ctx.strokeStyle = '#ecebe6';
  ctx.lineWidth = 2;
  ctx.beginPath();
  retention.forEach((r, i) => {
    const x = pad + i * bw;
    const y = h - pad - r * plotH;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  if (cursor != null && cursor < n) {
    ctx.fillStyle = '#d4af37';
    ctx.fillRect(pad + cursor * bw, pad, Math.max(2, bw), h - pad * 2);
  }
}

function secondAt(e) {
  if (!chart) return null;
  const rect = chart.canvas.getBoundingClientRect();
  const pad = 8;
  const n = chart.attention.length;
  const x = e.clientX - rect.left - pad;
  const idx = Math.floor((x / (rect.width - pad * 2)) * n);
  return idx >= 0 && idx < n ? idx : null;
}

function showTip(e) {
  const sec = secondAt(e);
  const tip = document.getElementById('tip') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'tip', className: 'tooltip' }));
  if (sec == null || !chart?.perSecond) { tip.style.display = 'none'; return; }
  const s = chart.perSecond[sec];
  tip.textContent = `${sec} ث — انتباه ${n1(s.attention)}/100، احتفاظ ${pct(s.retentionStart)}${s.flags.length ? ' — ' + s.flags.join('، ') : ''}`;
  tip.style.display = 'block';
  tip.style.left = `${e.clientX + 12}px`;
  tip.style.top = `${e.clientY + 12}px`;
}

function hideTip() {
  const tip = document.getElementById('tip');
  if (tip) tip.style.display = 'none';
}

window.addEventListener('resize', () => drawChart());

boot();
