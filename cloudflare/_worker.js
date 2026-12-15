/**
 * ヤフオク出品ツール（Cloudflare Pages）の入口。パスワードを知っている人だけが開ける。
 * 一度ログインした端末は、ログインの印（クッキー・約1年）で次から聞かない。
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
  return typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') ? v : '/';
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
  const res = await fetch('https://generativelanguage.googleapis.com' + url.pathname.slice('/gemini-api'.length), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: await request.arrayBuffer(),
  });
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'no-store');
  return out;
}

const html = (body, status = 200, extra = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...extra } });

export default {
  async fetch(request, env) {
    if (!env.SITE_PASSWORD) return new Response('準備中です', { status: 503 });
    const url = new URL(request.url);
    const good = await sign(env.SITE_PASSWORD);
    if (url.pathname === '/__login' && request.method === 'POST') {
      const form = await request.formData();
      if (!(await same(String(form.get('pw') || ''), env.SITE_PASSWORD))) return html(loginPage('パスワードが違います'), 401);
      const cookie = `${COOKIE}=${good}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax`;
      if (request.headers.get('X-Login') === 'fetch') return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } });
      return new Response(null, {
        status: 303,
        headers: {
          Location: safeNext(form.get('next')),
          'Set-Cookie': `${COOKIE}=${good}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax`,
          'Cache-Control': 'no-store',
        },
      });
    }
    if (!(await same(cookieOf(request), good))) return html(loginPage(''), 401);
    if (url.pathname.startsWith('/gemini-api/')) return relayGemini(request, env, url);
    const asset = await env.ASSETS.fetch(request);
    const res = new Response(asset.body, asset);
    res.headers.set('Cache-Control', asset.ok ? 'private, no-cache' : 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex');
    return res;
  },
};
