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
from types import SimpleNamespace

import pytest

HERE = pathlib.Path(__file__).resolve().parent
PYTHON_DIR = HERE.parent / "python"
EXAMPLE_PATH = HERE.parent / "examples" / "led_3v3.json"
sys.path.insert(0, str(PYTHON_DIR))

from autoeda import DesignError, KiCadCli, KiCadGui, Schematic, generate_schematic, normalize_design  # noqa: E402
from autoeda.cli import main as cli_main  # noqa: E402
from autoeda.kicad_gui import command_line_has_path, gui_capabilities  # noqa: E402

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


def cli_events(action, payload, cwd=None):
    """Run a streaming (NDJSON) sidecar action and return (code, events, stderr)."""
    env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
    proc = subprocess.run([sys.executable, "-m", "autoeda", action], input=json.dumps(payload), capture_output=True,
                          text=True, encoding="utf-8", cwd=str(cwd or PYTHON_DIR), env=env, timeout=300)
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    return proc.returncode, events, proc.stderr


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


# ---- progressive generation --------------------------------------------------------------
def test_progressive_generation_publishes_four_parseable_snapshots(tmp_path):
    seen = []
    refreshes = []
    observed = []

    def on_stage(event):
        seen.append(event)
        # the snapshot must already be a complete, parseable KiCad file when the callback fires
        parsed = Schematic(str(tmp_path / event["schematic"]))
        observed.append((event["name"], parsed.summary(include_components=True, include_wiring=False)["counts"]))

    def refresh(path):
        refreshes.append(path)
        return {"status": "refreshed", "refreshed": True, "message": "fake"}

    result = generate_schematic(
        LED_DESIGN, str(tmp_path / "prog.kicad_sch"), workdir=str(tmp_path),
        on_stage=on_stage, stage_delay_ms=0, refresh_callback=refresh,
    )

    assert [e["name"] for e in seen] == ["design_loaded", "symbols_placed", "nets_connected", "power_flags_added"]
    assert [e["index"] for e in seen] == [1, 2, 3, 4]
    assert all(e["total"] == 4 for e in seen)
    assert [name for name, _ in observed] == [e["name"] for e in seen]
    assert observed[0][1]["symbols"] == 0 and observed[0][1]["labels"] == 0 and observed[0][1]["power_symbols"] == 0
    assert observed[1][1]["symbols"] == 3 and observed[1][1]["labels"] == 0 and observed[1][1]["power_symbols"] == 0
    assert observed[2][1]["labels"] == 2 and observed[2][1]["power_symbols"] == 4
    assert observed[3][1]["power_symbols"] == 8  # 4 rail symbols + 2 PWR_FLAGs + 2 rail symbols on the flags
    assert all(e["file_size"] > 0 for e in seen)
    assert all(e["refresh"]["status"] == "refreshed" and e["refresh"]["refreshed"] is True for e in seen)
    assert all(e["timestamp"].endswith("Z") for e in seen)
    assert [e["elapsed_ms"] for e in seen] == sorted(e["elapsed_ms"] for e in seen)

    expected_path = str((tmp_path / "prog.kicad_sch").resolve())
    assert len(refreshes) == 4 and all(os.path.normcase(p) == os.path.normcase(expected_path) for p in refreshes)
    assert result["stages"] == seen
    assert result["stage_delay_ms"] == 0
    assert result["counts"] == seen[-1]["counts"]
    assert result["counts"]["symbols"] == 3
    assert result["counts"]["labels"] == 2
    # the file left on disk is the final snapshot
    final = Schematic(result["absolute_schematic"]).summary(include_components=True, include_wiring=False)
    assert final["counts"] == result["counts"]


def test_classic_generation_writes_one_snapshot_and_has_no_stage_fields(tmp_path):
    result = write_design(tmp_path, LED_DESIGN, "classic.kicad_sch")
    assert "stages" not in result and "stage_delay_ms" not in result
    assert result["counts"]["symbols"] == 3 and result["counts"]["power_symbols"] == 8


def test_progressive_generation_keeps_going_when_a_refresh_fails(tmp_path):
    calls = []

    def broken_refresh(path):
        calls.append(path)
        raise RuntimeError("KiCad window vanished")

    result = generate_schematic(
        LED_DESIGN, str(tmp_path / "failrefresh.kicad_sch"), workdir=str(tmp_path),
        stage_delay_ms=0, refresh_callback=broken_refresh,
    )
    assert len(calls) == 4
    assert [s["refresh"]["status"] for s in result["stages"]] == ["failed"] * 4
    assert all("KiCad window vanished" in s["refresh"]["message"] for s in result["stages"])
    assert all(s["refresh"]["refreshed"] is False for s in result["stages"])
    assert (tmp_path / "failrefresh.kicad_sch").is_file()
    assert Schematic(result["absolute_schematic"]).summary(include_components=True)["counts"]["symbols"] == 3


@pytest.mark.parametrize("kwargs, message", [
    ({"stage_delay_ms": -1}, "stage_delay_ms must be between"),
    ({"stage_delay_ms": 60_001}, "stage_delay_ms must be between"),
    ({"stage_delay_ms": "fast"}, "stage_delay_ms must be an integer"),
    ({"refresh_callback": 42}, "refresh_callback must be callable"),
    ({"on_stage": "nope"}, "on_stage must be callable"),
])
def test_progressive_arguments_are_validated(tmp_path, kwargs, message):
    with pytest.raises(DesignError, match=message):
        generate_schematic(LED_DESIGN, str(tmp_path / "x.kicad_sch"), **kwargs)
    assert not (tmp_path / "x.kicad_sch").exists()


def test_cli_generate_progressive_streams_ndjson_and_writes_a_progress_log(tmp_path):
    code, events, stderr = cli_events("generate_progressive", {
        "workdir": str(tmp_path), "design": LED_DESIGN, "output": "cli/led.kicad_sch",
        "verify": False, "stage_delay_ms": 0, "refresh_kicad": False, "open_kicad": False,
    })
    assert code == 0, (events, stderr)
    assert events[0]["event"] == "phase" and events[0]["phase"] == "generation_started"
    stage_events = [e for e in events if e["event"] == "stage"]
    assert [e["stage"]["name"] for e in stage_events] == [
        "design_loaded", "symbols_placed", "nets_connected", "power_flags_added"]
    assert [e["stage"]["refresh"]["status"] for e in stage_events] == ["disabled"] * 4
    assert events[-1]["event"] == "completed"
    assert any(e["event"] == "phase" and e["phase"] == "verification_disabled" for e in events)
    result = events[-1]["result"]
    assert result["schematic"] == "cli/led.kicad_sch"
    assert result["progress_log"] == "cli/led.progress.jsonl"
    assert result["stage_delay_ms"] == 0
    assert len(result["stages"]) == 4
    assert result["refresh_summary"]["requested"] is False
    assert result["refresh_summary"]["status_counts"] == {"disabled": 4}
    assert result["refresh_summary"]["final_status"] == "disabled"
    assert result["refresh_summary"]["failed_count"] == 0
    assert (tmp_path / "cli" / "led.kicad_sch").is_file()
    log_lines = (tmp_path / "cli" / "led.progress.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(log_lines) == len(events)
    assert json.loads(log_lines[-1])["event"] == "completed"
    assert [json.loads(line)["event"] for line in log_lines].count("stage") == 4


@needs_kicad
def test_cli_generate_progressive_runs_erc_after_the_last_snapshot(tmp_path):
    code, events, stderr = cli_events("generate_progressive", {
        "workdir": str(tmp_path), "design": LED_DESIGN, "output": "cli/led.kicad_sch",
        "verify": True, "stage_delay_ms": 0, "refresh_kicad": False, "open_kicad": False,
    })
    assert code == 0, (events, stderr)
    phases = [e["phase"] for e in events if e["event"] == "phase"]
    assert phases == ["generation_started", "erc_started", "erc_completed"]
    erc_event = next(e for e in events if e.get("phase") == "erc_completed")
    assert erc_event["passed"] is True
    assert "warning" not in (erc_event.get("counts") or {}) or erc_event["counts"]["error"] == 0
    result = events[-1]["result"]
    assert result["erc_passed"] is True
    assert result["erc"]["counts"]["error"] == 0 and result["erc"]["counts"]["warning"] == 0


def test_cli_generate_progressive_reports_errors_structured(tmp_path):
    bad = copy.deepcopy(LED_DESIGN)
    bad["components"] = []
    code, events, _stderr = cli_events("generate_progressive", {
        "workdir": str(tmp_path), "design": bad, "output": "cli/bad.kicad_sch",
        "verify": False, "stage_delay_ms": 0, "refresh_kicad": False, "open_kicad": False,
    })
    assert code == 1
    assert events[0]["event"] == "phase" and events[0]["phase"] == "generation_started"
    assert events[-1]["ok"] is False and events[-1]["event"] == "error"
    assert events[-1]["error"]["type"] == "design_error"
    log_lines = (tmp_path / "cli" / "bad.progress.jsonl").read_text(encoding="utf-8").splitlines()
    assert json.loads(log_lines[-1])["event"] == "error"
    assert json.loads(log_lines[-1])["error"]["type"] == "design_error"
    assert not (tmp_path / "cli" / "bad.kicad_sch").exists()

    code, body = cli("doctor", {})
    assert code == 0 and "kicad_gui" in body["result"]
    assert body["result"]["kicad_gui"]["supported"] == (os.name == "nt")


# ---- KiCad GUI refresh controller (fake backend, no real window needed) ----------------
class _FakeWindow:
    def __init__(self, hwnd=101, pid=4242, title="led ? ??????", class_name="KiCad"):
        self.hwnd, self.pid, self.title, self.class_name = hwnd, pid, title, class_name

    def public(self):
        return {"pid": self.pid, "hwnd": self.hwnd, "title": self.title, "class_name": self.class_name}


class _FakeBackend:
    name = "fake-backend"

    def __init__(self, windows=None, title="led ? ??????", dialogs=None, revert_error=None, launch_creates=True):
        self.windows = list(windows or [])
        self.title = title
        self.dialogs = list(dialogs or [])
        self.revert_error = revert_error
        self.launch_creates = launch_creates
        self.launched = []
        self.reverted = []
        self.revert_calls = 0

    def list_editor_windows(self, target):
        return list(self.windows)

    def window_title(self, hwnd):
        return self.title

    def list_dialogs(self, pid):
        return list(self.dialogs)

    def revert(self, window, target, *, dialog_timeout=0.0, settle_ms=0):
        self.revert_calls += 1
        self.reverted.append((window, target))
        if self.revert_error:
            raise self.revert_error
        return {"menu_item": {"id": 20237, "label": "????", "matched_by": "known_id"},
                "dialog_title": "??", "confirm_button": {"id": 5100, "text": "?(&Y)"}, "elapsed_ms": 1.0}

    def launch(self, executable, target):
        self.launched.append((executable, target))
        if self.launch_creates:
            self.windows.append(_FakeWindow(hwnd=202, pid=5151))
        return 5151


def _gui_schematic(tmp_path, name="led.kicad_sch"):
    path = tmp_path / name
    path.write_text("(kicad_sch)", encoding="utf-8")
    return str(path)


def test_gui_refresh_reloads_the_matching_window(tmp_path):
    target = _gui_schematic(tmp_path)
    window = _FakeWindow()
    backend = _FakeBackend([window])
    result = KiCadGui(backend=backend).refresh(target)
    assert result["status"] == "refreshed" and result["refreshed"] is True
    assert backend.revert_calls == 1
    assert backend.reverted[0][0] is window
    assert os.path.normcase(result["schematic"]) == os.path.normcase(target)
    assert result["window"]["hwnd"] == 101 and result["window"]["pid"] == 4242
    assert result["menu_item"]["id"] == 20237 and result["confirm_button"]["id"] == 5100


def test_gui_refresh_skips_dirty_windows_without_sending_revert(tmp_path):
    backend = _FakeBackend([_FakeWindow()], title="*led ? ??????")
    result = KiCadGui(backend=backend).refresh(_gui_schematic(tmp_path))
    assert result["status"] == "skipped_dirty" and result["refreshed"] is False
    assert backend.revert_calls == 0
    assert "unsaved edits" in result["message"]


def test_gui_refresh_reports_not_running_and_can_launch_kicad(tmp_path):
    target = _gui_schematic(tmp_path)
    backend = _FakeBackend([])
    gui = KiCadGui(backend=backend, open_timeout=0.3, poll_interval=0.01)
    result = gui.refresh(target, open_if_missing=False)
    assert result["status"] == "not_running" and result["refreshed"] is False
    assert backend.launched == []

    launched = gui.refresh(target, open_if_missing=True)
    assert launched["status"] == "opened" and launched["refreshed"] is False
    assert launched["loaded"] is True and launched["launched_pid"] == 5151
    assert backend.launched and backend.launched[0][1] == target


def test_gui_refresh_refuses_ambiguous_windows_and_open_modals(tmp_path):
    target = _gui_schematic(tmp_path)
    twin = _FakeBackend([_FakeWindow(), _FakeWindow(hwnd=102, pid=4343)])
    result = KiCadGui(backend=twin).refresh(target)
    assert result["status"] == "ambiguous" and result["refreshed"] is False
    assert len(result["windows"]) == 2 and twin.revert_calls == 0

    modal = _FakeBackend([_FakeWindow()], dialogs=[9001])
    result = KiCadGui(backend=modal).refresh(target)
    assert result["status"] == "blocked_modal" and result["refreshed"] is False
    assert result["dialogs"] == [9001] and modal.revert_calls == 0


def test_gui_refresh_reports_failures_without_crashing(tmp_path):
    target = _gui_schematic(tmp_path)
    missing = KiCadGui(backend=_FakeBackend([_FakeWindow()])).refresh(str(tmp_path / "nope.kicad_sch"))
    assert missing["status"] == "failed" and "does not exist" in missing["message"]

    broken = _FakeBackend([_FakeWindow()], revert_error=RuntimeError("dialog never appeared"))
    result = KiCadGui(backend=broken).refresh(target)
    assert result["status"] == "failed" and result["refreshed"] is False
    assert "dialog never appeared" in result["message"]

    gui = KiCadGui(backend=_FakeBackend([_FakeWindow()]))
    gui.backend = None  # simulate a non-Windows host without a backend
    assert gui.refresh(target)["status"] == "unsupported_platform"


def test_gui_refresh_open_failed_when_eeschema_is_missing(tmp_path, monkeypatch):
    import autoeda.kicad_gui as kicad_gui
    target = _gui_schematic(tmp_path)
    backend = _FakeBackend([], launch_creates=False)
    monkeypatch.setattr(kicad_gui, "find_eeschema", lambda: None)
    result = KiCadGui(backend=backend, open_timeout=0.2, poll_interval=0.01).refresh(target, open_if_missing=True)
    assert result["status"] == "open_failed" and "AUTOEDA_EESCHEMA" in result["message"]

    monkeypatch.setattr(kicad_gui, "find_eeschema", lambda: sys.executable)
    result = KiCadGui(backend=backend, open_timeout=0.2, poll_interval=0.01).refresh(target, open_if_missing=True)
    assert result["status"] == "open_timeout" and backend.launched


def test_windows_backend_never_uses_an_unrecognised_revert_menu_id(monkeypatch):
    import autoeda.kicad_gui as kicad_gui
    monkeypatch.delenv("AUTOEDA_KICAD_REVERT_MENU_ID", raising=False)
    backend = object.__new__(kicad_gui.WindowsKiCadBackend)
    backend.user32 = SimpleNamespace(GetMenu=lambda _hwnd: 1)

    backend._menu_items = lambda _menu: [
        (20237, "Print", "File/Print"),
        (30001, "Revert", "File/Revert"),
    ]
    picked = backend.find_revert_menu_item(123)
    assert picked["id"] == 30001 and picked["matched_by"] == "label"

    backend._menu_items = lambda _menu: [(20237, "Print", "File/Print")]
    with pytest.raises(kicad_gui.KiCadGuiError, match="AUTOEDA_KICAD_REVERT_MENU_ID"):
        backend.find_revert_menu_item(123)


def test_windows_backend_requires_an_affirmative_confirm_label(monkeypatch):
    import autoeda.kicad_gui as kicad_gui
    monkeypatch.delenv("AUTOEDA_KICAD_REVERT_YES_ID", raising=False)
    backend = object.__new__(kicad_gui.WindowsKiCadBackend)
    details = {"buttons": [{"id": 5100, "text": "Cancel"}, {"id": 5101, "text": "&Yes"}]}
    picked = backend._choose_confirm_button(details)
    assert picked["id"] == 5101 and picked["text"] == "&Yes"

    with pytest.raises(kicad_gui.KiCadGuiError, match="AUTOEDA_KICAD_REVERT_YES_ID"):
        backend._choose_confirm_button({"buttons": [{"id": 5100, "text": "Cancel"}]})


def test_command_line_path_matching_is_exact(tmp_path):
    target = tmp_path / "led.kicad_sch"
    target.write_text("(kicad_sch)", encoding="utf-8")
    other = tmp_path / "xled.kicad_sch"
    exe = r"C:\Program Files\KiCad\10.0\bin\eeschema.exe"
    assert command_line_has_path(f'"{exe}" "{target}"', str(target)) is True
    assert command_line_has_path(f'{exe} {target}', str(target)) is True
    assert command_line_has_path(f'"{exe}" "{other}"', str(target)) is False
    assert command_line_has_path(f'"{exe}"', str(target)) is False
    assert command_line_has_path("", str(target)) is False
    caps = gui_capabilities()
    assert set(caps) == {"platform", "supported", "backend", "eeschema", "reason"}
    assert caps["supported"] == (os.name == "nt")
