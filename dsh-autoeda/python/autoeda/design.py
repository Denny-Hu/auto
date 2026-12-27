"""Design specification -> KiCad schematic synthesis.

A *design document* is a small JSON object that an LLM can write reliably::

    {
      "title": "LED indicator",
      "paper": "A4",
      "components": [
        {"reference": "J1", "lib_id": "Connector_Generic:Conn_01x02", "value": "PWR"},
        {"reference": "R1", "lib_id": "Device:R", "value": "1k",
         "footprint": "Resistor_SMD:R_0603_1608Metric"},
        {"reference": "D1", "lib_id": "Device:LED", "value": "Red",
         "footprint": "LED_SMD:LED_0603_1608Metric"}
      ],
      "nets": [
        {"name": "+3V3", "power": true, "connections": ["J1:1", "R1:1"]},
        {"name": "LED_A", "connections": ["R1:2", "D1:2"]},
        {"name": "GND", "power": true, "connections": ["J1:2", "D1:1"]}
      ]
    }

:func:`generate_schematic` turns that into a real ``.kicad_sch`` file: it looks
symbols up in the installed KiCad libraries, places every part on a grid, wires
each pin to a net label (or a power symbol for power rails) and adds one
``power:PWR_FLAG`` per power rail so that KiCad ERC accepts externally supplied
rails.  The output is a normal KiCad project that can be opened, edited and
exported with ``kicad-cli``.
"""
from __future__ import annotations

import datetime as _dt
import json
import math
import os
import re
import time
from typing import Any, Callable

from .schematic import PAPER_SIZES, Schematic, SchematicError, new_schematic_text
from .symbols import LibraryError, SymbolLibraries

__all__ = ["DesignError", "normalize_design", "generate_schematic", "PAPER_ORDER"]


class DesignError(ValueError):
    """Raised when a design document is invalid or cannot be realised."""


# ---- layout constants (millimetres, KiCad y grows downwards) ---------------------------
PAPER_ORDER = ("A5", "A4", "A3", "A2", "A1", "A0")
GRID = 50.8            # 2 inch pitch between auto-placed symbols
FIRST_COL_X = 38.1
FIRST_ROW_Y = 38.1
FLAG_X0 = 25.4
FLAG_GUTTER = 50.8     # keep-out strip at the bottom / right for flags and the title block
BOTTOM_RESERVED = 50.8

_REFERENCE_RE = re.compile(r"^[A-Za-z_#][A-Za-z0-9_]*$")


# ---- validation ------------------------------------------------------------------------
def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _text(value: Any, what: str, *, required: bool = False, allow_empty: bool = False) -> str | None:
    if value is None:
        if required:
            raise DesignError(f"{what} is required")
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        value = str(value)
    if not isinstance(value, str):
        raise DesignError(f"{what} must be a string")
    value = value.strip() if not allow_empty else value
    if not value and not allow_empty:
        if required:
            raise DesignError(f"{what} must not be empty")
        return None
    return value


def normalize_design(design: Any) -> dict[str, Any]:
    """Validate a raw design document and return a normalized copy.

    Raises :class:`DesignError` with a message naming the offending field.
    """
    if not isinstance(design, dict):
        raise DesignError("design must be a JSON object with 'components' and 'nets'")
    unknown = set(design) - {"title", "paper", "rev", "company", "date", "comments", "components", "nets"}
    if unknown:
        raise DesignError(f"unknown design field(s): {', '.join(sorted(unknown))}")

    paper_raw = _text(design.get("paper"), "design.paper")
    paper = (paper_raw or "A4").upper() if paper_raw else "A4"
    # Accept KiCad's canonical spellings for the US paper sizes as well.
    for name in PAPER_SIZES:
        if paper_raw and paper_raw.upper() == name.upper():
            paper = name
            break
    if paper not in PAPER_SIZES:
        raise DesignError(f"design.paper must be one of {', '.join(PAPER_ORDER)}; got '{paper_raw}'")

    comments = design.get("comments")
    if comments is not None:
        if not isinstance(comments, list) or not all(isinstance(c, str) for c in comments):
            raise DesignError("design.comments must be a list of strings")

    raw_components = design.get("components")
    if raw_components is None:
        raise DesignError("design.components is required (a list of {reference, lib_id, ...})")
    if not isinstance(raw_components, list):
        raise DesignError("design.components must be a list")
    if not raw_components:
        raise DesignError("design.components must contain at least one component")

    components: list[dict[str, Any]] = []
    seen_refs: set[str] = set()
    for index, raw in enumerate(raw_components):
        where = f"design.components[{index}]"
        if not isinstance(raw, dict):
            raise DesignError(f"{where} must be an object")
        unknown = set(raw) - {"reference", "lib_id", "value", "footprint", "position", "rotation", "mirror",
                              "dnp", "properties"}
        if unknown:
            raise DesignError(f"{where} has unknown field(s): {', '.join(sorted(unknown))}")
        lib_id = _text(raw.get("lib_id"), f"{where}.lib_id", required=True)
        if ":" not in lib_id:
            raise DesignError(f"{where}.lib_id must look like 'Library:Symbol', got '{lib_id}' "
                              "(use kicad_search_symbols to find valid ids)")
        reference = _text(raw.get("reference"), f"{where}.reference")
        if reference is not None:
            if not _REFERENCE_RE.match(reference):
                raise DesignError(f"{where}.reference '{reference}' is not a valid reference designator (letters, digits, '_')")
            if reference in seen_refs:
                raise DesignError(f"duplicate reference '{reference}' in design.components")
            seen_refs.add(reference)

        position = raw.get("position")
        if position is not None:
            if isinstance(position, dict):
                position = [position.get("x"), position.get("y")]
            if not isinstance(position, (list, tuple)) or len(position) != 2 or not all(_is_number(v) for v in position):
                raise DesignError(f"{where}.position must be [x, y] in millimetres")
            position = [float(position[0]), float(position[1])]

        rotation = raw.get("rotation", 0)
        if not _is_number(rotation):
            raise DesignError(f"{where}.rotation must be a number of degrees (0, 90, 180 or 270)")
        rotation = int(float(rotation)) % 360
        if rotation % 90 != 0:
            raise DesignError(f"{where}.rotation must be a multiple of 90 degrees, got {raw.get('rotation')!r}")

        mirror = raw.get("mirror")
        if mirror is not None and mirror not in ("x", "y"):
            raise DesignError(f"{where}.mirror must be 'x', 'y' or omitted")

        dnp = raw.get("dnp", False)
        if not isinstance(dnp, bool):
            raise DesignError(f"{where}.dnp must be true or false")

        properties = raw.get("properties")
        if properties is not None:
            if not isinstance(properties, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in properties.items()):
                raise DesignError(f"{where}.properties must be an object mapping property names to strings")

        components.append({
            "reference": reference,
            "lib_id": lib_id,
            "value": _text(raw.get("value"), f"{where}.value"),
            "footprint": _text(raw.get("footprint"), f"{where}.footprint"),
            "position": position,
            "rotation": rotation,
            "mirror": mirror,
            "dnp": dnp,
            "properties": dict(properties) if properties else None,
        })

    raw_nets = design.get("nets")
    if raw_nets is None:
        raw_nets = []
    if not isinstance(raw_nets, list):
        raise DesignError("design.nets must be a list")
    nets: list[dict[str, Any]] = []
    seen_nets: set[str] = set()
    for index, raw in enumerate(raw_nets):
        where = f"design.nets[{index}]"
        if not isinstance(raw, dict):
            raise DesignError(f"{where} must be an object")
        unknown = set(raw) - {"name", "connections", "power"}
        if unknown:
            raise DesignError(f"{where} has unknown field(s): {', '.join(sorted(unknown))}")
        name = _text(raw.get("name"), f"{where}.name", required=True)
        if any(ch.isspace() for ch in name):
            raise DesignError(f"{where}.name '{name}' must not contain whitespace")
        if name in seen_nets:
            raise DesignError(f"duplicate net '{name}' in design.nets (merge its connections into one entry)")
        seen_nets.add(name)
        power = raw.get("power")
        if power is not None and not isinstance(power, bool):
            raise DesignError(f"{where}.power must be true or false")
        connections = raw.get("connections")
        if not isinstance(connections, list) or not connections:
            raise DesignError(f"{where}.connections must be a non-empty list like ['R1:1', 'D1:2']")
        parsed: list[tuple[str, str]] = []
        for token in connections:
            if not isinstance(token, str):
                raise DesignError(f"{where}.connections entries must be strings like 'R1:1'")
            parsed.append(_split_connection(token, where))
        nets.append({"name": name, "power": power, "connections": parsed})

    return {
        "title": _text(design.get("title"), "design.title"),
        "paper": paper,
        "paper_explicit": paper_raw is not None,
        "rev": _text(design.get("rev"), "design.rev"),
        "company": _text(design.get("company"), "design.company"),
        "date": _text(design.get("date"), "design.date"),
        "comments": list(comments) if comments else None,
        "components": components,
        "nets": nets,
    }


def _split_connection(token: str, where: str) -> tuple[str, str]:
    text = token.strip()
    if ":" in text:
        ref, pin = text.split(":", 1)
    elif "." in text:
        ref, pin = text.rsplit(".", 1)
    else:
        raise DesignError(f"{where}: connection '{token}' must look like 'REFERENCE:PIN', e.g. 'R1:2'")
    ref, pin = ref.strip(), pin.strip()
    if not ref or not pin:
        raise DesignError(f"{where}: connection '{token}' must look like 'REFERENCE:PIN', e.g. 'R1:2'")
    return ref, pin


# ---- layout ----------------------------------------------------------------------------
def _grid_capacity(paper: str) -> tuple[int, int, float, float]:
    width, height = PAPER_SIZES[paper]
    cols = max(1, int((width - 2 * FIRST_COL_X) // GRID) + 1)
    bottom = height - BOTTOM_RESERVED
    rows = max(1, int((bottom - FIRST_ROW_Y) // GRID) + 1)
    return cols, rows, width, height


def _choose_paper(preferred: str, explicit: bool, auto_count: int) -> tuple[str, int, int]:
    """Return (paper, cols, rows) able to hold ``auto_count`` auto-placed parts.

    An explicitly requested paper is never changed: when the parts do not fit we
    raise instead.  The default A4 grows to the next larger sheet automatically.
    """
    cols, rows, _, _ = _grid_capacity(preferred)
    if auto_count <= cols * rows:
        return preferred, cols, rows
    if not explicit:
        for paper in PAPER_ORDER[PAPER_ORDER.index(preferred) + 1:]:
            cols, rows, _, _ = _grid_capacity(paper)
            if auto_count <= cols * rows:
                return paper, cols, rows
    raise DesignError(
        f"design has {auto_count} auto-placed components but the {preferred} grid ({cols} x {rows}) does not fit more than "
        f"{cols * rows} parts: give explicit 'position's to some parts to place them by hand, split the design into several "
        "schematics, or omit 'paper' so a larger sheet is chosen automatically"
    )


# ---- power symbols ---------------------------------------------------------------------
def _power_symbol_names(libraries: SymbolLibraries) -> set[str]:
    names: set[str] = set()
    path = libraries.libraries().get("power")
    if not path:
        return names
    try:
        with open(path, encoding="utf-8") as fh:
            from .sexpr import parse as _parse
            root = _parse(fh.read()).root
    except Exception:  # pragma: no cover - unreadable library: behave as if absent
        return names
    for sym in root.lists("symbol"):
        name = sym.value(0)
        if name:
            names.add(name)
    return names


# ---- generation ------------------------------------------------------------------------
_STAGE_TOTAL = 4


def _stage_timestamp() -> str:
    return _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _write_project_file(project_path: str) -> None:
    if os.path.isfile(project_path):
        return
    with open(project_path, "w", encoding="utf-8") as fh:
        json.dump({"meta": {"filename": os.path.basename(project_path), "version": 3}}, fh, indent=2)
        fh.write("\n")


def generate_schematic(design: Any, output_path: str, *, workdir: str | None = None,
                       libraries: SymbolLibraries | None = None,
                       on_stage: Callable[[dict[str, Any]], None] | None = None,
                       save_stages: bool = False, stage_delay_ms: int = 0,
                       refresh_callback: Callable[[str], dict[str, Any]] | None = None) -> dict[str, Any]:
    """Create ``output_path`` (a ``.kicad_sch`` file plus its ``.kicad_pro``) from ``design``.

    By default the schematic is saved once at the end.  When progressive output is
    requested (``save_stages``, ``on_stage`` or ``refresh_callback``), four complete,
    re-parseable snapshots are atomically written: ``design_loaded``,
    ``symbols_placed``, ``nets_connected`` and ``power_flags_added``.  Each stage
    invokes ``refresh_callback`` (if supplied), emits a structured stage event and
    may pause for ``stage_delay_ms`` so an attached KiCad window stays visibly on
    that snapshot before the next one is written.

    The function never runs ERC itself; callers (CLI / DSH tool) verify with
    ``KiCadCli.erc`` afterwards.
    """
    if isinstance(stage_delay_ms, bool) or not isinstance(stage_delay_ms, int):
        raise DesignError("stage_delay_ms must be an integer")
    if stage_delay_ms < 0 or stage_delay_ms > 60_000:
        raise DesignError("stage_delay_ms must be between 0 and 60000")
    if refresh_callback is not None and not callable(refresh_callback):
        raise DesignError("refresh_callback must be callable")
    if on_stage is not None and not callable(on_stage):
        raise DesignError("on_stage must be callable")

    spec = normalize_design(design)
    output_path = os.path.abspath(output_path)
    directory = os.path.dirname(output_path)
    os.makedirs(directory, exist_ok=True)
    libs = libraries or SymbolLibraries(project_dir=directory)
    power_names = _power_symbol_names(libs)

    components = spec["components"]
    nets = spec["nets"]

    # 1. Validate references and pin claims before anything touches the disk.
    known_refs = {c["reference"] for c in components if c["reference"]}
    claimed: dict[str, str] = {}
    for net in nets:
        for ref, pin in net["connections"]:
            if ref not in known_refs:
                raise DesignError(
                    f"net '{net['name']}' connects {ref}:{pin}, but no component with reference '{ref}' is declared "
                    f"(declared: {', '.join(sorted(known_refs)) or 'none'})")
            key = f"{ref}:{pin}"
            if key in claimed and claimed[key] != net["name"]:
                raise DesignError(f"pin {key} is listed in two nets ('{claimed[key]}' and '{net['name']}'); "
                                  "a pin can only belong to one net")
            claimed[key] = net["name"]

    power_nets: list[str] = []
    for net in nets:
        name = net["name"]
        if net["power"] is True:
            lib_id = name if ":" in name else f"power:{name}"
            try:
                libs.get(lib_id)
            except LibraryError as exc:
                raise DesignError(
                    f"net '{name}' is marked power:true but KiCad has no power symbol '{lib_id}' ({exc}). "
                    "Rename it to a standard rail (e.g. +3V3, +5V, GND, VCC) or set power:false to use a plain net label."
                ) from exc
            power_nets.append(lib_id)
        elif net["power"] is None and name in power_names and name not in ("PWR_FLAG", "PWR_FLAG2"):
            power_nets.append(f"power:{name}")
        elif net["power"] is None and ":" in name and name.split(":", 1)[0] == "power":
            try:
                libs.get(name)
            except LibraryError as exc:
                raise DesignError(f"net '{name}' refers to a missing power symbol: {exc}") from exc
            power_nets.append(name)

    # 2. Choose the sheet size and place components on a grid.
    auto_components = [c for c in components if c["position"] is None]
    paper, cols, rows = _choose_paper(spec["paper"], spec["paper_explicit"], len(auto_components))
    _, _, page_w, page_h = _grid_capacity(paper)

    placements: list[dict[str, Any]] = []
    auto_index = 0
    rows_used = 0
    for comp in components:
        if comp["position"] is not None:
            x, y = comp["position"]
            placed_by = "explicit"
        else:
            col, row = auto_index % cols, auto_index // cols
            x = FIRST_COL_X + col * GRID
            y = FIRST_ROW_Y + row * GRID
            auto_index += 1
            rows_used = max(rows_used, row + 1)
            placed_by = "grid"
        placements.append({"reference": comp["reference"], "x": x, "y": y, "placed_by": placed_by})

    # 3. Build the schematic.
    text = new_schematic_text(paper=paper)
    sch = Schematic(output_path, text=text, libraries=libs)
    try:
        sch.set_page(paper=paper, title=spec["title"], date=spec["date"] or _dt.date.today().isoformat(),
                     rev=spec["rev"], company=spec["company"], comments=spec["comments"])
    except SchematicError as exc:  # pragma: no cover - defensive
        raise DesignError(f"could not set page/title block: {exc}") from exc

    project_path = os.path.splitext(output_path)[0] + ".kicad_pro"
    progressive = bool(save_stages or on_stage is not None or refresh_callback is not None)
    stages: list[dict[str, Any]] = []
    last_saved = output_path
    last_summary: dict[str, Any] | None = None
    started = time.monotonic()

    def rel(p: str) -> str:
        if not workdir:
            return p
        return os.path.relpath(p, os.path.abspath(workdir)).replace("\\", "/")

    def persist_stage(name: str, index: int) -> None:
        """Atomically publish a complete snapshot and notify observers."""
        nonlocal last_saved, last_summary
        if not progressive and index != _STAGE_TOTAL:
            return  # classic mode: keep every intermediate state in memory, save once at the end
        saved_path = sch.save()
        _write_project_file(project_path)
        # Re-parse from disk: a stage only counts as published when KiCad's format is valid.
        published = Schematic(saved_path, libraries=libs)
        summary = published.summary(include_components=True, include_wiring=False)
        last_saved = saved_path
        last_summary = summary
        if not progressive:
            return
        refresh: dict[str, Any]
        if refresh_callback is None:
            refresh = {"status": "disabled", "refreshed": False, "message": "KiCad GUI refresh was not requested for this run"}
        else:
            try:
                refresh = refresh_callback(saved_path)
                if not isinstance(refresh, dict):
                    refresh = {"status": "failed", "refreshed": False, "message": "refresh callback returned a non-object result"}
            except Exception as exc:  # A GUI failure must not invalidate an already published schematic.
                refresh = {"status": "failed", "refreshed": False, "message": f"refresh callback raised: {exc}"}
        event = {
            "event": "stage",
            "name": name,
            "index": index,
            "total": _STAGE_TOTAL,
            "schematic": rel(saved_path),
            "file_size": os.path.getsize(saved_path),
            "counts": summary["counts"],
            "power_nets": list(summary.get("power_nets", [])),
            "refresh": refresh,
            "elapsed_ms": round((time.monotonic() - started) * 1000.0, 1),
            "timestamp": _stage_timestamp(),
        }
        stages.append(event)
        if on_stage is not None:
            on_stage(event)
        if stage_delay_ms:
            time.sleep(stage_delay_ms / 1000.0)

    # Snapshot 1: empty sheet with title block and page settings.
    persist_stage("design_loaded", 1)

    # Snapshot 2: all schematic symbols placed on the grid (no net labels yet).
    for comp, place in zip(components, placements):
        try:
            added = sch.add_symbol(
                comp["lib_id"], place["x"], place["y"], reference=comp["reference"], value=comp["value"],
                rotation=comp["rotation"], mirror=comp["mirror"], footprint=comp["footprint"],
                properties=comp["properties"], dnp=comp["dnp"],
            )
        except LibraryError as exc:
            raise DesignError(f"component {comp['reference'] or comp['lib_id']}: {exc} "
                              "(use kicad_search_symbols to list valid Library:Symbol ids)") from exc
        except SchematicError as exc:
            raise DesignError(f"component {comp['reference'] or comp['lib_id']}: {exc}") from exc
        place["reference"] = added["reference"]
        place["value"] = added["value"]
        place["at"] = added["at"]
    persist_stage("symbols_placed", 2)

    # 4. Wire every declared connection to its net.
    connected: dict[str, list[str]] = {}
    for net in nets:
        name = net["name"]
        lib_id = name if ":" in name else f"power:{name}"
        is_power = lib_id in power_nets
        done: list[str] = []
        for ref, pin in net["connections"]:
            try:
                if is_power:
                    sch.connect_pin_to_net(ref, pin, lib_id, kind="power")
                else:
                    sch.connect_pin_to_net(ref, pin, name)
            except (SchematicError, LibraryError) as exc:
                raise DesignError(f"net '{name}', connection {ref}:{pin}: {exc}") from exc
            entry = f"{ref}:{pin}"
            if entry not in done:
                done.append(entry)
        connected[name] = done
    persist_stage("nets_connected", 3)

    # 5. One PWR_FLAG per power rail so ERC sees a driver for externally supplied power.
    flags: list[dict[str, str]] = []
    if power_nets and "PWR_FLAG" in power_names:
        flag_y = page_h - BOTTOM_RESERVED
        for index, lib_id in enumerate(power_nets):
            col = index % cols
            row = index // cols
            fx = FLAG_X0 + col * GRID
            fy = flag_y - row * 25.4
            if fy < FIRST_ROW_Y:
                raise DesignError("too many power nets to auto-place PWR_FLAG symbols; "
                                  "reduce the number of power rails or split the design")
            try:
                flag = sch.add_symbol("power:PWR_FLAG", fx, fy)
                sch.connect_pin_to_net(flag["reference"], "1", lib_id, kind="power")
            except (SchematicError, LibraryError) as exc:
                raise DesignError(f"could not add PWR_FLAG for power net '{lib_id}': {exc}") from exc
            flags.append({"reference": flag["reference"], "net": lib_id.split(":", 1)[1] if lib_id.startswith("power:") else lib_id})

    # Snapshot 4: final complete schematic (including PWR_FLAGs and project file).
    # In non-progressive mode this is the only snapshot written to disk.
    persist_stage("power_flags_added", 4)
    assert last_summary is not None
    summary = last_summary

    result: dict[str, Any] = {
        "schematic": rel(last_saved),
        "project": rel(project_path),
        "absolute_schematic": last_saved,
        "paper": paper,
        "title": spec["title"],
        "components": [
            {"reference": p["reference"], "lib_id": c["lib_id"], "value": p.get("value", c["value"]),
             "footprint": c["footprint"] or "", "at": p["at"]}
            for c, p in zip(components, placements)
        ],
        "placements": [{"reference": p["reference"], "x": p["x"], "y": p["y"], "placed_by": p["placed_by"]} for p in placements],
        "nets": [{"name": n["name"], "connections": connected[n["name"]], "power": (n["name"] if ":" in n["name"] else f"power:{n['name']}") in power_nets} for n in nets],
        "power_flags": flags,
        "counts": summary["counts"],
        "power_nets": summary["power_nets"],
    }
    if progressive:
        result["stages"] = stages
        result["stage_delay_ms"] = stage_delay_ms
    return result
