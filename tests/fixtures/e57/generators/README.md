# E57 フィクスチャの再生成

リポジトリのルートから Bash で実行する。C++17 コンパイラ、libE57Format 3.4.1 のヘッダーと共有ライブラリ、Python の NumPy と Pillow が必要。以下では libE57Format を含む Conda 環境を有効にしている。

## ビルドと入力データの生成

```bash
set -e
src="$PWD/tests/fixtures/e57/generators"
work=$(mktemp -d)
out="$work/e57"
mkdir "$out"
for tool in gen_e57 gen_e57f gen_edge gen_edge2 dump_e57; do
    c++ -O2 -std=c++17 -I"$CONDA_PREFIX/include" "$src/$tool.cpp" \
        -L"$CONDA_PREFIX/lib" -Wl,-rpath,"$CONDA_PREFIX/lib" -lE57Format -o "$work/$tool"
done
cp "$src/make_truth.py" "$work/"
python "$work/make_truth.py"
python - "$work" <<'PY'
import sys
from pathlib import Path

import numpy as np
from PIL import Image

work = Path(sys.argv[1])
xyz = np.load(work / 'truth/spherical_truth.npz')['cartesian']
radius = np.linalg.norm(xyz, axis=1)
records = np.full((len(xyz), 11), np.nan)
records[:, :3] = np.column_stack([
    radius, np.arctan2(xyz[:, 1], xyz[:, 0]), np.arcsin(xyz[:, 2] / radius),
])
records.tofile(work / 'fixtures/spherical.bin')
Image.new('RGB', (2, 2), 'white').save(work / 'pixel.png')
PY
```

## 基本ケース

```bash
bins="$work/fixtures"
"$work/gen_e57f" write "$out/two-scans.e57" 0,10000 \
    "AlphaScan|$bins/scanA.bin|0,0,0|cirt" "BetaScan|$bins/scanB.bin|10,0,0|cirt"
"$work/gen_e57f" write "$out/no-color.e57" 0,9000 "NoColorScan|$bins/scanC.bin|0,0,0|i"
"$work/gen_e57f" write "$out/no-intensity.e57" none "NoIntensityScan|$bins/scanD.bin|0,0,0|c"
"$work/gen_e57f" write "$out/no-declared-range.e57" none "NoLimitsScan|$bins/scanE.bin|0,0,0|i"
"$work/gen_e57f" spherical "$out/spherical.e57" "$bins/spherical.bin"
"$work/gen_e57f" invalid "$out/invalid-flags.e57"
"$work/gen_e57f" empty "$out/empty-scan.e57"
"$work/gen_e57" images "$out/with-images.e57" "$bins/scanA.bin" "$work/pixel.png"
"$work/gen_e57" imageonly "$out/image-only.e57" "$work/pixel.png"
```

画像付きケースの GUID と画像のバイト列は再生成で変わり得る。テストではスキャン名、点数、画像数を照合する。

## 境界ケースと破損ファイル

```bash
for name in intcolor mixedint emptyfirst rot90 rotaxis constint floatcolor-ok floatcolor-out mixedcolor; do
    "$work/gen_edge" "$name" "$out/$name.e57"
done
"$work/gen_edge" quat "$out/quat-slight.e57" 0.70781 0 0 0.70781
"$work/gen_edge" quat "$out/quat-bad.e57" 1 0 0 1

for limits in zero partial; do
    "$work/gen_edge2" badcolorlimits "$out/badcolorlimits-$limits.e57" "$limits"
done
for name in constcolor nonfinite sphinvalid returnclamp badlimits partiallimits colorinvalidmix intinvonly; do
    "$work/gen_edge2" "$name" "$out/$name.e57"
done
"$work/gen_edge2" colorinvalidmix "$out/colorinvalidmix-fallback.e57" fallback

# ファイルヘッダーの宣言長と XML の位置を保ったまま、末尾を切り落とす。
head -c 60000 "$out/two-scans.e57" > "$out/corrupt.e57"
head -c 100000 "$out/two-scans.e57" > "$out/truncated.e57"
```

`expected.json` は `make_truth.py` の座標・属性と C++ 生成器の入力定義を基にした照合用データ。再生成した E57 は `$out` にあり、照合する場合は `tests/fixtures/e57/` にコピーして `venv/bin/python -m unittest discover -s tests -p test_e57norm.py` を実行する。NaN の平行移動は libE57Format で姿勢を直列化できないため、フィクスチャの対象外。
