/**
 * سامانه‌ی پیگیری کارها — بک‌اند Google Apps Script + Google Sheets
 *
 * جایگزین Cloudflare Worker + D1. پنل از GitHub Pages سرو می‌شود و فقط
 * داده‌ها از اینجا می‌آیند.
 *
 * سه محدودیت Apps Script کل طراحی این فایل را تعیین کرده است:
 *
 *   ۱. هیچ هدری در پاسخ قابل تنظیم نیست → کوکی ممکن نیست → توکن امضاشده
 *      در بدنه‌ی درخواست جابه‌جا می‌شود.
 *   ۲. به درخواست OPTIONS پاسخ نمی‌دهد → مرورگر نباید preflight بفرستد →
 *      فقط POST با content-type برابر text/plain، بدون هدر سفارشی. به همین
 *      دلیل به‌جای مسیرهای REST، یک نقطه‌ی ورود با فیلد action داریم.
 *   ۳. WebCrypto و PBKDF2 وجود ندارد → هش رمز با SHA-256ِ تکرارشونده.
 *
 * راه‌اندازی (یک‌بار):
 *   ۱. یک Google Sheet بسازید و شناسه‌اش را (بخش وسط آدرس) در
 *      Project Settings → Script Properties با کلید SHEET_ID ثبت کنید.
 *   ۲. تابع initSheets را یک‌بار از خودِ ویرایشگر اجرا کنید.
 *   ۳. Deploy → New deployment → Web app
 *        Execute as: Me
 *        Who has access: Anyone
 *      آدرس exec. را در public/config.js بگذارید.
 *
 * توجه: هر بار که کد را عوض کردید باید Deploy → Manage deployments →
 * ویرایش و New version بزنید، وگرنه آدرس قدیمی همان کد قدیمی را اجرا می‌کند.
 */

// ── ثابت‌ها ───────────────────────────────────────────────────────────────

const TZ = 'Asia/Tehran';
const SESSION_DAYS = 90;

// SHA-256ِ زنجیره‌ای به‌جای PBKDF2. تعداد تکرار داخل خودِ رشته‌ی هش ذخیره
// می‌شود تا بعداً بتوان بدون باطل کردن رمزهای موجود بالایش برد.
const HASH_ITERATIONS = 10000;
const MIN_PASSWORD = 10;

const MAX_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 15 * 60;

const PEOPLE_SHEET = 'people';
const TASKS_SHEET = 'tasks';

const PEOPLE_HEADERS = ['id', 'name', 'title', 'username', 'password_hash', 'created_at'];
const TASK_HEADERS = [
  'id', 'person_id', 'title', 'note', 'priority', 'repeat',
  'start_date', 'end_date', 'status', 'status_date', 'archived', 'created_at',
];

// ستون‌هایی که باید عدد برگردند. بقیه رشته‌اند.
const NUMBER_COLUMNS = ['id', 'person_id', 'archived'];
// ستون‌های تاریخ. اگر کسی دستی در شیت تایپ کند، Sheets آن را به Date تبدیل
// می‌کند؛ اینجا دوباره به 'YYYY-MM-DD' برمی‌گردد.
const DATE_COLUMNS = ['start_date', 'end_date', 'status_date'];

const PRIORITIES = ['urgent', 'high', 'normal'];
const REPEATS = ['none', 'daily', 'weekly', 'monthly'];
const STATUSES = ['todo', 'doing', 'done'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// ── ورودی/خروجی ───────────────────────────────────────────────────────────

/** خطای قابل نمایش به کاربر — با باگ واقعی فرق دارد. */
function fail(message) {
  const err = new Error(message);
  err.expected = true;
  throw err;
}

function reply(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return reply({ ok: true, service: 'task-board', message: 'این آدرس فقط با POST کار می‌کند.' });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return reply({ ok: false, error: 'بدنه‌ی درخواست نامعتبر است' });
  }

  try {
    return reply({ ok: true, data: handle(String(body.action || ''), body) });
  } catch (err) {
    if (err && err.expected) return reply({ ok: false, error: err.message });
    console.error(err);
    return reply({ ok: false, error: 'خطای داخلی سرور' });
  }
}

/**
 * نوشتن‌ها باید سریال شوند، وگرنه دو نفر که هم‌زمان ذخیره می‌کنند می‌توانند
 * شماره‌ی یکسان بگیرند یا سطر همدیگر را بازنویسی کنند.
 */
function locked(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail('سامانه شلوغ است، چند لحظه بعد دوباره تلاش کنید');
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ── مسیریاب ───────────────────────────────────────────────────────────────

function handle(action, body) {
  if (action === 'bootstrap') return bootstrap(body);
  if (action === 'setup') return locked(function () { return setup(body); });
  if (action === 'login') return login(body);

  // از اینجا به بعد ورود الزامی است.
  const me = personFromToken(body.token);
  if (!me) fail('ابتدا وارد شوید');

  const routes = {
    'task.create': function () { return createTask(body); },
    'task.update': function () { return updateTask(body); },
    'task.delete': function () { return deleteTask(body); },
    'person.create': function () { return createPerson(body); },
    'person.update': function () { return updatePerson(body); },
    'person.delete': function () { return deletePerson(body, me); },
  };

  if (!routes[action]) fail('درخواست نامعتبر است');
  return locked(routes[action]);
}

// ── دسترسی به شیت ─────────────────────────────────────────────────────────

/**
 * هر تماس با SpreadsheetApp یا PropertiesService یک رفت‌وبرگشت به سرویس گوگل
 * است و حدود ۱۰۰ تا ۳۰۰ میلی‌ثانیه وقت می‌گیرد. پیش از این هر readAll و هر
 * update دوباره openById صدا می‌زد، پس یک «ویرایش کار» ساده پنج‌شش بار همان
 * کار را تکرار می‌کرد. این کش‌ها فقط تا پایان همین اجرا زنده‌اند — هر درخواست
 * از صفر شروع می‌شود و چیز کهنه‌ای بین درخواست‌ها نمی‌ماند.
 */
let SS_CACHE = null;
let SHEET_CACHE = {};
let ROW_CACHE = {};
let SECRET_CACHE = {};

function props() {
  return PropertiesService.getScriptProperties();
}

/** کلیدهای محرمانه خودشان ساخته می‌شوند؛ چیزی دستی تنظیم نمی‌شود. */
function secret(name) {
  if (SECRET_CACHE[name]) return SECRET_CACHE[name];
  const store = props();
  let value = store.getProperty(name);
  if (!value) {
    value = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    store.setProperty(name, value);
  }
  SECRET_CACHE[name] = value;
  return value;
}

function spreadsheet() {
  if (SS_CACHE) return SS_CACHE;
  const id = props().getProperty('SHEET_ID');
  if (!id) fail('SHEET_ID در Script Properties تنظیم نشده است');
  SS_CACHE = SpreadsheetApp.openById(id);
  return SS_CACHE;
}

function sheetNamed(name) {
  if (SHEET_CACHE[name]) return SHEET_CACHE[name];
  const sh = spreadsheet().getSheetByName(name);
  if (!sh) fail('برگه‌ی «' + name + '» پیدا نشد. یک‌بار initSheets را اجرا کنید.');
  SHEET_CACHE[name] = sh;
  return sh;
}

function normalize(header, value) {
  if (NUMBER_COLUMNS.indexOf(header) !== -1) {
    return value === '' || value === null ? null : Number(value);
  }
  if (value instanceof Date && DATE_COLUMNS.indexOf(header) !== -1) {
    return Utilities.formatDate(value, TZ, 'yyyy-MM-dd');
  }
  return value === null || value === undefined ? '' : String(value);
}

/**
 * کل برگه در یک رفت‌وبرگشت خوانده می‌شود — برای چند صد سطر از هر کوئری‌ای
 * سریع‌تر است. نتیجه تا پایان همین اجرا نگه داشته می‌شود: در یک درخواست هم
 * شناسایی کاربر از روی توکن و هم خودِ عملیات به همان جدول نیاز دارند و
 * خواندن دوباره فقط وقت تلف کردن است.
 */
function readAll(name, headers) {
  if (ROW_CACHE[name]) return ROW_CACHE[name];
  const values = sheetNamed(name).getDataRange().getValues();
  values.shift();   // سطر عنوان
  const rows = [];
  for (let i = 0; i < values.length; i++) {
    const row = { _row: i + 2 };
    for (let c = 0; c < headers.length; c++) row[headers[c]] = normalize(headers[c], values[i][c]);
    if (row.id !== null) rows.push(row);
  }
  ROW_CACHE[name] = rows;
  return rows;
}

/**
 * افزودن یا حذف سطر شماره‌ی سطرهای بعدی را جابه‌جا می‌کند، پس کش دیگر معتبر
 * نیست. ویرایشِ ساده این را لازم ندارد چون همان شیءِ خوانده‌شده جا‌به‌جا
 * می‌شود و کش خودبه‌خود به‌روز است.
 */
function forget(name) {
  delete ROW_CACHE[name];
}

function toRow(headers, obj) {
  return headers.map(function (h) {
    return obj[h] === null || obj[h] === undefined ? '' : obj[h];
  });
}

function insert(name, headers, obj) {
  sheetNamed(name).appendRow(toRow(headers, obj));
  forget(name);
  return obj;
}

function update(name, headers, obj) {
  sheetNamed(name).getRange(obj._row, 1, 1, headers.length).setValues([toRow(headers, obj)]);
  return obj;
}

/**
 * چند سطر با یک بار نوشتن. حذف شخصی که ۲۰۰ کار دارد پیش از این ۲۰۰ بار
 * setValues صدا می‌زد؛ درخواست چند ده ثانیه طول می‌کشید و عملاً به مهلت اجرا
 * می‌خورد. حالا یک بار خواندنِ بازه و یک بار نوشتنِ همان بازه است.
 */
function updateMany(name, headers, rows) {
  if (!rows.length) return;
  if (rows.length === 1) { update(name, headers, rows[0]); return; }

  let first = rows[0]._row;
  let last = rows[0]._row;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]._row < first) first = rows[i]._row;
    if (rows[i]._row > last) last = rows[i]._row;
  }

  const range = sheetNamed(name).getRange(first, 1, last - first + 1, headers.length);
  const block = range.getValues();
  for (let i = 0; i < rows.length; i++) block[rows[i]._row - first] = toRow(headers, rows[i]);
  range.setValues(block);
}

function nextId(rows) {
  let max = 0;
  for (let i = 0; i < rows.length; i++) if (rows[i].id > max) max = rows[i].id;
  return max + 1;
}

/**
 * شناسه‌ی شخص هرگز دوباره استفاده نمی‌شود.
 *
 * حذف شخص سطرش را واقعاً پاک می‌کند، پس max+1 شناسه‌ی آزادشده را دوباره
 * می‌داد: توکن ۹۰ روزه‌ی شخصِ حذف‌شده روی نفر تازه می‌نشست و او را با حساب
 * دیگری وارد می‌کرد. شمارنده در Script Properties می‌ماند نه در خودِ برگه، تا
 * حذف سطر رویش اثر نگذارد.
 */
function nextPersonId(people) {
  const store = props();
  const seen = Number(store.getProperty('LAST_PERSON_ID') || 0);
  const id = Math.max(seen, nextId(people) - 1) + 1;
  store.setProperty('LAST_PERSON_ID', String(id));
  return id;
}

function todayTehran() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function nowStamp() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

// ── رمز و توکن ────────────────────────────────────────────────────────────

/**
 * PBKDF2 در Apps Script وجود ندارد و ساختن دستی‌اش با ۱۰۰٬۰۰۰ تکرار چند ده
 * ثانیه طول می‌کشد. به‌جایش SHA-256 زنجیره‌ای با نمک و یک فلفلِ سراسری که
 * فقط در Script Properties است — پس نشت خودِ شیت به‌تنهایی هش‌ها را
 * قابل شکستن آفلاین نمی‌کند.
 *
 * ponytail: ۱۰٬۰۰۰ تکرار SHA-256 از PBKDF2 ضعیف‌تر است. اگر روزی سامانه
 * عمومی شد، احراز هویت را به Google Sign-In بسپارید نه تکرار بیشتر.
 */
function derive(password, saltB64, iterations) {
  let bytes = Utilities.newBlob(saltB64 + '|' + secret('PEPPER') + '|' + password).getBytes();
  for (let i = 0; i < iterations; i++) {
    bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  }
  return Utilities.base64Encode(bytes);
}

function hashPassword(password) {
  const salt = Utilities.base64Encode(Utilities.newBlob(Utilities.getUuid()).getBytes());
  return 'sha256i$' + HASH_ITERATIONS + '$' + salt + '$' + derive(password, salt, HASH_ITERATIONS);
}

/** مقایسه در زمان ثابت — مقایسه‌ی معمولی رشته زودتر برمی‌گردد و نشت زمانی دارد. */
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts[0] !== 'sha256i' || !parts[2] || !parts[3]) return false;
  return timingSafeEqual(derive(password, parts[2], Number(parts[1])), parts[3]);
}

function sign(payload) {
  return Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(payload, secret('TOKEN_SECRET'))
  );
}

/**
 * توکن بدون حالت است: هیچ جدول نشستی وجود ندارد، اعتبارش از امضا خوانده
 * می‌شود.
 *
 * ponytail: به همین دلیل «خروج» فقط سمت مرورگر است و توکن دزدیده‌شده تا
 * انقضا معتبر می‌ماند. اگر روزی ابطال فوری لازم شد، یک ستون token_epoch به
 * people اضافه کنید و داخل payload بیاورید.
 */
function signToken(personId) {
  const payload = personId + '.' + (Date.now() + SESSION_DAYS * 86400000);
  return payload + '.' + sign(payload);
}

function personFromToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;

  const payload = parts[0] + '.' + parts[1];
  if (!timingSafeEqual(sign(payload), parts[2])) return null;
  if (Number(parts[1]) < Date.now()) return null;

  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  for (let i = 0; i < people.length; i++) if (people[i].id === Number(parts[0])) return people[i];
  return null;
}

// ── اعتبارسنجی ────────────────────────────────────────────────────────────

function validDate(value, label) {
  if (value === undefined || value === null || value === '') return '';
  const s = String(value);
  if (!ISO_DATE.test(s) || isNaN(Date.parse(s + 'T00:00:00Z'))) fail(label + ' نامعتبر است');
  return s;
}

function validEnum(value, allowed, fallback) {
  if (value === undefined || value === null) return fallback;
  const s = String(value);
  if (allowed.indexOf(s) === -1) fail('مقدار نامعتبر: ' + s);
  return s;
}

function validText(value, label, max, required) {
  const s = String(value === undefined || value === null ? '' : value).trim();
  if (required && !s) fail(label + ' نمی‌تواند خالی باشد');
  if (s.length > max) fail(label + ' بیش از حد طولانی است');
  return s;
}

function validUsername(value, current) {
  if (value === undefined && current !== undefined) return current;
  const s = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(s)) {
    fail('نام کاربری باید ۳ تا ۳۲ نویسه و فقط شامل حروف انگلیسی، عدد، نقطه، خط تیره یا زیرخط باشد');
  }
  return s;
}

/** رمز خالی هنگام ویرایش یعنی «بدون تغییر»؛ هنگام ساخت یعنی خطا. */
function passwordHashFor(value, current) {
  const s = String(value === undefined || value === null ? '' : value);
  if (!s) {
    if (current) return current;
    fail('رمز عبور الزامی است');
  }
  if (s.length < MIN_PASSWORD) fail('رمز عبور باید حداقل ' + MIN_PASSWORD + ' نویسه باشد');
  if (s.length > 200) fail('رمز عبور بیش از حد طولانی است');
  return hashPassword(s);
}

// password_hash و _row عمداً به مرورگر نمی‌روند.
function publicPerson(p) {
  return { id: p.id, name: p.name, title: p.title, username: p.username };
}

function publicTask(t) {
  const out = {};
  for (let i = 0; i < TASK_HEADERS.length; i++) out[TASK_HEADERS[i]] = t[TASK_HEADERS[i]];
  return out;
}

// ── ورود ──────────────────────────────────────────────────────────────────

function bootstrap(body) {
  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  if (!people.length) return { setup: true };

  const me = personFromToken(body.token);
  if (!me) return { authenticated: false };

  const tasks = readAll(TASKS_SHEET, TASK_HEADERS).filter(function (t) { return !t.archived; });

  return {
    authenticated: true,
    me: publicPerson(me),
    people: people.map(publicPerson),
    tasks: tasks.map(publicTask),
    today: todayTehran(),
  };
}

function login(body) {
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');

  const cache = CacheService.getScriptCache();
  const key = 'fail:' + username;
  const failed = Number(cache.get(key) || 0);

  if (failed >= MAX_ATTEMPTS) {
    fail('به دلیل تلاش‌های ناموفق، ورود این حساب موقتاً قفل شده است. ۱۵ دقیقه دیگر تلاش کنید.');
  }

  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  let person = null;
  for (let i = 0; i < people.length; i++) if (people[i].username === username) person = people[i];

  // پیام یکسان در هر دو حالت تا فهرست حساب‌ها لو نرود.
  if (!person || !verifyPassword(password, person.password_hash)) {
    cache.put(key, String(failed + 1), LOCKOUT_SECONDS);
    fail('نام کاربری یا رمز عبور نادرست است');
  }

  cache.remove(key);
  return { token: signToken(person.id) };
}

// ── راه‌اندازی اولیه ──────────────────────────────────────────────────────

/**
 * تنها زمانی که هیچ شخصی وجود ندارد، ساخت اولین شخص بدون احراز هویت مجاز
 * است. پس از آن این مسیر برای همیشه بسته می‌شود.
 */
function setup(body) {
  if (readAll(PEOPLE_SHEET, PEOPLE_HEADERS).length) fail('سامانه قبلاً راه‌اندازی شده است');
  const person = createPerson(body);
  return { person: person, token: signToken(person.id) };
}

// ── اشخاص ─────────────────────────────────────────────────────────────────

function assertUsernameFree(people, username, exceptId) {
  for (let i = 0; i < people.length; i++) {
    if (people[i].username === username && people[i].id !== exceptId) {
      fail('این نام کاربری قبلاً استفاده شده است');
    }
  }
}

function createPerson(body) {
  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  const username = validUsername(body.username);
  assertUsernameFree(people, username, null);

  const person = {
    id: nextPersonId(people),
    name: validText(body.name, 'نام', 120, true),
    title: validText(body.title, 'عنوان', 120, false),
    username: username,
    password_hash: passwordHashFor(body.password, null),
    created_at: nowStamp(),
  };

  insert(PEOPLE_SHEET, PEOPLE_HEADERS, person);
  return publicPerson(person);
}

function findById(rows, id) {
  for (let i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i];
  return null;
}

function updatePerson(body) {
  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  const person = findById(people, Number(body.id));
  if (!person) fail('شخص یافت نشد');

  if (body.name !== undefined) person.name = validText(body.name, 'نام', 120, true);
  if (body.title !== undefined) person.title = validText(body.title, 'عنوان', 120, false);
  if (body.username !== undefined) {
    person.username = validUsername(body.username, person.username);
    assertUsernameFree(people, person.username, person.id);
  }
  person.password_hash = passwordHashFor(body.password, person.password_hash);

  update(PEOPLE_SHEET, PEOPLE_HEADERS, person);
  return publicPerson(person);
}

function deletePerson(body, me) {
  const id = Number(body.id);
  if (id === me.id) fail('نمی‌توانید حساب خودتان را حذف کنید');

  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  if (people.length <= 1) fail('آخرین شخص سامانه قابل حذف نیست');

  const person = findById(people, id);
  if (!person) fail('شخص یافت نشد');

  // لیست کارها مشترک است؛ کارهای شخص حذف‌شده نباید از بین بروند، پس ابتدا
  // به حساب کاربرِ حذف‌کننده منتقل می‌شوند — همه با یک نوشتن، نه یکی‌یکی.
  const tasks = readAll(TASKS_SHEET, TASK_HEADERS);
  const moved = [];
  for (let i = 0; i < tasks.length; i++) {
    if (tasks[i].person_id === id) {
      tasks[i].person_id = me.id;
      moved.push(tasks[i]);
    }
  }
  updateMany(TASKS_SHEET, TASK_HEADERS, moved);

  sheetNamed(PEOPLE_SHEET).deleteRow(person._row);
  forget(PEOPLE_SHEET);
  return { ok: true, moved: moved.length };
}

// ── کارها ─────────────────────────────────────────────────────────────────

function createTask(body) {
  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  const personId = Number(body.person_id);
  if (!findById(people, personId)) fail('شخص نامعتبر است');

  const startDate = validDate(body.start_date, 'تاریخ شروع') || todayTehran();
  const endDate = validDate(body.end_date, 'مهلت');
  if (endDate && endDate < startDate) fail('مهلت نمی‌تواند پیش از تاریخ شروع باشد');

  const task = {
    id: nextId(readAll(TASKS_SHEET, TASK_HEADERS)),
    person_id: personId,
    title: validText(body.title, 'شرح کار', 300, true),
    note: validText(body.note, 'توضیحات', 2000, false),
    priority: validEnum(body.priority, PRIORITIES, 'normal'),
    repeat: validEnum(body.repeat, REPEATS, 'none'),
    start_date: startDate,
    end_date: endDate,
    status: 'todo',
    status_date: '',
    archived: 0,
    created_at: nowStamp(),
  };

  insert(TASKS_SHEET, TASK_HEADERS, task);
  return publicTask(task);
}

function updateTask(body) {
  const tasks = readAll(TASKS_SHEET, TASK_HEADERS);
  const task = findById(tasks, Number(body.id));
  if (!task) fail('کار یافت نشد');

  if (body.title !== undefined) task.title = validText(body.title, 'شرح کار', 300, true);
  if (body.note !== undefined) task.note = validText(body.note, 'توضیحات', 2000, false);
  if (body.priority !== undefined) task.priority = validEnum(body.priority, PRIORITIES, task.priority);
  if (body.repeat !== undefined) task.repeat = validEnum(body.repeat, REPEATS, task.repeat);
  if (body.start_date !== undefined) task.start_date = validDate(body.start_date, 'تاریخ شروع') || task.start_date;
  if (body.end_date !== undefined) task.end_date = validDate(body.end_date, 'مهلت');

  if (body.person_id !== undefined) {
    task.person_id = Number(body.person_id);
    if (!findById(readAll(PEOPLE_SHEET, PEOPLE_HEADERS), task.person_id)) fail('شخص نامعتبر است');
  }

  // هر تغییر وضعیت به «امروز» گره می‌خورد — همین باعث می‌شود کار تکرارشونده
  // فردا خودبه‌خود برگردد.
  if (body.status !== undefined) {
    task.status = validEnum(body.status, STATUSES, task.status);
    task.status_date = todayTehran();
  }

  if (task.end_date && task.end_date < task.start_date) {
    fail('مهلت نمی‌تواند پیش از تاریخ شروع باشد');
  }

  update(TASKS_SHEET, TASK_HEADERS, task);
  return publicTask(task);
}

/** حذف نرم — سطر در شیت می‌ماند تا سابقه از بین نرود. */
function deleteTask(body) {
  const task = findById(readAll(TASKS_SHEET, TASK_HEADERS), Number(body.id));
  if (!task) fail('کار یافت نشد');
  task.archived = 1;
  update(TASKS_SHEET, TASK_HEADERS, task);
  return { ok: true };
}

// ── نصب (یک‌بار از ویرایشگر اجرا شود) ─────────────────────────────────────

function initSheets() {
  const ss = spreadsheet();
  ensureSheet(ss, PEOPLE_SHEET, PEOPLE_HEADERS);
  ensureSheet(ss, TASKS_SHEET, TASK_HEADERS);
  secret('TOKEN_SECRET');
  secret('PEPPER');
  return 'برگه‌ها و کلیدها آماده‌اند.';
}

/**
 * تعیین رمز برای یک شخص، مستقیم از ویرایشگر Apps Script.
 *
 * عمداً در مسیریاب handle نیست — از طریق وب در دسترس نیست.
 *
 * لازم است چون هش‌های قدیمی D1 با pbkdf2$ شروع می‌شوند و این کد آن‌ها را
 * نمی‌شناسد؛ بدون این تابع نه کسی می‌تواند وارد شود و نه رمزی عوض کند.
 * پس از مهاجرت، یک‌بار برای هر نفر اجرا شود:
 *
 *     resetPassword('mousavi', 'یک رمز حداقل ۱۰ نویسه‌ای');
 */
function resetPassword(username, newPassword) {
  const people = readAll(PEOPLE_SHEET, PEOPLE_HEADERS);
  const wanted = String(username).trim().toLowerCase();

  for (let i = 0; i < people.length; i++) {
    if (people[i].username === wanted) {
      people[i].password_hash = passwordHashFor(newPassword, null);
      update(PEOPLE_SHEET, PEOPLE_HEADERS, people[i]);
      return 'رمز «' + wanted + '» تنظیم شد.';
    }
  }
  fail('نام کاربری پیدا نشد: ' + wanted);
}

function ensureSheet(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);

  // کل برگه متنِ خام است. بدون این، Sheets تاریخ‌ها را به Date و عنوانی که
  // با «=» شروع شود را به فرمول تبدیل می‌کند.
  sh.getRange(1, 1, sh.getMaxRows(), Math.max(sh.getMaxColumns(), headers.length))
    .setNumberFormat('@');

  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
}
