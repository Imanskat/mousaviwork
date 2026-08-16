// تقویم جلالی ↔ میلادی
//
// الگوریتم Borkowski (همان مبنای jalaali-js). عمداً inline شده — نه کتابخانه — تا
// Worker و مرورگر بدون هیچ build step ای دقیقاً یک کد را اجرا کنند. اگر سرور و
// کلاینت دو پیاده‌سازی متفاوت داشته باشند، اختلافِ یک‌روزه در مرز ماه اجتناب‌ناپذیر است.
//
// منبع حقیقت همیشه تاریخ میلادی 'YYYY-MM-DD' است؛ شمسی هرگز ذخیره نمی‌شود.

const BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210,
  1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];

const div = (a, b) => ~~(a / b);
const mod = (a, b) => a - ~~(a / b) * b;

function jalCal(jy) {
  const bl = BREAKS.length;
  const gy = jy + 621;
  let leapJ = -14, jp = BREAKS[0], jm, jump, leap, leapG, march, n, i;

  if (jy < jp || jy >= BREAKS[bl - 1]) throw new Error('سال شمسی نامعتبر: ' + jy);

  for (i = 1; i < bl; i++) {
    jm = BREAKS[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ += div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  n = jy - jp;

  leapJ += div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ++;

  leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  march = 20 + leapJ - leapG;

  // n پس از محاسبه‌ی march دستکاری می‌شود؛ ترتیب مهم است.
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;

  return { leap, gy, march };
}

// شماره‌ی روز ژولینی — واحد مشترک هر دو تقویم
function g2d(gy, gm, gd) {
  const d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4)
    + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
  return d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
}

function d2g(n) {
  let j = 4 * n + 139361631;
  j += div(div(4 * n + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy, jm, jd) {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(n) {
  const gy = d2g(n).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  let k = n - g2d(gy, 3, r.march);

  if (k >= 0) {
    if (k <= 185) return { jy, jm: 1 + div(k, 31), jd: mod(k, 31) + 1 };
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  return { jy, jm: 7 + div(k, 30), jd: mod(k, 30) + 1 };
}

const pad = (n, w) => String(n).padStart(w, '0');

// ── API عمومی ──────────────────────────────────────────────────────────────

/** '2026-08-05' → شماره‌ی روز ژولینی */
export function jdn(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return g2d(y, m, d);
}

/** شماره‌ی روز ژولینی → '2026-08-05' */
export function isoFromJdn(n) {
  const { gy, gm, gd } = d2g(n);
  return `${pad(gy, 4)}-${pad(gm, 2)}-${pad(gd, 2)}`;
}

/** '2026-08-05' → { jy: 1405, jm: 5, jd: 14 } */
export const toJalali = (iso) => d2j(jdn(iso));

/** (1405, 5, 14) → '2026-08-05' */
export const fromJalali = (jy, jm, jd) => isoFromJdn(j2d(jy, jm, jd));

export const isLeapJalali = (jy) => jalCal(jy).leap === 0;

export function jalaliMonthLength(jy, jm) {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return isLeapJalali(jy) ? 30 : 29;
}

export const addDays = (iso, n) => isoFromJdn(jdn(iso) + n);
export const diffDays = (from, to) => jdn(to) - jdn(from);

// ── نمایش ──────────────────────────────────────────────────────────────────

export const J_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];

export const J_WEEKDAYS = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
export const fa = (s) => String(s).replace(/\d/g, (d) => FA_DIGITS[+d]);

/** '2026-08-05' → '۱۴ مرداد ۱۴۰۵' */
export function faDate(iso) {
  const j = toJalali(iso);
  return `${fa(j.jd)} ${J_MONTHS[j.jm - 1]} ${fa(j.jy)}`;
}

/** '2026-08-05' → '۱۴ مرداد' (بدون سال، برای وقتی سال بدیهی است) */
export function faDateShort(iso) {
  const j = toJalali(iso);
  return `${fa(j.jd)} ${J_MONTHS[j.jm - 1]}`;
}

/** '2026-08-05' → '5 Aug 2026' */
export const enDate = (iso) => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
}).format(new Date(iso + 'T00:00:00Z'));

/** ۰ = شنبه … ۶ = جمعه */
export const weekdayIndex = (iso) => (new Date(iso + 'T00:00:00Z').getUTCDay() + 1) % 7;

// ── زمان تهران ─────────────────────────────────────────────────────────────
// از Intl استفاده می‌شود، نه offset ثابت +03:30. ایران از ۲۰۲۲ ساعت تابستانی
// ندارد، ولی اگر برگردد این کد خودبه‌خود درست می‌ماند.

const _dateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
});
const _hourFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Tehran', hour: '2-digit', hourCycle: 'h23',
});

export const todayTehran = (now = new Date()) => _dateFmt.format(now);
export const hourTehran = (now = new Date()) => parseInt(_hourFmt.format(now), 10);
