// ツールのページ側：ZIP を預かり、オークタウンのタブに渡す。進み具合をツールに返す
'use strict';
let zips = [];
document.documentElement.dataset.auctownExt = chrome.runtime.getManifest().version;
const toPage = m => window.postMessage(Object.assign({ from: 'auctown-ext' }, m), location.origin);
const toB64 = blob => new Promise((ok, ng) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => ng(r.error); r.readAsDataURL(blob); });
window.addEventListener('message', async e => {
  if (e.source !== window || e.origin !== location.origin || !e.data || e.data.from !== 'auctown-tool') return;
  try {
    if (e.data.t === 'start') {
      zips = e.data.zips;
      const r = await chrome.runtime.sendMessage({ t: 'start', id: e.data.id, zips: zips.map(z => ({ name: z.name, count: z.count })) });
      if (!r || !r.ok) toPage({ t: 'fail', id: e.data.id, text: (r && r.text) || '拡張機能が動きませんでした' });
    } else if (e.data.t === 'read') {
      const r = await chrome.runtime.sendMessage({ t: 'read', url: e.data.url });
      toPage(Object.assign({ ok: false, text: '拡張機能が動きませんでした' }, r, { t: 'read', id: e.data.id }));
    } else if (e.data.t === 'cancel') await chrome.runtime.sendMessage({ t: 'cancel', id: e.data.id });
  } catch (err) { toPage({ t: 'fail', id: e.data.id, text: '拡張機能が更新されたようです。このページを読み込み直してください' }); }
});
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.t === 'file') {
    const z = zips[m.idx];
    if (!z) { reply(null); return; }
    toB64(z.blob).then(data => reply({ name: z.name, data: data }), () => reply(null));
    return true;
  }
  toPage(m); reply(true);
});
