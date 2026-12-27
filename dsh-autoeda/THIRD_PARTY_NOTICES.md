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
  KiCad (`https://github.com/KiCad/kicad-source-mirror`, GPL-3.0-or-later) as git submodules. No source
  files from either project are copied into `dsh-autoeda`; `kicad-cli` and the installed KiCad symbol
  libraries are invoked as external programs/data at runtime and are not redistributed here.
