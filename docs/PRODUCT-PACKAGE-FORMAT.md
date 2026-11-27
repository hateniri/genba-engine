# Genba Package 形式

Genba Package は、点群データセットとその設計・記録・結果を単一ファイルとして受け渡す形式である。正式な拡張子は `.gep`。中身は ZIP コンテナである。

ZIP コンテナに次のデータを収める。

| 内容 | 役割 |
| --- | --- |
| manifest（JSON） | データセット ID、版、水平・標高の座標系と単位、来歴・出所、作成者・日時、各ファイルの参照を保持する。 |
| COPC 点群 | 表示と再利用に用いる点群を保持する。 |
| 設計 LandXML 原本とバイナリキャッシュ | 原本を保存し、キャッシュを原本の SHA-256・Surface 順序・キャッシュ形式版に結び付ける。 |
| 注釈と写真 | 注釈の元座標、写真ファイル、利用できる撮影情報や位置情報を保持する。 |
| 結果オブジェクト | 種類と版を持つ JSON として、断面・土量などの結果を保存する。 |

仕様は公開し、標準形式（LAS／LandXML／CSV／SIMA）への書き出しは対応した形式から順に可能にする。SIMA の書き出しは規格照合が済むまで非公開とする。データの人質化はしない。独立した実装でも原本を取り出し、対応する版の結果を解釈できるようにする。あわせて、新しい版で追加された項目や、読み手が解釈できない部分は、捨てずに保持し、保存のときにそのまま書き戻す。

## ZIP と manifest の読み取り

作成時は汎用ツールで解凍できる ZIP64 とし、読み込み時は通常の ZIP にも対応する。点群の固定パスは `data/pointcloud.copc.laz` で、ZIP の Stored メソッドを使う。`manifest.json` は UTF-8 JSON、`files[].sha256` は格納ファイルの展開後バイト列をハッシュした16進文字列である。結果参照の `fileName` は `results/` 直下のファイル名である。

`files` には制御用の `manifest.json` と `manifest.sha256` を含めない。`manifest.sha256` は `manifest.json` のバイト列に対する SHA-256 の16進文字列を格納する。読み込み側は照合ファイルがあれば照合し、無ければ照合範囲にその旨を表示する。ZIP の CRC32 と SHA-256 は内容の破損検出に使う。

### 標準配置

| パス | 内容 |
| --- | --- |
| `manifest.json`、`manifest.sha256` | 目録は必須。照合用の SHA-256 は、無い旧パッケージも受理する |
| `data/pointcloud.copc.laz` | 必須の COPC 点群 |
| `data/source.<拡張子>` | 元の LAS、LAZ、PLY、E57 等がある場合に格納 |
| `design/design.xml` | 設計 LandXML 原本 |
| `design/design-tin.json`、`design/surfaces/<順序>.bin` | 任意の TIN キャッシュ。XML 原本の SHA-256、Surface の順序、キャッシュ形式の版に結び付ける |
| `annotations/annotations.json`、`annotations/photos/<ファイル名>` | 注釈と写真 |
| `companions/` | `meta.json`、`trajectory.json`、`traj.csv`、`photos.json` などの付帯ファイル |
| `results/<ファイル名>.json` | 結果オブジェクト1件につき1ファイル |

### manifest と結果の項目

- `format` と `formatVersion` はコンテナ形式とその版を示す。現在の書き手は版1を使う。`packageId` は作成時に割り振る識別子。`createdAt` は UTC の ISO 8601 日時、`createdBy` は書き手の製品名と版を記録する。
- `dataset` は点群の識別子、名前、版、点数、外接範囲、水平・標高の座標系と単位を記録する。識別子は変換時の内容 ID、または COPC の SHA-256。版には ETag 形式の識別子または版不明を使う。
- `files` の各要素は `path`、`role`、`size`、`sha256`。`provenance` は元のファイル名、取得経緯、変換や処理の履歴を記録する。
- `results` の各参照は `kind`、`version`、`computedAt` と `fileName` を持つ。確認状態や、派生データセット・確認者・確認時刻を一覧表示用に要約できる。要約が無い場合は、結果本体の `confirmation` を参照する。
- 結果本体は種類 `kind` とスキーマの `version` によって識別する。既存の意味と必須条件を保つ任意項目は同じ版で追加できる。意味や必須条件を変える場合は版を上げる。読み手が知らない項目は保存時に保持する。

CLI では `python3 package.py --help` で作成・再作成・展開・目録表示・検証を確認できる。データセット用に展開する場合は `extract --dataset` を指定する。

## 形式名と移行

読み手は manifest の `format` に `lrtk-package` と `genba-package` の両方を恒久的に受理する。この2つ以外の `format` 値は拒否する。将来の `formatVersion` は既存の互換規則で扱う。サーバーが保管するパッケージは当面 `.zip` のままにする。ファイル名は従来の `.zip` と `.gep` の両方を開ける。拡張子は表示用の識別で、互換性は ZIP の構造と manifest の `format`・`formatVersion` で確認する。1.0.0 から書き手は `genba-package` を記録し、CLI と画面から保存するファイルの既定の拡張子は `.gep` とする。

## 判定レコード

ルールパックで付けた予備判定は、対象結果を変更せず、`kind: "judgement"` の JSON として `results/` 直下の別エントリに置く。manifest の `results` では、他の結果と同様に判定自身の `kind`・`version`・`computedAt` を参照する。判定内の `target.kind` と `target.computedAt` が対象結果を識別する。判定の版1の構造は [ルールパック仕様](PRODUCT-RULE-PACKS.md) を参照する。

## ラベルレイヤーの仕様

manifest の任意項目 `seriesId` は系列の不変の識別子である。採番する書き手は初回作成で UUID を生成し、再作成ではその値を引き継ぐ。項目がない旧パッケージは系列未指定として扱う。ラベルは展開後の COPC エントリのバイト列の SHA-256 に結び付ける。各レイヤーを `labels/<名前>.json` に格納し、名前には半角英数字、ハイフン、アンダースコアを使う。複数レイヤーは複数エントリとして格納する。

| 項目 | 内容 |
| --- | --- |
| `version`, `kind` | レイヤーの版と種別。種別は `labels` |
| `target` | `copcSha256` と `seriesId` |
| `items[].id` | ラベルの識別子 |
| `items[].target` | 点の参照は `{ node, index }`。node は COPC 階層キー `深さ-x-y-z`、index はノード内の0始まりの位置。範囲指定は `{ minE, minN, minU, maxE, maxN, maxU }` で、データセットの座標系のメートル値 |
| `items[].label` | ラベルの内容 |
| `items[].source` | `type`（`human` または `model`）、`name`、`version` |
| `items[].grounds`, `createdAt`, `confirmedBy` | 根拠、作成日時、確認者 |

点群を再変換して SHA-256 が変わった場合は対応付けを失効として扱う。判定は結果に、ラベルは点に結び付く。判定レコード版1はラベルを参照しない。参照が必要になったときは判定レコードの版を上げて `grounds.labelIds` を追加する。未対応の `labels/` エントリは既存の未知エントリ保持の規則で再作成時に保持する。S20a は仕様の定義までとする。
