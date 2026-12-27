"""Command line / JSON-RPC-ish sidecar for the DSH <-> KiCad bridge.

Usage (from the ``dsh-autoeda/python`` directory, or with it on PYTHONPATH)::

    python -m autoeda <action>  < request.json  > response.json

Every action reads one JSON object from stdin and writes exactly one JSON
object to stdout::

    {"ok": true,  "result": {...}}
    {"ok": false, "error": {"type": "...", "message": "..."}}

Exit status is 0 for ``ok: true`` and 1 otherwise.  ``actions`` are:

==================  ===========================================================================
action              request fields
==================  ===========================================================================
doctor              (none)
search_symbols      query, library?, limit?
generate            design, output?, verify? (default true)
validate            schematic, severity? ("all" | "error" | "warning")
export              schematic, output_dir?, formats?
==================  ===========================================================================
"""
from __future__ import annotations

import json
import os
import platform
import sys
import traceback
from typing import Any

from . import __version__
from .design import DesignError, generate_schematic
from .kicad_cli import KiCadCli, KiCadCliError, install_hint, parse_netlist_xml
from .schematic import Schematic, SchematicError
from .symbols import LibraryError, SymbolLibraries, default_symbol_dirs

ACTIONS = ("doctor", "search_symbols", "generate", "validate", "export")
EXPORT_FORMATS = ("svg", "pdf", "netlist_xml", "netlist_sexpr", "bom", "erc", "svg_bw")


class RequestError(ValueError):
    """The request JSON itself is malformed (bad action, missing field, path outside workdir)."""


# ---- plumbing --------------------------------------------------------------------------
def _emit(payload: dict[str, Any]) -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:  # pragma: no cover
        pass
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def ok(result: Any) -> int:
    _emit({"ok": True, "result": result})
    return 0


def fail(kind: str, message: str, **extra: Any) -> int:
    _emit({"ok": False, "error": {"type": kind, "message": message, **extra}})
    return 1


def _workdir(args: dict[str, Any]) -> str:
    raw = args.get("workdir")
    if raw is None:
        return os.path.abspath(os.getcwd())
    if not isinstance(raw, str) or not raw.strip():
        raise RequestError("workdir must be a non-empty path string")
    path = os.path.abspath(raw)
    if not os.path.isdir(path):
        raise RequestError(f"workdir does not exist or is not a directory: {path}")
    return path


def _inside(workdir: str, value: Any, what: str) -> str:
    """Resolve ``value`` relative to ``workdir`` and refuse to escape it."""
    if not isinstance(value, str) or not value.strip():
        raise RequestError(f"{what} must be a non-empty path string")
    root = os.path.realpath(workdir)
    target = os.path.realpath(value if os.path.isabs(value) else os.path.join(root, value))
    try:
        common = os.path.commonpath([root, target])
    except ValueError:  # different drives on Windows
        common = ""
    if common != root:
        raise RequestError(f"{what} '{value}' resolves outside the working directory ({root}); use a path inside it")
    if target == root:
        raise RequestError(f"{what} must name a file or sub-directory, not the working directory itself")
    return target


def _rel(workdir: str, path: str) -> str:
    try:
        return os.path.relpath(path, workdir).replace("\\", "/")
    except ValueError:  # different drives
        return path


def _string(args: dict[str, Any], key: str, *, required: bool = False) -> str | None:
    value = args.get(key)
    if value is None:
        if required:
            raise RequestError(f"{key} is required")
        return None
    if not isinstance(value, str) or not value.strip():
        raise RequestError(f"{key} must be a non-empty string")
    return value.strip()


def _int(args: dict[str, Any], key: str, default: int, low: int, high: int) -> int:
    value = args.get(key, default)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise RequestError(f"{key} must be an integer")
    return max(low, min(high, value))


# ---- actions ---------------------------------------------------------------------------
def action_doctor(args: dict[str, Any]) -> dict[str, Any]:
    cli = KiCadCli(os.environ.get("AUTOEDA_KICAD_CLI") or None)
    libs = SymbolLibraries()
    available_libs = sorted(libs.libraries())
    return {
        "autoeda_version": __version__,
        "python": {"version": platform.python_version(), "executable": sys.executable, "platform": platform.platform()},
        "kicad_cli": {
            "available": cli.available,
            "version": cli.version_or_none(),
            "argv": cli.argv,
            "source": cli.source,
            "problems": cli.problems,
            "install_hint": install_hint(),
        },
        "symbol_libraries": {
            "count": len(available_libs),
            "directories": default_symbol_dirs(),
            "sample": available_libs[:12],
        },
    }


def action_search_symbols(args: dict[str, Any]) -> dict[str, Any]:
    query = _string(args, "query", required=True)
    library = _string(args, "library")
    limit = _int(args, "limit", 15, 1, 100)
    libs = SymbolLibraries(_workdir(args))
    results = libs.search(query, limit=limit, library=library)
    return {"query": query, "library": library, "count": len(results), "results": results}


def action_generate(args: dict[str, Any]) -> dict[str, Any]:
    workdir = _workdir(args)
    design = args.get("design")
    if design is None:
        raise RequestError("design is required (an object with 'components' and 'nets')")
    output = _string(args, "output") or "autoeda-out/schematic.kicad_sch"
    if not output.lower().endswith(".kicad_sch"):
        output = output.rstrip("/\\") + ".kicad_sch"
    target = _inside(workdir, output, "output")
    result = generate_schematic(design, target, workdir=workdir)
    verify = args.get("verify", True)
    if verify:
        cli = KiCadCli(os.environ.get("AUTOEDA_KICAD_CLI") or None)
        if cli.available:
            erc = cli.erc(result["absolute_schematic"])
            result["erc"] = _erc_digest(erc)
            result["erc_passed"] = bool(erc["passed"])
            if not erc["passed"]:
                result["hint"] = ("ERC reported errors. Inspect erc.violations, fix the design (unconnected pins, "
                                  "conflicting nets, missing power flags) and regenerate.")
        else:
            result["erc"] = None
            result["erc_passed"] = None
            result["erc_skipped"] = "kicad-cli was not found; generated files were not verified with ERC"
    return result


def _erc_digest(report: dict[str, Any]) -> dict[str, Any]:
    violations = [
        {"severity": v.get("severity"), "type": v.get("type"), "description": v.get("description"),
         "items": [i.get("description") for i in v.get("items", [])]}
        for v in report.get("violations", []) if not v.get("excluded")
    ]
    return {
        "passed": report.get("passed"),
        "counts": report.get("counts"),
        "by_type": report.get("by_type"),
        "violations": violations[:50],
        "truncated": len(violations) > 50,
        "kicad_version": report.get("kicad_version"),
    }


def action_validate(args: dict[str, Any]) -> dict[str, Any]:
    workdir = _workdir(args)
    target = _inside(workdir, _string(args, "schematic", required=True), "schematic")
    if not os.path.isfile(target):
        raise RequestError(f"schematic not found: {target}")
    severity = args.get("severity", "all")
    if severity not in ("all", "error", "warning"):
        raise RequestError("severity must be 'all', 'error' or 'warning'")
    cli = KiCadCli(os.environ.get("AUTOEDA_KICAD_CLI") or None)
    erc = cli.erc(target, severity=severity)
    digest = _erc_digest(erc)
    netlist: dict[str, Any] = {"components": [], "nets": []}
    netlist_error: str | None = None
    try:
        raw = cli.netlist(target)
        netlist = {
            "components": [{"reference": c.get("reference"), "value": c.get("value"), "footprint": c.get("footprint")}
                           for c in raw.get("components", [])],
            "nets": [{"name": n.get("name"), "nodes": [f"{x.get('ref')}.{x.get('pin')}" for x in n.get("nodes", [])]}
                     for n in raw.get("nets", [])],
        }
    except KiCadCliError as exc:
        netlist_error = str(exc)
    out: dict[str, Any] = {
        "schematic": _rel(workdir, target),
        "passed": bool(erc.get("passed")),
        "erc": digest,
        "netlist": netlist,
    }
    if netlist_error:
        out["netlist_error"] = netlist_error
    return out


def action_export(args: dict[str, Any]) -> dict[str, Any]:
    workdir = _workdir(args)
    target = _inside(workdir, _string(args, "schematic", required=True), "schematic")
    if not os.path.isfile(target):
        raise RequestError(f"schematic not found: {target}")
    out_dir = _inside(workdir, _string(args, "output_dir") or "autoeda-out/exports", "output_dir")
    formats = args.get("formats") or ["svg", "pdf", "netlist_xml"]
    if not isinstance(formats, list) or not all(isinstance(f, str) for f in formats):
        raise RequestError("formats must be a list of strings")
    bad = [f for f in formats if f not in EXPORT_FORMATS]
    if bad:
        raise RequestError(f"unknown format(s): {', '.join(bad)}; supported: {', '.join(EXPORT_FORMATS)}")
    os.makedirs(out_dir, exist_ok=True)
    stem = os.path.splitext(os.path.basename(target))[0]
    cli = KiCadCli(os.environ.get("AUTOEDA_KICAD_CLI") or None)
    files: dict[str, Any] = {}
    for fmt in formats:
        if fmt in ("svg", "svg_bw"):
            svg_dir = out_dir if fmt == "svg" else os.path.join(out_dir, "svg_bw")
            produced = cli.export_sch_svg(target, svg_dir, black_and_white=(fmt == "svg_bw"))
            files[fmt] = [_rel(workdir, p) for p in produced]
        elif fmt == "pdf":
            out = os.path.join(out_dir, stem + ".pdf")
            cli.export_pdf(target, out)
            files[fmt] = _rel(workdir, out)
        elif fmt == "netlist_xml":
            out = os.path.join(out_dir, stem + ".xml")
            cli.export_netlist_file(target, out, fmt="kicadxml")
            with open(out, encoding="utf-8") as fh:
                parsed = parse_netlist_xml(fh.read())
            files[fmt] = {"path": _rel(workdir, out), "nets": len(parsed.get("nets", [])), "components": len(parsed.get("components", []))}
        elif fmt == "netlist_sexpr":
            out = os.path.join(out_dir, stem + ".net")
            cli.export_netlist_file(target, out, fmt="kicadsexpr")
            files[fmt] = _rel(workdir, out)
        elif fmt == "bom":
            out = os.path.join(out_dir, stem + "-bom.csv")
            bom = cli.bom(target, output=out)
            files[fmt] = {"path": _rel(workdir, out), "rows": len(bom.get("rows", []))}
        elif fmt == "erc":
            out = os.path.join(out_dir, stem + "-erc.json")
            report = cli.erc(target)
            with open(out, "w", encoding="utf-8") as fh:
                json.dump(report, fh, indent=2, ensure_ascii=False)
                fh.write("\n")
            files[fmt] = {"path": _rel(workdir, out), "passed": report.get("passed"), "counts": report.get("counts")}
    return {"schematic": _rel(workdir, target), "output_dir": _rel(workdir, out_dir), "files": files}


HANDLERS = {
    "doctor": action_doctor,
    "search_symbols": action_search_symbols,
    "generate": action_generate,
    "validate": action_validate,
    "export": action_export,
}


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] in ("--version", "-V", "version"):
        return ok({"version": __version__})
    if not argv or argv[0] in ("--help", "-h", "help"):
        return ok({"usage": "python -m autoeda <action>  (JSON request on stdin)",
                   "actions": list(ACTIONS), "export_formats": list(EXPORT_FORMATS)})
    action = argv[0]
    if action not in HANDLERS:
        return fail("invalid_request", f"unknown action '{action}'; expected one of: {', '.join(ACTIONS)}")
    raw = ""
    try:
        if sys.stdin is not None:
            try:
                sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
            except Exception:  # pragma: no cover - already detached / reconfigured
                pass
            raw = sys.stdin.read()
    except Exception:  # pragma: no cover
        raw = ""
    args: Any = {}
    if raw.strip():
        try:
            args = json.loads(raw)
        except json.JSONDecodeError as exc:
            return fail("invalid_request", f"request body is not valid JSON: {exc}")
    if not isinstance(args, dict):
        return fail("invalid_request", "request body must be a JSON object")
    try:
        return ok(HANDLERS[action](args))
    except RequestError as exc:
        return fail("invalid_request", str(exc))
    except DesignError as exc:
        return fail("design_error", str(exc))
    except LibraryError as exc:
        return fail("library_error", str(exc))
    except KiCadCliError as exc:
        return fail("kicad_error", str(exc))
    except SchematicError as exc:
        return fail("schematic_error", str(exc))
    except Exception as exc:  # pragma: no cover - last resort, keep the protocol intact
        return fail("internal_error", f"{type(exc).__name__}: {exc}", traceback=traceback.format_exc(limit=8))


if __name__ == "__main__":
    raise SystemExit(main())
