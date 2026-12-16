/**
 * Worker の確認：cloudflare/_worker.js をそのまま読み込み、偽の ASSETS・偽の Gemini で動かす（本物には一切つながない）。
 * 実行：node tests/worker-run.js
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
// Node には Workers 専用の timingSafeEqual が無いので、同じ動きの代用を足す
const nodeCrypto = require('crypto');
if (!crypto.subtle.timingSafeEqual) crypto.subtle.timingSafeEqual = (a, b) => nodeCrypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const src = fs.readFileSync(path.join(__dirname, '..', 'cloudflare', '_worker.js'), 'utf8').replace('export default', 'module.exports =');
const mod = { exports: {} };
new Function('module', 'exports', src)(mod, mod.exports);
const worker = mod.exports;

const ASSETS = { fetch: async (req) => new Response(new URL(req.url).pathname === '/nope' ? 'x' : 'ASSET', { status: new URL(req.url).pathname === '/nope' ? 404 : 200 }) };
const env = { SITE_PASSWORD: 'correct-horse', GEMINI_API_KEY: 'SECRET-GEMINI', ASSETS };
let geminiHeaders = null;
global.fetch = async (url, opts) => { geminiHeaders = { url, ...opts.headers }; return new Response('{"ok":1}', { status: 200 }); };
let n = 0; const ok = (m) => console.log('OK  ' + m);
const req = (p, o = {}) => new Request('https://x.test' + p, Object.assign({ headers: {} }, o));
const login = (pw, next, ip = '1.1.1.1') => worker.fetch(req('/__login', { method: 'POST', headers: { 'CF-Connecting-IP': ip }, body: new URLSearchParams({ pw, next: next || '/' }) }), env);

(async () => {
  // 未ログイン
  let r = await worker.fetch(req('/'), env); assert.strictEqual(r.status, 401);
  assert.strictEqual(r.headers.get('X-Frame-Options'), 'DENY'); assert.strictEqual(r.headers.get('X-Content-Type-Options'), 'nosniff');
  assert(/max-age/.test(r.headers.get('Strict-Transport-Security')) && r.headers.get('Permissions-Policy').includes('camera=(self)'));
  r = await worker.fetch(req('/api.js'), env); assert.strictEqual(r.status, 401);
  r = await worker.fetch(req('/gemini-api/v1beta/models/m:generateContent', { method: 'POST', body: '{}' }), env); assert.strictEqual(r.status, 401);
  ok('未ログインは本体も中継も401・ヘッダが付く');

  // manifest とアイコンはログインの前でも
  r = await worker.fetch(req('/manifest.json'), env); assert.strictEqual(r.status, 200);
  r = await worker.fetch(req('/icons/icon-192.png'), env); assert.strictEqual(r.status, 200);
  r = await worker.fetch(req('/icons/../api.js'), env); assert.strictEqual(r.status, 401);
  r = await worker.fetch(req('/manifest.json', { method: 'POST', body: 'x' }), env); assert.strictEqual(r.status, 401);
  ok('manifest・アイコンだけは未ログインでも配る（それ以外は401）');

  // 戻り先
  for (const [next, want] of [['/#a', '/#a'], ['/a?b=1', '/a?b=1'], ['//evil.test', '/'], ['/\\evil.test', '/'], ['https://evil.test', '/'], ['/\r\nX: y', '/'], ['', '/']]) {
    r = await login('correct-horse', next);
    assert.strictEqual(r.status, 303, next); assert.strictEqual(r.headers.get('Location'), want, '戻り先 ' + JSON.stringify(next));
  }
  ok('ログイン後の戻り先はサイトの中だけ（// や /\\ は / に戻す）');

  // 正しいログイン → Cookie
  r = await login('correct-horse', '/');
  const sc = r.headers.get('Set-Cookie'); assert(/HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc) && /Max-Age=31536000/.test(sc), sc);
  const cookie = sc.split(';')[0];
  r = await worker.fetch(req('/', { headers: { Cookie: cookie } }), env); assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('X-Frame-Options'), 'DENY');
  ok('ログインできる（Cookie は HttpOnly・Secure・1年）');

  // SESSION_VERSION を変えると古い印は無効
  r = await worker.fetch(req('/', { headers: { Cookie: cookie } }), { ...env, SESSION_VERSION: '2' }); assert.strictEqual(r.status, 401);
  ok('SESSION_VERSION を変えると配ったログインの印がすべて無効になる');

  // 中継
  const hdr = { Cookie: cookie, 'CF-Connecting-IP': '2.2.2.2' };
  r = await worker.fetch(req('/gemini-api/v1beta/models/gemini-x:generateContent', { method: 'POST', headers: hdr, body: '{}' }), env);
  assert.strictEqual(r.status, 200); assert.strictEqual(geminiHeaders['x-goog-api-key'], 'SECRET-GEMINI');
  assert(!JSON.stringify([...r.headers]).includes('SECRET-GEMINI') && !(await r.text()).includes('SECRET-GEMINI'));
  r = await worker.fetch(req('/gemini-api/v1beta/models/a/b:generateContent', { method: 'POST', headers: hdr, body: '{}' }), env); assert.strictEqual(r.status, 404);
  r = await worker.fetch(req('/gemini-api/v1beta/models/gemini-x:generateContent', { method: 'GET', headers: hdr }), env); assert.strictEqual(r.status, 404);
  r = await worker.fetch(req('/gemini-api/v1beta/models/gemini-x:generateContent', { method: 'POST', headers: { ...hdr, 'Content-Length': String(31 * 1024 * 1024) }, body: '{}' }), env); assert.strictEqual(r.status, 413);
  ok('中継：キーを付けて送り、キーは返さない・決まった形以外は404・大きすぎは413');
  let last; for (let i = 0; i < 70; i++) last = await worker.fetch(req('/gemini-api/v1beta/models/gemini-x:generateContent', { method: 'POST', headers: { ...hdr, 'CF-Connecting-IP': '3.3.3.3' }, body: '{}' }), env);
  assert.strictEqual(last.status, 429);
  ok('中継：1分に60回を超えたら429');
  global.fetch = async () => { throw new Error('down'); };
  r = await worker.fetch(req('/gemini-api/v1beta/models/gemini-x:generateContent', { method: 'POST', headers: { ...hdr, 'CF-Connecting-IP': '4.4.4.4' }, body: '{}' }), env); assert.strictEqual(r.status, 502);
  ok('中継：Gemini に届かないときは502で返す');

  // 総当たり：10回まちがえたら止まる（正しいパスワードでも止まる）
  const t0 = Date.now(); let st = 0;
  for (let i = 0; i < 10; i++) st = (await login('wrong', '/', '9.9.9.9')).status;
  assert.strictEqual(st, 401); assert(Date.now() - t0 >= 9000, 'まちがえるたび1秒待たせる');
  r = await login('correct-horse', '/', '9.9.9.9'); assert.strictEqual(r.status, 429);
  r = await login('correct-horse', '/', '8.8.8.8'); assert.strictEqual(r.status, 303);
  ok('パスワードを10回まちがえた場所は429で止まる・ほかの場所は入れる');

  r = await worker.fetch(req('/'), { ...env, SITE_PASSWORD: '' }); assert.strictEqual(r.status, 503);
  ok('パスワード未設定なら誰にも開かない');
  console.log('\nすべて通りました');
})().catch((e) => { console.log('NG  ' + (e && e.stack || e)); process.exit(1); });
