// オークタウン側：ツールから頼まれたタブでだけ動く。アップロード → 確認 → 出品予定商品リストに保存まで。
// 「すぐ出品する」「今すぐ出品する」（ヤフオクへの公開）は押さない
'use strict';
(async () => {
  const ask = m => chrome.runtime.sendMessage(m);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms) => { for (const end = Date.now() + ms; Date.now() < end; await wait(200)) { const v = fn(); if (v) return v; } return null; };
  const job = await ask({ t: 'hello' });
  if (!job) return;
  const path = location.pathname, bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99999;padding:12px;background:#0a5;color:#fff;font:bold 15px sans-serif;text-align:center';
  const say = (t, bad) => { bar.textContent = t; if (bad) bar.style.background = '#c22'; document.body.appendChild(bar); };
  const stop = async t => { say('登録を止めました：' + t, true); await ask({ t: 'fail', text: t }); };
  const changed = 'オークタウンの画面が変わったようです。ZIP を手で上げてください';
  const n = job.total > 1 ? `（${job.idx + 1}/${job.total}）` : '';
  try {
    if (job.phase === 'upload') {
      if (path !== '/bulkUploadStep1/') return stop('オークタウンにログインしてから、もう一度押してください');
      say('ZIP をアップロードしています' + n + '... このタブは触らずにお待ちください');
      const input = document.querySelector('input[type=file][name=zipFile]'), btn = document.getElementById('zipSend');
      if (!input || !btn) return stop(changed);
      const f = await ask({ t: 'file' });
      if (!f || !f.data) return stop('ツールから ZIP を受け取れませんでした。ツールのタブを開いたままにしてください');
      const bytes = Uint8Array.from(atob(f.data), c => c.charCodeAt(0)), dt = new DataTransfer();
      dt.items.add(new File([bytes], f.name, { type: 'application/zip' })); input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if ((await ask({ t: 'phase', was: 'upload', now: 'check' })).ok) btn.click();
    } else if (job.phase === 'check') {
      if (path !== '/bulkUploadStep2/') return stop('アップロードを受け付けてもらえませんでした。オークタウンの画面の表示を確かめてください');
      say('内容を確かめています' + n + '...');
      const table = await until(() => document.querySelector('table.bulkResultListTable'), 15000);
      if (!table) return stop(changed);
      const rows = [...table.rows].filter(r => r.querySelector('td')).map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, ' ').trim()));
      const bad = rows.filter(c => c[c.length - 1] !== '成功');
      if (bad.length) return stop('オークタウンが受け付けなかった商品があるので、1件も登録していません\n' + bad.map(c => `${c[0]}：${c[c.length - 1]}`).join('\n'));
      if (rows.length !== job.count) return stop(`件数が合わないので、登録していません（送ったのは${job.count}件、オークタウンの表示は${rows.length}件）`);
      const add = document.getElementById('bulkReserve'), sel = document.getElementById('goodsFolderSeq'), save = document.getElementById('bulkReserveSave');
      const opt = sel && [...sel.options].find(o => o.text.trim().startsWith('基本フォルダ'));
      if (!add || !save || !opt) return stop(changed);
      add.click();
      if (!await until(() => save.offsetParent, 5000)) return stop(changed);
      sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
      say('出品予定商品リストに保存しています' + n + '...');
      if ((await ask({ t: 'phase', was: 'check', now: 'saving' })).ok) save.click();
    } else if (job.phase === 'saving') {
      if (path !== '/goodsList/') return stop('保存できたか分かりませんでした。オークタウンの出品予定商品リストで確かめてください');
      const r = await ask({ t: 'saved' });
      if (r && r.next) { say('次の ZIP に進みます...'); location.href = r.next; } else say('出品予定商品リストに登録しました。内容を確かめて、よければここから出品してください');
    }
  } catch (e) { await stop('途中で止まりました（' + (e && e.message || e) + '）'); }
})();
