/**
 * Gemini キーとパスワードを入れ替える：新しいキーを新しいパスワードで暗号化し、api.js の GEMINI_ENC を書き換える。
 * 実行：node tools/set-key.js   （キーは画面に出さない。パスワードは自動で作り、この Mac にだけ保存する）
 */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const API_JS = process.env.YAHOO_API_JS || path.join(__dirname, '..', 'api.js');
const PASS_FILE = process.env.YAHOO_PASS_FILE || path.join(os.homedir(), '.config', 'yahoo-auction-tool', 'password.txt');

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
  const src = fs.readFileSync(API_JS, 'utf8');
  const re = /const GEMINI_ENC = \{[^}]*\};/;
  if (!re.test(src)) throw new Error('api.js に GEMINI_ENC が見つかりません');
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789'; // 見まちがえやすい文字は使わない
  const pw = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => abc[crypto.randomInt(abc.length)]).join('')).join('-');
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const k = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([c.update(key, 'utf8'), c.final(), c.getAuthTag()]);
  fs.mkdirSync(path.dirname(PASS_FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(PASS_FILE, pw + '\n', { mode: 0o600 }); fs.chmodSync(PASS_FILE, 0o600);
  fs.writeFileSync(API_JS, src.replace(re, () => `const GEMINI_ENC = { s: '${salt.toString('base64')}', i: '${iv.toString('base64')}', c: '${enc.toString('base64')}' };`));
  console.log('入れ替えました。新しいパスワードは次のファイルにあります: ' + PASS_FILE);
  console.log('まだ公開はしていません。Claude に「入れた」と伝えてください。');
})().catch(e => { console.error(e.message); process.exit(1); });
