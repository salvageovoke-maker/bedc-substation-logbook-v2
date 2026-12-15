import importlib.util
import sys
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("emulator_ui_test.py")
SPEC = importlib.util.spec_from_file_location("emulator_ui_test", MODULE_PATH)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class EmulatorDriverUnitTests(unittest.TestCase):
    def test_parse_ui_xml_with_status_suffix(self):
        xml = """<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
        <hierarchy rotation="0">
          <node text="Dashboard" content-desc="" resource-id="" class="android.widget.Button"
                package="com.bedc.substationlogbook" bounds="[0,100][300,220]"
                clickable="true" enabled="true" />
          <node text="" content-desc="Zoom in Load table" resource-id=""
                class="android.widget.Button" package="com.bedc.substationlogbook"
                bounds="[320,100][430,220]" clickable="true" enabled="false" />
        </hierarchy>
        UI hierarchy dumped to: /sdcard/window_dump.xml
        """
        nodes = MODULE.parse_ui_xml(xml)
        self.assertEqual([node.label for node in nodes], ["Dashboard", "Zoom in Load table"])
        self.assertEqual(nodes[0].center, (150, 160))
        self.assertFalse(nodes[1].enabled)

    def test_find_prefers_exact_enabled_clickable_node(self):
        nodes = [
            MODULE.Node(text="Daily Report archive", bounds=(0, 0, 100, 50), clickable=True),
            MODULE.Node(text="Daily Report", bounds=(0, 60, 100, 110), clickable=True),
            MODULE.Node(text="Daily Report", bounds=(0, 120, 100, 170), clickable=False),
        ]
        found = MODULE.Driver.find_in(nodes, "Daily Report", exact=True)
        self.assertIsNotNone(found)
        self.assertEqual(found.bounds, (0, 60, 100, 110))

    def test_report_counts_and_markdown(self):
        report = MODULE.Report("2026-12-15T00:00:00Z", "app.apk", "abc")
        report.add(MODULE.Result("Launch", "pass", "Opened", "001-launch.png"))
        report.add(MODULE.Result("Notification", "fail", "None found"))
        self.assertEqual(report.counts, {"pass": 1, "fail": 1, "not_tested": 0})
        markdown = report.markdown()
        self.assertIn("| Launch | pass | Opened |", markdown)
        self.assertIn("| Notification | fail | None found |", markdown)

    def test_adb_text_escapes_spaces_and_percent(self):
        self.assertEqual(MODULE.Driver.adb_text("100% ready now"), "100%25%sready%snow")


if __name__ == "__main__":
    unittest.main()
