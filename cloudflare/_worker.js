/**
 * ヤフオク出品ツール（Cloudflare Pages）の入口。パスワードを知っている人だけが開ける。
 * 一度ログインした端末は、ログインの印（クッキー・1年）で次から聞かない。
 * パスワードは Pages の Secret（SITE_PASSWORD）、Gemini のキーは Secret（GEMINI_API_KEY）。未設定のときは誰にも開かない。
 */
const COOKIE = 'ya_pass';
const enc = new TextEncoder();

async function sign(secret) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode('yahooTool-login-v1'));
  return btoa(String.fromCharCode(...new Uint8Array(mac))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]);
}
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((t) => crypto.subtle.digest('SHA-256', enc.encode(t))));
  return crypto.subtle.timingSafeEqual(x, y);
}
function cookieOf(request) {
  const m = (request.headers.get('Cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  return m ? m[1] : '';
}
// ログイン後に戻る先は、このサイトの中だけ
function safeNext(v) {
  // 「//」「/\」（ブラウザが \ を / と読む）で始まるものは外のサイトへ飛ぶので弾く
  return typeof v === 'string' && /^\/(?![/\\])/.test(v) && !/[\r\n]/.test(v) ? v : '/';
}

// 回数の制限（同じ場所のサーバー内の記憶による。全部は止められないが、連続の総当たりや使い過ぎを遅くする）
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.size > 2000) hits.clear();
  const over = arr.length >= max;
  if (!over) arr.push(now);
  hits.set(key, arr);
  return over;
}
const ipOf = (request) => request.headers.get('CF-Connecting-IP') || 'unknown';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COOKIE_AGE = 31536000; // 1年（README どおり）
const RELAY_MAX_BODY = 30 * 1024 * 1024; // 1回の解析で送れる大きさ（写真10枚分の余裕を見て30MB）
const SECURITY = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
};
function secure(res) {
  const out = new Response(res.body, res);
  Object.entries(SECURITY).forEach(([k, v]) => out.headers.set(k, v));
  return out;
}
const loginPage = (msg) => `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>ヤフオク出品ツール</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f5f7;font-family:-apple-system,"Hiragino Sans",sans-serif;color:#222}
form{background:#fff;border-radius:14px;padding:24px;width:min(340px,calc(100vw - 32px));box-sizing:border-box;text-align:center;box-shadow:0 1px 4px #0002}
h1{font-size:19px;margin:0 0 14px}
input{width:100%;box-sizing:border-box;font-size:17px;padding:11px;border:1px solid #ccc;border-radius:10px}
button{margin-top:12px;width:100%;font-size:17px;padding:11px;border:0;border-radius:10px;background:#0071e3;color:#fff;font-weight:700}
.e{color:#c0392b;min-height:20px;margin-top:10px;font-size:13px}</style></head><body>
<form method="post" action="/__login"><h1>ヤフオク出品ツール</h1>
<input type="password" name="pw" placeholder="パスワード" autocomplete="current-password" autofocus required>
<input type="hidden" name="next" id="next"><button>開く</button><div class="e">${msg}</div></form>
<script>/* ログインは画面の中で送り、# のあと（#shoot・引っ越しの記録）をアドレスに残したまま開き直す */
const f=document.querySelector('form');document.getElementById('next').value=location.pathname+location.search;
f.addEventListener('submit',e=>{e.preventDefault();fetch('/__login',{method:'POST',body:new FormData(f),headers:{'X-Login':'fetch'},credentials:'same-origin'})
.then(r=>{if(r.status===204)location.reload();else document.querySelector('.e').textContent='パスワードが違います'})
.catch(()=>f.submit())});</script></body></html>`;
/**
 * Gemini への中継（文章・写真の解析）。ログインした人だけが使える。キーは Secret（GEMINI_API_KEY）から付け、ブラウザには返さない。
 */
const RELAY_PATH = /^\/gemini-api\/v1beta\/models\/[A-Za-z0-9._-]+:generateContent$/;
async function relayGemini(request, env, url) {
  if (!env.GEMINI_API_KEY) return new Response('サイトにキーが入っていません', { status: 503 });
  if (request.method !== 'POST' || !RELAY_PATH.test(url.pathname)) return new Response('Not Found', { status: 404 });
  if (Number(request.headers.get('Content-Length') || 0) > RELAY_MAX_BODY) return new Response('大きすぎます', { status: 413 });
  if (limited('relay:' + ipOf(request), 60, 60 * 1000)) return new Response('回数が多すぎます。少し待ってください', { status: 429, headers: { 'Retry-After': '30' } });
  const res = await fetch('https://generativelanguage.googleapis.com' + url.pathname.slice('/gemini-api'.length), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: await request.arrayBuffer(),
  }).catch(() => null);
  if (!res) return new Response('Gemini に接続できませんでした', { status: 502 });
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'no-store');
  return out;
}

/**
 * 参考サイトの画像・ページを取ってくる中継（ブラウザからは、よそのサイトの画像を直接は読めないため）。ログインした人だけ。
 * 画像はそのまま、ページは中身のバイト列を「表示されない形」で返す（画面側で画像のURLを拾う）。
 */
const REF_MAX = { image: 12 * 1024 * 1024, html: 4 * 1024 * 1024 };
function refUrlOk(v) {
  let u; try { u = new URL(v); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
  const h = u.hostname.replace(/\.$/, '');
  // 番号だけの住所・内部の名前には行かない
  if (!/\.[a-z][a-z0-9-]*$/i.test(h) || /(^|\.)(localhost|local|internal|lan|home|arpa)$/i.test(h)) return null;
  return u;
}
async function readUpTo(res, max) {
  const parts = []; let size = 0;
  const rd = res.body.getReader();
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    size += value.length;
    if (size > max) { await rd.cancel(); return null; }
    parts.push(value);
  }
  return new Blob(parts).arrayBuffer();
}
async function fetchRef(request) {
  const ng = (m, s) => new Response(m, { status: s, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (request.method !== 'POST') return ng('Not Found', 404);
  if (limited('ref:' + ipOf(request), 60, 60 * 1000)) return ng('回数が多すぎます。少し待ってください', 429);
  let u = refUrlOk(((await request.json().catch(() => null)) || {}).url);
  if (!u) return ng('このURLは読めません', 400);
  try {
    const signal = AbortSignal.timeout(15000);
    let res;
    for (let i = 0; ; i++) {
      res = await fetch(u.href, { redirect: 'manual', signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RefImageReader/1.0)', Accept: 'text/html,image/webp,image/png,image/jpeg,*/*;q=0.5', 'Accept-Language': 'ja,en;q=0.5' } });
      if (res.status < 300 || res.status >= 400 || !res.headers.get('Location')) break;
      u = i < 4 ? refUrlOk(new URL(res.headers.get('Location'), u).href) : null; // 移った先も同じ決まりで確かめる
      if (!u) return ng('このURLは読めません', 400);
    }
    if (!res.ok || !res.body) return ng(`相手のサイトに断られました（${res.status}）`, 502);
    const type = (res.headers.get('Content-Type') || '').toLowerCase();
    const img = (type.match(/^image\/(jpeg|jpg|png|webp|gif|avif)\b/) || [])[0];
    if (!img && !/^(text\/html|application\/xhtml)/.test(type)) return ng('画像でもページでもありません', 415);
    const body = await readUpTo(res, img ? REF_MAX.image : REF_MAX.html);
    if (!body) return ng('大きすぎます', 413);
    return new Response(body, { headers: { 'Content-Type': img || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Ref-Kind': img ? 'image' : 'html',
      'X-Ref-Charset': ((type.match(/charset=["']?([a-z0-9_-]+)/) || [])[1] || ''), 'X-Ref-Url': u.href } });
  } catch (e) { return ng('相手のサイトにつながりませんでした', 502); }
}

/**
 * 型式で商品のページを探す（Parallel の無料の Web 検索。登録・鍵は不要、個人利用向け、回数の上限は非公開）。
 * 送るのはメーカー・型式・商品名だけ。返すのは {url, title, text} の一覧
 */
const SEARCH_URL = 'https://mcp.parallel.ai/mcp', SEARCH_SID = () => (SEARCH_SID.v = SEARCH_SID.v || crypto.randomUUID());
async function searchModel(request) {
  const out = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (request.method !== 'POST') return out({ error: 'Not Found' }, 404);
  if (limited('search:' + ipOf(request), 20, 60 * 1000)) return out({ error: '検索の回数が多すぎます。1分ほど待ってください' }, 429);
  const q = (await request.json().catch(() => null)) || {}, s = v => String(v || '').replace(/["\s]+/g, ' ').trim().slice(0, 80);
  const maker = s(q.maker), word = s(q.model) || s(q.name);
  if (!word) return out({ error: '型式がありません' }, 400);
  try {
    const res = await fetch(SEARCH_URL, { method: 'POST', signal: AbortSignal.timeout(25000), headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'web_search', arguments: { session_id: SEARCH_SID(),
        objective: `${maker} ${word} のメーカー公式の商品ページと、仕様（寸法・重さ・電源・付属品・発売時期）`.trim(), search_queries: [`${maker} ${word} 公式`.trim(), `${word} 仕様`] } } }) });
    if (res.status === 429) return out({ error: '無料の検索の上限に達しました。時間をおいて試してください' }, 429);
    if (!res.ok) return out({ error: `検索サービスが応答しませんでした（${res.status}）` }, 502);
    const t = await res.text(), line = t.trim().startsWith('{') ? t : (t.split(/\r?\n/).filter(l => l.startsWith('data:')).pop() || '').slice(5);
    const r = JSON.parse(line).result || {}, data = r.structuredContent || JSON.parse(((r.content || [])[0] || {}).text || '{}');
    if (r.isError || !Array.isArray(data.results)) return out({ error: '検索の結果を読めませんでした' }, 502);
    return out({ results: data.results.filter(x => refUrlOk(x.url)).slice(0, 12).map(x => ({ url: x.url, title: String(x.title || '').slice(0, 200), text: [].concat(x.excerpts || []).join('\n').slice(0, 4000) })) });
  } catch (e) { return out({ error: '検索サービスにつながりませんでした' }, 502); }
}

const html = (body, status = 200, extra = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...extra } });

// ホーム画面に追加するときに読まれる部品。中身は秘密ではないので、ログインの前でも配る
// 出品確認の画面。下書きとコメントは D1（REVIEW_DB）に置く。パスワードの内側でだけ呼ばれる
const REVIEW_STATES = ['未確認', '修正依頼', '保留', '承認'];
const REVIEW_SHIPS = ['ゆうパケットポストmini', 'ゆうパケットポスト', 'ゆうパケットプラス', 'ゆうパック', 'ネコポス', '宅急便コンパクト', '宅急便'];
const REVIEW_CUTS = ['', '5', '10', '15', '20', '25', '30'];
async function reviewApi(request, env, url) {
  const reply = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  const fail = (error, status) => reply(JSON.stringify({ error }), status);
  const db = env.REVIEW_DB;
  if (!db) return fail('保存先の設定がありません', 500);
  if (request.method === 'GET') {
    const [drafts, notes] = await db.batch([
      db.prepare('SELECT data FROM review_drafts ORDER BY seq'),
      db.prepare('SELECT no, memo, price, state, ship, cut FROM review_notes'),
    ]);
    if (!drafts.results.length) return fail('下書きがまだありません', 404);
    const items = Object.fromEntries(notes.results.map(n => [n.no, { memo: n.memo, price: n.price, state: n.state, ship: n.ship || '', cut: n.cut || '' }]));
    // 下書きは大きいので、分けて入れた文字をつなぐだけにする（組み立て直さない）
    return reply('{"data":' + drafts.results.map(r => r.data).join('') + ',"items":' + JSON.stringify(items) + '}');
  }
  if (request.method !== 'POST') return fail('使えない方法です', 405);
  if (request.headers.get('Origin') !== url.origin) return fail('送信元が違います', 403);
  const text = await request.text();
  if (text.length > 200000) return fail('内容が大きすぎます', 413);
  let entries;
  try { entries = Object.entries(JSON.parse(text).items); } catch (e) { return fail('内容を読めません', 400); }
  const ok = ([no, v]) => no.length <= 80 && v && typeof v.memo === 'string' && v.memo.length <= 4000 && typeof v.price === 'string' && /^\d{0,9}$/.test(v.price) && REVIEW_STATES.includes(v.state) && (v.ship == null || v.ship === '' || REVIEW_SHIPS.includes(v.ship)) && (v.cut == null || REVIEW_CUTS.includes(v.cut));
  if (!entries.length || entries.length > 100 || !entries.every(ok)) return fail('内容の形が違います', 400);
  const now = new Date().toISOString();
  const put = db.prepare('INSERT INTO review_notes(no, memo, price, state, updated, ship, cut) VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(no) DO UPDATE SET memo = excluded.memo, price = excluded.price, state = excluded.state, updated = excluded.updated, ship = COALESCE(excluded.ship, review_notes.ship), cut = COALESCE(excluded.cut, review_notes.cut)');
  await db.batch(entries.map(([no, v]) => put.bind(no, v.memo, v.price, v.state, now, v.ship ?? null, v.cut ?? null)));
  return reply('{"ok":true}');
}

const PUBLIC_ASSET = /^\/(manifest\.json|icons\/[A-Za-z0-9._-]+)$/;

export default {
  async fetch(request, env) {
    return secure(await handle(request, env));
  },
};

async function handle(request, env) {
    if (!env.SITE_PASSWORD) return new Response('準備中です', { status: 503 });
    const url = new URL(request.url);
    // SESSION_VERSION（Secret・任意）を変えると、配ったログインの印をすべて無効にできる
    const good = await sign(env.SITE_PASSWORD + '|' + (env.SESSION_VERSION || ''));
    if (url.pathname === '/__login' && request.method === 'POST') {
      // 間違いが続いたら一定時間止める（15分に10回まで）。間違えたときは1秒待たせる
      const ipKey = 'login:' + ipOf(request);
      if (limited(ipKey, 10, 15 * 60 * 1000)) return html(loginPage('試行が多すぎます。しばらくしてからやり直してください'), 429, { 'Retry-After': '900' });
      const form = await request.formData();
      if (!(await same(String(form.get('pw') || ''), env.SITE_PASSWORD))) { await sleep(1000); return html(loginPage('パスワードが違います'), 401); }
      hits.delete(ipKey);
      const cookie = `${COOKIE}=${good}; Path=/; Max-Age=${COOKIE_AGE}; HttpOnly; Secure; SameSite=Lax`;
      if (request.headers.get('X-Login') === 'fetch') return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } });
      return new Response(null, {
        status: 303,
        headers: {
          Location: safeNext(form.get('next')),
          'Set-Cookie': cookie,
          'Cache-Control': 'no-store',
        },
      });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && PUBLIC_ASSET.test(url.pathname)) return env.ASSETS.fetch(request);
    if (!(await same(cookieOf(request), good))) return html(loginPage(''), 401);
    if (url.pathname.startsWith('/gemini-api/')) return relayGemini(request, env, url);
    if (url.pathname === '/ref-fetch') return fetchRef(request);
    if (url.pathname === '/model-search') return searchModel(request);
    if (url.pathname === '/review-api') return reviewApi(request, env, url);
    const asset = await env.ASSETS.fetch(request);
    const res = new Response(asset.body, asset);
    res.headers.set('Cache-Control', asset.ok ? 'private, no-cache' : 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex');
    return res;
}
