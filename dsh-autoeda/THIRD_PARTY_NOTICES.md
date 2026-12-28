# Third-party notices

`@auto/dsh-autoeda` is an integration package. It contains original code plus code
reused from the open-source project below.

## dsh-kicad (sidecar modules reused, MIT)

- Source: https://github.com/LuYanFCP/dsh-kicad
- Pinned commit: `e0f1d21a5de694eed1a9571f6440692543dc5970` (inspected locally at `C:/work/code/dsh-kicad-inspect-20261227`)
- License: MIT, Copyright (c) 2026 0xNullPath - see `LICENSE` in this directory, which is a verbatim copy of that project's license text.
- Modifications: the upstream project is a TypeScript plugin written against an older DeepSeek Harness
  extension API. Only its dependency-free Python sidecar modules were reused here; they were moved from
  `packages/kicad-bridge/sidecar/src/dsh_kicad_sidecar/` into `python/autoeda/` and adapted as described below.

### Reused files (verbatim except for the noted patches)

| File in this repository | Upstream file | Changes |
| --- | --- | --- |
| `python/autoeda/sexpr.py` | `dsh_kicad_sidecar/sexpr.py` | none (package-relative imports only) |
| `python/autoeda/geometry.py` | `dsh_kicad_sidecar/geometry.py` | none |
| `python/autoeda/symbols.py` | `dsh_kicad_sidecar/symbols.py` | none |
| `python/autoeda/routing.py` | `dsh_kicad_sidecar/routing.py` | none |
| `python/autoeda/simmodels.py` | `dsh_kicad_sidecar/simmodels.py` | none |
| `python/autoeda/schematic.py` | `dsh_kicad_sidecar/schematic.py` | none |
| `python/autoeda/netlist.py` | `dsh_kicad_sidecar/netlist.py` | none |
| `python/autoeda/kicad_cli.py` | `dsh_kicad_sidecar/kicad_cli.py` | removed the lazy import of the upstream `doctor` module; added a local `install_hint()` returning a short KiCad download/install pointer |

### Original code added by this repository

- `python/autoeda/design.py` - design-document validation, grid auto-placement, power-rail detection,
  generation of `.kicad_sch` + `.kicad_pro` from a JSON design description (uses the reused modules as a library).
- `python/autoeda/cli.py`, `python/autoeda/__main__.py`, `python/autoeda/__init__.py` - JSON-over-stdin/stdout sidecar.
- `lib/index.js`, `package.json`, `cordis.patch.yml` - the DeepSeek Harness (>= 0.4) bundle and tools.
- `examples/`, `tests/`, `README.md` - example design, tests and documentation.

## DeepSeek Harness and KiCad

- This repository references DeepSeek Harness (`https://github.com/deepseek-ai/deepseek-harness`, MIT) and
  KiCad (`https://github.com/KiCad/kicad-source-mirror`, GPL-3.0-or-later) as git submodules. No KiCad
  source files are copied into `dsh-autoeda`; `kicad-cli` and the installed KiCad symbol libraries are
  invoked as external programs/data at runtime.

## Bundled autoeda_engine prebuilt (KiCad-derived, GPL-3.0-or-later)

- `prebuilt/autoeda-engine/autoeda_engine.wasm` and `prebuilt/autoeda-engine/autoeda_engine.js` are
  build outputs derived from KiCad 10.0.5 C++ sources (primarily `libs/kimath` and `libs/sexpr`).
- These prebuilt artifacts are distributed under **GPL-3.0-or-later**. Their corresponding source is the
  pinned `kicad-source` submodule together with `autoeda-engine/` and its reproducible build script.
- The verbatim GPL license text is bundled at
  `prebuilt/autoeda-engine/LICENSE-GPL-3.0-or-later`.
- KiCad's upstream third-party component notices are bundled at
  `prebuilt/autoeda-engine/THIRD_PARTY_LICENSES.md`.
- The declared Emscripten 7.0.5 build toolchain is used under its MIT / University of Illinois NCSA
  licenses; the verbatim notice is bundled at `prebuilt/autoeda-engine/LICENSE-EMSCRIPTEN`. The
  Emscripten version is declarative metadata only and is not embedded in the WASM binary.
- Build inputs and declarations are recorded in `autoeda-engine/versions.json`.

## Bundled kicad-wasm prebuilt (KiCad-derived, GPL-3.0-or-later)

- `prebuilt/kicad-wasm/dist/kicad_wasm.js` and `prebuilt/kicad-wasm/dist/kicad_wasm.wasm` are build
  outputs derived from KiCad 10.0.5 C++ sources (`libs/sexpr` for M0 and `libs/kimath` for M1).
- These prebuilt artifacts are distributed under **GPL-3.0-or-later**. Their corresponding source is the
  pinned `kicad-source` submodule together with `kicad-wasm/` and `kicad-wasm/build/build.ps1`.
- The verbatim GPL license text is bundled at
  `prebuilt/kicad-wasm/LICENSE-GPL-3.0-or-later`.
- `prebuilt/kicad-wasm/samples/8051_min_system.kicad_sch` is the 8051 minimum-system sample used by the
  workbench smoke tests.
