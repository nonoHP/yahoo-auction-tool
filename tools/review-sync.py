#!/usr/bin/env python3
"""出品確認ページ（/review）のデータをやり取りする。
  python3 tools/review-sync.py push   Drive の下書きをページへ送る（購入履歴や価格の根拠は送らない）
  python3 tools/review-sync.py pull   ページで入れたコメント・価格・発送方法・値下げ・状態を読む"""
import glob, json, os, subprocess, sys, tempfile

DB = 'yahoo-review'
SEND = ('no', 't', 'desc', 'path', 'price', 'need', 'ship', 'ret', 'state', 'photos', 'refs')  # ここに無い項目は公開先に置かない

def folder():
    found = glob.glob(os.path.expanduser('~/Library/CloudStorage/GoogleDrive-*/マイドライブ/ヤフオク出品確認'))
    if len(found) != 1:
        sys.exit('下書きのフォルダを1つに決められません')
    return found[0]

def d1(*args):
    env = dict(os.environ, WRANGLER_HIDE_BANNER='true')
    env['PATH'] = os.path.expanduser('~/.local/bin') + ':/opt/homebrew/bin:' + env['PATH']
    r = subprocess.run(['wrangler', 'd1', 'execute', DB, '--remote', '-y', '--json', *args], capture_output=True, text=True, env=env)
    if r.returncode:
        sys.exit('送受信に失敗しました\n' + (r.stderr or r.stdout)[-800:])
    return r.stdout

def push():
    with open(os.path.join(folder(), 'drafts.json'), encoding='utf-8') as f:
        data = json.load(f)
    text = json.dumps({'batch': data['batch'], 'items': [{k: r[k] for k in SEND if k in r} for r in data['items']]}, ensure_ascii=False, separators=(',', ':'))
    # 1つの命令は 10万バイトまで。日本語は1文字3バイトなので3万文字ずつ
    sql = ['DELETE FROM review_drafts;'] + [
        "INSERT INTO review_drafts(seq,data) VALUES(%d,'%s');" % (i, text[p:p + 30000].replace("'", "''"))
        for i, p in enumerate(range(0, len(text), 30000))]
    with tempfile.NamedTemporaryFile('w', suffix='.sql', encoding='utf-8') as f:
        f.write('\n'.join(sql))
        f.flush()
        d1('--file=' + f.name)
    print('送りました', len(data['items']), '件', len(text), '文字')

def pull():
    out = d1('--command=SELECT no, memo, price, state, ship, cut, updated FROM review_notes ORDER BY updated')
    rows = json.loads(out[out.index('['):])[0]['results']
    with open(os.path.join(folder(), 'comments-web.json'), 'w', encoding='utf-8') as f:
        json.dump(rows, f, ensure_ascii=False, indent=1)
    for r in rows:
        print(r['no'], r['state'], r['price'] or '(案のまま)', r['ship'] or '(発送は初期)', '値下げ' + r['cut'] + '%' if r['cut'] else '(値下げなし)', r['memo'])
    print('入力あり', len(rows), '件')

if __name__ == '__main__':
    {'push': push, 'pull': pull}.get(sys.argv[1] if len(sys.argv) > 1 else '', lambda: sys.exit(__doc__))()
