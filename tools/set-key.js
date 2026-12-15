/**
 * Gemini キーを入れ替える：サイトの裏側（Cloudflare Pages の Secret GEMINI_API_KEY）に入れ、公開し直す。
 * 実行：node tools/set-key.js   （キーは画面に出さない。リポジトリにも端末にも置かない）
 */
'use strict';
const { spawnSync } = require('child_process'), path = require('path');
const PROJECT = 'yahoo-auction-tool';

function askHidden(label) {
  return new Promise((resolve, reject) => {
    const i = process.stdin; let s = '';
    process.stdout.write(label);
    if (i.isTTY) i.setRawMode(true);
    i.setEncoding('utf8'); i.resume();
    const done = () => { if (i.isTTY) i.setRawMode(false); i.pause(); process.stdout.write('\n'); resolve(s.trim()); };
    i.on('end', done);
    i.on('data', d => {
      for (const ch of d.replace(/\x1b\[20[01]~/g, '')) {
        if (ch === '\r' || ch === '\n') { i.removeListener('end', done); return done(); }
        if (ch === '\u0003') { if (i.isTTY) i.setRawMode(false); return reject(new Error('中止しました')); }
        if (ch === '\u007f') s = s.slice(0, -1); else s += ch;
      }
    });
  });
}

(async () => {
  const key = await askHidden('新しい Gemini キーを貼って Enter（画面には出ません）: ');
  if (!/^[\x21-\x7e]{30,}$/.test(key)) throw new Error('キーの形ではありません。何も変えていません');
  const env = Object.assign({}, process.env, { WRANGLER_HIDE_BANNER: 'true' });
  const put = spawnSync('wrangler', ['pages', 'secret', 'put', 'GEMINI_API_KEY', '--project-name', PROJECT], { input: key, env, encoding: 'utf8' });
  if (put.status !== 0) throw new Error('キーを入れられませんでした：' + (put.stderr || put.stdout));
  // Pages の Secret は、次に公開した版から効く
  const pub = spawnSync('bash', [path.join(__dirname, 'publish.sh')], { stdio: 'inherit', env });
  if (pub.status !== 0) throw new Error('キーは入れましたが、公開に失敗しました。bash tools/publish.sh をやり直してください');
  console.log('入れ替えました。古いキーは AI Studio で消してください。');
})().catch(e => { console.error(e.message); process.exit(1); });
