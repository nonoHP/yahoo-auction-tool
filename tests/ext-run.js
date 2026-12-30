/**
 * 拡張機能のテスト：本物の Chrome に extension/ を入れ、偽のツールページ・偽のオークタウンで登録の流れを動かす。
 * 実行：node tests/ext-run.js   （名前解決を全部止めているので、本物のサイトには一切つながらない）
 */
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const load = () => { for (const p of ['playwright-core', '/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright-core']) { try { return require(p); } catch (e) {} } throw new Error('playwright-core がありません'); };
const { chromium } = load();
const root = path.join(__dirname, '..'), TOOL = 'https://yahoo-auction-tool.pages.dev/', AUC = 'https://auctown.jp';
const html = b => ({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8">' + b });
const step1 = '<form id="zipFrm" method="post" enctype="multipart/form-data" action="/bulkUploadStep2/"><input type="file" name="zipFile"></form><button id="zipSend" onclick="document.getElementById(\'zipFrm\').submit()">アップロード開始</button>';
const step2 = rows => `<table class="bulkResultListTable"><tr><th>タイトル</th><th>対象</th><th>終了予定時間</th><th>メッセージ</th></tr>${rows.map(r => `<tr><td>${r[0]}</td><td>出品予定</td><td>x</td><td> ${r[1]} </td></tr>`).join('')}</table>
<button id="bulkNowSubmit" onclick="location.href='/NG-now/'">今すぐ出品する</button><button id="bulkReserve" onclick="document.getElementById('s3').style.display='block'">出品予定商品へ追加</button>
<form id="s3" style="display:none" method="post" action="/save/"><select id="goodsFolderSeq" name="fSeq"><option value="">---フォルダ---</option><option value="77">基本フォルダ</option></select><button type="button" id="bulkReserveSave" onclick="if(!this.form.fSeq.value){alert('x')}else this.form.submit()">保存する</button></form>`;

/** cfg: groups=[[番号…]…]、rows(回)=確認画面の行、login=false でログイン切れ、lost=true で保存後に別の画面、close=true で確認画面のタブを閉じる */
async function run(name, cfg, check) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auc-ext-')), log = { up: [], save: [], other: [] };
  const c = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: true, ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND'] });
  try {
    await c.route('**/*', async r => {
      const u = new URL(r.request().url()), body = r.request().postDataBuffer();
      if (u.href.startsWith(TOOL)) { const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname); return fs.existsSync(f) ? r.fulfill({ path: f }) : r.fulfill({ status: 404, body: '' }); }
      if (u.origin === 'https://www.amazon.co.jp') { log.amz = (log.amz || 0) + 1; return r.fulfill(html(cfg.amazon(u, log.amz))); }
      if (u.origin !== AUC) return r.abort();
      if (u.pathname === '/bulkUploadStep1/') return cfg.login === false ? r.fulfill({ status: 302, headers: { location: AUC + '/login/' } }) : r.fulfill(html(step1));
      if (u.pathname === '/bulkUploadStep2/') { log.up.push(body); return r.fulfill(html(step2(cfg.rows(log.up.length - 1)) + (cfg.slow ? '<script>document.querySelector("table").className="x"</script>' : ''))); }
      if (u.pathname === '/save/') { log.save.push(String(body)); return r.fulfill({ status: 302, headers: { location: AUC + (cfg.lost ? '/error/' : '/goodsList/?fSeq=77') } }); }
      log.other.push(u.pathname); return r.fulfill(html('画面 ' + u.pathname));
    });
    const s = await c.browser().newBrowserCDPSession(); await s.send('Extensions.loadUnpacked', { path: path.join(root, 'extension') });
    const p = c.pages()[0] || await c.newPage(); await p.goto(TOOL);
    assert(await p.evaluate(() => document.documentElement.dataset.auctownExt), '拡張機能の目印');
    if (cfg.read) {
      let front = false; c.on('page', pg => { if (cfg.press) pg.waitForSelector('#go').then(async b => { await new Promise(z => setTimeout(z, 1500)); front = await p.evaluate(() => document.visibilityState); await b.click(); }).catch(() => {}); });
      const o = await p.evaluate(async u => { try { const r = await fetchPage(u); return { text: await API.readPage(u), imgs: pageImages(r) }; } catch (e) { return { error: e.message }; } }, cfg.read);
      check(o, log, c.pages().length, front); console.log('OK  ' + name); return;
    }
    if (cfg.close) c.on('page', pg => pg.waitForURL('**/bulkUploadStep2/').then(() => pg.close(), () => {}));
    const out = await p.evaluate(async groups => { window.MARK = []; API.apiMarkAuctown = async (no, f) => { MARK.push(no + f); };
      const r = await sendToAuctown(groups.map((nos, i) => ({ name: `t_${i + 1}.zip`, nos, blob: new Blob(['ZIPDATA' + i, new Uint8Array(300000)], { type: 'application/zip' }) }))); return Object.assign(r, { mark: MARK }); }, cfg.groups);
    await new Promise(r => setTimeout(r, 600));
    check(out, log); assert(!log.other.includes('/NG-now/'), '「今すぐ出品する」は押さない'); console.log('OK  ' + name);
  } finally { await c.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const item = `<div id="nav-main">お届け先 山田さん 273-0001</div><span id="productTitle"> 灯り HH-1 </span><a id="bylineInfo">ブランド: 甲社</a><div id="feature-bullets"><ul><li>消費電力: 32W</li><li>リモコン付</li></ul></div><div id="prodDetails"><table><tr><th>型番</th><td>HH-1</td></tr></table></div><div id="sims">別の商品<img src="https://m.media-amazon.com/images/I/other.jpg"></div>
<script>var d={'colorImages':{'initial':[{"hiRes":"https://m.media-amazon.com/images/I/a1.jpg","thumb":"https://m.media-amazon.com/t.jpg","large":"https://m.media-amazon.com/l.jpg"},{"hiRes":null,"thumb":"https://m.media-amazon.com/t.jpg","large":"https://m.media-amazon.com/images/I/a2.jpg"}]}}</script>`;
const good = n => Array.from({ length: n }, (_, i) => ['商品' + i, '成功']);
(async () => {
  const t = [
    ['ZIP 2個を順に登録し、印をつける', { groups: [['G1', 'G2'], ['G3']], rows: i => good(i ? 1 : 2) }, (o, l) => {
      assert.deepStrictEqual([o.saved, o.error, o.unsure, o.mark], [['G1', 'G2', 'G3'], '', [], ['G1true', 'G2true', 'G3true']]);
      assert.strictEqual(l.up.length, 2); assert(l.up[0].includes('ZIPDATA0') && l.up[0].includes('t_1.zip') && l.up[1].includes('ZIPDATA1')); assert(l.up[0].length > 300000); assert.deepStrictEqual(l.save, ['fSeq=77', 'fSeq=77'], '基本フォルダに1回ずつ'); }],
    ['1件でも失敗なら保存しない', { groups: [['G1', 'G2']], rows: () => [['商品0', '成功'], ['商品1', 'カテゴリIDが不正です']] }, (o, l) => { assert(o.error.includes('カテゴリIDが不正です')); assert.deepStrictEqual([o.saved, o.mark, o.unsure, l.save], [[], [], [], []]); }],
    ['件数が合わなければ保存しない', { groups: [['G1', 'G2']], rows: () => good(1) }, (o, l) => { assert(o.error.includes('件数が合わない')); assert.strictEqual(l.save.length, 0); }],
    ['ログイン切れを知らせる', { groups: [['G1']], login: false, rows: () => [] }, (o, l) => { assert(o.error.includes('ログイン')); assert.strictEqual(l.up.length, 0); }],
    ['保存したか分からないときは、分からないと出す', { groups: [['G1']], lost: true, rows: () => good(1) }, (o, l) => { assert.deepStrictEqual([o.saved, o.unsure, l.save.length], [[], ['G1'], 1]); }],
    ['タブを閉じたら止まる', { groups: [['G1']], close: true, slow: true, rows: () => good(1) }, (o, l) => { assert(o.error.includes('閉じられ')); assert.strictEqual(l.save.length, 0); }],
    ['Amazon：商品の欄だけを読み、タブを閉じる', { read: 'https://www.amazon.co.jp/dp/B000000001', amazon: () => item }, (o, l, n) => {
      assert(!o.error, o.error); assert(/^商品名：灯り HH-1/.test(o.text) && o.text.includes('消費電力: 32W') && o.text.includes('型番：') && !/山田|273|別の商品/.test(o.text), o.text);
      assert.deepStrictEqual(o.imgs, ['https://m.media-amazon.com/images/I/a1.jpg', 'https://m.media-amazon.com/images/I/a2.jpg']); assert.deepStrictEqual([n, l.amz], [1, 1], '覚えたページを使い回す'); }],
    ['Amazon：確認画面は本人が押すまで待つ', { read: 'https://www.amazon.co.jp/dp/B000000002', press: true, amazon: u => u.search ? item : '<a id="go" href="?ok=1">ショッピングを続ける</a>' }, (o, l, n) => { assert(!o.error, o.error); assert(o.text.includes('HH-1')); assert.deepStrictEqual([n, l.amz], [1, 2]); }],
    ['Amazon：商品ページでなければ知らせる', { read: 'https://www.amazon.co.jp/gp/help', amazon: () => 'ヘルプ' }, (o, l, n) => { assert(o.error.includes('商品ページではない')); assert.deepStrictEqual([n, l.amz], [1, 1]); }]
  ];
  let ng = 0;
  for (let i = 0; i < t.length; i += 3) await Promise.all(t.slice(i, i + 3).map(a => run(...a).catch(e => { ng++; console.log('NG  ' + a[0] + '\n' + (e.stack || e)); })));
  console.log(ng ? `\n${ng}件 失敗` : '\nすべて通りました'); process.exit(ng ? 1 : 0);
})();
