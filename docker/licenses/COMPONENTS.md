# Docker イメージの構成要素

各ランタイムイメージの `/opt/conda/conda-meta/*.json` から、name・version・license を取得し、名前順に並べた。ソースの案内は [SOURCE.md](SOURCE.md) を参照する。

## genba-untwine:1.5.1

154 パッケージ。

| 名前 | 版 | ライセンス |
| --- | --- | --- |
| _openmp_mutex | 4.5 | BSD-3-Clause |
| _python_abi3_support | 1.0 | MIT |
| annotated-types | 0.8.0 | MIT |
| anyio | 4.16.0 | MIT |
| archspec | 0.2.6 | MIT OR Apache-2.0 |
| backports.zstd | 1.8.0 | Python-2.0 |
| blosc | 1.21.7 | BSD-3-Clause |
| boltons | 26.2.0 | BSD-3-Clause |
| brotli-python | 1.2.1 | MIT |
| bzip2 | 1.0.8 | bzip2-1.0.6 |
| c-ares | 1.34.9 | MIT |
| ca-certificates | 2026.11.20 | ISC |
| cached-property | 2.0.1 | BSD-3-Clause |
| cached_property | 2.0.1 | BSD-3-Clause |
| certifi | 2026.11.20 | ISC |
| charset-normalizer | 3.5.2 | MIT |
| colorama | 0.4.6 | BSD-3-Clause |
| conda | 26.10.0 | BSD-3-Clause |
| conda-index | 0.13.0 | BSD-3-Clause |
| conda-libmamba-solver | 26.10.0 | BSD-3-Clause |
| conda-lockfiles | 0.2.2 | BSD-3-Clause |
| conda-package-handling | 2.6.0 | BSD-3-Clause |
| conda-package-streaming | 0.13.0 | BSD-3-Clause |
| conda-pycosat-solver | 26.10.0 | BSD-3-Clause |
| conda-pypi | 0.13.0 | MIT |
| conda-rattler-solver | 26.10.2 | BSD-3-Clause |
| conda-self | 0.3.0 | BSD-3-Clause |
| cpp-expected | 1.3.1 | CC0-1.0 |
| cpython | 3.14.10 | Python-2.0 |
| distro | 1.9.0 | Apache-2.0 |
| fmt | 12.1.0 | MIT |
| freexl | 2.0.0 | MPL-1.1 |
| frozendict | 2.5.0 | LGPL-3.0-only |
| geos | 3.15.0 | LGPL-2.1-only |
| geotiff | 1.7.4 | MIT |
| giflib | 6.1.3 | MIT |
| h11 | 0.16.0 | MIT |
| h2 | 4.4.1 | MIT |
| hpack | 4.2.0 | MIT |
| httpcore2 | 2.16.0 | BSD-3-Clause |
| httpx2 | 2.16.0 | BSD-3-Clause |
| hyperframe | 6.1.0 | MIT |
| icu | 78.3 | MIT |
| idna | 3.20 | BSD-3-Clause |
| importlib-metadata | 10.0.0 | Apache-2.0 |
| jinja2 | 3.1.6 | BSD-3-Clause |
| json-c | 0.19 | MIT |
| keyutils | 1.6.3 | LGPL-2.1-or-later |
| krb5 | 1.22.2 | MIT |
| ld_impl_linux-64 | 2.46.1 | GPL-3.0-only |
| lerc | 4.3.0 | Apache-2.0 |
| libarchive | 3.8.11 | BSD-2-Clause |
| libbrotlicommon | 1.2.1 | MIT |
| libbrotlidec | 1.2.1 | MIT |
| libbrotlienc | 1.2.1 | MIT |
| libcurl | 8.23.0 | curl |
| libdeflate | 1.26 | MIT |
| libedit | 3.1.20260512 | BSD-2-Clause |
| libev | 4.33 | BSD-2-Clause OR GPL-2.0-or-later |
| libexpat | 2.9.0 | MIT |
| libffi | 3.7.0 | MIT |
| libgcc | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libgcc-ng | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libgdal-core | 3.13.3 | MIT |
| libgomp | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libhwy | 1.4.0 | Apache-2.0 OR BSD-3-Clause |
| libiconv | 1.18 | LGPL-2.1-only |
| libjpeg-turbo | 3.2.1 | IJG AND BSD-3-Clause AND Zlib |
| libjxl | 0.13.0 | BSD-3-Clause |
| libkml | 1.3.0 | BSD-3-Clause |
| liblzma | 5.8.3 | 0BSD |
| libmamba | 2.9.0 | BSD-3-Clause |
| libmamba-spdlog | 2.9.0 | BSD-3-Clause |
| libmambapy | 2.9.0 | BSD-3-Clause |
| libmpdec | 4.0.0 | BSD-2-Clause |
| libmsgpack-c | 6.1.0 | BSL-1.0 |
| libnghttp2 | 1.71.0 | MIT |
| libnsl | 2.0.1 | LGPL-2.1-only |
| libpdal-core | 2.10.2 | BSD-3-Clause |
| libpng | 1.6.59 | zlib-acknowledgement |
| libpsl | 0.23.1 | MIT |
| libpython | 3.14.10 | Python-2.0 |
| librttopo | 1.1.0 | GPL-2.0-or-later |
| libsolv | 0.7.41 | BSD-3-Clause |
| libspatialite | 5.1.0 | MPL-1.1 |
| libsqlite | 3.54.1 | blessing |
| libssh2 | 1.11.1 | BSD-3-Clause |
| libstdcxx | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libstdcxx-ng | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libtiff | 4.7.2 | HPND |
| libuuid | 2.42.4 | BSD-3-Clause |
| libwebp-base | 1.6.0 | BSD-3-Clause |
| libxml2 | 2.15.4 | MIT |
| libxml2-16 | 2.15.4 | MIT |
| libxml2-devel | 2.15.4 | MIT |
| libzlib | 1.3.2 | Zlib |
| lz4-c | 1.10.0 | BSD-2-Clause |
| lzo | 2.10 | GPL-2.0-or-later |
| mamba | 2.9.0 | BSD-3-Clause |
| markupsafe | 3.0.4 | BSD-3-Clause |
| menuinst | 2.5.2 | BSD-3-Clause AND MIT |
| minizip | 4.2.2 | Zlib |
| msgpack-python | 1.2.4 | Apache-2.0 |
| muparser | 2.3.5 | MIT |
| ncurses | 6.6 | X11 AND BSD-3-Clause |
| nlohmann_json-abi | 3.12.0 | MIT |
| openssl | 3.6.5 | Apache-2.0 |
| packaging | 26.3 | Apache-2.0 |
| pcre2 | 10.47 | BSD-3-Clause |
| pip | 26.2.2 | MIT |
| platformdirs | 4.14.5 | MIT |
| pluggy | 1.7.0 | MIT |
| proj | 9.9.0 | MIT |
| py-rattler | 0.28.1 | BSD-3-Clause |
| pybind11-abi | 11 | BSD-3-Clause |
| pycosat | 0.6.6 | MIT |
| pydantic | 2.14.3 | MIT |
| pydantic-core | 2.50.4 | MIT |
| pyproject_hooks | 1.3.3 | MIT |
| pysocks | 1.7.1 | BSD-3-Clause |
| python | 3.14.10 | Python-2.0 |
| python-build | 1.6.1 | MIT |
| python-gil | 3.14.10 | Python-2.0 |
| python-installer | 1.1.0 | MIT |
| python_abi | 3.14 | BSD-3-Clause |
| readline | 8.3 | GPL-3.0-only |
| reproc | 14.2.8.post0 | MIT |
| reproc-cpp | 14.2.8.post0 | MIT |
| requests | 2.34.2 | Apache-2.0 |
| ruamel.yaml | 0.19.1 | MIT |
| ruamel.yaml.clib | 0.2.15 | MIT |
| setuptools | 84.2.1 | MIT |
| simdjson | 5.0.6 | Apache-2.0 |
| snappy | 1.3.1 | BSD-3-Clause |
| spdlog | 1.17.0 | MIT |
| sqlite | 3.54.1 | blessing |
| tk | 8.6.13 | TCL |
| tomli | 2.5.0 | MIT |
| tomli-w | 1.2.0 | MIT |
| tqdm | 4.70.1 | MPL-2.0 and MIT |
| truststore | 0.10.5 | MIT |
| typing-extensions | 4.16.0 | PSF-2.0 |
| typing-inspection | 0.4.5 | MIT |
| typing_extensions | 4.16.0 | PSF-2.0 |
| tzdata | 2026e | LicenseRef-Public-Domain |
| unearth | 0.19.0 | MIT |
| untwine | 1.5.1 | GPL-3.0-or-later |
| uriparser | 0.9.8 | BSD-3-Clause |
| urllib3 | 2.8.0 | MIT |
| xerces-c | 3.3.0 | Apache-2.0 |
| yaml-cpp | 0.8.0 | MIT |
| zipp | 4.1.2 | MIT |
| zlib | 1.3.2 | Zlib |
| zstd | 1.5.7 | BSD-3-Clause |

## genba-e57norm:3.4.1

121 パッケージ。

| 名前 | 版 | ライセンス |
| --- | --- | --- |
| _openmp_mutex | 4.5 | BSD-3-Clause |
| _python_abi3_support | 1.0 | MIT |
| annotated-types | 0.8.0 | MIT |
| anyio | 4.16.0 | MIT |
| archspec | 0.2.6 | MIT OR Apache-2.0 |
| backports.zstd | 1.8.0 | Python-2.0 |
| boltons | 26.2.0 | BSD-3-Clause |
| brotli-python | 1.2.1 | MIT |
| bzip2 | 1.0.8 | bzip2-1.0.6 |
| c-ares | 1.34.9 | MIT |
| ca-certificates | 2026.11.20 | ISC |
| cached-property | 2.0.1 | BSD-3-Clause |
| cached_property | 2.0.1 | BSD-3-Clause |
| certifi | 2026.11.20 | ISC |
| charset-normalizer | 3.5.2 | MIT |
| colorama | 0.4.6 | BSD-3-Clause |
| conda | 26.10.0 | BSD-3-Clause |
| conda-index | 0.13.0 | BSD-3-Clause |
| conda-libmamba-solver | 26.10.0 | BSD-3-Clause |
| conda-lockfiles | 0.2.2 | BSD-3-Clause |
| conda-package-handling | 2.6.0 | BSD-3-Clause |
| conda-package-streaming | 0.13.0 | BSD-3-Clause |
| conda-pycosat-solver | 26.10.0 | BSD-3-Clause |
| conda-pypi | 0.13.0 | MIT |
| conda-rattler-solver | 26.10.2 | BSD-3-Clause |
| conda-self | 0.3.0 | BSD-3-Clause |
| cpp-expected | 1.3.1 | CC0-1.0 |
| cpython | 3.14.10 | Python-2.0 |
| distro | 1.9.0 | Apache-2.0 |
| fmt | 12.1.0 | MIT |
| frozendict | 2.5.0 | LGPL-3.0-only |
| h11 | 0.16.0 | MIT |
| h2 | 4.4.1 | MIT |
| hpack | 4.2.0 | MIT |
| httpcore2 | 2.16.0 | BSD-3-Clause |
| httpx2 | 2.16.0 | BSD-3-Clause |
| hyperframe | 6.1.0 | MIT |
| icu | 78.3 | MIT |
| idna | 3.20 | BSD-3-Clause |
| importlib-metadata | 10.0.0 | Apache-2.0 |
| jinja2 | 3.1.6 | BSD-3-Clause |
| keyutils | 1.6.3 | LGPL-2.1-or-later |
| krb5 | 1.22.2 | MIT |
| ld_impl_linux-64 | 2.46.1 | GPL-3.0-only |
| libarchive | 3.8.11 | BSD-2-Clause |
| libcurl | 8.23.0 | curl |
| libe57format | 3.4.1 | BSL-1.0 |
| libedit | 3.1.20260512 | BSD-2-Clause |
| libev | 4.33 | BSD-2-Clause OR GPL-2.0-or-later |
| libexpat | 2.9.0 | MIT |
| libffi | 3.7.0 | MIT |
| libgcc | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libgomp | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libiconv | 1.18 | LGPL-2.1-only |
| liblzma | 5.8.3 | 0BSD |
| libmamba | 2.9.0 | BSD-3-Clause |
| libmamba-spdlog | 2.9.0 | BSD-3-Clause |
| libmambapy | 2.9.0 | BSD-3-Clause |
| libmpdec | 4.0.0 | BSD-2-Clause |
| libmsgpack-c | 6.1.0 | BSL-1.0 |
| libnghttp2 | 1.71.0 | MIT |
| libnsl | 2.0.1 | LGPL-2.1-only |
| libpsl | 0.23.1 | MIT |
| libpython | 3.14.10 | Python-2.0 |
| libsolv | 0.7.41 | BSD-3-Clause |
| libsqlite | 3.54.1 | blessing |
| libssh2 | 1.11.1 | BSD-3-Clause |
| libstdcxx | 16.2.0 | GPL-3.0-only WITH GCC-exception-3.1 |
| libuuid | 2.42.4 | BSD-3-Clause |
| libxml2 | 2.15.4 | MIT |
| libxml2-16 | 2.15.4 | MIT |
| libzlib | 1.3.2 | Zlib |
| lz4-c | 1.10.0 | BSD-2-Clause |
| lzo | 2.10 | GPL-2.0-or-later |
| mamba | 2.9.0 | BSD-3-Clause |
| markupsafe | 3.0.4 | BSD-3-Clause |
| menuinst | 2.5.2 | BSD-3-Clause AND MIT |
| msgpack-python | 1.2.4 | Apache-2.0 |
| ncurses | 6.6 | X11 AND BSD-3-Clause |
| nlohmann_json-abi | 3.12.0 | MIT |
| openssl | 3.6.5 | Apache-2.0 |
| packaging | 26.3 | Apache-2.0 |
| pip | 26.2.2 | MIT |
| platformdirs | 4.14.5 | MIT |
| pluggy | 1.7.0 | MIT |
| py-rattler | 0.28.1 | BSD-3-Clause |
| pybind11-abi | 11 | BSD-3-Clause |
| pycosat | 0.6.6 | MIT |
| pydantic | 2.14.3 | MIT |
| pydantic-core | 2.50.4 | MIT |
| pyproject_hooks | 1.3.3 | MIT |
| pysocks | 1.7.1 | BSD-3-Clause |
| python | 3.14.10 | Python-2.0 |
| python-build | 1.6.1 | MIT |
| python-gil | 3.14.10 | Python-2.0 |
| python-installer | 1.1.0 | MIT |
| python_abi | 3.14 | BSD-3-Clause |
| readline | 8.3 | GPL-3.0-only |
| reproc | 14.2.8.post0 | MIT |
| reproc-cpp | 14.2.8.post0 | MIT |
| requests | 2.34.2 | Apache-2.0 |
| ruamel.yaml | 0.19.1 | MIT |
| ruamel.yaml.clib | 0.2.15 | MIT |
| setuptools | 84.2.1 | MIT |
| simdjson | 5.0.6 | Apache-2.0 |
| spdlog | 1.17.0 | MIT |
| tk | 8.6.13 | TCL |
| tomli | 2.5.0 | MIT |
| tomli-w | 1.2.0 | MIT |
| tqdm | 4.70.1 | MPL-2.0 and MIT |
| truststore | 0.10.5 | MIT |
| typing-extensions | 4.16.0 | PSF-2.0 |
| typing-inspection | 0.4.5 | MIT |
| typing_extensions | 4.16.0 | PSF-2.0 |
| tzdata | 2026e | LicenseRef-Public-Domain |
| unearth | 0.19.0 | MIT |
| urllib3 | 2.8.0 | MIT |
| xerces-c | 3.3.0 | Apache-2.0 |
| yaml-cpp | 0.8.0 | MIT |
| zipp | 4.1.2 | MIT |
| zstd | 1.5.7 | BSD-3-Clause |
