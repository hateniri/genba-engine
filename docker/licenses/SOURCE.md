# Docker イメージに含まれるソフトウェアのソース

- Untwine 1.5.1（GPL-3.0-or-later）。[リリースとソース](https://github.com/hobuinc/untwine/releases/tag/1.5.1) · [conda-forge ビルドレシピ](https://github.com/conda-forge/untwine-feedstock)
- PDAL 2.10.2（BSD-3-Clause）。[リリースとソース](https://github.com/PDAL/PDAL/releases/tag/2.10.2) · [conda-forge ビルドレシピ](https://github.com/conda-forge/pdal-feedstock)

ビルドに使用する版は Dockerfile に記載しています。GNU GPL の本文は同じディレクトリの GPL-3.0.txt にあります。

全パッケージの名前・版・ライセンスは [COMPONENTS.md](COMPONENTS.md) に記載する。[conda-forge のパッケージ一覧](https://prefix.dev/channels/conda-forge) で名前と版を照合し、対応する [conda-forge のフィードストック](https://github.com/conda-forge) のレシピ、パッチ、レシピに記載の上流ソースを参照できる。名前が分割パッケージの場合はレシピの出力名で照合する。イメージ内の `/opt/conda/conda-meta/` に、配布ビルドを区別するビルド文字列と取得元が残る。

同梱するコピーレフトのライセンス本文は GPL-2、GPL-3.0.txt、LGPL-2.1、LGPL-3、MPL-1.1、MPL-2.0。各ソフトウェアに適用される選択条項と例外は COMPONENTS.md に従う。
