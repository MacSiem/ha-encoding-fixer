"""Read-only scan summary, binary-sensor feed and completion event."""
import asyncio
import json
import sys
import tempfile
import types
import unittest
import importlib
from pathlib import Path

boundary = sys.modules.get("test_file_workflow") or importlib.import_module("tests.test_file_workflow")
_Hass = boundary._Hass


class _Diagnostics:
    def __init__(self) -> None:
        self.scans: list[bool] = []
        self.previews: list[tuple[int, str]] = []

    async def async_record_scan(self, found: bool) -> None:
        self.scans.append(found)

    async def async_record_preview(self, count: int, completeness: str) -> None:
        self.previews.append((count, completeness))


class _Registry:
    def __init__(self, entries) -> None:
        self.entities = {entry.entity_id: entry for entry in entries}


class _ScanHass(_Hass):
    def __init__(self, root: Path, entries=()) -> None:
        super().__init__(root)
        self.registry = _Registry(entries)

    async def async_add_executor_job(self, function, *args):
        return function(*args)


def _write_config(root: Path) -> None:
    (root / "configuration.yaml").write_text("homeassistant:\n  name: Home\n", encoding="utf-8")
    (root / "automations.yaml").write_text(
        "- alias: WÅ‚Ä…cznik\n  description: SENTINEL_BODY Å›wiatÅ‚o\n", encoding="utf-8"
    )
    (root / "packages").mkdir()
    (root / "packages" / "lights.yaml").write_text("name: KuchniÄ…\n", encoding="utf-8")


class ScanServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.module = boundary._load_websocket_module()

    def _entity(self, entity_id: str, name: str):
        return types.SimpleNamespace(entity_id=entity_id, name=name)

    def test_scan_returns_counts_and_locations_without_contents(self):
        async def run(root: Path):
            _write_config(root)
            hass = _ScanHass(root, [
                self._entity("light.kitchen", "KuchniÄ… lampa"),
                self._entity("light.hall", "Hall"),
            ])
            diagnostics = _Diagnostics()
            service = self.module.EncodingFixerWorkflow(hass, diagnostics)
            before = {path: path.read_bytes() for path in root.rglob("*.yaml")}
            summary = await service.async_scan()
            self.assertEqual(summary["target_ids"], list(self.module.ALL_TARGET_IDS))
            self.assertTrue(summary["found"])
            self.assertEqual(summary["counts"], {
                "configuration": 0, "automations": 2, "scripts": 0, "scenes": 0,
                "packages": 1, "entity_registry": 1,
            })
            self.assertEqual(summary["total_findings"], 4)
            self.assertEqual(summary["kinds"], {"mojibake": 4})
            self.assertFalse(summary["locations_truncated"])
            self.assertIn({"target_id": "automations", "file": "automations.yaml", "line": 1, "kind": "mojibake"}, summary["locations"])
            self.assertIn({"target_id": "packages", "file": "packages/lights.yaml", "line": 1, "kind": "mojibake"}, summary["locations"])
            self.assertIn({"target_id": "entity_registry", "entity_id": "light.kitchen", "kind": "mojibake"}, summary["locations"])
            self.assertEqual(summary["completeness"], "partial")  # scripts/scenes are missing
            self.assertEqual(sorted(summary["skipped_targets"]), ["scenes", "scripts"])
            encoded = json.dumps(summary, ensure_ascii=False)
            for secret in ("SENTINEL_BODY", "WÅ", "Włącznik", "KuchniÄ", "Kuchnią", str(root)):
                self.assertNotIn(secret, encoded)
            # Read-only: nothing written, no preview stored for a later apply.
            self.assertEqual(before, {path: path.read_bytes() for path in root.rglob("*.yaml")})
            self.assertFalse((root / "ha_encoding_fixer_backups").exists())
            self.assertEqual(len(service._previews), 0)
            self.assertEqual(diagnostics.scans, [True])
            self.assertEqual(diagnostics.previews, [])
            self.assertEqual(hass.bus.events, [("ha_encoding_fixer_scan_completed", {
                "source": "service",
                "target_ids": list(self.module.ALL_TARGET_IDS),
                "found": True,
                "total_findings": 4,
                "counts": summary["counts"],
                "completeness": "partial",
            })])
            await service.async_close()
        with tempfile.TemporaryDirectory() as name:
            asyncio.run(run(Path(name)))

    def test_scan_targets_bound_locations_and_reject_unknown(self):
        async def run(root: Path):
            lines = "".join(f"- alias: WÅ‚Ä…cznik {index}\n" for index in range(130))
            (root / "automations.yaml").write_text(lines, encoding="utf-8")
            hass = _ScanHass(root)
            diagnostics = _Diagnostics()
            service = self.module.EncodingFixerWorkflow(hass, diagnostics)
            summary = await service.async_scan(["automations"])
            self.assertEqual(summary["counts"], {"automations": 130})
            self.assertEqual(summary["total_findings"], 130)
            self.assertEqual(len(summary["locations"]), self.module.MAX_SCAN_LOCATIONS)
            self.assertTrue(summary["locations_truncated"])
            self.assertEqual(summary["completeness"], "complete")
            with self.assertRaises(boundary.workflow.WorkflowError) as raised:
                await service.async_scan(["automations", "secrets"])
            self.assertEqual(raised.exception.code, "invalid_target_selection")
            self.assertEqual(len(hass.bus.events), 1)
            (root / "automations.yaml").write_text("- alias: Clean\n", encoding="utf-8")
            clean = await service.async_scan(["automations"])
            self.assertFalse(clean["found"])
            self.assertEqual(diagnostics.scans, [True, False])
            self.assertEqual(hass.bus.events[-1][1]["counts"], {"automations": 0})
            await service.async_close()
            with self.assertRaises(boundary.workflow.WorkflowError):
                await service.async_scan()
        with tempfile.TemporaryDirectory() as name:
            asyncio.run(run(Path(name)))

    def test_card_preview_also_reports_scan_completion(self):
        async def run(root: Path):
            _write_config(root)
            hass = _ScanHass(root)
            diagnostics = _Diagnostics()
            service = self.module.EncodingFixerWorkflow(hass, diagnostics)
            connection = types.SimpleNamespace(user=types.SimpleNamespace(id="admin"))
            preview = await service.async_preview(connection, ["automations", "packages"])
            self.assertEqual(len(preview["findings"]), 3)
            self.assertEqual(diagnostics.previews, [(3, "complete")])
            self.assertEqual(diagnostics.scans, [True])
            event_type, data = hass.bus.events[-1]
            self.assertEqual(event_type, "ha_encoding_fixer_scan_completed")
            self.assertEqual(data, {
                "source": "card",
                "target_ids": ["automations", "packages"],
                "found": True,
                "total_findings": 3,
                "counts": {"automations": 2, "packages": 1},
                "completeness": "complete",
            })
            await service.async_close()
        with tempfile.TemporaryDirectory() as name:
            asyncio.run(run(Path(name)))


if __name__ == "__main__":
    unittest.main()
