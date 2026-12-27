"""Tests for the autoeda KiCad sidecar and the design -> schematic generator.

Run from the repository root:  python -m pytest dsh-autoeda/tests -q
Tests that need KiCad itself are skipped automatically when kicad-cli is not installed.
"""
from __future__ import annotations

import copy
import json
import os
import pathlib
import subprocess
import sys

import pytest

HERE = pathlib.Path(__file__).resolve().parent
PYTHON_DIR = HERE.parent / "python"
EXAMPLE_PATH = HERE.parent / "examples" / "led_3v3.json"
sys.path.insert(0, str(PYTHON_DIR))

from autoeda import DesignError, KiCadCli, Schematic, generate_schematic, normalize_design  # noqa: E402
from autoeda.cli import main as cli_main  # noqa: E402

with open(EXAMPLE_PATH, encoding="utf-8") as fh:
    LED_DESIGN = json.load(fh)

CLI = KiCadCli()
needs_kicad = pytest.mark.skipif(not CLI.available, reason="kicad-cli is not installed")


def write_design(tmp_path, design, name="led.kicad_sch"):
    return generate_schematic(design, str(tmp_path / name), workdir=str(tmp_path))


def cli(action, payload, cwd=None):
    env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
    proc = subprocess.run([sys.executable, "-m", "autoeda", action], input=json.dumps(payload), capture_output=True,
                          text=True, encoding="utf-8", cwd=str(cwd or PYTHON_DIR), env=env, timeout=300)
    lines = [line for line in proc.stdout.splitlines() if line.strip()]
    assert len(lines) == 1, f"expected exactly one JSON line on stdout, got: {proc.stdout!r} / stderr {proc.stderr!r}"
    return proc.returncode, json.loads(lines[0])


# ---- design validation -------------------------------------------------------------------
def test_normalize_accepts_the_example_design():
    spec = normalize_design(LED_DESIGN)
    assert spec["paper"] == "A4"
    assert spec["paper_explicit"] is True
    assert [c["reference"] for c in spec["components"]] == ["J1", "R1", "D1"]
    assert spec["nets"][0]["connections"] == [("J1", "1"), ("R1", "1")]
    assert spec["nets"][1]["power"] is None  # LED_A is auto-detected as a plain label


@pytest.mark.parametrize("mutate, message", [
    (lambda d: d.update(nonsense=1), "unknown design field"),
    (lambda d: d.update(components=[]), "at least one component"),
    (lambda d: d.pop("components"), "design.components is required"),
    (lambda d: d.update(paper="A9"), "design.paper must be one of"),
    (lambda d: d["components"][0].update(lib_id="Device"), "must look like 'Library:Symbol'"),
    (lambda d: d["components"][2].update(reference="R1"), "duplicate reference 'R1'"),
    (lambda d: d["components"][1].update(rotation=45), "multiple of 90"),
    (lambda d: d["components"][1].update(colour="red"), "unknown field"),
    (lambda d: d["nets"].append({"name": "GND", "connections": ["J1:2"]}), "duplicate net 'GND'"),
    (lambda d: d["nets"][1].update(connections=[]), "non-empty list"),
    (lambda d: d["nets"][1].update(connections=["R1-2"]), "must look like 'REFERENCE:PIN'"),
    (lambda d: d["nets"][1].update(name="has space"), "must not contain whitespace"),
])
def test_normalize_rejects_invalid_documents(mutate, message):
    design = copy.deepcopy(LED_DESIGN)
    mutate(design)
    with pytest.raises(DesignError, match=message):
        normalize_design(design)


# ---- generation --------------------------------------------------------------------------
@needs_kicad
def test_generated_led_schematic_passes_erc_and_matches_netlist(tmp_path):
    result = write_design(tmp_path, LED_DESIGN)

    assert result["schematic"] == "led.kicad_sch"
    assert result["project"] == "led.kicad_pro"
    assert (tmp_path / "led.kicad_sch").is_file()
    assert (tmp_path / "led.kicad_pro").is_file()
    assert result["paper"] == "A4"
    assert [flag["net"] for flag in result["power_flags"]] == ["+3V3", "GND"]
    assert result["counts"]["symbols"] == 3
    assert result["counts"]["labels"] == 2  # LED_A label on R1.2 and on D1.2

    erc = CLI.erc(result["absolute_schematic"])
    assert erc["passed"] is True, erc["violations"]
    assert erc["counts"] == {"error": 0, "warning": 0, "exclusion": 0, "total": 0}

    netlist = CLI.netlist(result["absolute_schematic"])
    nets = {net["name"]: sorted(f"{n['ref']}.{n['pin']}" for n in net["nodes"]) for net in netlist["nets"]}
    assert nets == {"+3V3": ["J1.1", "R1.1"], "/LED_A": ["D1.2", "R1.2"], "GND": ["D1.1", "J1.2"]}
    comps = {c["reference"]: (c["value"], c["footprint"]) for c in netlist["components"]}
    assert comps["R1"] == ("1k", "Resistor_SMD:R_0603_1608Metric")
    assert comps["D1"] == ("Red", "LED_SMD:LED_0603_1608Metric")


@needs_kicad
def test_power_rails_are_autodetected_without_the_power_flag(tmp_path):
    design = copy.deepcopy(LED_DESIGN)
    for net in design["nets"]:
        net.pop("power", None)  # rely on +3V3 / GND being standard power symbols
    result = write_design(tmp_path, design, "auto_power.kicad_sch")
    assert [flag["net"] for flag in result["power_flags"]] == ["+3V3", "GND"]
    assert all(net["power"] for net in result["nets"] if net["name"] in ("+3V3", "GND"))
    assert CLI.erc(result["absolute_schematic"])["passed"] is True


def test_explicit_position_rotation_and_auto_reference(tmp_path):
    design = {
        "title": "Manual placement",
        "components": [
            {"lib_id": "Device:R", "value": "10k", "position": [101.6, 76.2], "rotation": 90},
            {"reference": "R2", "lib_id": "Device:R", "value": "4k7"},
        ],
        "nets": [],
    }
    result = generate_schematic(design, str(tmp_path / "manual.kicad_sch"), workdir=str(tmp_path))
    assert result["components"][0]["reference"] == "R1"  # auto-numbered from the library prefix
    assert result["components"][0]["at"] == [101.6, 76.2, 90]
    assert result["placements"][0] == {"reference": "R1", "x": 101.6, "y": 76.2, "placed_by": "explicit"}
    assert result["placements"][1]["placed_by"] == "grid"
    sch = Schematic(str(tmp_path / "manual.kicad_sch"))
    assert sch.find_symbol("R1").at == (101.6, 76.2, 90.0)


def test_auto_layout_grows_the_paper_but_explicit_paper_is_respected(tmp_path):
    comps = [{"reference": f"R{i}", "lib_id": "Device:R", "value": "1k"} for i in range(1, 17)]
    nets = [{"name": f"N{i}", "connections": [f"R{i}:1"]} for i in range(1, 17)]
    auto = {"title": "16 resistors", "components": comps, "nets": nets}
    result = generate_schematic(auto, str(tmp_path / "big.kicad_sch"), workdir=str(tmp_path))
    assert result["paper"] == "A3"  # A4 grid holds 15 parts, so the designer switched to A3
    assert result["counts"]["symbols"] == 16

    explicit = dict(auto, title="too big for A4", paper="A4")
    with pytest.raises(DesignError, match="does not fit|holds 15"):
        generate_schematic(explicit, str(tmp_path / "overflow.kicad_sch"), workdir=str(tmp_path))
    assert not (tmp_path / "overflow.kicad_sch").exists()


@pytest.mark.parametrize("mutate, message", [
    (lambda d: d["components"][1].update(lib_id="Device:NotARealPart"), "NotARealPart"),
    (lambda d: d["components"][1].update(lib_id="NoSuchLibrary:R"), "symbol library 'NoSuchLibrary' not found"),
    (lambda d: d["nets"][1].update(connections=["R1:9", "D1:2"]), "R1 has no pin '9'"),
    (lambda d: d["nets"][1].update(connections=["R1:2", "U7:1"]), "no component with reference 'U7'"),
    (lambda d: d["nets"].append({"name": "EXTRA", "connections": ["R1:2"]}), "pin R1:2 is listed in two nets"),
    (lambda d: d["nets"][1].update(name="NOT_A_RAIL", power=True), "no power symbol"),
])
def test_generation_reports_design_errors_and_writes_nothing(tmp_path, mutate, message):
    design = copy.deepcopy(LED_DESIGN)
    mutate(design)
    with pytest.raises(DesignError, match=message):
        generate_schematic(design, str(tmp_path / "bad.kicad_sch"), workdir=str(tmp_path))
    assert not (tmp_path / "bad.kicad_sch").exists()


# ---- exports -----------------------------------------------------------------------------
@needs_kicad
def test_exports_produce_real_files(tmp_path):
    result = write_design(tmp_path, LED_DESIGN)
    sch = result["absolute_schematic"]
    out = tmp_path / "exports"
    svg = CLI.export_sch_svg(sch, str(out))
    assert svg and pathlib.Path(svg[0]).stat().st_size > 1000
    pdf = CLI.export_pdf(sch, str(out / "led.pdf"))
    assert pathlib.Path(pdf).read_bytes()[:5] == b"%PDF-"
    xml = CLI.export_netlist_file(sch, str(out / "led.xml"), fmt="kicadxml")
    xml_text = pathlib.Path(xml).read_text(encoding="utf-8")
    assert "<nets>" in xml_text and 'ref="D1"' in xml_text
    parsed = CLI.netlist(sch)
    assert len(parsed["nets"]) == 3
    bom = CLI.bom(sch, output=str(out / "led-bom.csv"))
    assert len(bom["rows"]) == 3
    assert "R1" in json.dumps(bom["rows"]) and "1k" in json.dumps(bom["rows"])


# ---- CLI protocol ------------------------------------------------------------------------
def test_cli_protocol_round_trip(tmp_path):
    code, body = cli("doctor", {})
    assert code == 0 and body["ok"] is True
    assert body["result"]["kicad_cli"]["available"] is CLI.available

    code, body = cli("search_symbols", {"workdir": str(tmp_path), "query": "LED", "library": "Device", "limit": 5})
    assert code == 0 and body["ok"] is True
    assert any(hit["lib_id"] == "Device:LED" for hit in body["result"]["results"])

    code, body = cli("generate", {"workdir": str(tmp_path), "design": LED_DESIGN, "output": "cli/led.kicad_sch"})
    assert code == 0, body
    assert body["ok"] is True
    assert body["result"]["schematic"] == "cli/led.kicad_sch"
    assert (tmp_path / "cli" / "led.kicad_sch").is_file()
    if CLI.available:
        assert body["result"]["erc_passed"] is True

    code, body = cli("validate", {"workdir": str(tmp_path), "schematic": "cli/led.kicad_sch"})
    assert code == 0 and body["ok"] is True
    assert body["result"]["passed"] is True
    assert {net["name"] for net in body["result"]["netlist"]["nets"]} == {"+3V3", "/LED_A", "GND"}

    code, body = cli("export", {"workdir": str(tmp_path), "schematic": "cli/led.kicad_sch",
                                "output_dir": "cli/exports", "formats": ["svg", "netlist_xml"]})
    assert code == 0 and body["ok"] is True
    assert (tmp_path / "cli" / "exports" / "led.xml").is_file()


def test_cli_error_envelopes(tmp_path):
    code, body = cli("generate", {"workdir": str(tmp_path), "design": LED_DESIGN, "output": "../escape.kicad_sch"})
    assert code == 1 and body["ok"] is False
    assert body["error"]["type"] == "invalid_request"
    assert "outside the working directory" in body["error"]["message"]
    assert not (tmp_path.parent / "escape.kicad_sch").exists()

    code, body = cli("validate", {"workdir": str(tmp_path), "schematic": "missing.kicad_sch"})
    assert code == 1 and body["error"]["type"] == "invalid_request"

    code, body = cli("export", {"workdir": str(tmp_path), "schematic": "x.kicad_sch", "formats": ["stl"]})
    assert code == 1 and body["ok"] is False

    proc = subprocess.run([sys.executable, "-m", "autoeda", "bogus"], input="{}", capture_output=True, text=True,
                          encoding="utf-8", cwd=str(PYTHON_DIR), timeout=120)
    assert proc.returncode == 1
    assert json.loads(proc.stdout)["error"]["type"] == "invalid_request"

    proc = subprocess.run([sys.executable, "-m", "autoeda", "doctor"], input="{not json", capture_output=True, text=True,
                          encoding="utf-8", cwd=str(PYTHON_DIR), timeout=120)
    assert proc.returncode == 1
    assert json.loads(proc.stdout)["error"]["type"] == "invalid_request"

    code, body = cli("--help", {})
    assert code == 0 and "generate" in body["result"]["actions"]
