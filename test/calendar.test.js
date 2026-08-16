// تقویم و منطق تکرار تنها بخش‌های پرریسک این سامانه‌اند: بقیه‌ی کد CRUD ساده است،
// ولی یک روز خطا در تبدیل شمسی یعنی یادآوری در روز اشتباه.
//
// اجرا:  npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  toJalali, fromJalali, jalaliMonthLength, isLeapJalali,
  addDays, diffDays, faDate,
} from '../public/calendar.js';
import { occursOn, effectiveStatus, isOverdue, sortTasks } from '../public/recurrence.js';

// تاریخ‌های مرجع: اول فروردین هر سال، و روزهای مرزی اسفند.
const PAIRS = [
  ['2024-03-20', 1403, 1, 1],
  ['2025-03-21', 1404, 1, 1],
  ['2026-03-21', 1405, 1, 1],
  ['2026-08-05', 1405, 5, 14],
  ['2021-03-20', 1399, 12, 30],  // ۱۳۹۹ کبیسه بود
  ['2024-03-19', 1402, 12, 29],  // ۱۴۰۲ کبیسه نبود
  ['2025-03-20', 1403, 12, 30],  // ۱۴۰۳ کبیسه بود
];

test('میلادی → شمسی', () => {
  for (const [iso, jy, jm, jd] of PAIRS) {
    assert.deepEqual(toJalali(iso), { jy, jm, jd }, iso);
  }
});

test('شمسی → میلادی', () => {
  for (const [iso, jy, jm, jd] of PAIRS) {
    assert.equal(fromJalali(jy, jm, jd), iso, `${jy}/${jm}/${jd}`);
  }
});

test('تبدیل رفت و برگشت روی یک بازه‌ی سه‌ساله پایدار است', () => {
  let iso = '2024-01-01';
  for (let i = 0; i < 1100; i++) {
    const j = toJalali(iso);
    assert.equal(fromJalali(j.jy, j.jm, j.jd), iso);
    iso = addDays(iso, 1);
  }
});

test('طول ماه‌های شمسی', () => {
  assert.equal(jalaliMonthLength(1405, 1), 31);   // فروردین
  assert.equal(jalaliMonthLength(1405, 6), 31);   // شهریور
  assert.equal(jalaliMonthLength(1405, 7), 30);   // مهر
  assert.equal(jalaliMonthLength(1405, 11), 30);  // بهمن
  assert.equal(jalaliMonthLength(1403, 12), 30);  // اسفند سال کبیسه
  assert.equal(jalaliMonthLength(1402, 12), 29);  // اسفند سال عادی
});

test('سال کبیسه‌ی شمسی', () => {
  assert.equal(isLeapJalali(1399), true);
  assert.equal(isLeapJalali(1403), true);
  assert.equal(isLeapJalali(1402), false);
  assert.equal(isLeapJalali(1404), false);
});

test('اختلاف روز از مرز سال عبور می‌کند', () => {
  assert.equal(diffDays('2026-03-20', '2026-03-21'), 1);
  assert.equal(diffDays('2025-03-21', '2026-03-21'), 365);
  assert.equal(diffDays('2026-08-05', '2026-08-05'), 0);
  assert.equal(diffDays('2026-08-05', '2026-08-01'), -4);
});

test('قالب نمایش فارسی', () => {
  assert.equal(faDate('2026-08-05'), '۱۴ مرداد ۱۴۰۵');
});

// ── منطق تکرار ─────────────────────────────────────────────────────────────

const task = (over = {}) => ({
  id: 1, archived: 0, repeat: 'none', status: 'todo', status_date: null,
  priority: 'normal', start_date: '2026-08-05', end_date: null, ...over,
});

test('کار بدون تکرار پیش از تاریخ شروع دیده نمی‌شود', () => {
  const t = task();
  assert.equal(occursOn(t, '2026-08-04'), false);
  assert.equal(occursOn(t, '2026-08-05'), true);
});

test('گذشتن مهلتِ کار بدون تکرار آن را پنهان نمی‌کند', () => {
  // مهلت یعنی «دیر شد»، نه «دیگر مهم نیست» — کار باید روی برد بماند.
  const t = task({ end_date: '2026-08-10' });
  assert.equal(occursOn(t, '2026-08-20'), true);
  assert.equal(isOverdue(t, '2026-08-20'), true);
  assert.equal(isOverdue(t, '2026-08-10'), false);
});

test('کار بایگانی‌شده هرگز دیده نمی‌شود', () => {
  assert.equal(occursOn(task({ archived: 1 }), '2026-08-05'), false);
});

test('تکرار روزانه در بازه محدود می‌ماند', () => {
  const t = task({ repeat: 'daily', end_date: '2026-08-08' });
  assert.equal(occursOn(t, '2026-08-04'), false);
  assert.equal(occursOn(t, '2026-08-06'), true);
  assert.equal(occursOn(t, '2026-08-08'), true);
  assert.equal(occursOn(t, '2026-08-09'), false);
});

test('تکرار هفتگی هر ۷ روز', () => {
  const t = task({ repeat: 'weekly' });
  assert.equal(occursOn(t, '2026-08-05'), true);
  assert.equal(occursOn(t, '2026-08-11'), false);
  assert.equal(occursOn(t, '2026-08-12'), true);
  assert.equal(occursOn(t, '2026-08-19'), true);
});

test('تکرار ماهانه بر مبنای ماه شمسی است، نه میلادی', () => {
  // ۱۴۰۵/۰۵/۱۴ ⇒ باید ۱۴۰۵/۰۶/۱۴ بیفتد، نه ۵ سپتامبر.
  const t = task({ repeat: 'monthly', start_date: fromJalali(1405, 5, 14) });
  assert.equal(occursOn(t, fromJalali(1405, 6, 14)), true);
  assert.equal(occursOn(t, fromJalali(1405, 7, 14)), true);
  assert.equal(occursOn(t, fromJalali(1405, 6, 13)), false);
});

test('تکرار ماهانه‌ی روز ۳۱ در ماه‌های کوتاه‌تر به آخرین روز می‌افتد', () => {
  const t = task({ repeat: 'monthly', start_date: fromJalali(1405, 1, 31) });

  assert.equal(occursOn(t, fromJalali(1405, 6, 31)), true);   // شهریور ۳۱ روزه
  assert.equal(occursOn(t, fromJalali(1405, 7, 30)), true);   // مهر ۳۰ روزه → آخرین روز
  assert.equal(occursOn(t, fromJalali(1405, 7, 29)), false);

  const esfandLength = jalaliMonthLength(1405, 12);
  assert.equal(occursOn(t, fromJalali(1405, 12, esfandLength)), true);
  assert.equal(occursOn(t, fromJalali(1405, 12, esfandLength - 1)), false);
});

// ── وضعیت مؤثر ─────────────────────────────────────────────────────────────

test('وضعیت کار بدون تکرار دائمی است', () => {
  const t = task({ status: 'done', status_date: '2026-08-01' });
  assert.equal(effectiveStatus(t, '2026-08-05'), 'done');
});

test('کار تکرارشونده فردا خودبه‌خود باز می‌شود', () => {
  const t = task({ repeat: 'daily', status: 'done', status_date: '2026-08-05' });
  assert.equal(effectiveStatus(t, '2026-08-05'), 'done');
  assert.equal(effectiveStatus(t, '2026-08-06'), 'todo');
});

test('«در حال انجام» هم برای کار تکرارشونده روزانه ریست می‌شود', () => {
  const t = task({ repeat: 'weekly', status: 'doing', status_date: '2026-08-05' });
  assert.equal(effectiveStatus(t, '2026-08-12'), 'todo');
});

// ── مرتب‌سازی ──────────────────────────────────────────────────────────────

test('اول اولویت، بعد تاریخ نزدیک‌تر', () => {
  const sorted = [
    task({ id: 1, priority: 'normal', end_date: '2026-08-06' }),
    task({ id: 2, priority: 'urgent', end_date: '2026-08-30' }),
    task({ id: 3, priority: 'high', end_date: '2026-08-07' }),
    task({ id: 4, priority: 'urgent', end_date: '2026-08-10' }),
  ].sort(sortTasks).map((t) => t.id);

  assert.deepEqual(sorted, [4, 2, 3, 1]);
});
