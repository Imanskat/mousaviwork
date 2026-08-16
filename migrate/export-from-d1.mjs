// انتقال داده‌ها از Cloudflare D1 به Google Sheets.
//
//     npm run migrate
//
// دو فایل CSV در همین پوشه می‌سازد. هرکدام را باز کنید، همه را کپی کنید و
// در برگه‌ی هم‌نام داخل Google Sheet، روی خانه‌ی A2 پیست کنید (سطر عنوان
// را دوباره پیست نکنید — initSheets آن را ساخته است).
//
// ستون password_hash عمداً خالی می‌ماند: هش‌های D1 با pbkdf2$ شروع می‌شوند و
// بک‌اند جدید آن‌ها را نمی‌شناسد. بعد از پیست کردن، برای هر نفر یک‌بار
// resetPassword را از ویرایشگر Apps Script اجرا کنید.

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG = join(HERE, '..', '_cloudflare_old', 'wrangler.toml');
const DB = 'task-board';

const PEOPLE_HEADERS = ['id', 'name', 'title', 'username', 'password_hash', 'created_at'];
const TASK_HEADERS = [
  'id', 'person_id', 'title', 'note', 'priority', 'repeat',
  'start_date', 'end_date', 'status', 'status_date', 'archived', 'created_at',
];

function query(sql) {
  const raw = execFileSync(
    'npx',
    ['--yes', 'wrangler', 'd1', 'execute', DB, '--remote', '--json', '--config', CONFIG, '--command', sql],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' }
  );

  // ponytail: wrangler چند خط لاگ پیش از JSON چاپ می‌کند؛ از اولین [ می‌بریم.
  // اگر روزی قالب خروجی عوض شد، همین‌جا می‌شکند و پیام زیر را می‌بینید.
  const start = raw.indexOf('[');
  if (start === -1) throw new Error(`خروجی wrangler قابل خواندن نبود:\n${raw}`);
  return JSON.parse(raw.slice(start))[0].results;
}

const cell = (value) => {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const toCsv = (headers, rows) =>
  [headers.join(','), ...rows.map((r) => headers.map((h) => cell(r[h])).join(','))].join('\r\n');

mkdirSync(HERE, { recursive: true });

const people = query('SELECT id, name, title, username, created_at FROM people ORDER BY id')
  .map((p) => ({ ...p, password_hash: '' }));

const tasks = query(
  `SELECT id, person_id, title, note, priority, "repeat", start_date, end_date,
          status, status_date, archived, created_at
     FROM tasks ORDER BY id`
);

writeFileSync(join(HERE, 'people.csv'), toCsv(PEOPLE_HEADERS, people), 'utf8');
writeFileSync(join(HERE, 'tasks.csv'), toCsv(TASK_HEADERS, tasks), 'utf8');

console.log(`people.csv — ${people.length} نفر`);
console.log(`tasks.csv  — ${tasks.length} کار`);
console.log('\nبعد از پیست کردن، برای هر نفر یک‌بار در ویرایشگر Apps Script اجرا کنید:');
for (const p of people) console.log(`  resetPassword('${p.username}', 'رمز جدید');`);
