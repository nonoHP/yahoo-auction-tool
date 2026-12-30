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

  // 参考サイトの中継：ログインした人だけ・画像とページだけ・内部の住所には行かない（移った先も確かめる）
  { const ref = (url, h = hdr, ip = '5.5.5.5') => worker.fetch(req('/ref-fetch', { method: 'POST', headers: { ...h, 'CF-Connecting-IP': ip }, body: JSON.stringify({ url }) }), env);
    const seen = []; const pages = {
      'https://shop.example.com/a.jpg': () => new Response('IMG', { headers: { 'Content-Type': 'image/jpeg' } }),
      'https://shop.example.com/p': () => new Response('<html>', { headers: { 'Content-Type': 'text/html; charset=EUC-JP', 'Set-Cookie': 'x=1' } }),
      'https://shop.example.com/svg': () => new Response('<svg>', { headers: { 'Content-Type': 'image/svg+xml' } }),
      'https://shop.example.com/go': () => new Response(null, { status: 302, headers: { Location: '/a.jpg' } }),
      'https://shop.example.com/in': () => new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/meta' } }),
      'https://shop.example.com/loop': () => new Response(null, { status: 302, headers: { Location: '/loop' } }),
      'https://shop.example.com/ng': () => new Response('no', { status: 403 }),
      'https://shop.example.com/big': () => new Response(new Uint8Array(13 * 1024 * 1024), { headers: { 'Content-Type': 'image/png' } }) };
    global.fetch = async (u, o) => { seen.push(u); assert(!JSON.stringify(o.headers).includes('ya_pass'), 'Cookie を外へ渡さない'); return pages[u](); };
    assert.strictEqual((await ref('https://shop.example.com/a.jpg', {})).status, 401);
    r = await ref('https://shop.example.com/a.jpg'); assert.deepStrictEqual([r.status, r.headers.get('X-Ref-Kind'), await r.text()], [200, 'image', 'IMG']);
    r = await ref('https://shop.example.com/go'); assert.strictEqual(r.headers.get('X-Ref-Url'), 'https://shop.example.com/a.jpg');
    r = await ref('https://shop.example.com/p'); assert.deepStrictEqual([r.headers.get('Content-Type'), r.headers.get('X-Ref-Charset'), r.headers.get('Set-Cookie')], ['application/octet-stream', 'euc-jp', null], 'ページは表示されない形で返す');
    seen.length = 0;
    for (const u of ['http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://10.0.0.1/', 'http://a.internal/', 'https://u:p@shop.example.com/', 'https://shop.example.com:8080/', 'file:///etc/passwd', 'javascript:1', '', 'http://2130706433/']) assert.strictEqual((await ref(u)).status, 400, u);
    assert.strictEqual(seen.length, 0, '読めない住所には取りに行かない');
    for (const [p, st] of [['in', 400], ['loop', 400], ['ng', 502], ['svg', 415], ['big', 413]]) assert.strictEqual((await ref('https://shop.example.com/' + p)).status, st, p);
    let l; for (let i = 0; i < 61; i++) l = await ref('https://shop.example.com/a.jpg', hdr, '6.6.6.6'); assert.strictEqual(l.status, 429);
    assert.strictEqual((await worker.fetch(req('/ref-fetch', { headers: hdr }), env)).status, 404); }
  ok('参考サイトの中継（画像・ページだけ、内部の住所・大きすぎ・回数を止める）');

  // 型式の検索：ログインした人だけ。送るのは商品のことだけ。結果は http(s) の普通の住所だけ返す
  { const go = (b, h = hdr, ip = '7.7.7.7') => worker.fetch(req('/model-search', { method: 'POST', headers: { ...h, 'CF-Connecting-IP': ip }, body: JSON.stringify(b) }), env); let sent, ans;
    const data = { results: [{ url: 'https://maker.example.com/p', title: '題', excerpts: ['あ', 'い'] }, { url: 'http://127.0.0.1/', title: 'x' }] };
    global.fetch = async (u, o) => { sent = { u, o }; return ans(); };
    ans = () => new Response('event: message\r\ndata: ' + JSON.stringify({ result: { content: [{ text: JSON.stringify(data) }] } }) + '\r\n\r\n');
    assert.strictEqual((await go({ model: 'A-1' }, {})).status, 401);
    r = await go({ maker: '甲', model: 'A-1"', name: '灯', memo: '秘密のメモ' }); assert.deepStrictEqual(await r.json(), { results: [{ url: 'https://maker.example.com/p', title: '題', text: 'あ\nい' }] });
    assert(sent.u.startsWith('https://mcp.parallel.ai/') && !/秘密|ya_pass|7\.7\.7/.test(JSON.stringify(sent.o)), '余計なものを送らない');
    ans = () => new Response(JSON.stringify({ result: { structuredContent: data } })); assert.strictEqual((await (await go({ name: '灯' })).json()).results.length, 1);
    assert.strictEqual((await go({ maker: '甲' })).status, 400); ans = () => new Response('', { status: 429 }); r = await go({ model: 'A' }); assert(r.status === 429 && /上限/.test((await r.json()).error));
    ans = () => new Response('こわれた'); assert.strictEqual((await go({ model: 'A' })).status, 502);
    let l; for (let i = 0; i < 21; i++) l = await go({ model: 'A' }, hdr, '8.8.8.8'); assert.strictEqual(l.status, 429); }
  ok('型式の検索（ログインした人だけ・商品のことだけ送る・上限と失敗を知らせる）');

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
