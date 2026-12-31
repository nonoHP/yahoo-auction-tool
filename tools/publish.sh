#!/bin/bash
# Cloudflare Pages（https://yahoo-auction-tool.pages.dev/・パスワードつき）へ公開する。
#   bash tools/publish.sh            いまのコミット（HEAD）を公開。書きかけの変更は公開されない
#   bash tools/publish.sh --確認だけ  公開せず、送る中身の検査だけ
# サイトに必要なファイルだけを送る（tools・tests・README・Git の履歴は送らない）。入口は cloudflare/_worker.js。
set -euo pipefail
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
cd "$(dirname "$0")/.."
mode="${1:-}"
case "$mode" in ''|--確認だけ) ;; *) echo "未対応の引数: $mode" >&2; exit 2 ;; esac
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/site"
git archive HEAD index.html review.html api.js manifest.json icons data | tar -x -C "$stage/site"
git show HEAD:cloudflare/_worker.js > "$stage/site/_worker.js"
git show HEAD:cloudflare/wrangler.toml > "$stage/wrangler.toml"
# オークタウン登録用の Chrome 拡張機能（ツールの一覧「出品待ち」からダウンロードする）
git archive --format=zip -o "$stage/site/auctown-ext.zip" HEAD extension
# 版の名前を入れる（開きっぱなしの古い画面に「新しい版が出ています」と出すため）
ver=$(git rev-parse --short=12 HEAD)
grep -q '__VERSION__' "$stage/site/index.html" || { echo "index.html に版の印（__VERSION__）がありません" >&2; exit 1; }
sed -i '' "s/__VERSION__/$ver/" "$stage/site/index.html"
printf '%s\n' "$ver" > "$stage/site/version.txt"
if hits=$(grep -rlE 'AIza[0-9A-Za-z_-]{30}|GOCSPX|ghp_[0-9A-Za-z]{30}|GEMINI_ENC|sk-[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|xox[bpa]-[0-9A-Za-z-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY' "$stage/site"); then
  echo "公開を中止しました。鍵らしい文字が入っています：" >&2; printf '%s\n' "${hits//$stage\/site\//}" >&2; exit 1
fi
echo "検査OK（$(find "$stage/site" -type f | wc -l | tr -d ' ')ファイル）"
[ "$mode" = --確認だけ ] && exit 0
cd "$stage"
WRANGLER_HIDE_BANNER=true wrangler pages deploy site --project-name yahoo-auction-tool --branch main --commit-dirty=true
