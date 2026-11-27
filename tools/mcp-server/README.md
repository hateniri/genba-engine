# Genba Engine MCP サーバー（初版）

計画書 7.3「操作の共通化（コマンド層）」の最初の具体化です。画面と同じ計算モジュール（app/v2）を使い、結果オブジェクト（版1）を返します。設計の要点は docs/MCP-DESIGN.md にあります。

## ツール

| ツール | 内容 |
|---|---|
| pointcloud_info | 点群（COPC／LAS）の点数・範囲・座標系・版情報。LAS はヘッダーのみ |
| section_extract | 指定ラインに沿う断面（全詳細）。結果オブジェクト、または CSV |
| volume_compute | 設計 LandXML と点群からの土量（メッシュ法・点高法）。結果オブジェクト、または CSV |
| epoch_difference | 2時期の COPC の変化検出（全詳細、座標照合あり）。結果オブジェクトまたは比較集計 CSV |
| design_difference | 設計 TIN との鉛直差の集計（全詳細、点密度つき）。結果オブジェクトのみ |

いずれも読み取りと計算だけで、利用者のデータを変更しません。土量と設計差は、画面と同じ診断・計算ロックがかかります。座標確認や警告の了承が不足する場合は、診断と不足している確認項目を添えたエラーが返るので、了承できる項目を confirm 引数（coordinates／faces／warnings）で明示して再実行してください。了承の内容は結果オブジェクトの check に記録されます。

変化検出は `pathA` と `pathB` の COPC を比較します。座標照合の `confirm` は `zone`、`height`、`unit`、`site` と、警告がある場合の `acknowledged` を受け付けます。走査予算を超える場合は、範囲を縮小するか `job_submit` の `kind: "epoch-difference"` と `inputs.pointCloudA.path`、`inputs.pointCloudB.path` で投入してください。

断面は、結果が応答サイズの上限（8 MiB）を超える場合に予算エラーになります。その場合は halfWidthM やラインを狭めて再実行してください（MCP の stdio クライアントには受信バッファの上限があるためです）。

## 使い方

    npm install
    npm start          # stdio で待ち受け（通常は MCP クライアントから起動される）
    npm run verify     # SDK クライアントによる検証（実データと合成ケースの照合）

Node.js 20 以上が必要です。

## Claude Code への登録例

    claude mcp add genba-engine -- node "$PWD/tools/mcp-server/server.mjs"

node が PATH にない環境では、node の絶対パスを指定してください。
