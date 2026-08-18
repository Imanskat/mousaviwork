import {
  faDate, faDateShort, enDate, fa, toJalali, fromJalali, jalaliMonthLength,
  J_MONTHS, J_WEEKDAYS, addDays, diffDays, weekdayIndex,
} from './calendar.js';
import { occursOn, effectiveStatus, isOverdue, sortTasks } from './recurrence.js';
import { API_URL } from './config.js';

const COLUMNS = [
  { key: 'todo', label: 'انجام‌نشده' },
  { key: 'doing', label: 'در حال پیگیری' },
  { key: 'done', label: 'انجام‌شده' },
];
const PRIORITIES = [
  { key: 'urgent', label: 'فوری' },
  { key: 'high', label: 'مهم' },
  { key: 'normal', label: 'عادی' },
];
const REPEATS = [
  { key: 'none', label: 'بدون تکرار' },
  { key: 'daily', label: 'هر روز' },
  { key: 'weekly', label: 'هر هفته' },
  { key: 'monthly', label: 'هر ماه' },
];
const STATUS_LABEL = { todo: 'انجام‌نشده', doing: 'در حال پیگیری', done: 'انجام‌شده' };
const REPEAT_LABEL = { none: '', daily: 'هر روز', weekly: 'هر هفته', monthly: 'هر ماه' };

// کارهای انجام‌شده‌ی قدیمی‌تر از این تعداد روز از برد محو می‌شوند (در دیتابیس می‌مانند).
const DONE_VISIBLE_DAYS = 7;

const state = {
  view: 'loading',
  me: null,
  people: [],
  tasks: [],
  today: '',
  tab: 'todo',
  draft: { title: '', priority: 'normal', repeat: 'none', start_date: null, end_date: null },
  report: { from: null, to: null },
  modal: null,
  toast: null,
};

const app = document.getElementById('app');
const printArea = document.getElementById('print-area');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ── ارتباط با سرور ─────────────────────────────────────────────────────────

// پنل روی GitHub Pages است و بک‌اند روی script.google.com — یعنی cross-origin.
// Apps Script به درخواست OPTIONS پاسخ نمی‌دهد، پس درخواست باید «ساده» بماند:
// فقط POST، content-type متنی، بدون هیچ هدر سفارشی. به همین دلیل به‌جای
// مسیر و متد، یک action در بدنه فرستاده می‌شود.
const TOKEN_KEY = 'task-board-token';

const token = {
  get: () => localStorage.getItem(TOKEN_KEY) || '',
  set: (value) => localStorage.setItem(TOKEN_KEY, value),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

// هر درخواست به Apps Script بین نیم تا دو ثانیه طول می‌کشد. بدون نشانه‌ی
// دیداری، کاربر فکر می‌کند دکمه کار نکرده و دوباره می‌زند — نتیجه‌اش کار
// تکراری بود. این شمارنده نوار باریک بالای صفحه را روشن نگه می‌دارد.
let pending = 0;

function setPending(delta) {
  pending += delta;
  document.body.classList.toggle('busy', pending > 0);
}

async function api(action, payload = {}) {
  setPending(1);
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token: token.get(), ...payload }),
    });
  } catch {
    throw new Error('اتصال به سرور برقرار نشد. اینترنت را بررسی کنید.');
  } finally {
    setPending(-1);
  }

  // Apps Script همیشه ۲۰۰ برمی‌گرداند؛ وضعیت واقعی داخل خودِ پاسخ است.
  const out = await res.json().catch(() => null);
  if (!out) throw new Error('پاسخ سرور نامعتبر بود. آدرس API_URL را بررسی کنید.');
  if (!out.ok) throw new Error(out.error || 'خطای ناشناخته رخ داد');
  return out.data;
}

/**
 * یک عملیات در هر لحظه، به ازای هر کلید. کلیک دوم روی «افزودن» یا «حذف» تا
 * پیش از رسیدن پاسخ نادیده گرفته می‌شود؛ پیش از این دو کار یکسان ثبت می‌شد.
 */
const running = new Set();

function once(key, fn) {
  if (running.has(key)) return;
  running.add(key);
  Promise.resolve(fn()).finally(() => running.delete(key));
}

function toast(message, kind = 'error') {
  state.toast = { message, kind };
  render();
  setTimeout(() => {
    if (state.toast?.message === message) { state.toast = null; render(); }
  }, 4000);
}

/** هر عملی که ممکن است شکست بخورد از این عبور می‌کند تا خطا به کاربر برسد. */
async function guard(fn) {
  try { await fn(); } catch (err) { toast(err.message); }
}

// ── داده‌ی مشتق ────────────────────────────────────────────────────────────

// لیست مشترک واحد: همه‌ی کارها برای همه دیده می‌شوند، بدون تفکیک بر اساس شخص.
function boardTasks() {
  return state.tasks
    .filter((t) => occursOn(t, state.today))
    .sort(sortTasks);
}

function tasksInColumn(column) {
  const tasks = boardTasks().filter((t) => effectiveStatus(t, state.today) === column);
  if (column !== 'done') return tasks;
  // ستون «انجام‌شده» فقط کارهای اخیر را نشان می‌دهد تا انبار نشود.
  return tasks.filter((t) => !t.status_date || diffDays(t.status_date, state.today) <= DONE_VISIBLE_DAYS);
}

// ── رندر ───────────────────────────────────────────────────────────────────

/**
 * تنها راه درست عوض کردن متنِ نوار افزودن: هم state و هم خودِ input.
 *
 * render پیش از بازسازی DOM مقدار زنده‌ی input را برمی‌دارد تا چیزی که کاربر
 * تایپ کرده گم نشود. اگر فقط state.draft.title را خالی می‌کردیم، همان render
 * دوباره متن قدیمی را از input برمی‌داشت و کادر بعد از «افزودن» هرگز خالی
 * نمی‌شد — کاربر دکمه را دوباره می‌زد و کار تکراری ثبت می‌شد.
 */
function setDraftTitle(value) {
  state.draft.title = value;
  const live = app.querySelector('#new-task-title');
  if (live) live.value = value;
}

function render() {
  // مقدار تایپ‌شده پیش از بازسازی DOM حفظ می‌شود.
  const live = app.querySelector('#new-task-title');
  if (live) state.draft.title = live.value;

  app.className = '';
  app.innerHTML = views[state.view]();

  if (state.modal) app.insertAdjacentHTML('beforeend', renderModal());
  if (state.toast) {
    app.insertAdjacentHTML('beforeend',
      `<div class="toast toast-${state.toast.kind}">${esc(state.toast.message)}</div>`);
  }

  const input = app.querySelector('#new-task-title');
  if (input && document.activeElement === document.body) input.value = state.draft.title;
}

const views = {
  loading: () => '<div class="loading">در حال بارگذاری…</div>',
  setup: renderSetup,
  login: renderLogin,
  board: renderBoard,
  report: renderReport,
  settings: renderSettings,
};

// ── راه‌اندازی اولیه ───────────────────────────────────────────────────────

function renderSetup() {
  return `
    <div class="centered">
      <form class="panel" data-form="setup">
        <h1>راه‌اندازی سامانه</h1>
        <p class="muted">اولین شخص را ثبت کنید. این حساب مدیر سامانه خواهد بود و
          پس از آن، افراد بعدی از بخش «اشخاص» اضافه می‌شوند.</p>
        ${personFields({ name: '', title: '', username: '' })}
        <button class="primary" type="submit">ثبت و ورود</button>
      </form>
    </div>`;
}

function personFields(p) {
  return `
    <label>نام و نام خانوادگی
      <input name="name" value="${esc(p.name)}" required maxlength="120" placeholder="مهندس موسوی">
    </label>
    <label>عنوان سازمانی
      <input name="title" value="${esc(p.title)}" maxlength="120" placeholder="مدیرعامل">
    </label>
    <label>نام کاربری
      <input name="username" value="${esc(p.username)}" required maxlength="32"
             autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="mousavi">
      <small class="muted">حروف انگلیسی، عدد، نقطه، خط تیره یا زیرخط — ۳ تا ۳۲ نویسه.</small>
    </label>
    <label>${p.id ? 'رمز عبور جدید (خالی بگذارید تا تغییر نکند)' : 'رمز عبور'}
      <input name="password" type="password" ${p.id ? '' : 'required'} maxlength="200"
             autocomplete="new-password" placeholder="حداقل ۱۰ نویسه">
    </label>`;
}

// ── ورود ───────────────────────────────────────────────────────────────────

function renderLogin() {
  return `
    <div class="centered">
      <form class="panel" data-form="login">
        <h1>ورود به سامانه</h1>
        <p class="muted">سامانه‌ی پیگیری کارها</p>
        <label>نام کاربری
          <input name="username" required maxlength="32" autocapitalize="off"
                 autocomplete="username" spellcheck="false">
        </label>
        <label>رمز عبور
          <input name="password" type="password" required maxlength="200"
                 autocomplete="current-password">
        </label>
        <button class="primary" type="submit">ورود</button>
      </form>
    </div>`;
}

// ── برد اصلی ───────────────────────────────────────────────────────────────

function renderBoard() {
  return `
    ${renderHeader()}
    ${renderAddBar()}
    <nav class="tabs">
      ${COLUMNS.map((c) => `
        <button class="tab ${state.tab === c.key ? 'active' : ''}" data-act="tab" data-key="${c.key}">
          ${c.label}<span class="count">${fa(tasksInColumn(c.key).length)}</span>
        </button>`).join('')}
    </nav>
    <main class="board">
      ${COLUMNS.map(renderColumn).join('')}
    </main>`;
}

function renderHeader() {
  return `
    <header class="topbar">
      <div class="brand">
        <span class="mark">📋</span>
        <div>
          <strong>سامانه‌ی پیگیری کارها</strong>
          <small>${faDate(state.today)} · ${enDate(state.today)}</small>
        </div>
      </div>
      <div class="topbar-actions">
        <button data-act="view-report">گزارش‌گیری</button>
        <button data-act="view-settings">اشخاص</button>
        <button data-act="logout">خروج</button>
      </div>
    </header>`;
}

function renderAddBar() {
  const d = state.draft;
  return `
    <form class="addbar" data-form="add-task">
      <input id="new-task-title" name="title" autocomplete="off" maxlength="300"
             placeholder="شرح کار جدید…" value="${esc(d.title)}">
      <button class="primary" type="submit">افزودن</button>
      <div class="addbar-options">
        <div class="chips" role="group" aria-label="اولویت">
          ${PRIORITIES.map((p) => `
            <button type="button" class="chip p-${p.key} ${d.priority === p.key ? 'on' : ''}"
                    data-act="draft-priority" data-key="${p.key}">${p.label}</button>`).join('')}
        </div>
        <div class="chips" role="group" aria-label="زمان‌بندی">
          <button type="button" class="chip ${!d.end_date ? 'on' : ''}" data-act="draft-date" data-key="none">بدون مهلت</button>
          <button type="button" class="chip ${d.end_date === state.today ? 'on' : ''}" data-act="draft-date" data-key="today">امروز</button>
          <button type="button" class="chip ${d.end_date === addDays(state.today, 1) ? 'on' : ''}" data-act="draft-date" data-key="tomorrow">فردا</button>
          <button type="button" class="chip ${d.end_date === addDays(state.today, 7) ? 'on' : ''}" data-act="draft-date" data-key="week">هفته‌ی بعد</button>
          <button type="button" class="chip" data-act="draft-date" data-key="pick">
            ${d.end_date && ![state.today, addDays(state.today, 1), addDays(state.today, 7)].includes(d.end_date)
              ? esc(faDateShort(d.end_date)) : 'تاریخ…'}
          </button>
        </div>
        <select data-act="draft-repeat" aria-label="تکرار">
          ${REPEATS.map((r) =>
            `<option value="${r.key}" ${d.repeat === r.key ? 'selected' : ''}>${r.label}</option>`
          ).join('')}
        </select>
      </div>
    </form>`;
}

function renderColumn(column) {
  const tasks = tasksInColumn(column.key);
  return `
    <section class="column ${state.tab === column.key ? 'active' : ''}" data-column="${column.key}">
      <h2>${column.label}<span class="count">${fa(tasks.length)}</span></h2>
      <div class="cards">
        ${tasks.length ? tasks.map(renderCard).join('')
          : '<p class="empty">موردی وجود ندارد</p>'}
      </div>
    </section>`;
}

function renderCard(task) {
  const status = effectiveStatus(task, state.today);
  const overdue = isOverdue(task, state.today);
  const meta = [];

  if (task.end_date) {
    const days = diffDays(state.today, task.end_date);
    if (overdue) meta.push(`<span class="chip danger">${fa(-days)} روز از مهلت گذشته</span>`);
    else if (days === 0) meta.push('<span class="chip warn">مهلت: امروز</span>');
    else if (days > 0) meta.push(`<span class="chip">مهلت: ${esc(faDateShort(task.end_date))} · ${fa(days)} روز مانده</span>`);
  }
  if (task.repeat !== 'none') meta.push(`<span class="chip">🔁 ${REPEAT_LABEL[task.repeat]}</span>`);
  if (task.note) meta.push('<span class="chip">📝 یادداشت</span>');

  return `
    <article class="card p-${task.priority} ${overdue ? 'is-overdue' : ''} ${task.pending ? 'is-pending' : ''}" data-id="${task.id}">
      <button class="card-body" data-act="edit" data-id="${task.id}">
        <span class="card-title">${esc(task.title)}</span>
        ${meta.length ? `<span class="card-meta">${meta.join('')}</span>` : ''}
      </button>
      <div class="card-actions">
        ${task.pending ? '<span class="muted">در حال ثبت…</span>' : `
          ${status !== 'todo' ? `<button data-act="status" data-id="${task.id}" data-to="todo">بازگشت</button>` : ''}
          ${status === 'todo' ? `<button data-act="status" data-id="${task.id}" data-to="doing">پیگیری</button>` : ''}
          ${status !== 'done' ? `<button class="ok" data-act="status" data-id="${task.id}" data-to="done">انجام شد</button>` : ''}
          <span class="spacer"></span>
          <button class="danger" data-act="delete-task" data-id="${task.id}">حذف</button>`}
      </div>
    </article>`;
}

// ── اشخاص ──────────────────────────────────────────────────────────────────

function renderSettings() {
  return `
    <header class="topbar">
      <div class="brand"><span class="mark">👥</span><div><strong>اشخاص</strong>
        <small>لیست کارها مشترک است؛ هر شخص فقط حساب ورود جدا دارد</small></div></div>
      <div class="topbar-actions">
        <button data-act="view-board">بازگشت به برد</button>
      </div>
    </header>
    <main class="people">
      ${state.people.map((p) => `
        <div class="person-row">
          <div>
            <strong>${esc(p.name)}</strong>
            ${p.title ? `<span class="muted"> — ${esc(p.title)}</span>` : ''}
            <small class="muted"><code>${esc(p.username)}</code></small>
          </div>
          <div class="row-actions">
            <button data-act="edit-person" data-id="${p.id}">ویرایش</button>
            ${p.id !== state.me.id
              ? `<button class="danger" data-act="delete-person" data-id="${p.id}">حذف</button>` : ''}
          </div>
        </div>`).join('')}
      <button class="primary" data-act="new-person">افزودن شخص</button>
    </main>`;
}

// ── پنجره‌ها ───────────────────────────────────────────────────────────────

function renderModal() {
  const m = state.modal;
  if (m.type === 'picker') return renderPicker(m);
  if (m.type === 'person') return renderPersonModal(m);
  return renderTaskModal(m);
}

function renderTaskModal({ task }) {
  return `
    <div class="overlay" data-act="close-modal">
      <form class="modal" data-form="edit-task" data-id="${task.id}">
        <h2>ویرایش کار</h2>
        <label>شرح کار
          <input name="title" value="${esc(task.title)}" required maxlength="300">
        </label>
        <label>توضیحات
          <textarea name="note" rows="3" maxlength="2000">${esc(task.note)}</textarea>
        </label>
        <div class="grid-2">
          <label>اولویت
            <select name="priority">
              ${PRIORITIES.map((p) =>
                `<option value="${p.key}" ${task.priority === p.key ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select>
          </label>
          <label>تکرار
            <select name="repeat">
              ${REPEATS.map((r) =>
                `<option value="${r.key}" ${task.repeat === r.key ? 'selected' : ''}>${r.label}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="grid-2">
          <label>تاریخ شروع
            <button type="button" class="datefield" data-act="pick-date" data-field="start_date">
              ${esc(faDate(task.start_date))}<small>${esc(enDate(task.start_date))}</small>
            </button>
          </label>
          <label>${task.repeat === 'none' ? 'مهلت' : 'پایان تکرار'}
            <button type="button" class="datefield" data-act="pick-date" data-field="end_date">
              ${task.end_date
                ? `${esc(faDate(task.end_date))}<small>${esc(enDate(task.end_date))}</small>`
                : '<span class="muted">تعیین نشده</span>'}
            </button>
          </label>
        </div>
        <div class="modal-actions">
          <button class="danger" type="button" data-act="delete-task" data-id="${task.id}">حذف کار</button>
          <span class="spacer"></span>
          <button type="button" data-act="close-modal">انصراف</button>
          <button class="primary" type="submit">ذخیره</button>
        </div>
      </form>
    </div>`;
}

function renderPersonModal({ person }) {
  return `
    <div class="overlay" data-act="close-modal">
      <form class="modal" data-form="save-person" data-id="${person.id ?? ''}">
        <h2>${person.id ? 'ویرایش شخص' : 'افزودن شخص'}</h2>
        ${personFields(person)}
        <div class="modal-actions">
          <span class="spacer"></span>
          <button type="button" data-act="close-modal">انصراف</button>
          <button class="primary" type="submit">ذخیره</button>
        </div>
      </form>
    </div>`;
}

function renderPicker({ jy, jm, current }) {
  const length = jalaliMonthLength(jy, jm);
  const firstIso = fromJalali(jy, jm, 1);
  const offset = weekdayIndex(firstIso);

  const cells = Array.from({ length: offset }, () => '<span></span>');
  for (let d = 1; d <= length; d++) {
    const iso = fromJalali(jy, jm, d);
    const classes = [
      iso === current ? 'sel' : '',
      iso === state.today ? 'today' : '',
    ].filter(Boolean).join(' ');
    cells.push(`<button type="button" class="${classes}" data-act="pick-day" data-iso="${iso}">${fa(d)}</button>`);
  }

  return `
    <div class="overlay" data-act="close-modal">
      <div class="modal picker">
        <div class="picker-head">
          <button type="button" data-act="picker-move" data-by="-1">‹</button>
          <strong>${J_MONTHS[jm - 1]} ${fa(jy)}</strong>
          <button type="button" data-act="picker-move" data-by="1">›</button>
        </div>
        <div class="picker-weekdays">${J_WEEKDAYS.map((w) => `<span>${w[0]}</span>`).join('')}</div>
        <div class="picker-grid">${cells.join('')}</div>
        <div class="modal-actions">
          <button type="button" data-act="pick-day" data-iso="">پاک کردن</button>
          <span class="spacer"></span>
          <button type="button" data-act="pick-day" data-iso="${state.today}">امروز</button>
        </div>
      </div>
    </div>`;
}

// ── انتخاب تاریخ (Promise-محور) ────────────────────────────────────────────

let resolvePicker = null;

function openPicker(currentIso) {
  const base = currentIso || state.today;
  const j = toJalali(base);
  state.modal = { type: 'picker', jy: j.jy, jm: j.jm, current: currentIso || null, prev: state.modal };
  render();
  return new Promise((resolve) => { resolvePicker = resolve; });
}

function closePicker(iso) {
  const prev = state.modal?.prev ?? null;
  state.modal = prev;
  const resolve = resolvePicker;
  resolvePicker = null;
  render();
  if (resolve) resolve(iso);
}

// ── گزارش‌گیری ─────────────────────────────────────────────────────────────

// کارهایی که بازه‌ی فعالیتشان با [from, to] هم‌پوشانی دارد.
function reportTasks() {
  const { from, to } = state.report;
  return state.tasks
    .filter((t) => t.start_date <= to && (!t.end_date || t.end_date >= from))
    .sort(sortTasks);
}

function renderReport() {
  const all = reportTasks();
  const { from, to } = state.report;
  return `
    <header class="topbar">
      <div class="brand"><span class="mark">📊</span><div>
        <strong>گزارش‌گیری</strong>
        <small>طبقه‌بندی بر اساس اهمیت</small></div></div>
      <div class="topbar-actions">
        <button data-act="print">چاپ / PDF</button>
        <button data-act="view-board">بازگشت به برد</button>
      </div>
    </header>
    <main class="report-view">
      <div class="report-range">
        <label>از تاریخ
          <button type="button" class="datefield" data-act="report-date" data-field="from">
            ${esc(faDate(from))}<small>${esc(enDate(from))}</small>
          </button>
        </label>
        <label>تا تاریخ
          <button type="button" class="datefield" data-act="report-date" data-field="to">
            ${esc(faDate(to))}<small>${esc(enDate(to))}</small>
          </button>
        </label>
        <span class="report-total">مجموع: ${fa(all.length)} کار</span>
      </div>
      ${PRIORITIES.map((p) => {
        const rows = all.filter((t) => t.priority === p.key);
        if (!rows.length) return '';
        return `
          <section class="report-group">
            <h2 class="report-head p-${p.key}">${p.label}<span class="count">${fa(rows.length)}</span></h2>
            <div class="report-table-wrap">
              <table class="report-table">
                <thead><tr><th>شرح کار</th><th>مهلت</th><th>وضعیت</th></tr></thead>
                <tbody>${rows.map((t) => `
                  <tr>
                    <td>${esc(t.title)}${t.note ? `<br><small class="muted">${esc(t.note)}</small>` : ''}</td>
                    <td>${t.end_date ? esc(faDateShort(t.end_date)) : '—'}</td>
                    <td>${STATUS_LABEL[effectiveStatus(t, state.today)]}</td>
                  </tr>`).join('')}</tbody>
              </table>
            </div>
          </section>`;
      }).join('') || '<p class="empty">در این بازه کاری ثبت نشده است.</p>'}
    </main>`;
}

function printReport() {
  const all = reportTasks();
  const { from, to } = state.report;
  const groups = PRIORITIES.map((p) => {
    const rows = all.filter((t) => t.priority === p.key);
    if (!rows.length) return '';
    const body = rows.map((t, i) => `
      <tr>
        <td>${fa(i + 1)}</td>
        <td>${esc(t.title)}${t.note ? `<br><small>${esc(t.note)}</small>` : ''}</td>
        <td>${t.end_date ? esc(faDateShort(t.end_date)) : '—'}</td>
        <td>${STATUS_LABEL[effectiveStatus(t, state.today)]}</td>
      </tr>`).join('');
    return `
      <h2>${p.label} (${fa(rows.length)})</h2>
      <table>
        <thead><tr><th>ردیف</th><th>شرح کار</th><th>مهلت</th><th>وضعیت</th></tr></thead>
        <tbody>${body}</tbody>
      </table>`;
  }).join('');

  printArea.innerHTML = `
    <div class="report">
      <h1>گزارش کارها بر اساس اهمیت</h1>
      <p class="report-date">از ${faDate(from)} تا ${faDate(to)} · مجموع ${fa(all.length)} کار</p>
      ${groups || '<p>کاری در این بازه وجود ندارد.</p>'}
    </div>`;
  window.print();
}

// ── رویدادها ───────────────────────────────────────────────────────────────

app.addEventListener('click', (event) => {
  const target = event.target.closest('[data-act]');
  if (!target) return;
  const { act, id, key, to, by, iso, field } = target.dataset;

  // کلیک روی پس‌زمینه‌ی overlay، نه محتوای آن
  if (act === 'close-modal' && event.target !== target) return;

  const actions = {
    tab: () => { state.tab = key; render(); },
    'view-settings': () => { state.view = 'settings'; render(); },
    'view-board': () => { state.view = 'board'; render(); },
    'view-report': () => {
      // پیش‌فرض: از ابتدای ماه شمسی جاری تا امروز.
      const j = toJalali(state.today);
      state.report = { from: fromJalali(j.jy, j.jm, 1), to: state.today };
      state.view = 'report';
      render();
    },
    'report-date': () => {
      openPicker(state.report[field]).then((picked) => {
        if (!picked) return;   // بازه‌ی گزارش نمی‌تواند خالی بماند
        state.report[field] = picked;
        render();
      });
    },
    print: printReport,
    // توکن بدون حالت است و سمت سرور جدولی ندارد، پس خروج یعنی دور انداختنش.
    logout: () => { token.clear(); localStorage.removeItem(SNAPSHOT_KEY); location.reload(); },

    'draft-priority': () => { state.draft.priority = key; render(); },
    'draft-repeat': () => {},
    'draft-date': () => {
      const map = {
        none: null, today: state.today,
        tomorrow: addDays(state.today, 1), week: addDays(state.today, 7),
      };
      if (key === 'pick') {
        openPicker(state.draft.end_date).then((picked) => {
          state.draft.end_date = picked;
          render();
        });
        return;
      }
      state.draft.end_date = map[key];
      render();
    },

    // پرکاربردترین دکمه‌های سامانه‌اند و انتظار یک تا دو ثانیه‌ای برای هرکدام
    // باعث می‌شد برد «هنگ‌کرده» به نظر برسد. کارت همان لحظه جابه‌جا می‌شود و
    // اگر سرور خطا داد، به حالت قبل برمی‌گردد.
    status: () => once(`status:${id}`, () => {
      const task = state.tasks.find((t) => t.id === Number(id));
      if (!task) return;
      const before = { status: task.status, status_date: task.status_date };

      Object.assign(task, { status: to, status_date: state.today });
      render();

      return guard(async () => {
        try {
          replaceTask(await api('task.update', { id: task.id, status: to }));
        } catch (err) {
          Object.assign(task, before);
          render();
          throw err;
        }
        saveSnapshot();
      });
    }),
    edit: () => {
      const task = state.tasks.find((t) => t.id === Number(id));
      if (!task || task.pending) return;
      state.modal = { type: 'edit', task };
      render();
    },
    'delete-task': () => once(`delete-task:${id}`, () => {
      if (!confirm('این کار حذف شود؟')) return;
      const taskId = Number(id);
      const removed = state.tasks.find((t) => t.id === taskId);

      state.tasks = state.tasks.filter((t) => t.id !== taskId);
      state.modal = null;
      render();

      return guard(async () => {
        try {
          await api('task.delete', { id: taskId });
        } catch (err) {
          if (removed) { state.tasks.push(removed); render(); }
          throw err;
        }
        saveSnapshot();
      });
    }),

    'pick-date': () => {
      const task = state.modal.task;
      openPicker(task[field]).then((picked) => {
        if (field === 'start_date' && !picked) return;
        state.modal.task = { ...task, [field]: picked };
        render();
      });
    },
    'picker-move': () => {
      let { jy, jm } = state.modal;
      jm += Number(by);
      if (jm < 1) { jm = 12; jy--; }
      if (jm > 12) { jm = 1; jy++; }
      Object.assign(state.modal, { jy, jm });
      render();
    },
    'pick-day': () => closePicker(iso || null),
    'close-modal': () => { if (resolvePicker) closePicker(undefined); else { state.modal = null; render(); } },

    'new-person': () => {
      state.modal = { type: 'person', person: { name: '', title: '', username: '' } };
      render();
    },
    'edit-person': () => {
      const p = state.people.find((x) => x.id === Number(id));
      if (!p) return;
      state.modal = { type: 'person', person: { ...p } };
      render();
    },
    // متن قبلی می‌گفت کارها هم پاک می‌شوند؛ سرور آن‌ها را پاک نمی‌کند بلکه به
    // نام کاربرِ حذف‌کننده ثبت می‌کند.
    'delete-person': () => once(`delete-person:${id}`, () => guard(async () => {
      if (!confirm('این شخص حذف شود؟ کارهایش پاک نمی‌شوند و به نام شما ثبت می‌شوند.')) return;
      const personId = Number(id);
      await api('person.delete', { id: personId });

      state.people = state.people.filter((x) => x.id !== personId);
      state.tasks.forEach((t) => { if (t.person_id === personId) t.person_id = state.me.id; });
      render();
      saveSnapshot();
    })),
  };

  actions[act]?.();
});

app.addEventListener('change', (event) => {
  const act = event.target.dataset.act;
  if (act === 'draft-repeat') { state.draft.repeat = event.target.value; }
});

app.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  const data = Object.fromEntries(new FormData(form));

  const handlers = {
    setup: () => guard(async () => {
      const { token: issued } = await api('setup', data);
      token.set(issued);
      await load();
    }),

    login: () => guard(async () => {
      const { token: issued } = await api('login', {
        username: data.username, password: data.password,
      });
      token.set(issued);
      await load();
    }),

    /**
     * کارت پیش از پاسخ سرور ساخته می‌شود و کادر همان لحظه خالی می‌شود.
     *
     * پیش از این کادر تا رسیدن پاسخ پر می‌ماند و هیچ نشانه‌ای هم نبود؛ کاربر
     * دوباره «افزودن» می‌زد و دو کار یکسان ثبت می‌شد. حالا زدنِ دوباره روی
     * کادر خالی کاری نمی‌کند و ثبت پشت‌سرهم هم بی‌خطر است.
     */
    'add-task': () => guard(async () => {
      const title = String(data.title || '').trim();
      if (!title) return;

      // شناسه‌ی موقت منفی است تا هرگز با شناسه‌های واقعی سرور اشتباه نشود.
      const draft = {
        id: -Date.now(),
        person_id: state.me.id,
        title,
        note: '',
        priority: state.draft.priority,
        repeat: state.draft.repeat,
        start_date: state.today,
        end_date: state.draft.end_date || '',
        status: 'todo',
        status_date: '',
        archived: 0,
        created_at: '',
        pending: true,
      };

      state.tasks.push(draft);
      setDraftTitle('');
      state.tab = 'todo';
      render();
      app.querySelector('#new-task-title')?.focus();

      let created;
      try {
        created = await api('task.create', {
          person_id: draft.person_id,
          title: draft.title,
          priority: draft.priority,
          repeat: draft.repeat,
          start_date: draft.start_date,
          end_date: draft.end_date,
        });
      } catch (err) {
        const i = state.tasks.indexOf(draft);
        if (i !== -1) state.tasks.splice(i, 1);
        // متن برمی‌گردد تا دوباره تایپ نشود — مگر کاربر چیز تازه‌ای نوشته باشد.
        const live = app.querySelector('#new-task-title');
        if (!live || !live.value.trim()) setDraftTitle(title);
        render();
        throw err;
      }

      const i = state.tasks.indexOf(draft);
      if (i !== -1) state.tasks[i] = created; else state.tasks.push(created);
      render();
      saveSnapshot();
    }),

    'edit-task': () => guard(async () => {
      const task = state.modal.task;
      const updated = await api('task.update', {
        id: Number(form.dataset.id),
        title: data.title,
        note: data.note,
        priority: data.priority,
        repeat: data.repeat,
        start_date: task.start_date,
        end_date: task.end_date,
      });
      replaceTask(updated);
      state.modal = null;
      render();
      saveSnapshot();
    }),

    // سرور خودِ شخصِ ذخیره‌شده را برمی‌گرداند، پس نیازی به گرفتن دوباره‌ی کل
    // برد (یک رفت‌وبرگشت کامل دیگر) نیست.
    'save-person': () => guard(async () => {
      const id = form.dataset.id;
      const saved = await api(
        id ? 'person.update' : 'person.create',
        id ? { ...data, id: Number(id) } : data,
      );

      const i = state.people.findIndex((p) => p.id === saved.id);
      if (i === -1) state.people.push(saved); else state.people[i] = saved;
      if (state.me?.id === saved.id) state.me = saved;

      state.modal = null;
      render();
      saveSnapshot();
    }),
  };

  const name = form.dataset.form;
  if (!handlers[name]) return;

  // «افزودن کار» خودش خوش‌بینانه است و کادر بلافاصله خالی می‌شود، پس ثبت
  // پشت‌سرهم مجاز است. بقیه‌ی فرم‌ها تا رسیدن پاسخ قفل می‌مانند.
  if (name === 'add-task') handlers[name]();
  else once(`form:${name}`, handlers[name]);
});

function replaceTask(updated) {
  const i = state.tasks.findIndex((t) => t.id === updated.id);
  if (i === -1) state.tasks.push(updated); else state.tasks[i] = updated;
}

// ── راه‌اندازی ─────────────────────────────────────────────────────────────

function applyBoard(data) {
  Object.assign(state, {
    me: data.me,
    people: data.people,
    tasks: data.tasks,
    today: data.today,
    view: 'board',
  });
}

/**
 * آخرین وضعیت برد در مرورگر می‌ماند تا باز کردن سامانه بلافاصله چیزی نشان
 * دهد، نه یک تا دو ثانیه «در حال بارگذاری…». داده‌ی تازه پشت سرش می‌آید و
 * جایش را می‌گیرد.
 *
 * عمرش کوتاه است چون today از سرور (به وقت تهران) می‌آید؛ اگر شب گذشته باشد،
 * مهلت‌ها و کارهای تکرارشونده یک روز عقب نشان داده می‌شوند.
 */
const SNAPSHOT_KEY = 'task-board-snapshot';
const SNAPSHOT_MAX_AGE = 6 * 3600 * 1000;

function saveSnapshot() {
  if (!state.me) return;
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
      saved_at: Date.now(),
      me: state.me,
      people: state.people,
      tasks: state.tasks.filter((t) => !t.pending),
      today: state.today,
    }));
  } catch { /* حافظه پر است — بی‌اهمیت، فقط کش است */ }
}

function showSnapshot() {
  if (!token.get()) return false;
  try {
    const data = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null');
    if (!data || !data.me || Date.now() - data.saved_at > SNAPSHOT_MAX_AGE) return false;
    applyBoard(data);
    render();
    return true;
  } catch {
    return false;
  }
}

async function load() {
  const data = await api('bootstrap');

  if (data.setup) { state.view = 'setup'; return render(); }

  if (!data.authenticated) {
    localStorage.removeItem(SNAPSHOT_KEY);
    state.view = 'login';
    state.modal = null;
    return render();
  }

  applyBoard(data);
  render();
  saveSnapshot();
}

const hadSnapshot = showSnapshot();

load().catch((err) => {
  // اگر برد از روی کش نشان داده شده، صفحه را با خطا خالی نمی‌کنیم؛ فقط خبر
  // می‌دهیم که داده‌ها به‌روز نشده‌اند.
  if (hadSnapshot) toast(err.message);
  else app.innerHTML = `<div class="centered"><p class="alert">${esc(err.message)}</p></div>`;
});
