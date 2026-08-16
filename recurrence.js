// منطق «آیا این کار امروز فعال است؟» و «وضعیت مؤثر آن چیست؟»
//
// این فایل مشترک بین Worker و مرورگر است تا برد و پیام تلگرام هرگز دو چیز
// متفاوت نگویند.

import { toJalali, jalaliMonthLength, diffDays } from './calendar.js';

/**
 * آیا کار در تاریخ داده‌شده روی برد دیده می‌شود؟
 *
 * توجه به تفاوت معنایی end_date:
 *   - کار بدون تکرار: end_date یعنی «مهلت». گذشتنش کار را پنهان نمی‌کند،
 *     فقط عقب‌افتاده‌اش می‌کند. کار تا انجام‌شدن روی برد می‌ماند.
 *   - کار تکرارشونده: end_date یعنی «پایان سری». بعد از آن دیگر تکرار نمی‌شود.
 */
export function occursOn(task, iso) {
  if (task.archived) return false;
  if (iso < task.start_date) return false;

  if (task.repeat === 'none') return true;
  if (task.end_date && iso > task.end_date) return false;

  switch (task.repeat) {
    case 'daily':
      return true;
    case 'weekly':
      return diffDays(task.start_date, iso) % 7 === 0;
    case 'monthly': {
      // «هر ماه» یعنی هر ماه شمسی، نه میلادی.
      const s = toJalali(task.start_date);
      const t = toJalali(iso);
      if (s.jd === t.jd) return true;
      // clamp: کاری که روز ۳۱ ثبت شده، در ماه ۳۰ یا ۲۹ روزه به آخرین روز می‌افتد.
      const len = jalaliMonthLength(t.jy, t.jm);
      return s.jd > len && t.jd === len;
    }
    default:
      return true;
  }
}

/**
 * وضعیت مؤثر کار در تاریخ داده‌شده.
 *
 * قلب طراحی: وضعیت به یک تاریخ گره خورده است. کار تکرارشونده‌ای که دیروز
 * انجام شده، امروز خودبه‌خود «انجام‌نشده» است — بدون هیچ job ریست‌کننده‌ای
 * و بدون هیچ نوشتنی در دیتابیس هنگام تغییر روز.
 */
export function effectiveStatus(task, today) {
  if (task.repeat === 'none') return task.status;
  return task.status_date === today ? task.status : 'todo';
}

/** کار مهلت‌دارِ انجام‌نشده‌ای که تاریخش گذشته است */
export function isOverdue(task, today) {
  if (!task.end_date || task.repeat !== 'none') return false;
  return today > task.end_date && effectiveStatus(task, today) !== 'done';
}

export const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2 };

/**
 * مرتب‌سازی ثابت داخل هر ستون: اول اولویت، بعد تاریخ نزدیک‌تر.
 * عمداً قابل تنظیم نیست — یک قانون که همیشه مهم‌ترین چیز را بالا نگه می‌دارد.
 */
export function sortTasks(a, b) {
  const p = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
  if (p !== 0) return p;
  const ad = a.end_date || a.start_date;
  const bd = b.end_date || b.start_date;
  if (ad !== bd) return ad < bd ? -1 : 1;
  return a.id - b.id;
}
