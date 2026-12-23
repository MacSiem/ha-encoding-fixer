from __future__ import annotations

import ast
import importlib.util
import json
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def load_module(name: str, relative_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative_path)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


scanner = load_module(
    "ha_encoding_fixer_scanner",
    "custom_components/ha_encoding_fixer/scanner.py",
)
backup = load_module(
    "ha_encoding_fixer_backup",
    "custom_components/ha_encoding_fixer/backup.py",
)


class BackupPathTests(unittest.TestCase):
    def test_timestamped_backup_path_preserves_relative_tree(self) -> None:
        backup_id = backup.format_backup_id(
            datetime(2026, 6, 12, 8, 9, 10, tzinfo=timezone.utc)
        )

        destination = backup.build_backup_destination(
            Path("/config"), backup_id, "packages/lights.yaml"
        )

        self.assertEqual(backup_id, "20260612-080910")
        self.assertEqual(
            destination,
            Path("/config")
            / "ha_encoding_fixer_backups"
            / "20260612-080910"
            / "packages"
            / "lights.yaml",
        )

    def test_backup_path_rejects_absolute_and_parent_paths(self) -> None:
        for unsafe in ("/config/configuration.yaml", "../secrets.yaml"):
            with self.subTest(unsafe=unsafe):
                with self.assertRaises(ValueError):
                    backup.build_backup_destination(
                        Path("/config"), "20260612-080910", unsafe
                    )


class MojibakeDetectionTests(unittest.TestCase):
    def test_detects_cp1252_polish_mojibake(self) -> None:
        result = scanner.detect_mojibake("ZaÅ¼Ã³Å‚Ä‡ gÄ™Å›lÄ…")

        self.assertIsNotNone(result)
        self.assertEqual(result["fixed"], "Zażółć gęślą")
        self.assertFalse(result.get("uncertain", False))

    def test_detects_python_unicode_escape_literals(self) -> None:
        result = scanner.detect_mojibake("Alarm \\U0001F512 w\\u0142\\u0105czony")

        self.assertIsNotNone(result)
        self.assertEqual(result["fixed"], "Alarm 🔒 włączony")


class DiffBuilderTests(unittest.TestCase):
    def test_builds_line_diffs_without_writing(self) -> None:
        text = "ok: true\nname: WÅ‚Ä…cznik\nemoji: \\U0001F512 Alarm\n"

        fixed_text, changes = scanner.build_file_changes("automations.yaml", text)

        self.assertEqual(
            fixed_text,
            "ok: true\nname: Włącznik\nemoji: 🔒 Alarm\n",
        )
        self.assertEqual(
            changes,
            [
                {
                    "type": "file",
                    "file": "automations.yaml",
                    "line": 2,
                    "before": "name: WÅ‚Ä…cznik",
                    "after": "name: Włącznik",
                },
                {
                    "type": "file",
                    "file": "automations.yaml",
                    "line": 3,
                    "before": "emoji: \\U0001F512 Alarm",
                    "after": "emoji: 🔒 Alarm",
                },
            ],
        )


class AuthorizationRegressionTests(unittest.TestCase):
    def test_every_websocket_command_requires_admin(self) -> None:
        source = (ROOT / "custom_components/ha_encoding_fixer/websocket_api.py").read_text()
        tree = ast.parse(source)
        handlers = [
            node
            for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            and node.name.startswith("_ws_")
        ]
        self.assertEqual(
            {node.name for node in handlers},
            {"_ws_targets", "_ws_preview", "_ws_apply", "_ws_undo", "_ws_list_backups",
             "_ws_restore_preview", "_ws_restore"},
        )
        for handler in handlers:
            decorators = {ast.unparse(item) for item in handler.decorator_list}
            with self.subTest(handler=handler.name):
                self.assertIn("websocket_api.require_admin", decorators)

    def test_list_backups_websocket_command_requires_admin(self) -> None:
        source = (ROOT / "custom_components/ha_encoding_fixer/websocket_api.py").read_text()
        tree = ast.parse(source)
        list_backups = next(
            node
            for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            and node.name == "_ws_list_backups"
        )
        decorators = {ast.unparse(decorator) for decorator in list_backups.decorator_list}

        self.assertIn("websocket_api.require_admin", decorators)

    def test_card_has_no_legacy_or_direct_privileged_fallback(self) -> None:
        card = (
            ROOT
            / "custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js"
        ).read_text()

        for forbidden in (
            "accessToken",
            "Bearer",
            "/api/config",
            "config/entity_registry/update",
            "shell_command",
            "limited legacy",
            # 6.4.0: the card on its own only reads (registries, dashboards).
            "device_registry/update",
            "area_registry/update",
            "lovelace/resources/update",
            "lovelace/resources/create",
            "lovelace/resources/delete",
            "lovelace/config/save",
            "call_service",
            "check_config",
            "callApi",
        ):
            with self.subTest(forbidden=forbidden):
                self.assertNotIn(forbidden, card)

    def test_floor_docs_and_legacy_card_match_shipped_build(self) -> None:
        hacs = json.loads((ROOT / "hacs.json").read_text(encoding="utf-8"))
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        packaged = (
            ROOT
            / "custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js"
        ).read_bytes()

        self.assertEqual(hacs["homeassistant"], "2025.2.0")
        self.assertNotIn("Read-only actions work for everyone", readme)
        self.assertNotIn("No, not to look", readme)
        self.assertEqual((ROOT / "ha-encoding-fixer.js").read_bytes(), packaged)

    def test_frontend_card_stat_runs_off_event_loop(self) -> None:
        frontend_source = (ROOT / "custom_components/ha_encoding_fixer/frontend.py").read_text()
        self.assertIn(
            "await hass.async_add_executor_job((www / CARD_FILENAME).is_file)", frontend_source
        )

    def test_distributed_cards_do_not_install_cross_card_injectors(self) -> None:
        for card_path in (
            ROOT / "ha-encoding-fixer.js",
            ROOT / "custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js",
        ):
            source = card_path.read_text(encoding="utf-8")
            self.assertIn("const _esc = (s) => _escBase(_asText(s));", source)
            self.assertIn('data-source="own-card"', source)
            self.assertIn("buymeacoffee.com/macsiem", source)
            self.assertIn("this._isAdmin() && this._config.show_support !== false && !supportDismissed() ? ownDonateFooter(", source)
            self.assertIn("this.shadowRoot.innerHTML = html;", source)
            for marker in ("SPLIT_TAGS", "deepFindAll", "injectAll", "__haToolsSplitDonateInjector", "window._haToolsEsc"):
                with self.subTest(card=card_path.name, marker=marker):
                    self.assertNotIn(marker, source)


if __name__ == "__main__":
    unittest.main()
