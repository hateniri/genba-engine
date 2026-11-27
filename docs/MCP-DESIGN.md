# MCP サーバーの設計

## 位置づけ

MCP は画面と同じ計算モジュールを使い、ローカルの点群を処理します。

置き場所は tools/mcp-server/。Node 製、stdio トランスポート、公式 SDK（@modelcontextprotocol/sdk 1.32.2）を使う。ツール定義は JSON Schema で直接書く低レベル API を使い、zod への依存を避けた。

## 画面との共有（単一の操作モデル）

計算は新規に書かず、画面と同じ app/v2 のコアモジュールを使う。

| MCP ツール | 画面の操作 | 共用モジュール |
|---|---|---|
| pointcloud_info | データセット情報 | copc パッケージ（ヘッダー・情報 VLR）、Las.Header |
| section_extract | 断面（段階3・全詳細） | profile-extract.js の extractProfile／buildSectionResult |
| volume_compute | 土量 | volume-panel.js の scanVolume、volume-core.js の buildVolumeGrid／buildVolumeResult |
| epoch_difference | 2時期の変化 | compare-core.js、compare-diagnosis.js、result-export.js |
| design_difference | 設計との差 | design-difference.js の evaluateDiff／computeDensity／buildDiffResult、tin-index.js |

出力は段階1で定めた結果オブジェクト（版付きスキーマ、版1）を正とし、すべての判定出力に状態「予備確認（参考値）」を含む。CSV は段階1の分離ライター（result-export.js）に委譲し、対象は断面、土量、比較集計。設計差は段階1の方針通りファイル出力の対象外で、format に csv を指定するとライターのエラーをそのまま返す。

pointcloud_info は判定ではないため結果オブジェクトの対象外とし、版情報（ETag、サイズ、更新時刻）を含むメタデータを返す。LAS はヘッダーだけを読み、計算ツールの入力は COPC のみとする。

## 環境差を吸収するアダプタ

ブラウザ前提の部分だけを薄いアダプタ（tools/mcp-server/lib/）に置いた。

- cloud.mjs：点群の読み込み。画面の Range 取得を Node のファイル読み込みに置き換え、階層走査とデコードはビューアと同じデコード方式（copc パッケージ＋laz-perf＋decode-core.js）を使う。ETag は互換ジョブサーバーと同じ形式（サイズと更新時刻の16進表記）で生成し、結果オブジェクトの revision が画面側と一致するようにした。
- design.mjs：LandXML の読み込み。parseLandXml はそのまま使い、DOMParser だけを @xmldom/xmldom に差し替える。SHA-256 は Node の crypto で計算し、loadLandXml と同じ識別情報を持たせる。ファイルサイズ上限（16 MiB）も同じ。

## 計算ロックの翻訳

画面では、座標の照合確認・有効面の確認・警告の了承がそろうまで計算がロックされる（tinPermissions）。MCP ではこれを confirm 引数（coordinates／faces／warnings）に対応させた。

- ロック中は、診断（blockers／acknowledgments／warnings）と不足している確認項目を添えてエラーにする。呼び出し側は、了承できる項目だけを明示して再実行する。
- blockers がある場合と、Surface に uncertain な項目がある場合は、確認では解除できない（画面と同じ）。
- 了承の内容は結果オブジェクトの check にそのまま記録され、誰が何を了承した計算かが残る。

変化検出では `confirm` の `zone`、`height`、`unit`、`site` が必要で、警告があれば `acknowledged` も必要となる。座標照合と走査予算は画面と同じで、予算超過時は時期別の候補点・圧縮バイト数を返す。密度閾値を省略した場合は予備判定を出さない。

## 設計差の対象範囲

画面の設計差は表示中 LOD が対象だが、コマンド層では全詳細を対象とする。結果オブジェクトの scope.lod で区別するため、buildDiffResult に lod 引数を追加した（既定値は「表示LOD」で画面の挙動は不変。MCP からは「全詳細」を渡す）。

全詳細の評価は点ごとの差を密度評価のために保持するので、大規模な点群ではメモリを使う。bounds 引数で範囲を絞れるようにしてあり、絞った場合はノード単位の事前除外と点単位の include マスクで scope を厳密にする。

## 応答サイズの予算

検証で判明した制約である。MCP の stdio クライアントは受信バッファに上限を持つ（SDK の既定は 10 MiB）ため、それを超える応答はエラーにならず接続ごと切れてしまう（実測：断面 263,288 点の応答 約14.4 MB で接続が切断された）。

段階1の走査予算と同じ考え方で、応答サイズに 8 MiB の予算を置く。結果が予算を超える場合は、結果の規模（抽出点数など）を示し、範囲や抽出幅を狭めて再実行するよう案内するエラーを返す。対象は全ツール共通で、JSON と CSV の両方に適用する。

ジョブ経由の大きな結果は、`job_result` が返す成果物の参照から取得する。直接計算ツールの応答予算は 8 MiB とする。

## 利用者のデータファイルへの書き込み

利用者のデータファイルへは書き込まない。ジョブの投入は、ジョブ基盤の管理領域（`jobs/`）への記録だけを行い、入力データは変更しない。派生データはジョブの成果物として新しく作られ、採用は人の確認を経る。

## ジョブツール

- `job_submit` は `{ kind: "volume", inputs: { pointCloud: { path }, design: { path } }, parameters }` を受ける。点群の経路は `POST /api/convert` と `GET /api/jobs/<キー>` で、変換済みキャッシュのデータセット識別に解決する。設計 LandXML は仕様とともに multipart で投入する。
- 地表面抽出も `{ kind: "ground-extraction", inputs: { pointCloud: { path } }, parameters: { filter, params, groundOnly } }` で投入できる。点群の解決後は JSON で投入する。結果は予備確認（参考値）であり、採用には担当者が確認したうえで `job_confirm` により記録する。
- 分類候補は `{ kind: "classification-candidates", inputs: { pointCloud: { path } }, parameters: { hagMethod, rules } }` で投入できる。分類2を含む点群を指定する。結果の確認と派生点群の採用は `job_confirm` で記録する。
- `params` は選んだフィルタの任意設定。CSF は `smooth`、`step`、`threshold`、`hdiff`、`resolution`、`rigidness`、`iterations`。SMRF は `cell`、`slope`、`scalar`、`threshold`、`cut`、`window`。PMF は `cell_size`、`exponential`、`initial_distance`、`max_distance`、`max_window_size`、`slope`。SMRF は `window >= cell`、PMF は `initial_distance <= max_distance` が必要。
- 変化検出は `kind: "epoch-difference"` と `inputs.pointCloudA.path`、`inputs.pointCloudB.path` を指定する。確認を記録する場合は `job_confirm` の `items` に比較結果のチェックリスト6項目を指定する。
- `job_status` は `{ jobId }` を受け、状態、段、進捗、固定した入力の版を返す。
- `job_result` は `{ jobId }` を受け、完了したジョブの結果オブジェクトと成果物の取得 URL を返す。地表面抽出の結果は予備確認（参考値）で、採用状態は結果の `confirmation` で確認する。
- `job_confirm` は `{ jobId, person, dataset, items }` を受け、担当者による確認を記録する。地表面抽出の `dataset` には採用する派生データセットの識別を指定する。

ジョブツールは別途設定した互換ジョブサーバー を使う。接続先は `GENBA_SERVER_URL`（既定は `http://127.0.0.1:15290`）。

`job_submit` の各点群入力は `path` または `dataset` のキーを1個だけ持つ。参照方法を一意にするため、両方を含むオブジェクトや余分なキーのある入力は意図的に拒否する。時期A・Bの点群参照にも同じ形を使える。`path` は変換 API に送信し、受信後に変換キャッシュを照合する。`dataset` はサーバーにあるデータセットを直接指定する。設計 LandXML は引き続き `{ path }` で指定する。

地表面を抽出した点群から分類候補を作る手順は次の通り。

1. `job_submit` で `kind: "ground-extraction"` と入力点群を指定する。`job_status` で `done` を確認する。
2. `job_result({ jobId })` の `result.result.derivedDataset.id` を取得する。
3. `job_submit` に `{ kind: "classification-candidates", inputs: { pointCloud: { dataset: "<取得した ID>" } } }` を渡す。この ID の指定により元の地表面抽出ジョブとその採用状態を引き継ぐ。`job_result` の `result.inputs.groundSource` に実行時点の来歴が入り、`currentAdoption` に現在の状態が入る。ダウンロードした LAS を別のファイルとして再変換すると、地表面抽出ジョブの来歴を引き継ぐデータセット参照はなくなる。

## 検証

`tools/mcp-server` の `npm run verify` で合成 COPC の読み込みを確認します。

## 今後

- コマンドライン単体のインターフェース（同じ操作モデルの別入口）
