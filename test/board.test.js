// بررسی مسیرهای کاملِ doPost روی یک شیت جعلی.
//
// دو چیز را می‌سنجد که هیچ‌کدام با خواندن کد معلوم نمی‌شوند:
//   ۱. نتیجه‌ی درست (کار اضافه/حذف شد؟ شناسه‌ی شخص بازیافت شد؟)
//   ۲. تعداد تماس با سرویس Sheets. کندی این سامانه تقریباً تماماً همین است —
//      هر تماس یک رفت‌وبرگشت شبکه‌ای است، پس سقف می‌گذاریم تا دوباره بالا نرود.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, randomUUID } from 'node:crypto';

const SOURCE = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');

const PEOPLE_HEADERS = ['id', 'name', 'title', 'username', 'password_hash', 'created_at'];
const TASK_HEADERS = ['id', 'person_id', 'title', 'note', 'priority', 'repeat',
  'start_date', 'end_date', 'status', 'status_date', 'archived', 'created_at'];

// Apps Script بایت‌ها را علامت‌دار می‌دهد؛ همان رفتار تقلید می‌شود.
const signed = (buf) => [...buf].map((b) => (b > 127 ? b - 256 : b));
const bytes = (arr) => Buffer.from(Uint8Array.from(arr.map((b) => b & 0xff)));

const PASSWORD = 'password12345';

/**
 * یک سامانه‌ی کامل با شیت درون‌حافظه‌ای.
 *
 * هر post یک اجرای تازه‌ی Code.gs است، چون کش‌های سطح ماژول باید فقط در طول
 * یک درخواست زنده باشند. اگر روزی کسی آن‌ها را واقعاً سراسری کند، همین تست
 * داده‌ی کهنه را می‌گیرد.
 */
function makeBoard() {
  const properties = { SHEET_ID: 'fake-sheet-id' };
  const cache = {};
  const calls = { openById: 0, getValues: 0, setValues: 0, appendRow: 0, deleteRow: 0 };

  const makeSheet = (headers) => {
    const rows = [headers.slice()];
    return {
      rows,
      getDataRange: () => ({
        getValues: () => { calls.getValues++; return rows.map((r) => r.slice()); },
      }),
      getRange: (top, _left, height, width) => ({
        getValues: () => {
          calls.getValues++;
          return Array.from({ length: height }, (_, i) => (rows[top - 1 + i] || []).slice(0, width));
        },
        setValues: (values) => {
          calls.setValues++;
          values.forEach((v, i) => { rows[top - 1 + i] = v.slice(); });
        },
      }),
      appendRow: (row) => { calls.appendRow++; rows.push(row.slice()); },
      deleteRow: (r) => { calls.deleteRow++; rows.splice(r - 1, 1); },
    };
  };

  const sheets = { people: makeSheet(PEOPLE_HEADERS), tasks: makeSheet(TASK_HEADERS) };

  const globals = {
    console,
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      computeDigest: (_alg, input) =>
        signed(createHash('sha256')
          .update(Array.isArray(input) ? bytes(input) : Buffer.from(input, 'utf8'))
          .digest()),
      computeHmacSha256Signature: (value, key) =>
        signed(createHmac('sha256', key).update(value, 'utf8').digest()),
      base64Encode: (input) =>
        (Array.isArray(input) ? bytes(input) : Buffer.from(input, 'utf8')).toString('base64'),
      base64EncodeWebSafe: (input) => bytes(input).toString('base64url'),
      newBlob: (s) => ({ getBytes: () => signed(Buffer.from(s, 'utf8')) }),
      getUuid: () => randomUUID(),
      formatDate: (_d, _tz, format) =>
        (format === 'yyyy-MM-dd' ? '2026-08-16' : '2026-08-16 09:00:00'),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in properties ? properties[k] : null),
        setProperty: (k, v) => { properties[k] = v; },
      }),
    },
    SpreadsheetApp: {
      openById: () => {
        calls.openById++;
        return { getSheetByName: (name) => sheets[name] || null };
      },
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (k in cache ? cache[k] : null),
        put: (k, v) => { cache[k] = v; },
        remove: (k) => { delete cache[k]; },
      }),
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (text) => ({ setMimeType: () => ({ text }) }),
    },
  };

  const names = Object.keys(globals);
  const factory = new Function(...names, `${SOURCE}\nreturn { doPost };`);

  /** یک درخواست کامل. هزینه‌ی همان درخواست جدا شمرده می‌شود. */
  function post(body) {
    const before = { ...calls };
    const backend = factory(...names.map((n) => globals[n]));
    const result = JSON.parse(backend.doPost({ postData: { contents: JSON.stringify(body) } }).text);
    const cost = Object.keys(calls).reduce((acc, k) => acc + (calls[k] - before[k]), 0);
    return { ...result, cost };
  }

  const setup = post({
    action: 'setup', name: 'مهندس موسوی', title: 'مدیرعامل',
    username: 'mousavi', password: PASSWORD,
  });
  assert.equal(setup.ok, true, setup.error);

  return { post, token: setup.data.token, sheets };
}

const addTask = (post, token, title) =>
  post({ action: 'task.create', token, person_id: 1, title });

test('کار افزوده و حذف می‌شود و حذف‌شده دیگر برنمی‌گردد', () => {
  const { post, token } = makeBoard();

  const created = addTask(post, token, 'تهیه‌ی گزارش ماهانه');
  assert.equal(created.ok, true, created.error);
  assert.equal(created.data.id, 1);
  assert.equal(created.data.status, 'todo');

  addTask(post, token, 'پیگیری قرارداد');

  const removed = post({ action: 'task.delete', token, id: 1 });
  assert.equal(removed.ok, true, removed.error);

  const board = post({ action: 'bootstrap', token });
  assert.deepEqual(board.data.tasks.map((t) => t.title), ['پیگیری قرارداد']);
});

test('حذف کارِ ناموجود خطای روشن می‌دهد، نه خطای داخلی', () => {
  const { post, token } = makeBoard();
  const removed = post({ action: 'task.delete', token, id: 999 });

  assert.equal(removed.ok, false);
  assert.equal(removed.error, 'کار یافت نشد');
});

test('بدون توکن معتبر هیچ کاری ثبت نمی‌شود', () => {
  const { post } = makeBoard();

  assert.equal(post({ action: 'task.create', token: '', person_id: 1, title: 'x' }).error, 'ابتدا وارد شوید');
  assert.equal(post({ action: 'task.create', token: '1.9e15.AAAA', person_id: 1, title: 'x' }).error, 'ابتدا وارد شوید');
});

test('حذف شخص کارهایش را نگه می‌دارد و به حذف‌کننده می‌دهد', () => {
  const { post, token } = makeBoard();

  const second = post({
    action: 'person.create', token, name: 'رضایی', title: 'منشی',
    username: 'rezaei', password: PASSWORD,
  });
  assert.equal(second.ok, true, second.error);

  for (let i = 0; i < 20; i++) {
    const t = addTask(post, token, 'کار ' + i);
    post({ action: 'task.update', token, id: t.data.id, person_id: second.data.id });
  }

  const removed = post({ action: 'person.delete', token, id: second.data.id });
  assert.equal(removed.ok, true, removed.error);
  assert.equal(removed.data.moved, 20);

  const board = post({ action: 'bootstrap', token });
  assert.equal(board.data.people.length, 1);
  assert.equal(board.data.tasks.length, 20, 'کارهای شخص حذف‌شده نباید ناپدید شوند');
  assert.ok(board.data.tasks.every((t) => t.person_id === 1));
});

test('شناسه‌ی شخصِ حذف‌شده دوباره به کسی داده نمی‌شود', () => {
  const { post, token } = makeBoard();

  // توکن ۹۰ روزه‌ی شخص حذف‌شده اگر شناسه بازیافت شود، روی نفر بعدی می‌نشیند.
  const second = post({
    action: 'person.create', token, name: 'رضایی', title: '',
    username: 'rezaei', password: PASSWORD,
  });
  assert.equal(second.data.id, 2);

  post({ action: 'person.delete', token, id: 2 });

  const third = post({
    action: 'person.create', token, name: 'کریمی', title: '',
    username: 'karimi', password: PASSWORD,
  });
  assert.equal(third.data.id, 3);
});

test('حساب خودِ کاربر و آخرین شخص سامانه حذف نمی‌شوند', () => {
  const { post, token } = makeBoard();

  assert.equal(post({ action: 'person.delete', token, id: 1 }).error, 'نمی‌توانید حساب خودتان را حذف کنید');
});

test('نام کاربری تکراری پذیرفته نمی‌شود', () => {
  const { post, token } = makeBoard();
  const clash = post({
    action: 'person.create', token, name: 'دیگری', title: '',
    username: 'mousavi', password: PASSWORD,
  });

  assert.equal(clash.ok, false);
  assert.equal(clash.error, 'این نام کاربری قبلاً استفاده شده است');
});

test('ورود درست توکن می‌دهد و ورود غلط پیام یکسان', () => {
  const { post } = makeBoard();

  assert.equal(post({ action: 'login', username: 'mousavi', password: PASSWORD }).ok, true);

  const wrongPassword = post({ action: 'login', username: 'mousavi', password: 'nope-nope-nope' });
  const wrongUser = post({ action: 'login', username: 'ghost', password: PASSWORD });
  assert.equal(wrongPassword.ok, false);
  assert.equal(wrongPassword.error, wrongUser.error);
});

// ── سقف رفت‌وبرگشت ────────────────────────────────────────────────────────
//
// هر تماس با SpreadsheetApp روی Apps Script دهها تا صدها میلی‌ثانیه است.
// این اعداد سقف‌اند، نه هدف؛ اگر کسی کش یا نوشتن دسته‌ای را برداشت، اینجا
// می‌شکند.

test('هر درخواست معمولی حداکثر ۴ بار با شیت حرف می‌زند', () => {
  const { post, token } = makeBoard();
  addTask(post, token, 'کار پایه');

  assert.ok(post({ action: 'bootstrap', token }).cost <= 4, 'bootstrap');
  assert.ok(addTask(post, token, 'کار تازه').cost <= 4, 'task.create');
  assert.ok(post({ action: 'task.update', token, id: 1, status: 'done' }).cost <= 4, 'task.update');
  assert.ok(post({ action: 'task.delete', token, id: 1 }).cost <= 4, 'task.delete');
});

test('حذف شخص با ۵۰ کار هم چند تماس است، نه به‌ازای هر کار یکی', () => {
  const { post, token } = makeBoard();

  const second = post({
    action: 'person.create', token, name: 'رضایی', title: '',
    username: 'rezaei', password: PASSWORD,
  });
  for (let i = 0; i < 50; i++) {
    const t = addTask(post, token, 'کار ' + i);
    post({ action: 'task.update', token, id: t.data.id, person_id: second.data.id });
  }

  // پیش از دسته‌ای شدن، این عدد ۱۰۰+ بود و درخواست به مهلت اجرا می‌خورد.
  assert.ok(post({ action: 'person.delete', token, id: second.data.id }).cost <= 8);
});
