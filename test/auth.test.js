// بررسی هسته‌ی امنیتی Code.gs بدون نیاز به Apps Script.
//
// فقط همان چند API گوگل که این مسیر لازم دارد جعل می‌شوند. اگر روزی هش رمز
// یا امضای توکن خراب شود، این تست می‌شکند — بقیه‌ی فایل عمداً پوشش ندارد.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, randomUUID } from 'node:crypto';

const SOURCE = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');

// Apps Script بایت‌ها را علامت‌دار (۱۲۸- تا ۱۲۷) می‌دهد؛ همان رفتار تقلید می‌شود
// تا اگر کد جایی مستقیم روی بایت‌ها حساب کند، تست واقعی بماند.
const signed = (buf) => [...buf].map((b) => (b > 127 ? b - 256 : b));
const bytes = (arr) => Buffer.from(Uint8Array.from(arr.map((b) => b & 0xff)));

function loadBackend(people = []) {
  const properties = { SHEET_ID: 'fake-sheet-id' };

  const globals = {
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
      formatDate: () => '2026-08-16',
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in properties ? properties[k] : null),
        setProperty: (k, v) => { properties[k] = v; },
      }),
    },
    // readAll فقط سطرها را می‌خواهد؛ کل SpreadsheetApp لازم نیست.
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: () => ({
          getDataRange: () => ({
            getValues: () => [
              ['id', 'name', 'title', 'username', 'password_hash', 'created_at'],
              ...people.map((p) => [p.id, p.name, '', p.username, p.password_hash, '']),
            ],
          }),
        }),
      }),
    },
    console,
  };

  const names = Object.keys(globals);
  const factory = new Function(
    ...names,
    `${SOURCE}\nreturn { hashPassword, verifyPassword, signToken, personFromToken, sign };`
  );
  return factory(...names.map((n) => globals[n]));
}

const PEOPLE = [{ id: 7, name: 'مهندس موسوی', username: 'mousavi', password_hash: '' }];

test('رمز درست تأیید می‌شود و رمز غلط رد', () => {
  const be = loadBackend();
  const stored = be.hashPassword('correct-horse-battery');

  assert.match(stored, /^sha256i\$10000\$/);
  assert.equal(be.verifyPassword('correct-horse-battery', stored), true);
  assert.equal(be.verifyPassword('correct-horse-batterx', stored), false);
  assert.equal(be.verifyPassword('', stored), false);
});

test('دو بار هش کردن یک رمز، دو نتیجه‌ی متفاوت می‌دهد (نمک تصادفی)', () => {
  const be = loadBackend();
  assert.notEqual(be.hashPassword('same-password-here'), be.hashPassword('same-password-here'));
});

test('هش با قالب ناشناخته رد می‌شود', () => {
  const be = loadBackend();
  // هش‌های قدیمی D1 با pbkdf2$ شروع می‌شوند — نباید تصادفی قبول شوند.
  assert.equal(be.verifyPassword('x', 'pbkdf2$100000$c2FsdA==$aGFzaA=='), false);
  assert.equal(be.verifyPassword('x', ''), false);
});

test('توکن معتبر به همان شخص برمی‌گردد', () => {
  const be = loadBackend(PEOPLE);
  const person = be.personFromToken(be.signToken(7));

  assert.equal(person && person.id, 7);
  assert.equal(person && person.username, 'mousavi');
});

test('توکن دست‌کاری‌شده رد می‌شود', () => {
  const be = loadBackend(PEOPLE);
  const [id, expiry, signature] = be.signToken(7).split('.');

  // ارتقای شناسه به شخص دیگر
  assert.equal(be.personFromToken(`8.${expiry}.${signature}`), null);
  // تمدید انقضا
  assert.equal(be.personFromToken(`${id}.${Number(expiry) + 86400000}.${signature}`), null);
  // امضای ساختگی
  assert.equal(be.personFromToken(`${id}.${expiry}.AAAA`), null);
  // بدون توکن
  assert.equal(be.personFromToken(''), null);
  assert.equal(be.personFromToken(undefined), null);
});

test('توکن منقضی رد می‌شود حتی با امضای کاملاً معتبر', () => {
  const be = loadBackend(PEOPLE);

  // توکنی که خودِ سرور امضا کرده اما تاریخش گذشته است. اگر فقط تاریخ را در
  // یک توکن سالم عوض کنیم، امضا خراب می‌شود و تست دیگر انقضا را نمی‌سنجد.
  const payload = `7.${Date.now() - 1000}`;
  assert.equal(be.personFromToken(`${payload}.${be.sign(payload)}`), null);

  // شاهد: همان ساخت با تاریخ آینده باید قبول شود.
  const future = `7.${Date.now() + 60000}`;
  assert.equal(be.personFromToken(`${future}.${be.sign(future)}`).id, 7);
});
