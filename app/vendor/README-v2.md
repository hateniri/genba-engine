# v2 の固定依存

- copc 0.0.9 は `spikes/copc/node-test/node_modules/copc` の npm 配布物から
  `lib/` の JavaScript と `license` を複製した。
- laz-perf 0.0.7 は同じ `node_modules` にある npm 配布物から取得した。
  `lib/worker/laz-perf.wasm` を配置し、web 版の WASM とも `cmp` で一致を確認した。
  worker / web の各 glue には `export default createLazPerf; export { createLazPerf };`
  を末尾に追加した。自動選択モジュールは実行環境に応じて glue を遅延読み込みする。

copc の import を2行変更し、ブラウザで相対パスから依存を解決できるようにした。

| ファイル | 元の指定 | 変更先 |
| --- | --- | --- |
| `lib/las/point-data.js` | `laz-perf` | `../../../laz-perf/laz-perf-auto.js` |
| `lib/utils/getter.js` | `cross-fetch` | `../../../shims/cross-fetch.js` |

```sh
diff -r --exclude='*.d.ts' --exclude='*.map' --exclude=package.json --exclude=readme.md \
  spikes/copc/node-test/node_modules/copc app/vendor/copc
```

比較結果は表の2ファイルの import 各1行の差分のみ。

`copc/lib/las/` と `copc/lib/utils/` から `app/vendor/` へは3階層上がる。
