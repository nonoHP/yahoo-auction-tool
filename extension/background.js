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
// 1つずつ順に処理する
let chain = Promise.resolve();
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const p = chain.then(() => handle(m, sender));
  chain = p.catch(() => {});
  p.then(reply, e => reply({ ok: false, text: String(e && e.message || e) }));
  return true;
});
chrome.tabs.onRemoved.addListener(id => { chain = chain.then(async () => { const job = await get(); if (job && job.auc === id) await fail(job, 'オークタウンのタブが閉じられました'); }).catch(() => {}); });
