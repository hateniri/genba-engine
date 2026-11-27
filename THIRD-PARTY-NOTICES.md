# Third-party software

| Component | Version and source | License | Changes in this distribution |
| --- | --- | --- | --- |
| Three.js | [r128](https://github.com/mrdoob/three.js/tree/r128) | MIT | None |
| OrbitControls.js | [Three.js r128 examples](https://github.com/mrdoob/three.js/blob/r128/examples/js/controls/OrbitControls.js), byte-for-byte match | MIT | None |
| copc | [npm 0.0.9](https://www.npmjs.com/package/copc/v/0.0.9) | MIT | Two browser imports use relative paths |
| laz-perf | [npm 0.0.7 metadata](https://registry.npmjs.org/laz-perf/0.0.7), [source revision](https://github.com/hobuinc/laz-perf/tree/d0d3047e05221421fa0b02b3da4e93797edb2c52) | Apache-2.0 | Browser and worker glue adds an ESM export and changes the in-memory home directory name. The bundled license combines the upstream COPYING text and copyright lines from cpp/lazperf/lazperf.hpp |
| thinking-orbs | [0.3.1](https://github.com/Jakubantalik/thinking-orbs) | MIT | Type annotations removed, copyright headers and ESM imports updated, spacing normalized and engine entry moved |
| MCP TypeScript SDK | [npm 1.32.2](https://www.npmjs.com/package/@modelcontextprotocol/sdk/v/1.32.2) | MIT | None |
| xmldom | [npm 0.9.12](https://www.npmjs.com/package/@xmldom/xmldom/v/0.9.12) | MIT | None |
| Puppeteer Core | Versions in the browser test lockfile, npm | Apache-2.0 | None |
| laspy, NumPy, Pillow, lazrs | PyPI, versions selected in the test environment | BSD-2-Clause, BSD-3-Clause and bundled notices, MIT-CMU, MIT respectively | None |
| Untwine | [1.5.1](https://github.com/hobuinc/untwine/releases/tag/1.5.1), conda-forge | GPL-3.0-or-later | None in this repository |
| PDAL | [2.10.2](https://github.com/PDAL/PDAL/releases/tag/2.10.2), conda-forge | BSD-3-Clause | None in this repository |
| libE57Format | [3.4.1](https://github.com/asmaloney/libE57Format), conda-forge | BSL-1.0 | None in this repository |
| Miniforge | [conda-forge](https://github.com/conda-forge/miniforge), digest in Dockerfiles | BSD-3-Clause | Added packages in Dockerfiles |

The laz-perf loader and browser fetch shim are project code. Node transitive versions are in the npm lockfiles. Docker dependencies are recorded in each image’s conda package metadata. See [Docker source information](docker/licenses/SOURCE.md) for source locations and GPL text.

## Standalone executables

- CPython runtime and standard library: Python Software Foundation License and upstream bundled dependency notices. [Python license and third-party terms](https://docs.python.org/3/license.html).
- PyInstaller bootloader: GPL-2.0-or-later with the PyInstaller bootloader exception. [PyInstaller 6.22.3 license and exception](https://github.com/pyinstaller/pyinstaller/blob/v6.22.3/COPYING.txt). The Linux build uses PyInstaller 6.22.3 and CPython 3.14.
