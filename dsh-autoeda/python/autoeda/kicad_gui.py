"""Drive a running KiCad schematic editor so it reloads a newly saved snapshot.

KiCad does not watch ``.kicad_sch`` files for external changes, and its IPC API
does not expose a schematic reload call.  On Windows the File > Revert action
does exactly what we need: it discards the editor's loaded copy and reopens the
file from disk.  This module locates the exact ``eeschema.exe`` window whose
command line contains the target schematic, refuses dirty windows, invokes the
localized Revert menu item through ``WM_COMMAND`` and confirms the matching
dialog by clicking its affirmative button.

The code is intentionally conservative: if the target window is ambiguous,
dirty, blocked by another dialog, or its menu/button cannot be identified, it
returns a structured non-refreshed status instead of guessing.
"""
from __future__ import annotations

import ctypes
import dataclasses
import datetime as _dt
import glob
import os
import shlex
import shutil
import subprocess
import time
from typing import Any

from .kicad_cli import install_dirs

__all__ = [
    "KiCadGui", "KiCadGuiError", "WindowInfo", "WindowsKiCadBackend",
    "command_line_has_path", "find_eeschema", "gui_capabilities",
    "refresh_kicad_schematic",
]

WM_COMMAND = 0x0111
WM_CLOSE = 0x0010
BM_CLICK = 0x00F5
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
ProcessCommandLineInformation = 60
DEFAULT_REVERT_MENU_ID = 20237
DEFAULT_CONFIRM_BUTTON_ID = 5100

_REVERT_LABELS = {
    "revert", "reverttolastsaved", "reverttosaved", "reverttosavedversion",
    "放弃变更", "放弃更改", "撤销更改", "还原", "还原到上次保存", "恢复到上次保存",
}
_AFFIRMATIVE_LABELS = {"yes", "y", "ok", "confirm", "是", "是y", "确定", "确认"}


class KiCadGuiError(RuntimeError):
    """A GUI reload action could not be completed safely."""


@dataclasses.dataclass(frozen=True)
class WindowInfo:
    hwnd: int
    pid: int
    title: str
    class_name: str
    command_line: str = ""
    executable: str = ""

    def public(self) -> dict[str, Any]:
        return {"pid": self.pid, "hwnd": self.hwnd, "title": self.title, "class_name": self.class_name}


def _utc_now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _norm_path(path: str) -> str:
    return os.path.normcase(os.path.realpath(os.path.abspath(path)))


def command_line_has_path(command_line: str, target: str) -> bool:
    """True when a Windows command line contains ``target`` as an exact path argument."""
    if not command_line or not target:
        return False
    try:
        tokens = shlex.split(command_line, posix=False)
    except ValueError:
        tokens = command_line.split()
    key = _norm_path(target)
    for token in tokens:
        candidate = token.strip().strip('"').strip("'")
        if not candidate or candidate.startswith("-"):
            continue
        # Only consider drive/UNC/rooted paths so option values cannot be mistaken for the target.
        if not (os.path.isabs(candidate) or (len(candidate) > 2 and candidate[1] == ":")):
            continue
        try:
            if _norm_path(candidate) == key:
                return True
        except (OSError, ValueError):
            continue
    return False


def _normalize_label(text: str) -> str:
    return "".join(ch for ch in (text or "").strip().lower() if ch not in "&.… \t\r\n()（）").replace("-", "")


def _is_affirmative(label: str) -> bool:
    return _normalize_label(label) in _AFFIRMATIVE_LABELS


def _is_dirty_title(title: str) -> bool:
    stripped = (title or "").strip()
    return stripped.startswith("*") or stripped.endswith("*")


def find_eeschema() -> str | None:
    """Locate the KiCad schematic editor executable."""
    explicit = os.environ.get("AUTOEDA_EESCHEMA")
    if explicit:
        if os.path.isfile(explicit):
            return os.path.abspath(explicit)
        found = shutil.which(explicit)
        if found:
            return found
    basename = "eeschema.exe" if os.name == "nt" else "eeschema"
    found = shutil.which("eeschema")
    if found:
        return found
    candidates: list[str] = []
    for cli in install_dirs():
        if isinstance(cli, str) and os.path.isabs(cli):
            candidates.append(os.path.join(os.path.dirname(cli), basename))
    local = os.environ.get("LOCALAPPDATA") or os.path.expanduser(r"~\AppData\Local")
    if os.name == "nt":
        candidates.extend(sorted(glob.glob(r"C:\Program Files\KiCad\*\bin\eeschema.exe"), reverse=True))
        candidates.extend(sorted(glob.glob(r"C:\Program Files (x86)\KiCad\*\bin\eeschema.exe"), reverse=True))
        candidates.extend(sorted(glob.glob(os.path.join(local, "Programs", "KiCad", "*", "bin", "eeschema.exe")), reverse=True))
    for candidate in candidates:
        if os.path.isfile(candidate):
            return os.path.abspath(candidate)
    return None


def gui_capabilities() -> dict[str, Any]:
    return {
        "platform": os.name,
        "supported": os.name == "nt",
        "backend": "windows-wm-command-revert" if os.name == "nt" else None,
        "eeschema": find_eeschema(),
        "reason": None if os.name == "nt" else "automatic KiCad window reload is currently implemented for Windows only",
    }


class WindowsKiCadBackend:
    """Small ctypes wrapper around the Win32 calls used for a safe GUI revert."""

    name = "windows-wm-command-revert"

    def __init__(self) -> None:
        if os.name != "nt":
            raise KiCadGuiError("WindowsKiCadBackend requires Windows")
        from ctypes import wintypes

        self._wt = wintypes
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self.ntdll = ctypes.WinDLL("ntdll")
        self._callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        u = self.user32
        u.EnumWindows.argtypes = [self._callback_type, wintypes.LPARAM]
        u.EnumWindows.restype = wintypes.BOOL
        u.EnumChildWindows.argtypes = [wintypes.HWND, self._callback_type, wintypes.LPARAM]
        u.EnumChildWindows.restype = wintypes.BOOL
        u.IsWindow.argtypes = [wintypes.HWND]
        u.IsWindow.restype = wintypes.BOOL
        u.IsWindowVisible.argtypes = [wintypes.HWND]
        u.IsWindowVisible.restype = wintypes.BOOL
        u.IsWindowEnabled.argtypes = [wintypes.HWND]
        u.IsWindowEnabled.restype = wintypes.BOOL
        u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u.GetWindowThreadProcessId.restype = wintypes.DWORD
        u.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        u.GetWindowTextLengthW.restype = ctypes.c_int
        u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetWindowTextW.restype = ctypes.c_int
        u.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetClassNameW.restype = ctypes.c_int
        u.GetDlgCtrlID.argtypes = [wintypes.HWND]
        u.GetDlgCtrlID.restype = ctypes.c_int
        u.GetMenu.argtypes = [wintypes.HWND]
        u.GetMenu.restype = wintypes.HANDLE
        u.GetSubMenu.argtypes = [wintypes.HANDLE, ctypes.c_int]
        u.GetSubMenu.restype = wintypes.HANDLE
        u.GetMenuItemCount.argtypes = [wintypes.HANDLE]
        u.GetMenuItemCount.restype = ctypes.c_int
        u.GetMenuItemID.argtypes = [wintypes.HANDLE, ctypes.c_int]
        u.GetMenuItemID.restype = wintypes.UINT
        u.GetMenuStringW.argtypes = [wintypes.HANDLE, wintypes.UINT, wintypes.LPWSTR, ctypes.c_int, wintypes.UINT]
        u.GetMenuStringW.restype = ctypes.c_int
        u.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        u.PostMessageW.restype = wintypes.BOOL

        k = self.kernel32
        k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k.OpenProcess.restype = wintypes.HANDLE
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        k.CloseHandle.restype = wintypes.BOOL
        k.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
        k.QueryFullProcessImageNameW.restype = wintypes.BOOL

        self.ntdll.NtQueryInformationProcess.argtypes = [
            wintypes.HANDLE, wintypes.ULONG, wintypes.LPVOID, wintypes.ULONG, ctypes.POINTER(wintypes.ULONG),
        ]
        self.ntdll.NtQueryInformationProcess.restype = ctypes.c_long

    # ---- basic window / process inspection ---------------------------------------------
    def _text(self, hwnd: int) -> str:
        length = max(0, int(self.user32.GetWindowTextLengthW(hwnd)))
        if not length:
            return ""
        buf = ctypes.create_unicode_buffer(length + 1)
        self.user32.GetWindowTextW(hwnd, buf, len(buf))
        return buf.value

    def _class_name(self, hwnd: int) -> str:
        buf = ctypes.create_unicode_buffer(256)
        self.user32.GetClassNameW(hwnd, buf, len(buf))
        return buf.value

    def _top_windows(self, *, visible_only: bool = True, pid: int | None = None) -> list[tuple[int, int, str, str]]:
        found: list[tuple[int, int, str, str]] = []

        def callback(hwnd: int, _lparam: int) -> bool:
            if visible_only and not self.user32.IsWindowVisible(hwnd):
                return True
            owner = self._wt.DWORD(0)
            self.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            owner_pid = int(owner.value)
            if pid is not None and owner_pid != pid:
                return True
            found.append((int(hwnd), owner_pid, self._text(hwnd), self._class_name(hwnd)))
            return True

        cb = self._callback_type(callback)
        self.user32.EnumWindows(cb, 0)
        return found

    def _child_windows(self, parent: int) -> list[tuple[int, str, str, int]]:
        found: list[tuple[int, str, str, int]] = []

        def callback(hwnd: int, _lparam: int) -> bool:
            found.append((int(hwnd), self._text(hwnd), self._class_name(hwnd), int(self.user32.GetDlgCtrlID(hwnd))))
            return True

        cb = self._callback_type(callback)
        self.user32.EnumChildWindows(parent, cb, 0)
        return found

    def _process_info(self, pid: int) -> tuple[str, str]:
        handle = self.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return "", ""
        try:
            size = self._wt.DWORD(32768)
            path_buf = ctypes.create_unicode_buffer(size.value)
            executable = ""
            if self.kernel32.QueryFullProcessImageNameW(handle, 0, path_buf, ctypes.byref(size)):
                executable = path_buf.value
            command_line = ""
            needed = self._wt.ULONG(0)
            self.ntdll.NtQueryInformationProcess(handle, ProcessCommandLineInformation, None, 0, ctypes.byref(needed))
            if needed.value:
                raw = ctypes.create_string_buffer(needed.value + 16)
                status = self.ntdll.NtQueryInformationProcess(handle, ProcessCommandLineInformation, raw, len(raw), ctypes.byref(needed))
                if status == 0:
                    class UnicodeString(ctypes.Structure):
                        _fields_ = [
                            ("Length", self._wt.USHORT), ("MaximumLength", self._wt.USHORT),
                            ("Buffer", ctypes.c_void_p),
                        ]
                    value = ctypes.cast(raw, ctypes.POINTER(UnicodeString)).contents
                    if value.Buffer and value.Length:
                        command_line = ctypes.wstring_at(value.Buffer, value.Length // 2)
            return executable, command_line
        finally:
            self.kernel32.CloseHandle(handle)

    def list_editor_windows(self, target: str) -> list[WindowInfo]:
        matches: list[WindowInfo] = []
        cached: dict[int, tuple[str, str]] = {}
        for hwnd, pid, title, class_name in self._top_windows():
            if not title:
                continue
            if pid not in cached:
                cached[pid] = self._process_info(pid)
            executable, command_line = cached[pid]
            exe_name = os.path.basename(executable).lower()
            if exe_name and exe_name != "eeschema.exe":
                continue
            if not exe_name and "eeschema" not in command_line.lower():
                continue
            if command_line_has_path(command_line, target):
                matches.append(WindowInfo(hwnd, pid, title, class_name, command_line, executable))
        return matches

    def window_title(self, hwnd: int) -> str:
        return self._text(hwnd)

    def is_window(self, hwnd: int) -> bool:
        return bool(self.user32.IsWindow(hwnd))

    def is_enabled(self, hwnd: int) -> bool:
        return bool(self.user32.IsWindowEnabled(hwnd))

    def list_dialogs(self, pid: int) -> list[int]:
        return [hwnd for hwnd, owner, _title, class_name in self._top_windows(pid=pid) if owner == pid and class_name == "#32770"]

    def dialog_details(self, hwnd: int) -> dict[str, Any]:
        children = self._child_windows(hwnd)
        texts = [self._text(hwnd), *(text for _child, text, _class, _cid in children if text)]
        buttons = [
            {"hwnd": child, "id": ctrl_id, "text": text, "class_name": class_name}
            for child, text, class_name, ctrl_id in children if class_name.lower() == "button"
        ]
        return {"title": self._text(hwnd), "text": "\n".join(t for t in texts if t), "buttons": buttons}

    # ---- menu discovery and revert -------------------------------------------------------
    def _menu_items(self, menu: int, trail: tuple[str, ...] = ()) -> list[tuple[int, str, str]]:
        items: list[tuple[int, str, str]] = []
        if not menu:
            return items
        count = self.user32.GetMenuItemCount(menu)
        for index in range(max(0, count)):
            buf = ctypes.create_unicode_buffer(512)
            self.user32.GetMenuStringW(menu, index, buf, len(buf), 0x00000400)  # MF_BYPOSITION
            label = buf.value
            item_id = int(self.user32.GetMenuItemID(menu, index))
            if item_id != 0xFFFFFFFF and item_id != 0:
                items.append((item_id, label, "/".join((*trail, label))))
            submenu = self.user32.GetSubMenu(menu, index)
            if submenu:
                items.extend(self._menu_items(int(submenu), (*trail, label)))
        return items

    def find_revert_menu_item(self, hwnd: int) -> dict[str, Any]:
        items = self._menu_items(int(self.user32.GetMenu(hwnd) or 0))
        override = os.environ.get("AUTOEDA_KICAD_REVERT_MENU_ID")
        if override:
            try:
                wanted = int(override)
            except ValueError as exc:
                raise KiCadGuiError("AUTOEDA_KICAD_REVERT_MENU_ID must be an integer") from exc
            for item_id, label, path in items:
                if item_id == wanted:
                    return {"id": item_id, "label": label, "path": path, "matched_by": "env"}
            raise KiCadGuiError(f"configured Revert menu id {wanted} is not present in the KiCad window menu")
        for item_id, label, path in items:
            if _normalize_label(label) in _REVERT_LABELS:
                return {"id": item_id, "label": label, "path": path, "matched_by": "label"}
        # Never act on an unrecognised label merely because the numeric id happens to match a
        # version we tested: KiCad can renumber commands, and a wrong WM_COMMAND is destructive.
        raise KiCadGuiError(
            "could not identify the File > Revert menu item by label in the KiCad window "
            f"(set AUTOEDA_KICAD_REVERT_MENU_ID to the verified id; KiCad 10.0.5 zh-CN observed {DEFAULT_REVERT_MENU_ID})"
        )

    def _choose_confirm_button(self, details: dict[str, Any]) -> dict[str, Any]:
        buttons = details.get("buttons", [])
        override = os.environ.get("AUTOEDA_KICAD_REVERT_YES_ID")
        if override:
            try:
                wanted = int(override)
            except ValueError as exc:
                raise KiCadGuiError("AUTOEDA_KICAD_REVERT_YES_ID must be an integer") from exc
            for button in buttons:
                if button["id"] == wanted:
                    return button
            raise KiCadGuiError(f"configured confirm button id {wanted} is not present in the Revert dialog")
        for button in buttons:
            if _is_affirmative(button.get("text", "")):
                return button
        # Check the localized label before trusting any numeric id, so a changed dialog layout
        # can never turn an automatic click into "No" or another destructive action.
        raise KiCadGuiError(
            "could not identify the affirmative button by label in the Revert confirmation dialog "
            f"(set AUTOEDA_KICAD_REVERT_YES_ID to the verified id; KiCad 10.0.5 zh-CN observed {DEFAULT_CONFIRM_BUTTON_ID})"
        )

    def revert(self, window: WindowInfo, target: str, *, dialog_timeout: float = 6.0,
               settle_ms: int = 250) -> dict[str, Any]:
        started = time.monotonic()
        if not self.is_window(window.hwnd):
            raise KiCadGuiError("the KiCad editor window no longer exists")
        existing = self.list_dialogs(window.pid)
        if existing:
            raise KiCadGuiError(f"KiCad already has a modal dialog open (hwnd {existing[0]}); refusing to send Revert")
        item = self.find_revert_menu_item(window.hwnd)
        if not self.user32.PostMessageW(window.hwnd, WM_COMMAND, int(item["id"]), 0):
            raise KiCadGuiError("could not post the Revert command to KiCad")

        deadline = time.monotonic() + max(0.2, dialog_timeout)
        dialog: int | None = None
        while time.monotonic() < deadline:
            dialogs = self.list_dialogs(window.pid)
            if dialogs:
                dialog = dialogs[0]
                break
            if not self.is_window(window.hwnd):
                raise KiCadGuiError("the KiCad editor window closed after the Revert command")
            time.sleep(0.05)
        if dialog is None:
            raise KiCadGuiError(f"KiCad did not show a Revert confirmation dialog within {dialog_timeout:.1f}s")

        details = self.dialog_details(dialog)
        target_name = os.path.basename(target).lower()
        if target_name not in details["text"].lower():
            # This was opened by our command but does not name the intended file: cancel it.
            self.user32.PostMessageW(dialog, WM_CLOSE, 0, 0)
            raise KiCadGuiError("the confirmation dialog did not name the target schematic; closed it without reverting")
        try:
            button = self._choose_confirm_button(details)
        except KiCadGuiError:
            self.user32.PostMessageW(dialog, WM_CLOSE, 0, 0)
            raise

        if not self.user32.PostMessageW(button["hwnd"], BM_CLICK, 0, 0):
            raise KiCadGuiError("could not click the affirmative Revert button")
        deadline = time.monotonic() + max(1.0, dialog_timeout)
        while time.monotonic() < deadline:
            if not self.is_window(dialog) and self.is_window(window.hwnd) and self.is_enabled(window.hwnd):
                break
            time.sleep(0.05)
        else:
            raise KiCadGuiError("KiCad did not finish reloading the schematic after confirmation")

        if settle_ms > 0:
            time.sleep(settle_ms / 1000.0)
        return {
            "menu_item": {"id": item["id"], "label": item["label"], "matched_by": item["matched_by"]},
            "dialog_title": details["title"],
            "confirm_button": {"id": button["id"], "text": button["text"]},
            "elapsed_ms": round((time.monotonic() - started) * 1000.0, 1),
        }

    def launch(self, executable: str, target: str) -> int:
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        proc = subprocess.Popen(
            [executable, target], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            close_fds=True, creationflags=flags,
        )
        return int(proc.pid)


class KiCadGui:
    """High-level controller returning structured statuses instead of raising on GUI issues."""

    def __init__(self, backend: Any = None, *, method: str | None = None, timeout: float = 8.0,
                 dialog_timeout: float = 6.0, settle_ms: int = 300, open_timeout: float = 25.0,
                 poll_interval: float = 0.1) -> None:
        self.timeout = timeout
        self.dialog_timeout = dialog_timeout
        self.settle_ms = settle_ms
        self.open_timeout = open_timeout
        self.poll_interval = poll_interval
        if backend is None and os.name == "nt":
            try:
                backend = WindowsKiCadBackend()
            except Exception:
                backend = None
        self.backend = backend
        self.method = method or getattr(backend, "name", None)

    def _result(self, status: str, target: str, started: float, *, refreshed: bool = False,
                message: str = "", **extra: Any) -> dict[str, Any]:
        out: dict[str, Any] = {
            "status": status,
            "refreshed": refreshed,
            "schematic": target,
            "method": self.method,
            "elapsed_ms": round((time.monotonic() - started) * 1000.0, 1),
            "timestamp": _utc_now(),
        }
        if message:
            out["message"] = message
        out.update(extra)
        return out

    def _public_window(self, window: Any) -> dict[str, Any]:
        if hasattr(window, "public"):
            return window.public()
        if isinstance(window, dict):
            return {key: window.get(key) for key in ("pid", "hwnd", "title", "class_name") if window.get(key) is not None}
        return {"hwnd": getattr(window, "hwnd", None), "pid": getattr(window, "pid", None), "title": getattr(window, "title", "")}

    def _find(self, target: str) -> list[Any]:
        return list(self.backend.list_editor_windows(target))

    def refresh(self, schematic_path: str, *, open_if_missing: bool = False) -> dict[str, Any]:
        started = time.monotonic()
        target = os.path.abspath(schematic_path)
        if not os.path.isfile(target):
            return self._result("failed", target, started, message=f"schematic does not exist: {target}")
        if self.backend is None:
            return self._result(
                "unsupported_platform", target, started,
                message="automatic KiCad editor refresh is currently supported on Windows only",
            )
        try:
            windows = self._find(target)
        except Exception as exc:
            return self._result("failed", target, started, message=f"could not enumerate KiCad windows: {exc}")
        if len(windows) > 1:
            return self._result(
                "ambiguous", target, started,
                message=f"{len(windows)} KiCad editor windows reference the same schematic; refusing to guess",
                windows=[self._public_window(w) for w in windows],
            )
        if not windows:
            if not open_if_missing:
                return self._result(
                    "not_running", target, started,
                    message="no eeschema window currently has this schematic open; enable open_kicad to launch it",
                )
            return self._open_and_load(target, started)
        return self._reload(windows[0], target, started)

    def _open_and_load(self, target: str, started: float) -> dict[str, Any]:
        executable = find_eeschema()
        if not executable:
            return self._result(
                "open_failed", target, started,
                message="eeschema was not found; set AUTOEDA_EESCHEMA to its executable path",
            )
        try:
            launched_pid = self.backend.launch(executable, target)
        except Exception as exc:
            return self._result("open_failed", target, started, message=f"could not launch eeschema: {exc}")
        deadline = time.monotonic() + max(1.0, self.open_timeout)
        while time.monotonic() < deadline:
            try:
                windows = self._find(target)
            except Exception as exc:
                return self._result("failed", target, started, message=f"could not enumerate KiCad windows: {exc}")
            if len(windows) == 1:
                window = windows[0]
                title = self.backend.window_title(window.hwnd)
                return self._result(
                    "opened", target, started, loaded=True, refreshed=False,
                    message="launched eeschema with the current complete schematic snapshot",
                    window={**self._public_window(window), "title": title}, launched_pid=launched_pid,
                )
            if len(windows) > 1:
                return self._result(
                    "ambiguous", target, started,
                    message="multiple KiCad windows matched after launch; refusing to refresh",
                    windows=[self._public_window(w) for w in windows], launched_pid=launched_pid,
                )
            time.sleep(self.poll_interval)
        return self._result(
            "open_timeout", target, started, launched_pid=launched_pid,
            message=f"eeschema was launched but no matching window appeared within {self.open_timeout:.1f}s",
        )

    def _reload(self, window: Any, target: str, started: float) -> dict[str, Any]:
        try:
            title_before = self.backend.window_title(window.hwnd)
            if _is_dirty_title(title_before):
                return self._result(
                    "skipped_dirty", target, started, loaded=False,
                    message="the KiCad window has unsaved edits (dirty title); automatic revert was skipped to protect them",
                    window={**self._public_window(window), "title": title_before},
                )
            dialogs = self.backend.list_dialogs(window.pid)
            if dialogs:
                return self._result(
                    "blocked_modal", target, started, loaded=False,
                    message="KiCad already has a modal dialog open; close it before automatic refresh",
                    window={**self._public_window(window), "title": title_before},
                    dialogs=[int(h) for h in dialogs],
                )
            meta = self.backend.revert(window, target, dialog_timeout=self.dialog_timeout, settle_ms=self.settle_ms)
            title_after = self.backend.window_title(window.hwnd)
            return self._result(
                "refreshed", target, started, refreshed=True, loaded=True,
                message="eeschema reloaded the complete schematic snapshot from disk",
                window={**self._public_window(window), "title": title_after, "title_before": title_before},
                **meta,
            )
        except Exception as exc:
            return self._result(
                "failed", target, started, loaded=False, message=f"KiCad reload failed: {exc}",
                window=self._public_window(window),
            )


def refresh_kicad_schematic(schematic_path: str, *, open_if_missing: bool = False,
                            gui: KiCadGui | None = None) -> dict[str, Any]:
    return (gui or KiCadGui()).refresh(schematic_path, open_if_missing=open_if_missing)
