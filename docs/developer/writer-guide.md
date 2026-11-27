# ライターの作成

[雛形](../../sdk/templates/writer/plugin.mjs)から始め、`context.registerWriter(結果の種類, ライター)` で登録します。公開ファサードには `registerResultWriter` と `RESULT_WRITER_API_VERSION` もあります。プラグインでは、読み込み失敗時に登録を回収できるコンテキスト経由を使います。各呼び出しには結果の深いコピーが渡され、複製できない結果の書き出しは理由付きで停止します。

登録キーは結果種類と `format` の組み合わせです。同じ組を上書きできません。結果の対応版 `version`、形式名 `label`、`extension`、`mediaType`、ファイル名を作る `fileBase`、出力を作る `write` を指定します。`apiVersion` は `RESULT_WRITER_API_VERSION` を指定できます。`write` では文字列またはバイト列を返すか、分割して順に生成できます。

非ストリームの書き出しは128 MiBが上限です。サイズ超過や例外、非同期処理の拒否は、その書き出しのエラーとして扱います。対応しない結果版では書き出しを停止します。ストリーム用の形式を作る場合は呼び出し側の対応を確認してください。

`sdk/check-writer.mjs` で結果の種類・版と出力バイト列を照合し、[クイックスタート](quickstart.md)の合成パッケージで画面のダウンロードを確認します。

土量 CSV の末尾2列は `design_area` と `coverage_pct` です。`coverage_pct` は計算対象の設計比を表します。旧結果で2項目を持たない場合は両列を空欄にします。
