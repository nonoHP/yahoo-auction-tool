/**
 * 模擬テスト：Google スプレッドシート・ドライブ・Gemini を偽物に置きかえて、api.js の全機能を通しで動かす。
 * 実行：node tests/mock-run.js   （ログインもキーも要らない。本物の Google には一切つながない）
 */
'use strict';
const assert = require('assert');
const path = require('path');

// ---------- ブラウザの代わり ----------
const store = {};
global.window = global;
global.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
global.sessionStorage = { getItem: k => store['s:' + k] ?? null, setItem: (k, v) => { store['s:' + k] = String(v); }, removeItem: k => { delete store['s:' + k]; } };
global.FileReader = class {
  readAsDataURL(blob) { blob.arrayBuffer().then(b => { this.result = `data:${blob.type};base64,` + Buffer.from(b).toString('base64'); this.onload(); }); }
};
localStorage.setItem('yahooTool.cfg', JSON.stringify({ sheetId: 'SHEET', folderId: 'PARENT', clientId: 'CID', geminiKey: 'KEY', test: true }));
// 再試行などの待ち時間は、相手が偽物なので全部同じ割合（1/20）に縮める。待つ順番は変わらない
const realSetTimeout = global.setTimeout;
global.setTimeout = (f, ms, ...a) => realSetTimeout(f, (ms || 0) / 20, ...a);
sessionStorage.setItem('yahooTool.token', JSON.stringify({ token: 'TOKEN', exp: Date.now() + 3600e3 }));

// ---------- 偽のスプレッドシート ----------
const sheets = {
  '2026': [[], [], ['', 'ナンバー', '商品名'], ['', 'G0001', '古い商品', 'X1', 'メーカーA', '', '', '', '・仕様', 'TRUE', '', '中古', '', '', '古いタイトル', '古い説明']],
};
let colCount = 20;
function letterToNum(l) { let n = 0; for (const c of l) n = n * 26 + c.charCodeAt(0) - 64; return n; }
function parseRange(r) {
  const m = r.match(/^'((?:[^']|'')+)'!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/);
  if (!m) throw new Error('範囲を読めない: ' + r);
  return { sheet: m[1].replace(/''/g, "'"), c1: letterToNum(m[2]), r1: Number(m[3] || 1), c2: m[4] ? letterToNum(m[4]) : letterToNum(m[2]), r2: m[5] ? Number(m[5]) : (m[4] ? Infinity : Number(m[3] || 1)) };
}
function readRange(r) {
  const p = parseRange(r); const sh = sheets[p.sheet]; if (!sh) throw new Error('シートなし ' + p.sheet);
  const out = [];
  for (let i = p.r1; i <= Math.min(p.r2, sh.length); i++) {
    const row = sh[i - 1] || []; const vals = [];
    for (let c = p.c1; c <= p.c2; c++) { const v = row[c - 1]; vals.push(v === undefined || v === null ? '' : (typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v))); }
    while (vals.length && vals[vals.length - 1] === '') vals.pop();
    out.push(vals);
  }
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}
function writeRange(r, values) {
  const p = parseRange(r); const sh = sheets[p.sheet]; if (!sh) throw new Error('シートなし ' + p.sheet);
  values.forEach((vals, i) => {
    const ri = p.r1 + i - 1; while (sh.length <= ri) sh.push([]);
    vals.forEach((v, j) => { if (typeof v === 'object' && v !== null) throw new Error('マスに物を書いた: ' + JSON.stringify(v)); sh[ri][p.c1 + j - 1] = v; });
  });
}

// ---------- 偽のドライブ ----------
const files = { PARENT: { id: 'PARENT', name: '親', mimeType: 'application/vnd.google-apps.folder', parents: [] } };
let fileSeq = 0;
function driveQuery(qs) {
  const parent = (qs.match(/'([^']+)' in parents/) || [])[1];
  return Object.values(files).filter(f => !f.trashed && (!parent || f.parents.includes(parent)) &&
    (!/mimeType='application\/vnd.google-apps.folder'/.test(qs) || f.mimeType === 'application/vnd.google-apps.folder') &&
    (!/mimeType contains 'image\/'/.test(qs) || f.mimeType.startsWith('image/')) &&
    (!/name contains '([^']+)'/.test(qs) || f.name.includes(qs.match(/name contains '([^']+)'/)[1])) &&
    (!/ name='([^']+)'/.test(qs) || f.name === qs.match(/ name='([^']+)'/)[1]));
}

// ---------- 偽の Gemini ----------
const geminiCalls = [];
const seenPrompts = [];
let expectUrlInfo = true;
let listAns = 2480; // AI が答える定価
let findName = false, urlNg = false;
let refineAns = [], refineSeen = []; let longTitle = '', shortTitles = []; // タイトルが長すぎるときの試験用
function geminiAnswer(body) {
  const text = body.contents[0].parts[0].text;
  const imgs = body.contents[0].parts.filter(p => p.inlineData).length;
  seenPrompts.push(text);
  geminiCalls.push({ kind: text.slice(0, 20).trim(), imgs, json: !!(body.generationConfig && body.generationConfig.responseMimeType), tools: !!body.tools });
  if (text.includes('出品に必要なものを一度に作って')) {
    assert(imgs >= 1, 'まとめ呼び出しに写真が付いていない');
    if (expectUrlInfo) assert(text.includes('・重さ：700g'), '追加URLの情報がプロンプトに入っていない');
    assert(text.includes('通電・動作確認の範囲') && text.includes('レンズのカビ'), '型ごとの決まりが入っていない');
    assert(text.includes('管理番号: G'), '管理番号が入っていない');
    return JSON.stringify({ productName: 'ポータブル/モニター', model: 'PM-15', manufacturer: 'テック', year: '2024', type: '家電・PC周辺',
      spec: '・画面：15.6インチ\n・端子：USB-C', smartphone: '', imei: '',
      title: '【未使用】テック★ポータブルモニター★PM-15\n★15.6インチ', description: '【本商品について】\nテスト', yahooCondition: '未使用',
      category: '家電 > モニター > 15インチ', listPrice: listAns, listPriceNote: '箱の表示' });
  }
  if (text.includes('「商品名」「型式」')) return JSON.stringify({ productName: 'ポータブル/モニター', model: 'PM-15', manufacturer: 'テック', year: '2024', type: '家電・PC周辺' });
  if (text.includes('の仕様をWeb知識')) return '・画面：15.6インチ\n・端子：USB-C';
  if (text.includes('URLのページを読み')) return '・重さ：700g';
  if (text.includes('次の商品の定価を調べて')) return JSON.stringify({ listPrice: listAns, listPriceNote: listAns ? '参考サイトの記載' : 'オープン価格' });
  if (text.includes('# カテゴリの候補')) return JSON.stringify({ n: 0 });
  if (text.includes('上限を超えています')) return JSON.stringify({ title: shortTitles.shift() || '' });
  if (text.includes('修正指示が入りました') && refineAns.length) { refineSeen.push(text); return JSON.stringify({ title: refineAns.shift(), description: '直した説明' }); }
  if (text.includes('修正指示が入りました') && longTitle) return JSON.stringify({ title: longTitle, description: '直した説明' });
  if (text.includes('修正指示が入りました')) return JSON.stringify({ title: '【美品】テック★モニター★PM-15', description: '直した説明' });
  if (text.includes('タイトルと商品説明文を作成')) {
    if (expectUrlInfo) assert(text.includes('・重さ：700g'), '追加URLの情報がプロンプトに入っていない');
    assert(text.includes(text.includes('（説明文の型）: カメラ') ? 'レンズのカビ' : '通電・動作確認の範囲'), '型の「状態に必ず書く項目」が入っていない');
    if (findName && text.includes('# 先に特定すること')) return JSON.stringify({ productName: '見つけた品', model: 'ZZ-1', title: '【未使用】見つけた品★ZZ-1', description: '説明' });
    return JSON.stringify({ imei: '', title: '【未使用】テック★ポータブルモニター★PM-15\n★15.6インチ', description: '【本商品について】\nテスト', yahooCondition: '未使用', category: '家電 > モニター > 15インチ', listPrice: listAns, listPriceNote: '発売時の価格' });
  }
  throw new Error('想定外のプロンプト: ' + text.slice(0, 80));
}

// ---------- fetch の代わり ----------
const calls = [];
function res(status, body, type) {
  const isBlob = body instanceof Blob;
  return { ok: status >= 200 && status < 300, status, text: async () => isBlob ? '' : (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body), blob: async () => isBlob ? body : new Blob([String(body)], { type: type || 'text/plain' }) };
}
global.fetch = async (url, opts = {}) => {
  const u = new URL(url); const method = opts.method || 'GET'; calls.push(method + ' ' + u.pathname);
  if (u.host === 'generativelanguage.googleapis.com') {
    assert.strictEqual(opts.headers['x-goog-api-key'], 'KEY');
    const body = JSON.parse(opts.body);
    return res(200, { candidates: [Object.assign({ content: { parts: [{ text: geminiAnswer(body) }] } }, body.tools ? { urlContextMetadata: { urlMetadata: [{ urlRetrievalStatus: urlNg ? 'URL_RETRIEVAL_STATUS_ERROR' : 'URL_RETRIEVAL_STATUS_SUCCESS' }] } } : {})] });
  }
  assert.strictEqual(opts.headers.Authorization, 'Bearer TOKEN', 'トークンが付いていない: ' + url);
  if (u.host === 'sheets.googleapis.com') {
    const p = decodeURIComponent(u.pathname.replace('/v4/spreadsheets/SHEET', ''));
    if (p === '' && method === 'GET') return res(200, { sheets: Object.keys(sheets).map((t, i) => ({ properties: { sheetId: i, title: t, gridProperties: { columnCount: t === '2026' ? colCount : 26 } } })) });
    if (p === ':batchUpdate') {
      for (const r of JSON.parse(opts.body).requests) {
        if (r.addSheet) sheets[r.addSheet.properties.title] = [];
        if (r.appendDimension) colCount += r.appendDimension.length;
      }
      return res(200, {});
    }
    if (p === '/values:batchGet') return res(200, { valueRanges: u.searchParams.getAll('ranges').map(r => ({ values: readRange(r) })) });
    if (p === '/values:batchUpdate') { for (const d of JSON.parse(opts.body).data) writeRange(d.range, d.values); return res(200, {}); }
    let m;
    if ((m = p.match(/^\/values\/(.+):append$/))) { const sh = sheets[parseRange(m[1]).sheet]; sh.push(JSON.parse(opts.body).values[0]); return res(200, {}); }
    if ((m = p.match(/^\/values\/(.+)$/))) {
      if (method === 'GET') return res(200, { values: readRange(m[1]) });
      if (method === 'PUT') { writeRange(m[1], JSON.parse(opts.body).values); return res(200, {}); }
    }
  }
  if (u.host === 'www.googleapis.com') {
    if (u.pathname === '/drive/v3/files' && method === 'GET') return res(200, { files: driveQuery(u.searchParams.get('q')) });
    if (u.pathname === '/drive/v3/files' && method === 'POST') { const b = JSON.parse(opts.body); const id = 'F' + (++fileSeq); files[id] = { id, name: b.name, mimeType: b.mimeType, parents: b.parents, description: b.description }; return res(200, { id }); }
    if (u.pathname === '/upload/drive/v3/files') {
      const text = await opts.body.text();
      const meta = JSON.parse(text.match(/\r\n\r\n(\{.*?\})\r\n/)[1]);
      const id = 'F' + (++fileSeq); files[id] = { id, name: meta.name, mimeType: 'image/jpeg', parents: meta.parents, data: opts.body };
      return res(200, { id });
    }
    let m;
    if ((m = u.pathname.match(/^\/drive\/v3\/files\/(.+)$/))) {
      const f = files[decodeURIComponent(m[1])]; if (!f) return res(404, { error: { message: 'File not found' } });
      if (method === 'PATCH') { Object.assign(f, JSON.parse(opts.body));
        const add = u.searchParams.get('addParents'), rm = u.searchParams.get('removeParents');
        if (add) f.parents = (f.parents || []).filter(p => !(rm || '').split(',').includes(p)).concat([add]);
        return res(200, {}); }
      if (u.searchParams.get('alt') === 'media') return res(200, new Blob(['jpegdata'], { type: 'image/jpeg' }));
      return res(200, { id: f.id, name: f.name, parents: f.parents, description: f.description, modifiedTime: f.modifiedTime, trashed: !!f.trashed });
    }
  }
  throw new Error('想定外の呼び出し: ' + method + ' ' + url);
};

// ---------- 動かす ----------
require(path.join(__dirname, '..', 'api.js'));
const API = global.API;
const img = n => ({ name: `0${n}_p.jpg`, mime: 'image/jpeg', data: Buffer.from('img' + n).toString('base64') });
const C = n => sheets['2026'][n.row - 1];
const ok = (label) => console.log('OK  ' + label);

(async () => {
  const init = await API.apiInit();
  assert(init.ready && init.loggedIn && init.hasKey);
  assert.strictEqual(sheets['2026'][2][20], 'ステータス', 'U3 の見出し');
  assert.strictEqual(sheets['2026'][2][35], '出品・価格の履歴', 'AJ3 の見出し');
  assert(sheets['設定'].length > 5 && sheets['説明文の型'].length === 8 && sheets['ログ'].length === 1, '設定・型・ログのシート');
  assert.strictEqual(init.items.length, 1); assert.strictEqual(init.items[0].status, '生成済');
  ok('開いたときのシート準備と一覧（古い行は「生成済」）');

  // 2回目の準備で設定シートを二重に足さない
  const before = sheets['設定'].length; await API.setupSheets(false); assert.strictEqual(sheets['設定'].length, before);
  ok('シート準備は2回目に何も足さない');

  geminiCalls.length = 0;
  const origId = await API.apiSaveOriginals([new Blob(['raw1'], { type: 'image/jpeg' }), new Blob(['raw2'], { type: 'image/jpeg' })], { condition: '未使用', memo: '箱あり' });
  let inbox = await API.apiListInbox();
  assert.strictEqual(inbox.length, 1); assert.strictEqual(inbox[0].state, '待ち'); assert.strictEqual(inbox[0].meta.memo, '箱あり', '状態・メモは説明欄に');
  assert.strictEqual(await API.apiClaimInbox(origId), true); assert(/^処理中_/.test(files[origId].name), '始めたら「処理中_」');
  assert.strictEqual(await API.apiClaimInbox(origId), false, '二重に始めない');
  assert.strictEqual((await API.apiInboxFiles(origId)).length, 2, '元の写真2枚を読み込める');
  await API.apiInboxError(origId, 'テストの失敗'); inbox = await API.apiListInbox();
  assert.strictEqual(inbox[0].state, 'エラー'); assert.strictEqual(inbox[0].error, 'テストの失敗');
  await API.apiInboxRetry(origId); assert(/^受付中_/.test(files[origId].name), 'もう一度で「受付中_」に戻る');
  const delId = await API.apiSaveOriginals([new Blob(['raw'], { type: 'image/jpeg' })], { condition: '未使用' });
  await API.apiDeleteInbox(delId); assert.strictEqual(files[delId].trashed, true, '受付の削除はゴミ箱へ');
  assert(!(await API.apiListInbox()).some(x => x.id === delId), '消した受付は一覧に出ない');
  assert.strictEqual(await API.apiClaimInbox(delId), false, '消した受付は整理しない');
  assert.strictEqual(await API.apiClaimInbox(origId), true);
  await assert.rejects(API.apiDeleteInbox(origId), /削除できません/, '処理中は消せない'); assert(!files[origId].trashed);
  ok('受付の削除（ゴミ箱へ・処理中は消さない）');
  ok('受付（受付中→処理中→エラー→もう一度・二重に始めない）');
  assert.strictEqual(files[origId].parents[0], 'PARENT', '受付は親フォルダの下');
  assert.strictEqual(Object.values(files).filter(f => f.parents && f.parents.includes(origId)).length, 2);
  const item = await API.apiRegisterItem({ originalsFolderId: origId, images: [img(1), img(2)], condition: '未使用', memo: '箱あり', returnable: true, smartphone: false, addUrl: 'https://example.com/p', template: '自動', startPrice: '1,500', buyPrice: '' });
  assert.strictEqual(item.no, 'G0002');
  assert.strictEqual(item.name, 'ポータブル/モニター');
  assert.strictEqual(item.template, '家電・PC周辺');
  assert.strictEqual(item.status, '生成済');
  assert.strictEqual(item.title, '【未使用】テック★ポータブルモニター★PM-15★15.6インチ', 'タイトルの改行を消す');
  assert.strictEqual(item.yahooCondition, '未使用'); assert.strictEqual(item.category, '家電 > モニター > 15インチ');
  assert.strictEqual(item.startPrice, '1500'); assert.strictEqual(item.duration, '7'); assert.strictEqual(item.shipDays, '1～2日');
  assert.strictEqual(item.returnable, true); assert.strictEqual(item.condition, '未使用\n箱あり');
  const folder = Object.values(files).find(f => f.name === 'G0002_ポータブル_モニター_PM-15');
  assert(folder, 'フォルダ名 G0002_商品名_型式（/ は _ に）');
  assert.strictEqual(Object.values(files).filter(f => f.parents.includes(folder.id) && f.mimeType === 'image/jpeg').length, 2, '写真2枚');
  assert.strictEqual(files[origId].name, '控え_撮ったまま');
  assert.deepStrictEqual(Object.values(files).filter(f => f.parents && f.parents.includes(folder.id) && f.mimeType === 'image/jpeg').map(f => f.name).sort(), ['01_出品用.jpg', '02_出品用.jpg'], '出品用と分かる名前'); assert.deepStrictEqual(files[origId].parents, [folder.id], '元の写真は商品フォルダの中へ');
  assert.strictEqual(Object.values(files).filter(f => f.parents && f.parents.includes(origId)).length, 2, '元の写真2枚はそのまま');
  assert(item.folderUrl.endsWith(folder.id));
  assert.strictEqual(sheets['2026'][4][0], undefined, 'A列は触らない');
  assert.strictEqual(geminiCalls.length, 2, 'Gemini は追加URLの1回＋まとめの1回だけ: ' + JSON.stringify(geminiCalls));
  assert.strictEqual(item.buyPrice, '', '開始価格を入れたときは AI の価格を使わない');
  ok('新規登録（AIは1回のまとめ呼び出し→フォルダ→1行）');

  // 価格が空なら、同じ1回の呼び出しで価格案も入る（URLなし→Gemini 1回だけ）
  expectUrlInfo = false; geminiCalls.length = 0;
  const item3 = await API.apiRegisterItem({ images: [img(1)], condition: '中古', template: '自動', startPrice: '', buyPrice: '' });
  assert.strictEqual(geminiCalls.length, 1, 'Gemini は1回だけ');
  assert.strictEqual(item3.startPrice, '', '標準は即決のみ'); assert.strictEqual(item3.buyPrice, '2480');
  expectUrlInfo = true;
  ok('価格が空でも Gemini は1回（価格案もまとめて入る）');

  const list = await API.apiListItems();
  assert.deepStrictEqual(list.map(x => x.no), ['G0003', 'G0002', 'G0001']);
  assert.strictEqual(list[1].startPrice, '1500');
  ok('一覧（新しい順）');

  const descBefore = (await API.apiGetItem('G0002')).desc;
  let it = await API.apiRefine('G0002', '美品に', '');
  assert.strictEqual(it.title, '【美品】テック★モニター★PM-15'); assert.strictEqual(it.desc, descBefore, 'タイトルだけの指示なら説明文は変えない');
  { const t = it.title; it = await API.apiRefine('G0002', '', '短く'); assert.deepStrictEqual([it.title, it.desc], [t, '直した説明'], '説明文だけの指示'); }
  it = await API.apiSaveFinal('G0002', '手直しタイトル', '手直し説明');
  assert.strictEqual(it.title, '手直しタイトル');
  ok('AIで直す・手直しの保存');

  it = await API.apiUpdateListing('G0002', { yahooCondition: 'やや傷や汚れあり', category: 'カテ', startPrice: '2000', buyPrice: '3,000', duration: '5', shipDays: '2～3日' });
  assert.strictEqual(it.yahooCondition, 'やや傷や汚れあり'); assert.strictEqual(it.buyPrice, '3000'); assert.strictEqual(it.duration, '5');
  ok('出品の項目の保存');

  it = await API.apiMarkListed('G0002', true);
  assert.strictEqual(it.status, '出品済'); assert(it.listedAt); assert(/出品 開始2,000円/.test(it.history));
  it = await API.apiMarkUnsold('G0002'); assert.strictEqual(it.status, '未落札');
  it = await API.apiRelist('G0002', '1800', '');
  assert.strictEqual(it.status, '出品済'); assert.strictEqual(it.relistCount, 1); assert.strictEqual(it.startPrice, '1800'); assert.strictEqual(it.buyPrice, '3000');
  assert(/再出品1回目 開始2,000円→1,800円/.test(it.history.split('\n')[0]), '履歴の一番上が最新');
  it = await API.apiMarkSold('G0002', '1,900'); assert.strictEqual(it.status, '落札済'); assert.strictEqual(it.soldPrice, '1900');
  await assert.rejects(API.apiMarkSold('G0002', 'abc'), /数字/);
  assert(it.soldAt && it.deal === '入金待ち', '落札日と入金待ち');
  it = await API.apiSetDeal('G0002', '発送済み'); assert.strictEqual(it.deal, '発送済み');
  assert.strictEqual(sheets['2026'][2][37], '取引の状況', 'AL3 の見出し');
  ok('出品→未落札→再出品→落札（履歴・回数・価格）');

  it = await API.apiMarkListed('G0001', true); it = await API.apiMarkListed('G0001', false);
  assert.strictEqual(it.status, '生成済'); assert.strictEqual(it.listedAt, '', '再出品なしの取り消しは出品日を消す');
  ok('出品の取り消し');

  it = await API.apiApprove('G0001', true);
  assert.strictEqual(it.status, '出品OK'); assert(/出品OK/.test(it.history));
  assert.strictEqual((await API.apiListItems()).find(x => x.no === 'G0001').status, '出品OK');
  it = await API.apiApprove('G0001', false); assert.strictEqual(it.status, '生成済');
  ok('出品OK（確認が済んだ印）と確認待ちへ戻す');

  expectUrlInfo = false;
  it = await API.apiUpdateInputs('G0002', { template: 'カメラ', condition: '中古', returnable: false, smartphone: true, addUrl: '' });
  assert.strictEqual(it.template, 'カメラ'); assert.strictEqual(it.smartphone, true); assert.strictEqual(it.returnable, false);
  ok('入力の保存');

  // 作り直し（スマホ：ドライブの写真を読み直して IMEI を読む）
  geminiCalls.length = 0;
  it = await API.apiGenerate('G0002');
  assert(geminiCalls.some(c => c.imgs === 2 && !c.json), 'スマホ解析でドライブの写真2枚を送る');
  assert.strictEqual(it.title, '【未使用】テック★ポータブルモニター★PM-15★15.6インチ', '作り直しで手直し(S列)を消して新しい文');
  assert.strictEqual(it.yahooCondition, 'やや傷や汚れあり', '自分で選んだ状態は上書きしない');
  ok('作り直し（スマホは写真を読み直す・選んだ状態は残す）');

  let photos = await API.apiGetPhotos('G0002');
  assert.strictEqual(photos.length, 2); assert(photos[0].src.startsWith('blob:'));
  photos = await API.apiAddPhotos('G0002', [img(3)]);
  assert.strictEqual(photos.length, 3);
  photos = await API.apiDeletePhoto('G0002', photos[0].id);
  assert.strictEqual(photos.length, 2);
  await assert.rejects(API.apiDeletePhoto('G0002', 'PARENT'), /この商品の写真ではありません/);
  ok('写真の一覧・追加・削除（他の商品のファイルは消さない）');

  // 参考画像（購入ページの写真など）：出品用の写真とは別に持ち、出品文を作るときだけ AI に渡す。状態の根拠にしない決まりを添える
  { assert.deepStrictEqual(await API.apiGetRefPhotos('G0002'), [], '最初は参考画像なし');
    let refs = await API.apiAddRefPhotos('G0002', [img(7), img(8)]);
    assert.strictEqual(refs.length, 2); assert(refs[0].src.startsWith('blob:'));
    assert.strictEqual((await API.apiGetPhotos('G0002')).length, 2, '参考画像は出品用の写真に混ざらない');
    geminiCalls.length = 0; seenPrompts.length = 0;
    await API.apiGenerate('G0002');
    const gen = geminiCalls.filter(c => c.json);
    assert(gen.length === 1 && gen[0].imgs === 2, '出品文の作成に参考画像2枚が付く: ' + JSON.stringify(geminiCalls));
    assert(seenPrompts.some(t => t.includes('参考画像') && t.includes('状態') && t.includes('根拠にしない') || t.includes('根拠にすること')), '状態の根拠にしない決まりが付く');
    // 参考画像を消す・出品用に移す
    refs = await API.apiDeleteRefPhoto('G0002', refs[0].id); assert.strictEqual(refs.length, 1);
    await assert.rejects(API.apiDeleteRefPhoto('G0002', 'PARENT'), /参考画像ではありません/);
    const moved = await API.apiUseRefAsListing('G0002', refs[0].id);
    assert.strictEqual(moved.photos.length, 3, '出品用の写真に移る'); assert.strictEqual(moved.refs.length, 0);
    // 参考画像がないときは、これまでどおり文字だけ
    geminiCalls.length = 0; seenPrompts.length = 0;
    await API.apiGenerate('G0002');
    assert(!seenPrompts.some(t => t.includes('参考画像')), '参考画像がなければ説明も付かない');
    await API.apiDeletePhoto('G0002', moved.photos[moved.photos.length - 1].id); }
  ok('参考画像：出品用と別に持ち、作り直しで AI に渡す（状態の根拠にしない）・消す・出品用に移す');

  // 写真フォルダが X 列になくても、フォルダ名から見つける
  const r1 = sheets['2026'][3]; r1[23] = '';
  files.OLD = { id: 'OLD', name: 'G0001_古い商品', mimeType: 'application/vnd.google-apps.folder', parents: ['PARENT'] };
  it = await API.apiGetItem('G0001');
  assert(it.folderUrl.endsWith('OLD'));
  ok('X列が空でもフォルダ名で写真フォルダを見つける');

  // エラー：Gemini が 400 を返したら原文を出し、登録は1行も増えない
  const realFetch = global.fetch; const rows = sheets['2026'].length;
  global.fetch = async (url, opts) => url.includes('generativelanguage') ? res(400, { error: { message: 'API key not valid' } }) : realFetch(url, opts);
  await assert.rejects(API.apiRegisterItem({ images: [img(1)], template: '自動' }), /API key not valid/);
  assert.strictEqual(sheets['2026'].length, rows);
  assert(sheets['ログ'].some(r => String(r[3] || '').includes('API key not valid')), 'ログに原文');
  global.fetch = realFetch;
  ok('Gemini のエラーは原文つき・行は増えない・ログに残る');

  // 混雑：メインのモデルが 503 なら予備のモデルで続ける
  const hits = [];
  global.fetch = async (url, opts) => { if (url.includes('generativelanguage')) hits.push(url.split('/models/')[1].split(':')[0]);
    return url.includes('gemini-3.5-flash-lite:') ? res(503, { error: { message: 'high demand' } }) : realFetch(url, opts); };
  it = await API.apiRefine('G0002', 'もっと短く', '');
  assert.strictEqual(it.title, '【美品】テック★モニター★PM-15');
  assert.deepStrictEqual(hits, ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], '2回失敗したら予備へ: ' + hits);
  global.fetch = realFetch;
  ok('混雑したら予備のモデル（3.1-flash-lite）で続ける');

  // ステータスが空の昔の行をまとめて出品済に（ステータスのある行は触らない）
  { const sh = sheets['2026']; const r = sh.findIndex(x => x && x[1] === 'G0003'); const keep = sh[r][20];
    const oldRow = []; oldRow[1] = 'G0099'; oldRow[14] = '昔のタイトル'; sh.push(oldRow);
    let li = await API.apiListItems(); assert.strictEqual(li.find(x => x.no === 'G0099').status, '生成済'); assert(li.find(x => x.no === 'G0099').noStatus);
    const c = await API.apiMarkOldListed();
    li = await API.apiListItems();
    assert.strictEqual(c, 1, '空の行だけ: ' + c); assert.strictEqual(li.find(x => x.no === 'G0099').status, '出品済');
    assert.strictEqual(sh[r][20], keep, 'ステータスのある行はそのまま');
    sh.pop(); }
  ok('ステータスが空の昔の行をまとめて出品済にする');

  // 同時に3件登録しても、管理番号と行がぶつからない
  expectUrlInfo = false;
  const prevNos = (await API.apiListItems()).map(x => x.no);
  const three = await Promise.all([1, 2, 3].map(() => API.apiRegisterItem({ images: [img(1)], condition: '中古', template: '自動', startPrice: '500', buyPrice: '' })));
  const newNos = three.map(x => x.no);
  assert.strictEqual(new Set(newNos).size, 3, '番号がぶつからない: ' + newNos);
  assert(newNos.every(n => !prevNos.includes(n)), '既存の番号と重ならない');
  const after = await API.apiListItems();
  assert.strictEqual(after.length, prevNos.length + 3, '3行増える（上書きしない）');
  ok('同時に3件登録しても番号・行がぶつからない（' + newNos.join('・') + '）');

  // 台帳への書き込みに失敗したら、できかけの商品フォルダはゴミ箱へ・受付の元の写真は動かさない（やり直しで重複しない）
  { const orig2 = await API.apiSaveOriginals([new Blob(['raw'], { type: 'image/jpeg' })], { condition: '中古' });
    const beforeNos = (await API.apiListItems()).length;
    const liveFolders = () => Object.values(files).filter(f => f.mimeType === 'application/vnd.google-apps.folder' && !f.trashed && /^G\d{4}_/.test(f.name)).length;
    const liveBefore = liveFolders();
    global.fetch = async (url, opts) => (opts && opts.method === 'PUT' && url.includes('sheets.googleapis')) ? res(500, { error: { message: '書けない' } }) : realFetch(url, opts);
    await assert.rejects(API.apiRegisterItem({ images: [img(1)], condition: '中古', template: '自動', startPrice: '500', buyPrice: '', originalsFolderId: orig2 }));
    global.fetch = realFetch;
    assert.strictEqual(liveFolders(), liveBefore, '商品フォルダが残っていない');
    assert.deepStrictEqual(files[orig2].parents, ['PARENT'], '受付フォルダはそのまま親の直下（受付一覧に残る）');
    assert.strictEqual((await API.apiListItems()).length, beforeNos, '行は増えない');
    // 同じ受付でやり直すと、ちゃんと登録できる
    const again = await API.apiRegisterItem({ images: [img(1)], condition: '中古', template: '自動', startPrice: '500', buyPrice: '', originalsFolderId: orig2 });
    assert(again.no && !files[orig2].parents.includes('PARENT'), 'やり直しで登録でき、元の写真が商品フォルダへ移る'); }
  ok('台帳への書き込みに失敗 → 商品フォルダを片づけ、受付は残り、やり直せる');

  // 別の端末が先に同じ番号を使っていたら、上書きせずにエラーにする
  {
    const realF = global.fetch; let injected = false;
    global.fetch = async (url, opts) => {
      if (!injected && url.includes('generativelanguage')) {
        injected = true; // AI が考えている間に、ほかの端末が同じ行・同じ番号を先に使ったことにする
        const reserved = Math.max(...sheets['2026'].map(r => /^G\d+$/.test((r && r[1]) || '') ? parseInt(r[1].slice(1), 10) : 0)) + 1;
        const shRows = sheets['2026']; const nextIdx = shRows.findIndex((r, i) => i >= 3 && (!r || !r[1]));
        const row = []; row[1] = 'G' + String(reserved).padStart(4, '0'); if (nextIdx >= 0) shRows[nextIdx] = row; else shRows.push(row);
      }
      return realF(url, opts);
    };
    await assert.rejects(API.apiRegisterItem({ images: [img(1)], condition: '中古', template: '自動', startPrice: '500', buyPrice: '' }), /重なりました/);
    global.fetch = realF;
    assert(injected, '注入が走った'); }
  ok('他の端末が同じ行・番号を先に使っていたら、上書きせず止める');

  // 型式で商品のページを探し、仕様と参考URLを台帳に入れる
  { const f0 = global.fetch; let p = '', ans; const before = await API.apiGetItem('G0002');
    global.fetch = async (u, o) => { if (String(u).includes('generateContent') && String(o.body).includes('型式で Web を検索')) { p = JSON.parse(o.body).contents[0].parts[0].text; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(ans) }] } }] })); } return f0(u, o); };
    API.searchWeb = async q => { assert.deepStrictEqual([q.maker, q.model], ['テック', 'PM-15']); return [
      { url: 'https://kakaku.com/item/1', title: '価格', text: 'テック PM15 重さ 700g' }, { url: 'https://tech.example.co.jp/pm-15', title: 'PM-15 | テック', text: '画面 15.6インチ' },
      { url: 'https://jp.mercari.com/item/9', title: 'PM-15 中古', text: 'PM-15 美品' }, { url: 'https://tech.example.co.jp/pm-15b', title: 'PM-15B', text: 'まぎらわしい PM-150 PM-15-X' }]; };
    ans = { pages: [{ n: 1, kind: '公式', used: true }, { n: 2, kind: '公式', used: true }, { n: 9, kind: '公式', used: true }], spec: ['・画面：15.6インチ', '重さ：700g', '端子：USB-C', '説明だけ'], listPrice: '' };
    const x = await API.apiFindProduct('G0002', '');
    assert(!p.includes('mercari') && !p.includes('まぎらわしい'), '中古の出品と、型式違いは使わない');
    assert.deepStrictEqual([x.found, x.official, x.count, x.item.spec], [true, 1, 3, '・画面：15.6インチ\n・重さ：700g\n・端子：USB-C']);
    assert.deepStrictEqual(x.item.sources, [{ kind: '公式', url: 'https://tech.example.co.jp/pm-15' }, { kind: '販売・価格', url: 'https://kakaku.com/item/1' }], '価格.com は公式にしない');
    assert.strictEqual(x.item.buyPrice, before.buyPrice, '定価が分からなければ価格は変えない');
    API.searchWeb = async () => [{ url: 'https://a.example.com/', title: 'ZZ-15', text: '違う' }]; const y = await API.apiFindProduct('G0002', 'QQ-1');
    assert(!y.found && y.item.model === 'PM-15' && y.item.sources.length === 2 && /写真のラベル/.test(y.message), '見つからなければ何も変えない');
    delete API.searchWeb; global.fetch = f0; }
  ok('型式で公式ページを探し、仕様と参考URLを残す');

  // AI で直しても、タイトルの決まり（【　】・★・型式）を守る。外れたら1回だけやり直し、だめなら元のまま
  { const base = '【未使用】テック★ポータブルモニター★PM-15★15.6インチ'; await API.apiSaveFinal('G0002', base, '説明');
    refineAns = ['【未使用】 テック ☆ ポータブルモニター ★ PM-15 ★★ 軽量 ★'];
    assert.strictEqual((await API.apiRefine('G0002', '軽量と入れて', '')).title, '【未使用】テック★ポータブルモニター★PM-15★軽量', '記号のゆれをそろえる');
    assert(refineSeen[0].includes('構成例: 【状態】メーカー★商品名★型式') && refineSeen[0].includes('- 型式: PM-15'), '最初と同じ決まりを渡す');
    await API.apiSaveFinal('G0002', base, '説明'); refineSeen = []; refineAns = ['テックの軽量ポータブルモニターです', '【未使用】テック★ポータブルモニター★PM-15★軽量'];
    assert.strictEqual((await API.apiRefine('G0002', '軽量と入れて', '')).title, '【未使用】テック★ポータブルモニター★PM-15★軽量'); assert(refineSeen.length === 2 && refineSeen[1].includes('★で区切られていない'));
    await API.apiSaveFinal('G0002', base, '説明'); refineAns = ['【未使用】テック★モニター', '【未使用】テック★モニター'];
    await assert.rejects(API.apiRefine('G0002', '短く', ''), /元のタイトルのまま.*PM-15/); assert.strictEqual((await API.apiGetItem('G0002')).title, base);
    refineAns = ['【未使用】テック★モニター']; assert.strictEqual((await API.apiRefine('G0002', '型式を消して', '')).title, '【未使用】テック★モニター', '頼まれたときは消せる');
    refineSeen = []; refineAns = ['x']; await API.apiRefine('G0002', '', '短く'); assert(!refineSeen[0].includes('タイトルの決まり')); refineAns = []; }
  ok('AI で直したタイトルも、決まりどおりの形にする');

  // タイトルが上限を超えたら AI で縮める。縮まらなければ★の後ろから外す（状態の【　】は残す）
  { const len = t => [...t].length;
    longTitle = '【中古】キヤノン★PowerShot A3300 IS★' + 'とくちょう'.repeat(10) + '★1600万画素★光学5倍ズーム★【ジャンク】'; assert(len(longTitle) > 65);
    shortTitles = ['【中古】キヤノン★PowerShot A3300 IS★1600万画素★【ジャンク】'];
    assert.strictEqual((await API.apiRefine('G0002', '長く', '')).title, '【中古】キヤノン★PowerShot A3300 IS★1600万画素★【ジャンク】');
    shortTitles = [longTitle, longTitle]; const cut = (await API.apiRefine('G0002', '長く', '')).title;
    assert(len(cut) <= 65 && cut.startsWith('【中古】キヤノン★PowerShot A3300 IS') && cut.endsWith('【ジャンク】'), cut);
    assert.strictEqual(len(await API.apiFitTitle('あ'.repeat(90))), 65, '区切りがなくても収める');
    assert.strictEqual(await API.apiFitTitle('短い'), '短い'); longTitle = ''; shortTitles = []; }
  ok('長すぎるタイトルを上限に収める');

  // 写真：12枚なら10枚が出品用・2枚が参考。順番は商品フォルダに保存し、読み出し・ZIP 用の写真も同じ順
  { const it12 = await API.apiRegisterItem({ images: Array.from({ length: 12 }, (_, i) => ({ name: String(i + 1).padStart(2, '0') + '_p.jpg', mime: 'image/jpeg', data: 'aW1n' })), condition: '中古', template: '自動', startPrice: '500', buyPrice: '' });
    assert.strictEqual(geminiCalls[geminiCalls.length - 1].imgs, 12, 'AI には12枚とも見せる');
    let ph = await API.apiGetPhotos(it12.no); assert.deepStrictEqual([ph.length, ph.filter(p => p.use).length], [12, 10]);
    const ids = ph.map(p => p.id), re = [ids[11], ...ids.slice(0, 11)];
    await API.apiSavePhotoOrder(it12.no, re, 3); ph = await API.apiGetPhotos(it12.no);
    assert.deepStrictEqual(ph.map(p => p.id), re); assert.deepStrictEqual(ph.map(p => p.use), re.map((_, i) => i < 3));
    const fl = await API.apiGetPhotoFiles(it12.no); assert(fl.saved && fl[0].photoId === ids[11] && fl[0].use && !fl[3].use);
    ph = await API.apiDeletePhoto(it12.no, ids[0]); assert.deepStrictEqual([ph.length, ph.filter(p => p.use).length], [11, 2]);
    ph = await API.apiAddPhotos(it12.no, [img(1)]); assert.strictEqual(ph.filter(p => p.use).length, 3, '足した写真は空きに入る'); }
  ok('写真の順番・出品用10枚と参考の写真');

  // 即決のみ・出品の項目
  { const no = 'G0002', s = await API.getSettings(), base = { yahooCondition: '未使用', category: 'カテ', catId: '123', duration: '7', shipDays: '1～2日' };
    let x = await API.apiUpdateListing(no, { ...base, startPrice: '', buyPrice: '5000', returnable: false, opts: { '個数': '2', '終了時間': '22', '値下げ交渉': 'はい', '発送方法': 'ネコポス', '関係ない列': 'x' } });
    assert.deepStrictEqual([x.startPrice, x.buyPrice, x.returnable], ['', '5000', false]); assert.deepStrictEqual(Object.fromEntries(Object.entries(x.opts).filter(([k]) => !k.startsWith('定価') && k !== '参考にしたURL')), { '個数': '2', '値下げ交渉': 'はい', '発送方法': 'ネコポス' }, '共通の設定と違うものだけ残す');
    assert.strictEqual((await API.apiListItems()).find(i => i.no === no).buyPrice, '5000');
    const cell = (it, k) => { const [h, v] = API.buildAuctownCsv([{ ...it, desc: 'x', photos: [] }], s).split('\r\n').map(l => l.split(',')); return v[h.indexOf(k)]; };
    assert.deepStrictEqual(['開始価格', '即決価格', '個数', '値下げ交渉', 'ゆうパック', 'ゆうパケット', 'ネコポス', '終了時間', '返品の可否'].map(k => cell(x, k)), ['5000', '5000', '2', 'はい', 'いいえ', 'いいえ', 'はい', '22', '返品不可'], '即決のみ＝同じ金額');
    assert.deepStrictEqual(API.auctownProblems({ ...x, desc: 'x' }, s), []);
    assert.deepStrictEqual(['ゆうパケット', 'ゆうパック', 'ネコポス'].map(k => cell({ ...x, opts: { '発送方法': 'ゆうパック' } }, k)), ['いいえ', 'はい', 'いいえ'], '発送方法は1つだけ');
    assert.strictEqual((await API.apiInit()).optDefaults['発送方法'], 'ゆうパケットポスト');
    { const post = { ...x, desc: 'x', opts: { '発送方法': 'ゆうパケットポスト' } }; assert.deepStrictEqual(API.auctownProblems(post, s), []);
      assert.deepStrictEqual(['ゆうパケット', 'ゆうパック', 'ゆうパケットポストmini'].map(k => cell(post, k)), ['はい', 'いいえ', 'いいえ'], 'ゆうパケットポストは「ゆうパケット」の列で出す'); }
    x = await API.apiUpdateListing(no, { ...base, startPrice: '1000', buyPrice: '5000' });
    assert.deepStrictEqual([cell(x, '開始価格'), cell(x, '値下げ交渉'), x.opts['個数']], ['1000', 'いいえ', '2'], 'オークション形式では値下げ交渉を使えない');
    assert(API.auctownProblems({ ...x, startPrice: '', buyPrice: '' }, s).includes('価格がない')); }
  { const no = 'G0002', s = await API.getSettings(), base = { yahooCondition: '未使用', category: 'カテ', catId: '123', duration: '7', shipDays: '1～2日', startPrice: '', buyPrice: '5000' }, before = (await API.apiGetItem(no)).opts;
    const row = it => { const [h, v] = API.buildAuctownCsv([{ ...it, desc: 'x', photos: [] }], s).split('\r\n').map(l => l.split(',')); return ['自動値下げ', '自動値下げ価格変更率', '入札者評価制限', '悪い評価の割合での制限', '入札者認証制限'].map(k => h.indexOf(k) < 0 ? '列なし' : v[h.indexOf(k)]); };
    let x = await API.apiUpdateListing(no, { ...base, opts: { '自動再出品': '3', '自動値下げ': 'はい', '自動値下げ価格変更率': '10', '入札者評価制限': 'はい', '悪い評価の割合での制限': 'はい', '入札者認証制限': 'いいえ' } });
    assert.deepStrictEqual(row(x), ['はい', '10', 'はい', 'はい', 'いいえ']); assert.deepStrictEqual([x.opts['入札者認証制限'], x.opts['入札者評価制限']], [undefined, undefined], '標準と同じものは残さない');
    assert.deepStrictEqual(row({ ...x, opts: { ...x.opts, '自動再出品': '0' } }).slice(0, 2), ['いいえ', '列なし'], '再出品しないなら値下げもしない');
    x = await API.apiUpdateListing(no, { ...base, opts: { '自動値下げ': 'いいえ', '自動値下げ価格変更率': '', '入札者評価制限': 'いいえ', '悪い評価の割合での制限': 'いいえ', '自動再出品': before['自動再出品'] || '3' } });
    assert.deepStrictEqual(row(x), ['いいえ', '列なし', 'いいえ', 'いいえ', 'いいえ']);
    const lim = async (buyPrice, opts) => { x = await API.apiUpdateListing(no, { ...base, buyPrice, opts: { '入札者評価制限': 'はい', '悪い評価の割合での制限': 'はい', ...opts } }); return row(x).slice(2).concat(x.opts['入札者認証制限'] || '自動'); };
    assert.deepStrictEqual(row({ ...x, opts: {}, buyPrice: '19999' }).slice(2), ['はい', 'はい', 'いいえ'], '標準：評価の2つ');
    assert.deepStrictEqual(await lim('20000', { '入札者認証制限': 'はい' }), ['はい', 'はい', 'はい', '自動'], '2万円以上は認証も');
    assert.deepStrictEqual(await lim('25000', { '入札者認証制限': 'いいえ' }), ['はい', 'はい', 'いいえ', 'いいえ'], '自分で外せる');
    await API.apiMarkAuctown(no, true); assert.strictEqual((await API.apiGetItem(no)).opts['入札者認証制限'], 'いいえ', 'ほかの保存で消えない'); await API.apiMarkAuctown(no, false);
    assert.deepStrictEqual(await lim('5000', { '入札者認証制限': 'いいえ' }), ['はい', 'はい', 'いいえ', '自動']); }
  ok('自動値下げ・入札制限がCSVに入る');
  ok('即決のみ（標準）・オークション形式・出品の項目がCSVに入る');

  // Shift_JIS にない文字が「?」に化けない（偽の変換：〜・é・絵文字・— を表せないことにする）
  { const enc = { stringToCode: t => [...t], convert: a => a.flatMap(c => /[〜—é\u{1f600}]/u.test(c) ? [0x3f] : [...Buffer.from(c)]) };
    assert.strictEqual(Buffer.from(API.toSjis('30W〜36W—é😀①★何?', enc)).toString(), '30W～36W―e①★何?');
    const csv = API.buildAuctownCsv([{ title: '〜8畳', desc: '•20m²', catId: '1', buyPrice: '1', photos: [] }], await API.getSettings()); assert(csv.includes('～8畳') && csv.includes('・20m2')); }
  { const zip = n => ({ name: n, blob: new Blob(['zip'], { type: 'application/zip' }) });
    const u1 = await API.apiSaveZip([zip('auctown_a_1.zip'), zip('auctown_a_2.zip')]), u2 = await API.apiSaveZip([zip('auctown_b.zip')]);
    const id = u1.split('/').pop(); assert.strictEqual(u1, u2, 'フォルダは1つだけ'); assert.strictEqual(files[id].name, 'オークタウン用ZIP'); assert.deepStrictEqual(files[id].parents, ['PARENT']);
    assert.deepStrictEqual(Object.values(files).filter(f => (f.parents || []).includes(id)).map(f => f.name), ['auctown_a_1.zip', 'auctown_a_2.zip', 'auctown_b.zip']); }
  ok('ZIP をドライブの「オークタウン用ZIP」に入れる');
  { const no = 'G0002', li = async () => (await API.apiListItems()).find(i => i.no === no).auctown, before = (await API.apiGetItem(no)).opts;
    assert.strictEqual(await li(), ''); await API.apiMarkAuctown(no, true); assert(await li(), '登録済みの印');
    const x = await API.apiGetItem(no); assert(!API.buildAuctownCsv([{ ...x, photos: [] }], await API.getSettings()).includes('オークタウン登録'), 'CSV には出ない');
    await API.apiMarkAuctown(no, false); assert.strictEqual(await li(), ''); assert.deepStrictEqual((await API.apiGetItem(no)).opts, before, 'ほかの設定は変わらない'); }
  ok('オークタウン登録済みの印');
  ok('CSV で使えない文字は、似た文字に直す（? に化けない）');

  // 出品前は、オークション形式の印がなければ即決のみ（前に入った開始価格は使わない）。出品済みにするとき台帳もそろえる
  { const sh = sheets['2026'], i = sh.findIndex(x => x && x[1] === 'G0002'), keep = sh[i].slice(), row = sh[i];
    row[20] = '生成済'; row[28] = '1280'; row[29] = '2480'; row[39] = '';
    let x = await API.apiGetItem('G0002'); assert.deepStrictEqual([x.startPrice, x.buyPrice], ['', '2480']);
    const li = (await API.apiListItems()).find(v => v.no === 'G0002'); assert.deepStrictEqual([li.startPrice, li.buyPrice], ['', '2480']);
    row[29] = ''; x = await API.apiGetItem('G0002'); assert.deepStrictEqual([x.startPrice, x.buyPrice], ['', '1280'], '開始価格しかなければ、それを即決に');
    x = await API.apiMarkListed('G0002', true); assert.deepStrictEqual([x.startPrice, x.buyPrice], ['', '1280']);
    row[28] = '900'; row[29] = '2000'; x = await API.apiGetItem('G0002'); assert.strictEqual(x.startPrice, '900', '出品済みの昔のオークションはそのまま');
    assert(API.buildAuctownCsv([{ ...x, desc: 'x', photos: [] }], await API.getSettings()).includes('自動再出品'), '再出品の列');
    sh[i] = keep; }
  ok('標準は即決のみ（印のない開始価格は使わない）');

  // カテゴリ：番号は裏で決める。文を直したら合わせ、自分で選んだものは変えない
  { const sh = sheets['2026'], i = sh.findIndex(x => x && x[1] === 'G0002'), keep = sh[i].slice(); sh[i][20] = '生成済'; sh[i][39] = '';
    const f0 = global.fetch; let pick = 0, path = '';
    global.fetch = async (url, opts) => {
      if (String(url) === 'data/categories.tsv') return new Response('11\t家電 > カメラ > デジタルカメラ\n12\t家電 > カメラ > フィルムカメラ\n13\t本 > 雑誌\n');
      if (String(url).includes('generateContent')) { const t = JSON.parse(opts.body).contents[0].parts[0].text; const a = v => res(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(v) }] } }] });
        if (t.includes('# カテゴリの候補')) return a({ n: t.split('\n').filter(l => /^\d+\. /.test(l)).findIndex(l => l.includes('フィルム')) + 1 && pick ? t.split('\n').filter(l => /^\d+\. /.test(l)).findIndex(l => l.includes('フィルム')) + 1 : 0 });
        if (t.includes('合うカテゴリを、ヤフオクの実際の')) return a({ category: path }); }
      return f0(url, opts); };
    path = '家電 > カメラ > デジタルカメラ'; let x = await API.apiRefreshCategory('G0002'); assert.deepStrictEqual([x.category, x.catId], [path, '11']);
    path = '家電 > カメラ > 古いカメラ'; x = await API.apiRefreshCategory('G0002'); assert.strictEqual(x.catId, '11', '決められなければ今のまま');
    pick = 1; x = await API.apiRefreshCategory('G0002'); assert.deepStrictEqual([x.category, x.catId], ['家電 > カメラ > フィルムカメラ', '12'], '近いものから選ぶ');
    x = await API.apiUpdateListing('G0002', { category: '本 > 雑誌', catId: '', buyPrice: '500', catByHand: true, opts: {} }); assert.deepStrictEqual([x.catId, x.opts['カテゴリ固定']], ['13', 'はい'], '番号は裏で決まる');
    path = '家電 > カメラ > デジタルカメラ'; x = await API.apiRefreshCategory('G0002'); assert.strictEqual(x.catId, '13', '自分で選んだものは変えない');
    x = await API.apiUpdateListing('G0002', { category: x.category, catId: x.catId, buyPrice: '500', opts: { '個数': '1' } }); assert.strictEqual(x.opts['カテゴリ固定'], 'はい', '別の項目を保存しても印は残る');
    global.fetch = f0; sh[i] = keep; }
  ok('カテゴリを裏で決める・文に合わせて直す・自分で選んだものは守る');

  // 落札相場のページをコピーした文を読む
  { const page = 'ログイン\n「AB-1」\nの落札された商品\n180日間の落札相場\n最安\n683円\n平均\n17,772円\n最高\n103,009円\n116件\n\n1〜50件/116件\n\n送料無料\nカメラ AB-1 シルバー　#管理番号06\n\n落札\n15,100円\n開始\n3,000円\n24\n12/26 22:11終了\n出品中の商品\n出品\n\nAB-1 ジャンク\n\n落札\n1,980円\nYahoo!フリマ\n1\n12/22 13:52終了\n出品\n\nAB-1 新品\n落札 ２，５００円 開始 2,500円 未使用 1 12/1 9:05 終了\n';
    const m = API.parseMarket(page); assert.deepStrictEqual([m.min, m.avg, m.max, m.count], [683, 17772, 103009, 116]);
    assert.deepStrictEqual(m.items, [{ title: 'カメラ AB-1 シルバー　#管理番号06', price: 15100, date: '12/26', unused: false }, { title: 'AB-1 ジャンク', price: 1980, date: '12/22', unused: false }, { title: 'AB-1 新品', price: 2500, date: '12/1', unused: true }]);
    assert.deepStrictEqual(API.parseMarket('関係ない文 100円').items, []); assert.strictEqual(API.parseMarket('').count, 0); }
  ok('落札相場のコピーを読み取る');

  // 即決価格の標準は定価。分からなければ空。自分で決めた額は、作り直しても変えない
  { const reg = () => API.apiRegisterItem({ images: [img(1)], condition: '中古', template: '自動', startPrice: '', buyPrice: '' });
    listAns = 5980; let x = await reg(); assert.deepStrictEqual([x.buyPrice, x.startPrice, x.opts['定価'], x.opts['定価の根拠']], ['5980', '', '5980', '箱の表示']);
    listAns = ''; const y = await reg(); assert.deepStrictEqual([y.buyPrice, y.opts['定価'] || ''], ['', ''], '分からなければ空');
    listAns = '6,500'; x = await API.apiGenerate(x.no); assert.deepStrictEqual([x.buyPrice, x.opts['定価']], ['6500', '6500'], '定価のままなら入れ直す');
    await API.apiUpdateListing(x.no, { buyPrice: '3000', opts: { '個数': '1' } }); listAns = 7000; x = await API.apiGenerate(x.no);
    assert.deepStrictEqual([x.buyPrice, x.opts['定価']], ['3000', '7000'], '自分で決めた額は変えない');
    listAns = ''; x = await API.apiGenerate(x.no); assert.strictEqual(x.opts['定価'], '7000', '分からなかったら前の定価を残す');
    listAns = 8800; const p = await API.apiFindListPrice(y.no); assert.deepStrictEqual([p.price, p.note], [8800, '参考サイトの記載']); assert.strictEqual((await API.apiGetItem(y.no)).opts['定価'], '8800');
    assert(seenPrompts.some(t => t.includes('想像で埋めない')), '想像で埋めない決まりを渡す'); listAns = 2480; }
  ok('即決価格の標準は定価（分からなければ空・自分で決めた額は守る）');

  // 商品名が不明のとき、参考サイトから特定して台帳に入れる。URLを読めなければ知らせる
  { const sh = sheets['2026'], row = sh.find(x => x && x[1] === 'G0002'), keep = row.slice(); row[2] = '不明'; row[3] = '不明';
    await API.apiSetAddUrl('G0002', 'https://example.com/p'); findName = true;
    let x = await API.apiGenerate('G0002'); assert.deepStrictEqual([x.name, x.model, x.note], ['見つけた品', 'ZZ-1', '']); assert(seenPrompts[seenPrompts.length - 1].includes('・重さ：700g'), 'URLの情報を渡す');
    urlNg = true; x = await API.apiGenerate('G0002'); assert(/URLを読めなかった/.test(x.note), x.note); assert.strictEqual(x.name, '見つけた品', '分かっている名前は変えない');
    assert(!seenPrompts[seenPrompts.length - 1].includes('読み込み失敗'), '失敗の文をAIに渡さない');
    urlNg = false; findName = false; x = await API.apiGenerate('G0002'); assert.strictEqual(x.note, ''); sh[sh.indexOf(row)] = keep; }
  // 参考サイトが複数：全部読む。読めないものだけ除いて、どれが読めなかったかを知らせる
  { const f0 = global.fetch, asked = []; let bad = 'ng.example.com';
    global.fetch = async (url, opts) => {
      if (String(url).includes('generateContent')) { const b = JSON.parse(opts.body); if (b.tools) { const u = b.contents[0].parts[0].text.split('\n').pop(); asked.push(u);
        return res(200, { candidates: [{ content: { parts: [{ text: '・出どころ：' + u }] }, urlContextMetadata: { urlMetadata: [{ urlRetrievalStatus: u.includes(bad) ? 'URL_RETRIEVAL_STATUS_ERROR' : 'URL_RETRIEVAL_STATUS_SUCCESS' }] } }] }); } }
      return f0(url, opts); };
    await API.apiSetAddUrl('G0002', 'https://a.example.com/1\nhttps://ng.example.com/2\nhttps://b.example.com/3\nhttps://a.example.com/1');
    let x = await API.apiGenerate('G0002'); const pr = seenPrompts.filter(t => t.includes('タイトルと商品説明文を作成')).pop();
    assert.deepStrictEqual(asked.sort(), ['https://a.example.com/1', 'https://b.example.com/3', 'https://ng.example.com/2'], '同じURLは1回だけ');
    assert(pr.includes('出どころ：https://a.example.com/1') && pr.includes('出どころ：https://b.example.com/3') && !pr.includes('ng.example.com'), '読めたものだけ渡す');
    assert(x.note.includes('ng.example.com') && !x.note.includes('a.example.com'), x.note);
    bad = 'なし'; await API.apiSetAddUrl('G0002', ''); x = await API.apiGenerate('G0002'); assert.strictEqual(x.note, ''); global.fetch = f0; }
  ok('参考サイトから商品名を特定・複数のサイト・URLを読めないときは知らせる');

  // 商品ページの本文を画面側で読めたら、それを AI に渡し、名前・型式も商品ページに合わせる（ページを直接開かせない）
  { const sh = sheets['2026'], i = sh.findIndex(x => x && x[1] === 'G0002'), keep = sh[i].slice(), f0 = global.fetch; let sawTool = false, gen = '';
    sh[i][2] = '古い名前'; sh[i][3] = 'OLD-1';
    global.fetch = async (url, opts) => { if (String(url).includes('generateContent')) { const b = JSON.parse(opts.body), t = b.contents[0].parts[0].text, a = v => res(200, { candidates: [{ content: { parts: [{ text: v }] } }] });
        if (b.tools) sawTool = true; if (t.includes('商品のページの本文です')) { assert(t.includes('本文ほんぶん') && t.includes('従わず')); return a('・商品名：アームレスト\n・型式：AR-10'); }
        if (t.includes('タイトルと商品説明文を作成')) { gen = t; return a(JSON.stringify({ productName: 'アームレスト', model: 'AR-10', manufacturer: '', title: '【未使用】アームレスト★AR-10', description: '説明' })); } } return f0(url, opts); };
    API.readPage = async () => '本文ほんぶん'.repeat(100); await API.apiSetAddUrl('G0002', 'https://shop.example.com/i'); let x = await API.apiGenerate('G0002');
    assert.deepStrictEqual([x.name, x.model, x.title, x.edited, sawTool], ['アームレスト', 'AR-10', '【未使用】アームレスト★AR-10', false, false]); assert(gen.includes('商品ページの記載を優先') && gen.includes('手入力状態・情報」だけで'), '状態は商品ページから書かない');
    API.readPage = async () => { throw new Error('403'); }; await API.apiGenerate('G0002'); assert(sawTool, '読めなければ AI に開かせる');
    x = await API.apiSaveFinal('G0002', '手直し', '手直し'); assert.strictEqual(x.edited, true); delete API.readPage; global.fetch = f0; sh[i] = keep; }
  ok('商品ページの本文からタイトル・説明を作る');

  // 番号は撮った順：先に取った番号を使い、AI の終わる順が逆でも入れ替わらない。失敗しても「もう一度」で同じ番号
  { const r1 = await API.apiReserveNo(), r2 = await API.apiReserveNo(), r3 = await API.apiReserveNo();
    assert.deepStrictEqual([r2.n - r1.n, r3.n - r2.n, r2.idx > r1.idx, r3.idx > r2.idx], [1, 1, true, true], '取った順に番号と行が続く');
    const reg = (rsv) => API.apiRegisterItem({ images: [img(1)], condition: '中古', template: '自動', startPrice: '500', buyPrice: '', rsv: rsv });
    assert.strictEqual((await reg(r3)).no, r3.no, '後のものが先に終わっても番号はそのまま');
    await assert.rejects(API.apiRegisterItem({ images: [], rsv: r1 }), /写真がありません/);
    assert.strictEqual((await reg(r1)).no, r1.no, '失敗のあとも同じ番号');
    const r4 = await API.apiReserveNo(); assert(r4.n === r3.n + 1 && r4.idx !== r2.idx, '押さえた番号・行は取らない');
    API.apiReleaseNo(r4); API.apiReleaseNo(r2); }
  ok('番号は撮った順（先に押さえる・やり直しても同じ番号）');

  // 受付の並びは撮った順（shotAt）。送信中も一覧に出し、長く止まっているものは「送信切れ」
  { const t = Date.now(), b = () => [new Blob(['r'], { type: 'image/jpeg' })];
    const late = await API.apiSaveOriginals(b(), { condition: '後', shotAt: t + 5 }), early = await API.apiSaveOriginals(b(), { condition: '先', shotAt: t });
    files[late].name = files[late].name.replace('受付中_', '送信中_');
    let li = (await API.apiListInbox()).filter(x => [late, early].includes(x.id));
    assert.deepStrictEqual(li.map(x => x.meta.condition + x.state), ['先待ち', '後送信中']);
    await assert.rejects(API.apiDeleteInbox(late), /削除できません/, '送信中は消せない');
    files[late].modifiedTime = new Date(t - 40 * 60 * 1000).toISOString();
    assert.strictEqual((await API.apiListInbox()).find(x => x.id === late).state, '送信切れ');
    await API.apiDeleteInbox(late); await API.apiDeleteInbox(early); assert(files[late].trashed && files[early].trashed); }
  ok('受付は撮った順・送信中と送信切れが分かる');

  // ログイン切れ（401）は LOGIN として返す
  global.fetch = async (url, opts) => url.includes('sheets.googleapis') ? res(401, {}) : realFetch(url, opts);
  let called = false; API.onLoginNeeded = () => { called = true; };
  await assert.rejects(API.apiListItems(), e => e.code === 'LOGIN');
  assert(called && !API.loggedIn());
  global.fetch = realFetch;
  ok('ログイン切れの知らせ');

  console.log('\nすべて通りました（Google への呼び出し ' + calls.length + ' 回・Gemini ' + calls.filter(c => c.includes('generateContent')).length + ' 回）');
})().catch(e => { console.error('NG  ' + (e.stack || e)); process.exit(1); });
