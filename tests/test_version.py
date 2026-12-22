"""One version everywhere: manifest, constants, both card copies and CHANGELOG."""

from __future__ import annotations

import json
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPONENT = ROOT / "custom_components/ha_encoding_fixer"


class VersionTests(unittest.TestCase):
    def test_version_is_consistent(self) -> None:
        manifest = json.loads((COMPONENT / "manifest.json").read_text())["version"]
        const = re.search(r'^VERSION = "([^"]+)"', (COMPONENT / "const.py").read_text(), re.M)[1]
        self.assertEqual(manifest, const)
        for card in (ROOT / "ha-encoding-fixer.js", COMPONENT / "www/ha-encoding-fixer-card.js"):
            source = card.read_text(encoding="utf-8")
            with self.subTest(card=card.name):
                self.assertIn(f"ha-encoding-fixer v{const} ", source.split("\n", 1)[0])
                self.assertIn(f"const VERSION = '{const}';", source)
                self.assertLess(len(source.encode()), 450_000)
        self.assertEqual(
            (ROOT / "ha-encoding-fixer.js").read_bytes(),
            (COMPONENT / "www/ha-encoding-fixer-card.js").read_bytes(),
        )
        changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        self.assertRegex(changelog.split("\n## ", 2)[1], rf"^{re.escape(const)} ")
        # The card header names the release date, the same one as the changelog.
        released = re.match(r"\S+ \((\d{4}-\d{2}-\d{2})\)", changelog.split("\n## ", 2)[1])[1]
        header = (ROOT / "ha-encoding-fixer.js").read_text(encoding="utf-8").split("\n", 1)[0]
        self.assertIn(f"v{const} ({released})", header)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertEqual(set(re.findall(r"card\.js\?v=([0-9.]+)", readme)), {const})


    def test_tracked_files_hold_no_local_paths(self) -> None:
        listed = subprocess.run(
            ["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=False
        )
        if listed.returncode != 0:
            self.skipTest("not a git checkout")
        local = re.compile(rb"/(?:Users|Volumes|private/tmp)/")
        offenders = [
            name
            for name in listed.stdout.decode().split("\0")
            if name and name != "tests/test_version.py" and (ROOT / name).is_file()
            and local.search((ROOT / name).read_bytes())
        ]
        self.assertEqual(offenders, [])

    def test_polish_texts_use_the_menu_names_of_polish_home_assistant(self) -> None:
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("Ustawienia → Urządzenia oraz usługi → Encoding Fixer → encje.", readme)
        self.assertIn("Wpis w Ustawienia → System → Problemy pojawia się", readme)
        texts = [readme] + [
            (ROOT / path).read_text(encoding="utf-8")
            for path in ("ha-encoding-fixer.js", "custom_components/ha_encoding_fixer/translations/pl.json")
        ]
        for text in texts:
            self.assertNotRegex(text, r"Naprawach\b|→ Naprawy|Urządzenia i usługi")

    def test_english_texts_use_the_menu_path_of_home_assistant(self) -> None:
        # Repairs sits under System in Home Assistant's Settings.
        changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        current = changelog[: changelog.index("\n## ", changelog.index("## ") + 3)]
        self.assertIn("cannot be verified, Settings → System → Repairs", current)
        texts = [current, (ROOT / "README.md").read_text(encoding="utf-8")] + [
            (ROOT / path).read_text(encoding="utf-8")
            for path in ("ha-encoding-fixer.js", "custom_components/ha_encoding_fixer/translations/en.json")
        ]
        for text in texts:
            self.assertNotRegex(text, r"Settings\s*(→|\\u2192)\s*Repairs")


if __name__ == "__main__":
    unittest.main()
