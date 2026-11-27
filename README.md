# Genba Engine

点群をブラウザで開き、距離や断面、設計との差や土量を測れます。異なる時期の点群を比べ、点群・設計・注釈・結果を Genba Package（.gep）にまとめて渡せます。LRTK から書き出した対応形式のデータも開けます。

## はじめる

- 実行形はリリースの添付ファイルから OS に合うものを入手して起動し、ブラウザで http://127.0.0.1:15290 を開きます。Linux では必要に応じて `chmod +x genba-engine-linux-x86_64` で実行権限を付けてください。
- Web 版はリリースの Web 配布 ZIP を展開し、HTTP Range リクエストに対応する静的サーバーで配信します。同梱の合成点群を初期表示し、`data/sample.gep` はローカルファイルからも開けます。ソースから試す場合は [開発者クイックスタート](docs/developer/quickstart.md) を参照してください。
- Docker は変換ツールの配布イメージに使います。添付のイメージを `docker load -i ファイル名.tar` で読み込み、[変換イメージの案内](docker/licenses/SOURCE.md)を参照してください。
- MCP は Node.js 20 以上で動作します。`tools/mcp-server` で `npm ci` を実行し、MCP クライアントから `node tools/mcp-server/server.mjs` を stdio で起動します。点群・設計のパスを利用者の端末から指定します。
- SDK の雛形と合成点群は [SDK の案内](sdk/README.md)にあります。

[使い方](docs/MANUAL.md) · [Genba Package 形式](docs/PRODUCT-PACKAGE-FORMAT.md) · [ルールパック](docs/PRODUCT-RULE-PACKS.md)

横断 SIMA は対応中です。Web 版ではサーバー変換と自動処理ジョブを利用できません。点群を比較する前に座標系と測量条件を確認してください。

ビューア本体と SDK は [Apache-2.0](LICENSE)、文書とサンプルは [CC BY 4.0](LICENSE-DOCS.md) です。同梱ライブラリの条件は [第三者ソフトウェアの記録](THIRD-PARTY-NOTICES.md)を参照してください。

脆弱性は GitHub のプライベート脆弱性報告からお知らせください。拠出方法は公開時に定めます。

## Web 版をソースから組み立てる

公開リポジトリのルートで Python 3.11 以上を使います。

```sh
work=$(mktemp -d)
python3 scripts/build_portal_package.py --output "$work/web"
(cd "$work/web" && python3 -m zipfile -c "$work/genba-engine-web-1.0.0.zip" LICENSE LICENSE-DOCS.md THIRD-PARTY-NOTICES.md index.html notes.js style.css v2.css v2 vendor data)
python3 -m zipfile -t "$work/genba-engine-web-1.0.0.zip"
```

ZIP を HTTP Range に対応したサーバーに展開して `index.html` を開きます。
