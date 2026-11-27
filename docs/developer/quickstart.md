# クイックスタート

Node.js 20以上、Python 3、WebGL が動作するブラウザを使います。

## 1. 複製を取得する

取得できるリポジトリの URL またはローカル複製のパスを環境変数 `GENBA_SOURCE` に設定し、次を実行します。

```sh
git clone "$GENBA_SOURCE" genba-sdk-check
cd genba-sdk-check
npm --prefix sdk test
```

## 2. 風水の重ね表示を動かす

合成点群・設計・結果入りのパッケージを作り、静的ビューアを起動します。

```sh
python3 sdk/make-sample.py sdk-sample.gep
python3 -m http.server 8000 --bind 127.0.0.1 --directory app
```

ブラウザで `http://127.0.0.1:8000/v2.html` を開き、「ローカル点群・パッケージを開く」から `sdk-sample.gep` を選びます。鬼門・裏鬼門の扇形と「真北基準」の表示を確認します。表示のチェックでオン・オフできます。初期点群を取得できない場合も、合成パッケージを直接開けます。

## 3. ライターの雛形を組み込む

ビューアを止めず、別の端末でリポジトリのルートから作業します。

```sh
cp sdk/templates/writer/plugin.mjs app/v2/plugins/my-volume.mjs
```

コピーの import 先を `../plugin-api.js` に変更します。manifest の `id` と、登録する `format` をそれぞれ `my-volume` に変更します。`app/v2/plugins/builtin.js` で読み込み、そのモジュールを一覧に追加します。

```js
import * as fusui from './fusui.js';
import * as myVolume from './my-volume.mjs';

export const builtinPlugins = [fusui, myVolume];
```

書き出し内容を変更する場合は `write` と期待ファイルをそろえます。雛形と同じ本文なら、次の照合が通ります。

```sh
node sdk/check-writer.mjs app/v2/plugins/my-volume.mjs sdk/fixtures/volume.json my-volume sdk/templates/writer/expected.txt
```

ビューアを再読み込みしてパッケージを開き、「わたす」の土量結果で「MY-VOLUME を書き出す」を押します。ダウンロードしたテキストは「合計 800 m³」の1行です。同じ結果の CSV と JSON も書き出し、合計土量と計算対象の設計比を確かめます。この方法でローカルの複製に自分用のライターを組み込めます。

## 4. JSON のルールパックを作る

```sh
cp sdk/templates/rule-pack/pack.json my-rule-pack.json
node scripts/validate-rule-pack.mjs my-rule-pack.json
```

コピーに固有の `packId` と基準の出典を書き、規格値を元の資料と突き合わせます。もう一度 CLI を実行します。画面では「はかる」の「設計との差」のルールパック欄で、JSON ファイルを選びます。合成の雛形は手順の確認に使えます。[ルールパックの作成](rule-pack-guide.md)
