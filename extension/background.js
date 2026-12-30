// 仲立ち：ツールのタブとオークタウンのタブをつなぎ、どこまで進んだかを覚える。
// 段階は「押す前」に進めておく。画面を読み込み直しても、同じボタンを二度押さない（二重登録を防ぐ）
'use strict';
const STEP1 = 'https://auctown.jp/bulkUploadStep1/';
const get = async () => (await chrome.storage.session.get('job')).job || null;
const set = job => job ? chrome.storage.session.set({ job: job }) : chrome.storage.session.remove('job');
const tell = async (job, m) => { try { await chrome.tabs.sendMessage(job.tool, Object.assign({ id: job.id }, m)); } catch (e) {} };
async function fail(job, text) { await set(null); await tell(job, { t: 'fail', idx: job.idx, unsure: job.phase === 'saving', text: text }); }

async function handle(m, sender) {
  const tab = sender.tab && sender.tab.id; let job = await get();
  if (m.t === 'start') {
    if (job) { // 前の登録が残っていても、タブがなければ終わったものとする
      const alive = await chrome.tabs.get(job.auc).then(() => true, () => false);
      if (alive && Date.now() - job.at < 5 * 60e3) return { ok: false, text: '前の登録がまだ動いています。終わってから、もう一度押してください' };
    }
    const t = await chrome.tabs.create({ url: 'about:blank', active: true, openerTabId: tab });
    await set({ id: m.id, tool: tab, auc: t.id, idx: 0, zips: m.zips, phase: 'upload', at: Date.now() });
    await chrome.tabs.update(t.id, { url: STEP1 });
    return { ok: true };
  }
  if (m.t === 'cancel') { if (job && job.id === m.id && job.tool === tab) await set(null); return { ok: true }; }
  if (!job || job.auc !== tab) return null; // ふだんオークタウンを使っているときは何もしない
  if (m.t === 'hello') return { phase: job.phase, idx: job.idx, total: job.zips.length, count: job.zips[job.idx].count };
  if (m.t === 'file') return await chrome.tabs.sendMessage(job.tool, { t: 'file', idx: job.idx }).catch(() => null);
  if (m.t === 'phase') { if (job.phase !== m.was) return { ok: false }; job.phase = m.now; job.at = Date.now(); await set(job); await tell(job, { t: 'progress', idx: job.idx, phase: m.now }); return { ok: true }; }
  if (m.t === 'fail') { await fail(job, m.text); return { ok: true }; }
  if (m.t === 'saved') {
    if (job.phase !== 'saving') return { ok: false };
    const idx = job.idx, last = idx + 1 >= job.zips.length;
    if (last) await set(null); else { job.idx++; job.phase = 'upload'; job.at = Date.now(); await set(job); }
    await tell(job, { t: 'saved', idx: idx, last: last });
    return { ok: true, next: last ? '' : STEP1 };
  }
  return null;
}
// ---------- Amazon の商品ページを読む ----------
/** ページの中で動く。商品の欄だけを読む（名前・届け先・おすすめ商品・レビューの本文は読まない） */
function pickProduct() {
  const q = s => document.querySelector(s);
  const text = el => {
    if (!el) return '';
    const c = el.cloneNode(true); c.querySelectorAll('script,style,noscript,svg,button,input,select,form,.a-popover-preload,[id*="eedback"]').forEach(x => x.remove());
    c.querySelectorAll('th').forEach(x => x.append('：')); c.querySelectorAll('br,p,div,li,tr,h1,h2,h3,h4').forEach(x => x.append('\n'));
    return c.textContent.replace(/[ \t\u00a0\u200e\u200f]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  };
  const name = text(q('#productTitle'));
  if (!name) return { ready: document.readyState === 'complete', robot: /ショッピングを続け|validateCaptcha|画像に表示されている文字/.test(document.documentElement.innerHTML.slice(0, 60000)) && !q('#nav-main') };
  const one = s => text(q(s)).replace(/\n/g, ' ');
  const parts = [['商品名', name], ['メーカー・ブランド', one('#bylineInfo')], ['販売価格', one('#corePriceDisplay_desktop_feature_div .a-price .a-offscreen') || one('#corePrice_feature_div .a-price .a-offscreen')], ['参考価格', one('#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen')],
    ['選んでいる種類', [...document.querySelectorAll('[id^="inline-twister-expanded-dimension-text"], [id^="variation_"] .selection')].map(x => text(x)).filter(Boolean).join('、')]]
    .filter(x => x[1]).map(x => x.join('：'));
  [['概要', '#productOverview_feature_div', 2000], ['特徴', '#feature-bullets', 4000], ['仕様', '#prodDetails', 6000], ['仕様', '#detailBullets_feature_div', 3000], ['説明', '#productDescription', 4000], ['メーカーの説明', '#aplus_feature_div', 5000]]
    .forEach(([k, s, n]) => { const t = text(q(s)).slice(0, n); if (t) parts.push(`\n${k}\n${t}`); });
  const imgs = [], add = u => { if (u && /^https:\/\/[\w.-]*(media-amazon|ssl-images-amazon)\.com\//.test(u) && !imgs.includes(u)) imgs.push(u); };
  for (const s of document.scripts) if (s.textContent.includes('colorImages')) for (const m of s.textContent.matchAll(/"hiRes":(?:"([^"]+)"|null),"thumb":"[^"]*","large":"([^"]+)"/g)) add(m[1] || m[2]);
  if (!imgs.length) { const l = q('#landingImage, #imgBlkFront'); if (l) add(l.getAttribute('data-old-hires') || l.src); }
  return { ready: true, page: { url: location.origin + location.pathname, title: name, text: parts.join('\n'), images: imgs.slice(0, 15) } };
}
async function readAmazon(url, tool) {
  let u; try { u = new URL(url); } catch (e) { return { ok: false, text: 'URLが正しくありません' }; }
  if (u.protocol !== 'https:' || !/^(www\.amazon\.co\.jp|amazon\.co\.jp|amzn\.asia|amzn\.to)$/.test(u.hostname)) return { ok: false, text: 'Amazon（日本）の商品ページではありません' };
  const t = await chrome.tabs.create({ url: 'about:blank', active: false, openerTabId: tool });
  await chrome.tabs.update(t.id, { url: u.href });
  let shown = false, idle = 0;
  try {
    for (const end = Date.now() + 120e3; Date.now() < end;) {
      await new Promise(r => setTimeout(r, 500));
      const now = await chrome.tabs.get(t.id).catch(() => null);
      if (!now) return { ok: false, text: 'Amazonのタブが閉じられました' };
      const got = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: pickProduct }).then(r => r[0] && r[0].result, () => null); // 開いている途中は読めない
      if (got && got.page) { if (!got.ready) continue; return { ok: true, page: got.page }; }
      // 確認画面は本人が押す（自動では押さない）
      if (got && got.robot) { idle = 0; if (!shown) { shown = true; await chrome.tabs.update(t.id, { active: true }); } continue; }
      if (now.status === 'complete' && ++idle > 10) return { ok: false, text: '商品ページではないようです（商品が見つかりませんでした）' };
    }
    return { ok: false, text: '時間切れになりました' };
  } finally {
    await chrome.tabs.remove(t.id).catch(() => {});
    if (shown) await chrome.tabs.update(tool, { active: true }).catch(() => {});
  }
}
// 1つずつ順に処理する（Amazon の読み取りは、登録の流れとは別に動かす）
let chain = Promise.resolve();
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.t === 'read') {
    if (!sender.tab || !String(sender.url).startsWith('https://yahoo-auction-tool.pages.dev/')) return;
    readAmazon(m.url, sender.tab.id).then(reply, e => reply({ ok: false, text: String(e && e.message || e) }));
    return true;
  }
  const p = chain.then(() => handle(m, sender));
  chain = p.catch(() => {});
  p.then(reply, e => reply({ ok: false, text: String(e && e.message || e) }));
  return true;
});
chrome.tabs.onRemoved.addListener(id => { chain = chain.then(async () => { const job = await get(); if (job && job.auc === id) await fail(job, 'オークタウンのタブが閉じられました'); }).catch(() => {}); });
