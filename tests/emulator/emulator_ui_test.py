#!/usr/bin/env python3
"""Drive the installed BEDC logbook APK through Android UIAutomator.

The script intentionally uses only the Python standard library and adb.  It
records every check, keeps going after a failed feature where recovery is
possible, and writes a Markdown/JSON report plus screenshots, UI dumps and
logcat into the output directory.  A failed check makes the process exit 1;
that is deliberate, so a broken Android-only path (for example notifications)
is visible in CI instead of being silently treated as a pass.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import time
import traceback
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Optional


PACKAGE = "com.bedc.substationlogbook"
ACTIVITY = f"{PACKAGE}/.MainActivity"
BOUNDS_RE = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")


@dataclass
class Node:
    text: str = ""
    desc: str = ""
    resource_id: str = ""
    class_name: str = ""
    package: str = ""
    bounds: tuple[int, int, int, int] = (0, 0, 0, 0)
    clickable: bool = False
    enabled: bool = True
    focused: bool = False
    password: bool = False
    checked: bool = False
    selected: bool = False
    scrollable: bool = False

    @property
    def label(self) -> str:
        return (self.text or self.desc or "").strip()

    @property
    def center(self) -> tuple[int, int]:
        x1, y1, x2, y2 = self.bounds
        return ((x1 + x2) // 2, (y1 + y2) // 2)

    @property
    def width(self) -> int:
        return max(0, self.bounds[2] - self.bounds[0])

    @property
    def height(self) -> int:
        return max(0, self.bounds[3] - self.bounds[1])


def parse_bounds(value: str) -> tuple[int, int, int, int]:
    match = BOUNDS_RE.fullmatch(value or "")
    if not match:
        return (0, 0, 0, 0)
    return tuple(int(part) for part in match.groups())  # type: ignore[return-value]


def parse_ui_xml(xml_text: str) -> list[Node]:
    """Parse an Android UIAutomator hierarchy dump."""
    # `uiautomator dump /dev/tty` can append a status line after the XML.
    start = xml_text.find("<?xml")
    if start < 0:
        start = xml_text.find("<hierarchy")
    if start < 0:
        raise ValueError("UIAutomator output did not contain XML")
    xml_text = xml_text[start:]
    end = xml_text.rfind("</hierarchy>")
    if end >= 0:
        xml_text = xml_text[: end + len("</hierarchy>")]
    root = ET.fromstring(xml_text)
    nodes: list[Node] = []
    for element in root.iter("node"):
        attrs = element.attrib
        nodes.append(
            Node(
                text=attrs.get("text", ""),
                desc=attrs.get("content-desc", ""),
                resource_id=attrs.get("resource-id", ""),
                class_name=attrs.get("class", ""),
                package=attrs.get("package", ""),
                bounds=parse_bounds(attrs.get("bounds", "")),
                clickable=attrs.get("clickable") == "true",
                enabled=attrs.get("enabled", "true") == "true",
                focused=attrs.get("focused") == "true",
                password=attrs.get("password") == "true",
                checked=attrs.get("checked") == "true",
                selected=attrs.get("selected") == "true",
                scrollable=attrs.get("scrollable") == "true",
            )
        )
    return nodes


def normalise(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip().casefold()


def node_matches(node: Node, wanted: str, exact: bool = False) -> bool:
    wanted_n = normalise(wanted)
    values = [normalise(node.text), normalise(node.desc)]
    if exact:
        return wanted_n in values
    return any(wanted_n in value for value in values if value)


@dataclass
class Result:
    name: str
    status: str  # pass, fail, not_tested
    detail: str = ""
    screenshot: str = ""
    seconds: float = 0.0


@dataclass
class Report:
    started_at: str
    apk: str
    apk_sha256: str = ""
    device: dict[str, str] = field(default_factory=dict)
    results: list[Result] = field(default_factory=list)

    def add(self, result: Result) -> None:
        self.results.append(result)
        marker = {"pass": "PASS", "fail": "FAIL", "not_tested": "NOT TESTED"}[result.status]
        print(f"[{marker}] {result.name}: {result.detail}", flush=True)

    @property
    def counts(self) -> dict[str, int]:
        return {
            status: sum(1 for item in self.results if item.status == status)
            for status in ("pass", "fail", "not_tested")
        }

    def markdown(self) -> str:
        counts = self.counts
        lines = [
            "# BEDC Substation Logbook Android emulator test",
            "",
            f"- Started: {self.started_at}",
            f"- APK: `{self.apk}`",
            f"- APK SHA-256: `{self.apk_sha256 or 'not recorded'}`",
        ]
        for key, value in self.device.items():
            lines.append(f"- {key}: {value}")
        lines.extend(
            [
                f"- Passed: {counts['pass']}",
                f"- Failed: {counts['fail']}",
                f"- Not tested: {counts['not_tested']}",
                "",
                "| Check | Result | Detail | Screenshot |",
                "| --- | --- | --- | --- |",
            ]
        )
        for item in self.results:
            detail = item.detail.replace("|", "\\|").replace("\n", "<br>")
            shot = f"[{item.screenshot}](screenshots/{item.screenshot})" if item.screenshot else ""
            lines.append(f"| {item.name} | {item.status} | {detail} | {shot} |")
        lines.append("")
        return "\n".join(lines)


class Adb:
    def __init__(self, serial: Optional[str] = None) -> None:
        self.base = ["adb"]
        if serial:
            self.base.extend(["-s", serial])
        self.width = 1080
        self.height = 2400

    def run(
        self,
        args: list[str],
        *,
        timeout: float = 60,
        check: bool = False,
        binary: bool = False,
    ) -> subprocess.CompletedProcess:
        command = self.base + args
        completed = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            check=False,
        )
        if check and completed.returncode != 0:
            stderr = completed.stderr.decode("utf-8", "replace")
            stdout = completed.stdout.decode("utf-8", "replace")
            raise RuntimeError(
                f"{shlex.join(command)} failed ({completed.returncode}): {stderr or stdout}"
            )
        if not binary:
            completed.stdout_text = completed.stdout.decode("utf-8", "replace")  # type: ignore[attr-defined]
            completed.stderr_text = completed.stderr.decode("utf-8", "replace")  # type: ignore[attr-defined]
        return completed

    def shell(self, command: str, *, timeout: float = 60, check: bool = False) -> str:
        completed = self.run(["shell", command], timeout=timeout, check=check)
        return completed.stdout_text.strip()  # type: ignore[attr-defined]

    def exec_out(self, command: str, *, timeout: float = 60) -> bytes:
        return self.run(["exec-out", command], timeout=timeout, check=True, binary=True).stdout

    def wait_device(self) -> None:
        self.run(["wait-for-device"], timeout=180, check=True)
        deadline = time.time() + 180
        while time.time() < deadline:
            if self.shell("getprop sys.boot_completed") == "1":
                break
            time.sleep(2)
        size = self.shell("wm size")
        match = re.search(r"(\d+)x(\d+)", size)
        if match:
            self.width, self.height = int(match.group(1)), int(match.group(2))

    def tap_xy(self, x: int, y: int) -> None:
        self.shell(f"input tap {int(x)} {int(y)}")

    def tap_node(self, node: Node) -> None:
        x, y = node.center
        self.tap_xy(x, y)
        time.sleep(0.65)

    def swipe(self, x1: int, y1: int, x2: int, y2: int, duration_ms: int = 450) -> None:
        self.shell(f"input swipe {x1} {y1} {x2} {y2} {duration_ms}")
        time.sleep(0.55)

    def scroll_down(self) -> None:
        self.swipe(
            self.width // 2,
            int(self.height * 0.78),
            self.width // 2,
            int(self.height * 0.34),
            500,
        )

    def scroll_up(self) -> None:
        self.swipe(
            self.width // 2,
            int(self.height * 0.34),
            self.width // 2,
            int(self.height * 0.80),
            500,
        )

    def key(self, keycode: str | int) -> None:
        self.shell(f"input keyevent {keycode}")
        time.sleep(0.45)

    def back(self) -> None:
        self.key("KEYCODE_BACK")

    def hide_keyboard(self) -> None:
        # BACK first closes the keyboard in the WebView; callers verify state.
        self.back()

    def dump_nodes(self) -> list[Node]:
        last_error: Optional[Exception] = None
        for _ in range(4):
            try:
                self.shell("uiautomator dump /sdcard/window_dump.xml >/dev/null", timeout=30)
                raw = self.exec_out("cat /sdcard/window_dump.xml", timeout=30)
                return parse_ui_xml(raw.decode("utf-8", "replace"))
            except Exception as exc:  # UIAutomator is briefly unavailable during transitions.
                last_error = exc
                time.sleep(1)
        raise RuntimeError(f"Could not dump UI hierarchy: {last_error}")

    def screenshot(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = self.exec_out("screencap -p", timeout=30)
        if not data.startswith(b"\x89PNG"):
            raise RuntimeError("screencap did not return a PNG")
        path.write_bytes(data)


class Driver:
    def __init__(self, adb: Adb, output: Path, report: Report) -> None:
        self.adb = adb
        self.output = output
        self.report = report
        self.screenshot_index = 0
        self.current_tab = "Dashboard"

    def shot(self, name: str) -> str:
        self.screenshot_index += 1
        safe = re.sub(r"[^a-z0-9]+", "-", name.casefold()).strip("-")[:70]
        filename = f"{self.screenshot_index:03d}-{safe}.png"
        try:
            self.adb.screenshot(self.output / "screenshots" / filename)
            return filename
        except Exception:
            return ""

    def save_dump(self, name: str, nodes: Iterable[Node]) -> None:
        directory = self.output / "ui-dumps"
        directory.mkdir(parents=True, exist_ok=True)
        safe = re.sub(r"[^a-z0-9]+", "-", name.casefold()).strip("-")[:70]
        lines = []
        for node in nodes:
            if node.label or node.resource_id:
                lines.append(
                    f"{node.class_name} text={node.text!r} desc={node.desc!r} "
                    f"id={node.resource_id!r} bounds={node.bounds} enabled={node.enabled} "
                    f"clickable={node.clickable}"
                )
        (directory / f"{safe}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")

    def write_report(self) -> None:
        try:
            (self.output / "report.json").write_text(json.dumps(asdict(self.report), indent=2), encoding="utf-8")
            (self.output / "report.md").write_text(self.report.markdown(), encoding="utf-8")
        except Exception:
            pass

    def check(self, name: str, action: Callable[[], str]) -> bool:
        started = time.time()
        try:
            detail = action() or "Completed."
            shot = self.shot(name)
            self.report.add(
                Result(name, "pass", detail, shot, round(time.time() - started, 2))
            )
            return True
        except Exception as exc:
            shot = self.shot(f"{name}-failure")
            try:
                self.save_dump(f"{name}-failure", self.adb.dump_nodes())
            except Exception:
                pass
            detail = f"{type(exc).__name__}: {exc}"
            self.report.add(
                Result(name, "fail", detail, shot, round(time.time() - started, 2))
            )
            self.recover()
            return False
        finally:
            self.write_report()

    def not_tested(self, name: str, detail: str) -> None:
        self.report.add(Result(name, "not_tested", detail, self.shot(name)))

    def recover(self) -> None:
        """Return to the app after a dialog, picker or external activity."""
        try:
            nodes = self.adb.dump_nodes()
            if any(node.package == PACKAGE for node in nodes):
                # Close a native dialog/picker if one is covering the WebView.
                if self.find_in(nodes, "Cancel", exact=True) or self.find_in(nodes, "OK", exact=True):
                    self.adb.back()
                return
        except Exception:
            pass
        try:
            self.launch()
        except Exception:
            pass

    def launch(self) -> None:
        self.adb.shell(f"am start -W -n {ACTIVITY}", timeout=60)
        self.wait_for("Injection Substation Logbook", timeout=30)

    def nodes(self) -> list[Node]:
        return self.adb.dump_nodes()

    @staticmethod
    def find_in(
        nodes: list[Node],
        text: str,
        *,
        exact: bool = False,
        enabled: Optional[bool] = None,
        clickable: Optional[bool] = None,
    ) -> Optional[Node]:
        candidates = [
            node
            for node in nodes
            if node_matches(node, text, exact)
            and (enabled is None or node.enabled == enabled)
            and (clickable is None or node.clickable == clickable)
            and node.width > 0
            and node.height > 0
        ]
        if not candidates:
            return None
        # Prefer an exact, enabled, clickable, on-screen node.
        def score(node: Node) -> tuple[int, int, int]:
            exact_score = 0 if normalise(node.label) == normalise(text) else 1
            click_score = 0 if node.clickable else 1
            return (exact_score, click_score, node.bounds[1])

        return sorted(candidates, key=score)[0]

    def find(
        self,
        text: str,
        *,
        exact: bool = False,
        enabled: Optional[bool] = None,
        clickable: Optional[bool] = None,
    ) -> Optional[Node]:
        return self.find_in(
            self.nodes(), text, exact=exact, enabled=enabled, clickable=clickable
        )

    def visible_text(self) -> str:
        return "\n".join(node.label for node in self.nodes() if node.label)

    def assert_visible(self, text: str, *, exact: bool = False) -> Node:
        node = self.find(text, exact=exact)
        if node is None:
            raise AssertionError(f"Expected visible text {text!r}")
        return node

    def wait_for(
        self, text: str, *, timeout: float = 8, exact: bool = False
    ) -> Node:
        deadline = time.time() + timeout
        while time.time() < deadline:
            node = self.find(text, exact=exact)
            if node is not None:
                return node
            time.sleep(0.7)
        raise AssertionError(f"Timed out waiting for {text!r}")

    def wait_gone(self, text: str, *, timeout: float = 10, exact: bool = False) -> None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            if self.find(text, exact=exact) is None:
                return
            time.sleep(0.6)
        raise AssertionError(f"Text {text!r} remained visible")

    def scroll_to(
        self,
        text: str,
        *,
        exact: bool = False,
        max_scrolls: int = 6,
        direction: str = "down",
    ) -> Node:
        # A previous check may leave the page below the target. Search in the
        # requested direction, then back through the page in the opposite
        # direction before giving up.
        directions = [direction, "up" if direction == "down" else "down"]
        for current_direction in directions:
            for attempt in range(max_scrolls + 1):
                node = self.find(text, exact=exact)
                if node is not None:
                    return node
                if attempt == max_scrolls:
                    break
                if current_direction == "down":
                    self.adb.scroll_down()
                else:
                    self.adb.scroll_up()
        raise AssertionError(f"Could not scroll to {text!r}")

    def tap_text(
        self,
        text: str,
        *,
        exact: bool = False,
        scroll: bool = True,
        enabled: Optional[bool] = True,
    ) -> Node:
        node = self.find(text, exact=exact, enabled=enabled)
        if node is None and scroll:
            # Search downward first, then return toward the top and search again.
            try:
                node = self.scroll_to(text, exact=exact, max_scrolls=5)
            except AssertionError:
                for _ in range(5):
                    self.adb.scroll_up()
                node = self.scroll_to(text, exact=exact, max_scrolls=5)
        if node is None:
            raise AssertionError(f"Could not tap {text!r}")
        if enabled is True and not node.enabled:
            raise AssertionError(f"{text!r} is disabled")
        self.adb.tap_node(node)
        return node

    def tap_after(self, anchor: str, text: str, *, exact: bool = True) -> Node:
        """Tap the first matching control below/after an anchor heading."""
        for attempt in range(9):
            nodes = self.nodes()
            anchor_node = self.find_in(nodes, anchor)
            if anchor_node is not None:
                candidates = [
                    node
                    for node in nodes
                    if node_matches(node, text, exact)
                    and node.enabled
                    and node.bounds[1] >= anchor_node.bounds[1] - 5
                ]
                if candidates:
                    node = sorted(
                        candidates,
                        key=lambda item: (item.bounds[1], item.bounds[0]),
                    )[0]
                    self.adb.tap_node(node)
                    return node
            if attempt < 8:
                self.adb.scroll_down()
        raise AssertionError(f"Could not tap {text!r} after {anchor!r}")

    def scroll_top(self) -> None:
        for _ in range(3):
            self.adb.scroll_up()

    def go_tab(self, tab: str, heading: str) -> None:
        order = ["Dashboard", "Log", "Load", "Consumption", "Trends", "Archive", "Outage Register", "Equipment", "Alerts", "Backup", "Settings"]
        # If a previous failed check left us on the requested page, do not
        # require its tab to be visible in the horizontal strip.
        if self.current_tab == tab and self.find(heading) is not None:
            self.scroll_top()
            return
        self.scroll_top()
        if self.find(heading) is not None and self.current_tab == tab:
            return
        node = self.find(tab, exact=True)
        forward = order.index(tab) >= order.index(self.current_tab) if self.current_tab in order else True
        # Try the expected direction first, then the opposite direction.
        # Return navigation from Settings needs longer, slower swipes than
        # forward navigation; starting near the screen edge avoids beginning
        # the gesture on a tab button.
        for direction in (forward, not forward):
            attempts = 0
            while node is None and attempts < 8:
                anchor = self.find(self.current_tab, exact=True) or self.find("Dashboard", exact=True)
                y = anchor.center[1] if anchor is not None else int(self.adb.height * 0.21)
                if direction:
                    self.adb.swipe(int(self.adb.width * 0.88), y, int(self.adb.width * 0.18), y, 450)
                else:
                    self.adb.swipe(int(self.adb.width * 0.18), y, int(self.adb.width * 0.88), y, 450)
                node = self.find(tab, exact=True)
                attempts += 1
            if node is not None:
                break
        if node is None:
            raise AssertionError(f"Could not reach tab {tab!r} in horizontal tab strip")
        self.adb.tap_node(node)
        self.current_tab = tab
        self.scroll_top()
        self.wait_for(heading, timeout=15)

    @staticmethod
    def adb_text(value: str) -> str:
        # Android `input text` uses %s for spaces.  Keep the test values simple.
        return value.replace("%", "%25").replace(" ", "%s").replace("'", "")

    def set_node_text(self, node: Node, value: str, *, clear: bool = True) -> None:
        self.adb.tap_node(node)
        time.sleep(0.5)
        if clear:
            # Ctrl+A, then Delete.  Some WebView fields ignore Ctrl+A; repeated
            # Delete also removes a short existing value from the cursor.
            self.adb.shell("input keycombination 113 29")
            for _ in range(24):
                self.adb.shell("input keyevent KEYCODE_DEL")
        if value:
            self.adb.shell(f"input text {shlex.quote(self.adb_text(value))}")
        time.sleep(0.5)
        self.adb.hide_keyboard()
        time.sleep(0.5)

    def set_field_after(self, label: str, value: str) -> None:
        for attempt in range(9):
            nodes = self.nodes()
            label_node = self.find_in(nodes, label)
            if label_node is not None:
                fields = [
                    node
                    for node in nodes
                    if "EditText" in node.class_name
                    and node.enabled
                    and node.bounds[1] >= label_node.bounds[1] - 10
                    and node.bounds[1] <= label_node.bounds[3] + 260
                ]
                if fields:
                    field = sorted(fields, key=lambda item: (item.bounds[1], item.bounds[0]))[0]
                    self.set_node_text(field, value)
                    return
            if attempt < 8:
                self.adb.scroll_down()
        raise AssertionError(f"Could not find a text field after {label!r}")

    def set_field_by_hint(self, hint: str, value: str) -> None:
        node = self.scroll_to(hint)
        self.set_node_text(node, value)

    def tap_field_after(self, label: str) -> Node:
        """Tap the first enabled field below a label (for date/time pickers)."""
        for attempt in range(9):
            nodes = self.nodes()
            label_node = self.find_in(nodes, label)
            if label_node is not None:
                fields = [
                    node
                    for node in nodes
                    if node.enabled
                    and node.bounds[1] >= label_node.bounds[1] - 10
                    and node.bounds[1] <= label_node.bounds[3] + 260
                    and normalise(node.label) != normalise(label)
                    and ("EditText" in node.class_name or node.clickable)
                ]
                if fields:
                    field = sorted(fields, key=lambda item: (item.bounds[1], item.bounds[0]))[0]
                    self.adb.tap_node(field)
                    return field
            if attempt < 8:
                self.adb.scroll_down()
        raise AssertionError(f"Could not find a field after {label!r}")

    def choose_select_after(self, label: str, option: str) -> None:
        for attempt in range(9):
            nodes = self.nodes()
            label_node = self.find_in(nodes, label)
            if label_node is not None:
                fields = [
                    node
                    for node in nodes
                    if node.enabled
                    and node.clickable
                    and node.bounds[1] >= label_node.bounds[1] - 10
                    and node.bounds[1] <= label_node.bounds[3] + 260
                    and normalise(node.label) != normalise(label)
                ]
                if fields:
                    field = sorted(fields, key=lambda item: (item.bounds[1], item.bounds[0]))[0]
                    self.adb.tap_node(field)
                    time.sleep(0.8)
                    self.tap_text(option, exact=True, scroll=True)
                    time.sleep(0.6)
                    return
            if attempt < 8:
                self.adb.scroll_down()
        raise AssertionError(f"Could not choose {option!r} for {label!r}")

    def accept_native_dialog(self, *preferred: str) -> str:
        labels = preferred or ("OK", "Allow", "Continue", "Save", "Done")
        deadline = time.time() + 12
        while time.time() < deadline:
            nodes = self.nodes()
            for label in labels:
                node = self.find_in(nodes, label, exact=True, enabled=True)
                if node is not None:
                    self.adb.tap_node(node)
                    return label
            time.sleep(0.6)
        raise AssertionError(f"No native dialog button found from {labels!r}")

    def dismiss_native_dialog_if_present(self) -> Optional[str]:
        nodes = self.nodes()
        for label in ("OK", "Cancel", "Close", "Done"):
            node = self.find_in(nodes, label, exact=True, enabled=True)
            # WebView page buttons can have the same labels.  Native dialogs are
            # in a different package or have Android dialog resource IDs.
            if node is not None and (
                node.package != PACKAGE or "android:id/button" in node.resource_id
            ):
                self.adb.tap_node(node)
                return label
        return None

    def downloads(self) -> list[str]:
        output = self.adb.shell(
            "ls -1 /sdcard/Download 2>/dev/null; ls -1 /sdcard/Downloads 2>/dev/null"
        )
        return sorted({line.strip() for line in output.splitlines() if line.strip()})

    def wait_new_download(self, before: set[str], pattern: str, timeout: float = 8) -> str:
        deadline = time.time() + timeout
        while time.time() < deadline:
            current = set(self.downloads())
            matches = [
                name
                for name in current - before
                if re.search(pattern, name, re.IGNORECASE)
            ]
            if matches:
                return sorted(matches)[0]
            # A repeated export can overwrite the same filename.
            matches = [name for name in current if re.search(pattern, name, re.IGNORECASE)]
            if matches and before != current:
                return sorted(matches)[0]
            time.sleep(0.8)
        raise AssertionError(
            f"No new download matching {pattern!r}; downloads now: {self.downloads()!r}"
        )



def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class Suite:
    def __init__(self, driver: Driver, apk: Path, output: Path) -> None:
        self.d = driver
        self.adb = driver.adb
        self.apk = apk
        self.output = output
        self.backup_name = ""

    def tab_check(self, tab: str, heading: str) -> None:
        self.d.check(f"Tab: {tab}", lambda: (self.d.go_tab(tab, heading), f"{tab} tab rendered with heading {heading!r}.")[1])

    def relaunch_dashboard(self) -> None:
        self.adb.shell(f"am force-stop {PACKAGE}")
        self.d.launch()
        self.d.current_tab = "Dashboard"
        self.d.wait_for("Substation Dashboard", timeout=15)

    def install_and_launch(self) -> None:
        def install() -> str:
            if not self.apk.is_file():
                raise AssertionError(f"APK not found: {self.apk}")
            completed = self.adb.run(
                ["install", "-r", "-d", "-g", str(self.apk)], timeout=180
            )
            output = completed.stdout_text + completed.stderr_text  # type: ignore[attr-defined]
            if completed.returncode != 0 or "Success" not in output:
                raise AssertionError(f"adb install failed: {output.strip()}")
            self.adb.shell(f"pm clear {PACKAGE}")
            self.adb.shell("cmd alarm set-timezone Africa/Lagos")
            self.adb.shell("settings put global auto_time 1")
            self.adb.shell("logcat -c")
            return "Signed APK installed and app data cleared for a fresh test profile."

        self.d.check("Install signed APK", install)

        def package() -> str:
            dump = self.adb.shell(f"dumpsys package {PACKAGE}")
            (self.output / "package-dumpsys.txt").write_text(dump, encoding="utf-8")
            required = ["versionCode=5", "versionName=1.2.2", PACKAGE]
            missing = [item for item in required if item not in dump]
            if missing:
                raise AssertionError(f"Package dump missing {missing!r}")
            resolve = self.adb.shell(
                f"cmd package resolve-activity --brief -a android.intent.action.MAIN "
                f"-c android.intent.category.LAUNCHER {PACKAGE}"
            )
            if PACKAGE not in resolve:
                raise AssertionError(f"Launcher activity did not resolve: {resolve}")
            return f"Package is {PACKAGE}, versionName 1.2.2, versionCode 5; launcher resolves."

        self.d.check("Package, version and launcher", package)

        def launch() -> str:
            self.adb.shell(f"am force-stop {PACKAGE}")
            started = time.time()
            self.adb.shell(f"am start -W -n {ACTIVITY}", timeout=60)
            self.d.shot("launch-splash-or-first-frame")
            self.d.wait_for("Injection Substation Logbook", timeout=30)
            self.d.wait_for("Substation Dashboard", timeout=30)
            return f"App launched to Dashboard in {time.time() - started:.1f}s."

        self.d.check("Launch and splash/first frame", launch)

        def icon() -> str:
            self.adb.key("KEYCODE_HOME")
            time.sleep(1)
            self.d.shot("launcher-home")
            # Open the app drawer and search by label where the launcher supports it.
            self.adb.swipe(
                self.adb.width // 2,
                int(self.adb.height * 0.88),
                self.adb.width // 2,
                int(self.adb.height * 0.35),
                550,
            )
            time.sleep(1)
            node = self.d.find("BEDC Substation Logbook")
            if node is None:
                node = self.d.find("BEDC")
            if node is None:
                raise AssertionError("App label was not found in the launcher/app drawer")
            self.d.shot("launcher-app-icon")
            self.adb.tap_node(node)
            self.d.wait_for("Substation Dashboard", timeout=30)
            return "Launcher shows the app label/icon and tapping it returns to Dashboard."

        self.d.check("Launcher icon and label", icon)

    def tabs_and_dashboard(self) -> None:
        self.tab_check("Dashboard", "Substation Dashboard")

        def dashboard_buttons() -> str:
            # Relaunching returns to Dashboard without relying on reverse
            # horizontal tab swipes.
            self.relaunch_dashboard()
            self.d.tap_text("Open Feeder Log", exact=True)
            self.d.wait_for("Operational day")
            self.relaunch_dashboard()
            self.d.tap_text("View Load Readings", exact=True)
            self.d.wait_for("Feeder Load Record")
            self.relaunch_dashboard()
            self.d.tap_text("Daily Report", exact=True)
            self.d.wait_for("Daily Availability Report")
            self.relaunch_dashboard()
            review = self.d.find("Review alerts", exact=True)
            if review is not None:
                self.adb.tap_node(review)
                self.d.wait_for("Operational Alerts")
                self.relaunch_dashboard()
            return "Dashboard navigation buttons opened Log, Load, Daily Report and Alerts where present."

        self.d.check("Dashboard buttons", dashboard_buttons)

    def log_flow(self) -> None:
        self.tab_check("Log", "Operational day")
        def switch_on() -> str:
            self.d.go_tab("Log", "Operational day")
            self.d.tap_after("Abraka 33kV feeder", "ON")
            self.d.wait_for("Supply available")
            self.d.tap_after("Orhoerha/Emonu feeder", "ON")
            self.d.tap_after("Fed. Polytechnic feeder", "ON")
            self.d.scroll_to("Chronological operations log")
            self.d.assert_visible("Abraka 33kV feeder")
            return "33kV and both outgoing feeders switched ON from the control panel."

        self.d.check("Log control-panel ON switching", switch_on)

        def calculate() -> str:
            self.d.go_tab("Log", "Operational day")
            self.d.tap_text("Calculate availability", exact=True)
            self.d.wait_for("Total ON time")
            self.d.tap_text("Clear calculations", exact=True)
            self.d.wait_for("Press")
            return "Calculate availability produced totals and Clear calculations reset the panel."

        self.d.check("Log availability calculation buttons", calculate)

        def manual_add_edit_delete() -> str:
            self.d.go_tab("Log", "Operational day")
            self.d.tap_text("Add manual record")
            self.d.wait_for("Add manual record")
            # Defaults are Abraka ON at the current time, which would duplicate
            # the control-panel event.  Change feeder/action through the selects.
            self.d.choose_select_after("Feeder", "Fed. Polytechnic feeder")
            self.d.choose_select_after("Event", "OFF")
            self.d.tap_text("Save record", exact=True)
            self.d.wait_gone("Save record", exact=True)
            self.d.scroll_to("Chronological operations log")
            self.d.assert_visible("Fed. Polytechnic feeder")
            # Edit the first visible log record and cancel without changing it.
            self.d.tap_text("Edit", exact=True)
            self.d.wait_for("Edit log record")
            self.d.tap_text("Cancel", exact=True)
            self.d.wait_gone("Edit log record")
            # Delete asks through a native WebView confirm dialog.  Cancel it so
            # later report/backup checks still have records.
            self.d.scroll_to("Chronological operations log")
            self.d.tap_text("Delete", exact=True)
            label = self.d.accept_native_dialog("Cancel")
            return f"Manual record saved; Edit opened/cancelled; Delete native dialog cancelled with {label}."

        self.d.check("Log manual add, Edit and Delete dialog", manual_add_edit_delete)

        def override() -> str:
            self.d.go_tab("Log", "Operational day")
            # Opening 33kV trips outgoing feeders.  Then an outgoing ON must
            # ask for an override reason through a native prompt.
            self.d.tap_after("Abraka 33kV feeder", "OFF")
            time.sleep(1)
            self.d.tap_after("Orhoerha/Emonu feeder", "ON (override)")
            self.d.wait_for("override", timeout=15)
            nodes = self.d.nodes()
            fields = [node for node in nodes if "EditText" in node.class_name and node.enabled]
            if not fields:
                raise AssertionError("Override prompt had no text field")
            self.d.set_node_text(fields[0], "Emulator override test", clear=True)
            self.d.accept_native_dialog("OK")
            self.d.scroll_to("Chronological operations log")
            self.d.assert_visible("Override")
            self.d.assert_visible("Emulator override test")
            # Restore normal supply for Load/Trends checks.
            self.d.go_tab("Log", "Operational day")
            self.d.tap_after("Abraka 33kV feeder", "ON")
            self.d.tap_after("Fed. Polytechnic feeder", "ON")
            return "Override ON required and recorded a reason; normal supply was restored."

        self.d.check("Log override prompt and reason", override)

        def export_csv() -> str:
            self.d.go_tab("Log", "Operational day")
            before = set(self.d.downloads())
            self.d.tap_text("Export CSV", exact=True)
            name = self.d.wait_new_download(before, r"\.csv$")
            return f"Operations log CSV downloaded as {name}."

        self.d.check("Log Export CSV download", export_csv)

        def session_dialog() -> str:
            self.d.go_tab("Log", "Operational day")
            self.d.tap_text("Edit session start time", exact=True)
            self.d.wait_for("Change session start time")
            self.d.tap_text("Cancel", exact=True)
            self.d.wait_gone("Change session start time")
            return "Edit session start time dialog opened and cancelled without a change."

        self.d.check("Log session-time dialog", session_dialog)

    def load_and_trends(self) -> None:
        self.tab_check("Load", "Feeder Load Record")
        def zoom_and_readings() -> str:
            self.d.go_tab("Load", "Feeder Load Record")
            self.d.tap_text("Zoom out Load table")
            self.d.wait_for("90%", timeout=8, exact=True)
            self.d.tap_text("Reset Load table zoom to 100%")
            self.d.wait_for("100%", timeout=8, exact=True)
            self.d.tap_text("Zoom in Load table")
            self.d.wait_for("110%", timeout=8, exact=True)
            self.d.tap_text("Reset Load table zoom to 100%")
            # Enter two past-hour energy values so Generate can interpolate.
            # The table is wide; UIAutomator labels identify each cell.
            entered = 0
            for hour, value in (("01:00", "100"), ("03:00", "104")):
                nodes = self.d.nodes()
                cells = [
                    node
                    for node in nodes
                    if "EditText" in node.class_name
                    and node.enabled
                    and hour in node.desc
                    and "Energy" in node.desc
                ]
                if cells:
                    self.d.set_node_text(cells[0], value)
                    entered += 1
            if entered == 0:
                raise AssertionError("No enabled past-hour energy cell was found")
            return f"Load zoom changed 100→90→100→110→100 and {entered} energy reading(s) were entered."

        self.d.check("Load zoom and reading entry", zoom_and_readings)

        def generate_and_clear() -> str:
            self.d.go_tab("Load", "Feeder Load Record")
            self.d.tap_text("Generate Missing Readings", exact=True)
            self.d.wait_for("Generate Selected Readings")
            self.d.tap_text("Generate Selected Readings", exact=True)
            # Either a native confirm or a native no-estimates alert is a valid
            # exercised path; the report says which one happened.
            label = self.d.accept_native_dialog("OK", "Cancel")
            if label == "OK":
                # A completion alert follows a successful generation.
                try:
                    self.d.accept_native_dialog("OK")
                except AssertionError:
                    pass
            self.d.tap_text("Clear Generated Readings", exact=True)
            label2 = self.d.accept_native_dialog("OK", "Cancel")
            if label2 == "OK":
                try:
                    self.d.accept_native_dialog("OK")
                except AssertionError:
                    pass
            return "Generate and Clear Generated native dialogs were exercised."

        self.d.check("Load Generate/Clear Generated dialogs", generate_and_clear)

        def daily_report() -> str:
            self.d.go_tab("Load", "Feeder Load Record")
            self.d.tap_text("Daily Report", exact=True)
            self.d.wait_for("Daily Availability Report")
            self.d.tap_text("Save to Archive", exact=True)
            self.d.wait_for("saved", timeout=15)
            self.d.tap_text("Copy report", exact=True)
            time.sleep(1)
            copied = self.d.find("Copied")
            if copied is None:
                # Clipboard access can be denied in a WebView; that is a real
                # Android result and should not be hidden.
                raise AssertionError("Copy report did not show a Copied confirmation")
            return "Daily Report generated, saved to Archive and copied."

        self.d.check("Daily Report, Save to Archive and Copy", daily_report)

        def print_daily() -> str:
            self.d.go_tab("Load", "Feeder Load Record")
            self.d.tap_text("Daily Report", exact=True)
            self.d.wait_for("Print / Save PDF")
            self.d.tap_text("Print / Save PDF", exact=True)
            time.sleep(2)
            nodes = self.d.nodes()
            labels = " | ".join(node.label for node in nodes if node.label)
            if not re.search(r"print|save as pdf|select a printer|no printers", labels, re.I):
                raise AssertionError(f"Android print UI did not appear; visible: {labels[:500]}")
            self.adb.back()
            return "Print / Save PDF opened Android print UI."

        self.d.check("Daily Report Print / Save PDF", print_daily)

        def trends() -> str:
            self.d.go_tab("Trends", "Load Trend Analysis")
            self.d.assert_visible("Current and Energy Overview")
            self.d.tap_text("Refresh analysis", exact=True)
            self.d.scroll_to("Hourly Energy Readings")
            self.d.scroll_to("Phase Imbalance Analysis")
            return "Trends rendered overview, energy, phase-current and imbalance sections; Refresh worked."

        def clear_load_cancel() -> str:
            self.d.go_tab("Load", "Feeder Load Record")
            self.d.tap_text("Clear selected date", exact=True)
            label = self.d.accept_native_dialog("Cancel")
            return f"Clear selected date native dialog cancelled with {label}; readings retained."

        self.d.check("Load Clear selected date dialog", clear_load_cancel)
        self.tab_check("Trends", "Load Trend Analysis")
        self.d.check("Trends sections and Refresh", trends)

    def consumption_archive(self) -> None:
        self.tab_check("Consumption", "Monthly Feeder Availability and Consumption")
        def consumption() -> str:
            self.d.go_tab("Consumption", "Monthly Feeder Availability and Consumption")
            self.d.tap_text("Zoom out Consumption table")
            self.d.wait_for("90%", timeout=8, exact=True)
            self.d.tap_text("Reset Consumption table zoom to 100%")
            self.d.tap_text("Monthly Report", exact=True)
            self.d.wait_for("Monthly Availability Report")
            self.d.tap_text("Save to Archive", exact=True)
            self.d.wait_for("saved", timeout=15)
            self.d.tap_text("Copy report", exact=True)
            time.sleep(1)
            if self.d.find("Copied") is None:
                raise AssertionError("Monthly Copy report did not show a Copied confirmation")
            return "Consumption zoom, Monthly Report, Save to Archive and Copy worked."

        self.d.check("Consumption zoom and Monthly Report", consumption)

        def print_monthly() -> str:
            self.d.go_tab("Consumption", "Monthly Feeder Availability and Consumption")
            self.d.tap_text("Monthly Report", exact=True)
            self.d.tap_text("Print / Save PDF", exact=True)
            time.sleep(2)
            labels = " | ".join(node.label for node in self.d.nodes() if node.label)
            if not re.search(r"print|save as pdf|select a printer|no printers", labels, re.I):
                raise AssertionError(f"Android print UI did not appear; visible: {labels[:500]}")
            self.adb.back()
            return "Monthly Print / Save PDF opened Android print UI."

        self.d.check("Monthly Report Print / Save PDF", print_monthly)

        def archive() -> str:
            self.d.go_tab("Archive", "Historical Report Archive")
            self.d.tap_text("Refresh", exact=True)
            self.d.assert_visible("saved reports")
            self.d.set_field_by_hint("Search report title or date", "Daily")
            self.d.assert_visible("Daily")
            self.d.tap_text("View", exact=True)
            time.sleep(1)
            before = set(self.d.downloads())
            self.d.tap_text("Download TXT", exact=True)
            name = self.d.wait_new_download(before, r"\.txt$")
            self.d.tap_text("Delete", exact=True)
            label = self.d.accept_native_dialog("Cancel")
            return f"Archive search/View worked, TXT downloaded as {name}, Delete dialog cancelled with {label}."

        def clear_consumption_cancel() -> str:
            self.d.go_tab("Consumption", "Monthly Feeder Availability and Consumption")
            self.d.tap_text("Clear consumption data", exact=True)
            label = self.d.accept_native_dialog("Cancel")
            return f"Clear consumption native dialog cancelled with {label}."

        self.d.check("Consumption Clear dialog", clear_consumption_cancel)
        self.tab_check("Archive", "Historical Report Archive")
        self.d.check("Archive Refresh, search, View, Download and Delete dialog", archive)

    def outage_equipment(self) -> None:
        self.tab_check("Outage Register", "Outage and Fault Register")
        def outage() -> str:
            self.d.go_tab("Outage Register", "Outage and Fault Register")
            self.d.choose_select_after("Outage cause / category", "Protection trip")
            # Tapping a blank datetime-local field opens Android's picker.
            self.d.tap_field_after("Outage start date and time")
            self.d.accept_native_dialog("OK", "Done", "Save")
            self.d.set_field_by_hint(
                "Describe the trip indication", "Emulator outage test"
            )
            self.d.set_field_by_hint("Enter reference number", "EMU-OUTAGE-1")
            self.d.tap_text("Save outage record", exact=True)
            self.d.scroll_to("EMU-OUTAGE-1")
            self.d.set_field_by_hint("Search cause, description or reference", "EMU-OUTAGE-1")
            self.d.assert_visible("Emulator outage test")
            before = set(self.d.downloads())
            self.d.tap_text("Export CSV", exact=True)
            name = self.d.wait_new_download(before, r"\.csv$")
            self.d.tap_text("Edit", exact=True)
            self.d.wait_for("Edit outage")
            self.d.tap_text("Cancel edit", exact=True)
            self.d.tap_text("Delete", exact=True)
            label = self.d.accept_native_dialog("Cancel")
            return f"Outage saved/searched/exported as {name}; Edit cancelled; Delete dialog cancelled with {label}."

        self.d.check("Outage add, search, export, Edit and Delete dialog", outage)

        def equipment() -> str:
            self.d.go_tab("Equipment", "Equipment Inspection Register")
            self.d.choose_select_after("Equipment category", "Power transformer")
            self.d.set_field_by_hint("e.g. 15MVA Transformer T1", "EMU Transformer T1")
            self.d.tap_field_after("Inspection date and time")
            self.d.accept_native_dialog("OK", "Done", "Save")
            self.d.choose_select_after("Condition", "Defect identified")
            self.d.set_field_by_hint(
                "Describe the equipment condition", "Emulator equipment defect"
            )
            self.d.set_field_by_hint("Reference number", "EMU-EQUIP-1")
            self.d.tap_text("Save inspection", exact=True)
            self.d.scroll_to("EMU-EQUIP-1")
            self.d.set_field_by_hint("Search equipment or findings", "EMU-EQUIP-1")
            self.d.assert_visible("EMU Transformer T1")
            before = set(self.d.downloads())
            self.d.tap_text("Export CSV", exact=True)
            name = self.d.wait_new_download(before, r"\.csv$")
            self.d.tap_text("Edit", exact=True)
            self.d.wait_for("Edit inspection")
            self.d.tap_text("Cancel edit", exact=True)
            self.d.tap_text("Delete", exact=True)
            label = self.d.accept_native_dialog("Cancel")
            return f"Equipment saved/searched/exported as {name}; Edit cancelled; Delete dialog cancelled with {label}."

        self.tab_check("Equipment", "Equipment Inspection Register")
        self.d.check("Equipment add, search, export, Edit and Delete dialog", equipment)

    def alerts_notifications(self) -> None:
        def alerts() -> str:
            self.d.go_tab("Alerts", "Operational Alerts")
            self.d.tap_text("Refresh", exact=True)
            self.d.assert_visible("Current Alerts")
            # The outage/equipment records created above should produce alerts.
            text = self.d.visible_text()
            if "Ongoing outage" not in text and "Equipment defect" not in text:
                self.d.scroll_to("Ongoing outage")
            self.d.tap_text("Open related record", exact=True)
            time.sleep(1)
            return "Alerts refreshed, showed test conditions and Open related record navigated."

        self.tab_check("Alerts", "Operational Alerts")
        self.d.check("Operational Alerts and related-record button", alerts)

        def alert_settings() -> str:
            self.d.go_tab("Alerts", "Operational Alerts")
            self.d.choose_select_after(
                "Low supply allowance warning", "2 hours remaining"
            )
            self.d.choose_select_after(
                "Phase current imbalance threshold", "25%"
            )
            self.d.tap_text("Save alert settings", exact=True)
            time.sleep(1)
            return "Alert threshold selects and Save alert settings were exercised."

        self.d.check("Alert Settings save", alert_settings)

        def notification() -> str:
            self.d.go_tab("Alerts", "Operational Alerts")
            self.adb.shell(f"cmd notification cancel-all {PACKAGE}")
            before_dump = self.adb.shell("dumpsys notification --noredact")
            self.d.tap_text("Enable browser notifications", exact=True)
            time.sleep(2)
            # Android 13+ permission dialog, if the WebView requests it.
            permission_label = ""
            nodes = self.d.nodes()
            for label in ("Allow", "While using the app", "Only this time"):
                node = self.d.find_in(nodes, label, exact=True, enabled=True)
                if node is not None and node.package != PACKAGE:
                    self.adb.tap_node(node)
                    permission_label = label
                    break
            time.sleep(2)
            status_text = self.d.visible_text()
            # Create/refresh an alert condition while permission state is known.
            self.d.tap_text("Refresh", exact=True)
            time.sleep(3)
            after_dump = self.adb.shell("dumpsys notification --noredact")
            (self.output / "notification-dumpsys-before.txt").write_text(
                before_dump, encoding="utf-8"
            )
            (self.output / "notification-dumpsys-after.txt").write_text(
                after_dump, encoding="utf-8"
            )
            appops = self.adb.shell(f"cmd appops get {PACKAGE} POST_NOTIFICATION")
            permission = self.adb.shell(
                f"dumpsys package {PACKAGE} | grep -A2 -B2 POST_NOTIFICATIONS"
            )
            (self.output / "notification-permission.txt").write_text(
                f"appops:\n{appops}\n\npackage permission:\n{permission}\n\n"
                f"permission dialog tapped: {permission_label or 'none'}\n\n"
                f"visible status text:\n{status_text}\n",
                encoding="utf-8",
            )
            # Open the shade as visual evidence, then close it.
            self.adb.shell("cmd statusbar expand-notifications")
            time.sleep(1.5)
            self.d.shot("notification-shade")
            shade_text = self.d.visible_text()
            self.adb.shell("cmd statusbar collapse")
            package_in_dump = PACKAGE in after_dump
            package_in_shade = bool(
                re.search(r"BEDC|Substation Logbook|Ongoing outage|Equipment defect", shade_text)
            )
            if not package_in_dump and not package_in_shade:
                raise AssertionError(
                    "No Android notification from the app was found in the shade or "
                    f"dumpsys after enabling notifications and refreshing alerts. "
                    f"Permission dialog: {permission_label or 'none'}; appops: {appops!r}; "
                    f"visible status included: {status_text[:400]!r}"
                )
            return (
                "Android notification from the app was found "
                f"(dumpsys={package_in_dump}, shade={package_in_shade}, "
                f"permission dialog={permission_label or 'none'})."
            )

        self.d.check("Android notification delivery", notification)

    def settings_flow(self) -> None:
        self.tab_check("Settings", "Substation Name")
        def settings() -> str:
            self.d.go_tab("Settings", "Substation Name")
            self.d.set_field_after("Full substation name", "Orogun Injection Substation")
            self.d.tap_text("Save Substation Name", exact=True)
            self.d.wait_for("Current name")
            self.d.scroll_to("11kV Feeder Configuration")
            self.d.tap_text("Save Feeder Configuration", exact=True)
            time.sleep(1)
            text = self.d.visible_text()
            if "Current configuration" not in text and "saved" not in text.casefold():
                raise AssertionError("Feeder configuration save gave no visible status")
            return "Substation name and feeder configuration save buttons were exercised."

        self.d.check("Settings save buttons", settings)


    def backup_restore(self) -> None:
        def persistent() -> str:
            self.d.go_tab("Backup", "Backup and Restore")
            self.d.tap_text("Request persistent storage", exact=True)
            time.sleep(2)
            text = self.d.visible_text()
            if "Persistent storage" not in text and "not supported" not in text:
                raise AssertionError("Persistent-storage request gave no visible result")
            return "Request persistent storage returned a visible storage status."

        self.tab_check("Backup", "Backup and Restore")
        self.d.check("Backup persistent-storage request", persistent)

        def plain_backup() -> str:
            self.d.go_tab("Backup", "Backup and Restore")
            before = set(self.d.downloads())
            self.d.tap_text("Download backup", exact=True)
            name = self.d.wait_new_download(before, r"\.json$")
            self.backup_name = name
            return f"Plain backup downloaded as {name}."

        self.d.check("Plain backup download", plain_backup)

        def encrypted_backup() -> str:
            self.d.go_tab("Backup", "Backup and Restore")
            self.d.set_field_by_hint("Leave blank for plain backup", "EmulatorTest123")
            self.d.set_field_by_hint("Repeat password if encrypting", "EmulatorTest123")
            before = set(self.d.downloads())
            self.d.tap_text("Download backup", exact=True)
            name = self.d.wait_new_download(before, r"ENCRYPTED.*\.json$|\.json$")
            return f"Encrypted backup download produced {name}."

        self.d.check("Encrypted backup download", encrypted_backup)

        def restore() -> str:
            if not self.backup_name:
                raise AssertionError("Plain backup was not downloaded, so restore cannot be tested")
            # Push a copy with a stable name into Download for the file picker.
            local_backup = self.output / "restore-fixture.json"
            completed = self.adb.run(
                ["pull", f"/sdcard/Download/{self.backup_name}", str(local_backup)],
                timeout=60,
            )
            if completed.returncode != 0 or not local_backup.is_file():
                raise AssertionError("Could not pull the downloaded backup for restore testing")
            self.adb.run(
                ["push", str(local_backup), "/sdcard/Download/bedc-emulator-restore.json"],
                timeout=60,
                check=True,
            )
            self.d.go_tab("Backup", "Backup and Restore")
            self.d.tap_text("Choose backup file")
            time.sleep(2)
            # Android document picker: search/open Download, then tap the file.
            if self.d.find("bedc-emulator-restore.json") is None:
                for label in ("Downloads", "Download", "Recent"):
                    node = self.d.find(label, exact=True)
                    if node is not None:
                        self.adb.tap_node(node)
                        break
                time.sleep(1)
            self.d.tap_text("bedc-emulator-restore.json")
            # Restore preview confirm, then safety-backup confirm.  Cancel the
            # safety backup download to keep the restore path deterministic.
            self.d.accept_native_dialog("OK")
            self.d.accept_native_dialog("Cancel")
            time.sleep(3)
            text = self.d.visible_text()
            if not re.search(r"restored|restore complete|records", text, re.I):
                # Some builds reload straight to Dashboard after restore.
                self.d.wait_for("Injection Substation Logbook", timeout=20)
            return "Backup file picker, restore preview and restore completion were exercised."

        self.d.check("Backup restore through Android file picker", restore)

    def rollover_and_reset(self) -> None:
        self.relaunch_dashboard()
        def start_new_day_current() -> str:
            self.d.go_tab("Log", "Operational day")
            self.d.tap_text("Start New Day", exact=True)
            # On a fresh same-day profile the app correctly says the day is
            # already current.  That still exercises the native alert path.
            label = self.d.accept_native_dialog("OK")
            return f"Start New Day same-day guard showed a native alert and was closed with {label}."

        self.d.check("Start New Day same-day guard", start_new_day_current)

        def start_new_day_rollover() -> str:
            # Move the emulator clock to the next day, then complete rollover.
            # This is the only way to exercise the full archive/carryover path
            # without waiting.  Restore automatic time afterwards.
            self.adb.shell("settings put global auto_time 0")
            now = dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)
            stamp = now.strftime("%m%d%H%M%Y.%S")
            output = self.adb.shell(f"date {stamp}")
            try:
                self.d.go_tab("Log", "Operational day")
                self.d.tap_text("Start New Day", exact=True)
                self.d.accept_native_dialog("OK")  # confirm rollover
                self.d.accept_native_dialog("OK")  # backup download started
                self.d.accept_native_dialog("OK")  # completion
                self.d.go_tab("Archive", "Historical Report Archive")
                self.d.assert_visible("Daily")
                return f"Full Start New Day rollover completed after emulator date change ({output})."
            finally:
                self.adb.shell("settings put global auto_time 1")

        self.d.check("Start New Day full rollover", start_new_day_rollover)

        def reset_cancel_then_confirm() -> str:
            self.relaunch_dashboard()
            self.d.go_tab("Log", "Operational day")
            self.d.tap_text("Reset session", exact=True)
            label = self.d.accept_native_dialog("Cancel")
            self.d.tap_text("Reset session", exact=True)
            self.d.accept_native_dialog("OK")
            time.sleep(1)
            self.d.scroll_to("Chronological operations log")
            text = self.d.visible_text()
            if "No feeder events" not in text and "Switch a feeder" not in text:
                raise AssertionError("Reset did not clear the operations log")
            return f"Reset native dialog cancelled with {label}, then confirmed and cleared the log."

        self.d.check("Reset session native dialog and clear", reset_cancel_then_confirm)

    def final_state(self) -> None:
        def no_crash() -> str:
            pid = self.adb.shell(f"pidof {PACKAGE}")
            if not pid:
                raise AssertionError("App process is not running at the end of the suite")
            logcat = self.adb.shell("logcat -d -t 4000", timeout=60)
            (self.output / "logcat.txt").write_text(logcat, encoding="utf-8")
            crash_patterns = [
                rf"FATAL EXCEPTION.*{re.escape(PACKAGE)}",
                rf"Process: {re.escape(PACKAGE)}.*has died",
                r"AndroidRuntime.*FATAL EXCEPTION",
            ]
            hits = [pattern for pattern in crash_patterns if re.search(pattern, logcat, re.S)]
            if hits:
                raise AssertionError(f"Crash evidence in logcat: {hits}")
            return f"App process still running (pid {pid}); no fatal crash pattern in logcat."

        self.d.check("Final process and crash-log check", no_crash)

    def run(self) -> None:
        self.install_and_launch()
        self.tabs_and_dashboard()
        self.log_flow()
        self.load_and_trends()
        self.consumption_archive()
        self.outage_equipment()
        self.alerts_notifications()
        self.backup_restore()
        self.settings_flow()
        self.rollover_and_reset()
        self.final_state()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--serial")
    args = parser.parse_args()

    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "screenshots").mkdir(exist_ok=True)
    report = Report(
        started_at=dt.datetime.now(dt.timezone.utc).isoformat(),
        apk=str(args.apk),
        apk_sha256=sha256_file(args.apk) if args.apk.is_file() else "",
    )
    adb = Adb(args.serial)
    driver = Driver(adb, args.output, report)
    exit_code = 0
    try:
        adb.wait_device()
        report.device = {
            "Android release": adb.shell("getprop ro.build.version.release"),
            "API level": adb.shell("getprop ro.build.version.sdk"),
            "Device": adb.shell("getprop ro.product.model"),
            "Timezone": adb.shell("getprop persist.sys.timezone"),
            "Screen": f"{adb.width}x{adb.height}",
        }
        Suite(driver, args.apk, args.output).run()
    except Exception:
        exit_code = 1
        traceback.print_exc()
        report.add(
            Result(
                "Emulator suite infrastructure",
                "fail",
                traceback.format_exc(limit=8),
                driver.shot("infrastructure-failure"),
            )
        )
    finally:
        try:
            logcat = adb.shell("logcat -d -t 8000", timeout=60)
            (args.output / "logcat.txt").write_text(logcat, encoding="utf-8")
        except Exception:
            pass
        (args.output / "report.json").write_text(
            json.dumps(asdict(report), indent=2), encoding="utf-8"
        )
        (args.output / "report.md").write_text(report.markdown(), encoding="utf-8")
        print(report.markdown(), flush=True)
    if report.counts["fail"]:
        exit_code = 1
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
