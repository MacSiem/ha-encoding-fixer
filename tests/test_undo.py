"""6.4.1 (V7): Undo restores exactly what one fix changed, once, for 30 s."""

from __future__ import annotations

import asyncio
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

# Same module object as the discovered test_file_workflow (shared stubs).
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_file_workflow import _ExecutorHass, _load_websocket_module, backup  # noqa: E402


class _Registry:
    def __init__(self, names: dict[str, str]) -> None:
        self.entities = {
            entity_id: types.SimpleNamespace(entity_id=entity_id, name=name)
            for entity_id, name in names.items()
        }

    def async_get(self, entity_id: str):
        return self.entities.get(entity_id)

    def async_update_entity(self, entity_id: str, *, name: str) -> None:
        self.entities[entity_id].name = name


BROKEN = "name: WÅ‚Ä…cznik\napi_token: keep\n"
FIXED = "name: Włącznik\napi_token: keep\n"


class UndoTests(unittest.TestCase):
    def setUp(self) -> None:
        self.ws = _load_websocket_module()
        self.ws.ir.issues.clear()
        self._dir = tempfile.TemporaryDirectory()
        self.root = Path(self._dir.name)
        (self.root / "automations.yaml").write_text(BROKEN, encoding="utf-8")
        os_mode = 0o640
        (self.root / "automations.yaml").chmod(os_mode)
        storage = self.root / ".storage"
        storage.mkdir()
        (storage / "core.entity_registry").write_text("{}", encoding="utf-8")
        self.hass = _ExecutorHass(self.root, self.ws)
        self.hass.registry = _Registry({"light.demo": "Å»arÃ³wka", "light.ok": "Lamp"})
        self.service = self.ws.EncodingFixerWorkflow(self.hass)
        self.admin = types.SimpleNamespace(user=types.SimpleNamespace(id="admin-1", is_admin=True))

    def tearDown(self) -> None:
        self._dir.cleanup()

    def _fix(self, op: str = "operation-apply-000001") -> dict:
        async def run():
            preview = await self.service.async_preview(
                self.admin, ["automations", "entity_registry"]
            )
            return preview, await self.service.async_apply(
                self.admin,
                preview["preview_id"],
                [item["change_id"] for item in preview["findings"]],
                op,
            )

        return asyncio.run(run())

    def _undo(self, apply_op: str, op: str, connection=None) -> dict:
        return asyncio.run(
            self.service.async_undo(connection or self.admin, apply_op, op)
        )

    def test_preview_shows_names_as_examples_but_never_file_lines(self) -> None:
        preview, _result = self._fix()
        entity = [item for item in preview["findings"] if item["target_id"] == "entity_registry"]
        self.assertEqual(entity[0]["before"], "Å»arÃ³wka")
        self.assertEqual(entity[0]["after"], "Żarówka")
        files = [item for item in preview["findings"] if item["target_id"] == "automations"]
        self.assertTrue(files)
        for item in files:
            self.assertNotIn("before", item)
            self.assertNotIn("after", item)

    def test_undo_restores_exact_bytes_mode_and_names(self) -> None:
        _preview, result = self._fix()
        self.assertEqual(result["undo_seconds"], 30)
        self.assertEqual((self.root / "automations.yaml").read_text(encoding="utf-8"), FIXED)
        self.assertEqual(self.hass.registry.async_get("light.demo").name, "Żarówka")

        undone = self._undo("operation-apply-000001", "operation-undo-0000001")

        self.assertEqual(undone["status"], "success")
        self.assertEqual(undone["undone"], 2)
        self.assertEqual(undone["reload_domains"], ["automation"])
        path = self.root / "automations.yaml"
        self.assertEqual(path.read_bytes(), BROKEN.encode())
        self.assertEqual(path.stat().st_mode & 0o777, 0o640)
        self.assertEqual(self.hass.registry.async_get("light.demo").name, "Å»arÃ³wka")
        # The dated copy taken before the fix stays for a later restore.
        self.assertEqual(
            (self.root / backup.BACKUP_DIR_NAME / result["backup_id"] / "automations.yaml").read_bytes(),
            BROKEN.encode(),
        )

    def test_one_request_per_tap_and_no_second_undo(self) -> None:
        self._fix()
        first = self._undo("operation-apply-000001", "operation-undo-0000001")
        # The same tap sent again (retry) replays without writing.
        (self.root / "automations.yaml").write_text("changed later\n", encoding="utf-8")
        self.assertEqual(self._undo("operation-apply-000001", "operation-undo-0000001"), first)
        self.assertEqual((self.root / "automations.yaml").read_text(), "changed later\n")
        # A second tap (new request) finds nothing left to undo.
        with self.assertRaises(self.ws.workflow.WorkflowError) as err:
            self._undo("operation-apply-000001", "operation-undo-0000002")
        self.assertEqual(err.exception.code, "undo_unavailable")

    def test_undo_expires_after_window(self) -> None:
        self._fix()
        later = self.ws.time.monotonic() + self.ws.UNDO_SECONDS + self.ws.UNDO_GRACE_SECONDS + 1
        with mock.patch.object(self.ws.time, "monotonic", return_value=later):
            with self.assertRaises(self.ws.workflow.WorkflowError) as err:
                self._undo("operation-apply-000001", "operation-undo-0000001")
        self.assertEqual(err.exception.code, "undo_unavailable")
        self.assertEqual((self.root / "automations.yaml").read_text(encoding="utf-8"), FIXED)

    def test_only_the_owner_and_only_the_latest_fix(self) -> None:
        self._fix()
        other = types.SimpleNamespace(user=types.SimpleNamespace(id="admin-2", is_admin=True))
        with self.assertRaises(self.ws.workflow.WorkflowError) as err:
            self._undo("operation-apply-000001", "operation-undo-0000001", other)
        self.assertEqual(err.exception.code, "undo_unavailable")
        with self.assertRaises(self.ws.workflow.WorkflowError):
            self._undo("operation-apply-999999", "operation-undo-0000002")
        self.assertEqual((self.root / "automations.yaml").read_text(encoding="utf-8"), FIXED)

    def test_changed_file_after_fix_is_a_conflict_and_nothing_is_undone(self) -> None:
        self._fix()
        (self.root / "automations.yaml").write_text(FIXED + "# edited\n", encoding="utf-8")
        with self.assertRaises(self.ws.workflow.WorkflowError) as err:
            self._undo("operation-apply-000001", "operation-undo-0000001")
        self.assertEqual(err.exception.code, "undo_conflict")
        self.assertEqual(self.hass.registry.async_get("light.demo").name, "Żarówka")
        self.assertEqual((self.root / "automations.yaml").read_text(), FIXED + "# edited\n")

    def test_renamed_entity_after_fix_is_a_conflict(self) -> None:
        self._fix()
        self.hass.registry.async_update_entity("light.demo", name="Kitchen")
        with self.assertRaises(self.ws.workflow.WorkflowError) as err:
            self._undo("operation-apply-000001", "operation-undo-0000001")
        self.assertEqual(err.exception.code, "undo_conflict")
        self.assertEqual(self.hass.registry.async_get("light.demo").name, "Kitchen")
        self.assertEqual((self.root / "automations.yaml").read_text(encoding="utf-8"), FIXED)

    def test_failed_file_write_puts_names_back_and_raises_no_repair(self) -> None:
        self._fix()
        with mock.patch.object(
            self.ws.workflow.backup, "atomic_write_config_file", side_effect=OSError("disk")
        ):
            with self.assertRaises(self.ws.workflow.WorkflowError) as err:
                self._undo("operation-apply-000001", "operation-undo-0000001")
        self.assertEqual(err.exception.code, "write_failed")
        self.assertEqual(self.hass.registry.async_get("light.demo").name, "Żarówka")
        self.assertEqual((self.root / "automations.yaml").read_text(encoding="utf-8"), FIXED)
        self.assertEqual(self.ws.ir.issues, {})

    def test_unverified_rollback_raises_a_repair_with_cause_and_action(self) -> None:
        self._fix()
        registry = self.hass.registry
        original_update = registry.async_update_entity
        calls = {"n": 0}

        def flaky(entity_id, *, name):
            calls["n"] += 1
            if calls["n"] > 1:
                raise RuntimeError("registry")
            original_update(entity_id, name=name)

        registry.async_update_entity = flaky
        with mock.patch.object(
            self.ws.workflow.backup, "atomic_write_config_file", side_effect=OSError("disk")
        ):
            with self.assertRaises(self.ws.workflow.WorkflowError) as err:
                self._undo("operation-apply-000001", "operation-undo-0000001")
        self.assertEqual(err.exception.code, "rollback_failed")
        issue = next(value for (domain, name), value in self.ws.ir.issues.items() if domain == self.ws.DOMAIN and name.startswith("rollback_failed_"))
        self.assertEqual(issue["translation_key"], "rollback_failed")
        self.assertFalse(issue["is_fixable"])

    def test_cancelled_undo_finishes_the_write_before_cancelling(self) -> None:
        self._fix()
        ws = self.ws
        hass = self.hass

        async def scenario() -> None:
            started = asyncio.Event()
            release = asyncio.Event()
            plain = type(hass).async_add_executor_job

            async def gated(function, *args):
                if function is ws.workflow.commit_file_transaction:
                    started.set()
                    await release.wait()
                return await plain(hass, function, *args)

            hass.async_add_executor_job = gated
            task = asyncio.create_task(
                self.service.async_undo(self.admin, "operation-apply-000001", "operation-undo-0000001")
            )
            await asyncio.wait_for(started.wait(), timeout=2)
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task

        asyncio.run(scenario())
        self.assertEqual((self.root / "automations.yaml").read_bytes(), BROKEN.encode())
        self.assertEqual(self.hass.registry.async_get("light.demo").name, "Å»arÃ³wka")

    def test_undo_hashes_and_reads_files_only_in_the_executor(self) -> None:
        self._fix()
        ws = self.ws
        hass = self.hass
        state = {"executor": False}
        calls: list[tuple[str, bool]] = []
        plain_executor = type(hass).async_add_executor_job
        real_sha256 = ws.hashlib.sha256
        real_read = ws.backup.read_config_file

        async def tracked_executor(function, *args):
            state["executor"] = True
            try:
                return await plain_executor(hass, function, *args)
            finally:
                state["executor"] = False

        file_bytes = {BROKEN.encode(), FIXED.encode()}

        def sha256(data=b""):
            # Only whole-file hashes; small request fingerprints stay on the loop.
            if bytes(data) in file_bytes:
                calls.append(("sha256", state["executor"]))
            return real_sha256(data)

        def read_config_file(*args):
            calls.append(("read", state["executor"]))
            return real_read(*args)

        hass.async_add_executor_job = tracked_executor
        with mock.patch.object(ws.hashlib, "sha256", sha256), mock.patch.object(
            ws.backup, "read_config_file", read_config_file
        ):
            result = self._undo("operation-apply-000001", "operation-undo-0000001")
        self.assertEqual(result["undone"], 2)
        self.assertIn(("sha256", True), calls)
        self.assertIn(("read", True), calls)
        self.assertEqual([call for call in calls if not call[1]], [])
        self.assertEqual((self.root / "automations.yaml").read_bytes(), BROKEN.encode())

    def test_close_forgets_undo(self) -> None:
        self._fix()
        asyncio.run(self.service.async_close())
        self.assertEqual(self.service._undo, {})


class RestoreRepairTests(unittest.TestCase):
    def test_unrelated_restore_does_not_close_incomplete_rollback(self) -> None:
        ws = _load_websocket_module()
        ws.ir.issues.clear()
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            (root / "scenes.yaml").write_text("- name: Before\n", encoding="utf-8")
            hass = _ExecutorHass(root, ws)
            backup_id = backup.create_backup_dir(hass)
            backup.copy_file_to_backup(hass, backup_id, "scenes.yaml")
            service = ws.EncodingFixerWorkflow(hass)
            admin = types.SimpleNamespace(user=types.SimpleNamespace(id="admin-1", is_admin=True))
            with mock.patch.object(
                ws.backup, "restore_backup", side_effect=backup.RollbackIncomplete("20261216-101010")
            ):
                with self.assertRaises(ws.workflow.WorkflowError) as err:
                    asyncio.run(service.async_restore(admin, backup_id, "operation-restore-0001", True))
            self.assertEqual(err.exception.code, "rollback_failed")
            issue = next(value for (domain, name), value in ws.ir.issues.items() if domain == ws.DOMAIN and name.startswith("rollback_failed_"))
            self.assertEqual(issue["translation_placeholders"], {"backup_id": "20261216-101010"})
            asyncio.run(service.async_restore(admin, backup_id, "operation-restore-0002", True))
            self.assertTrue(ws.ir.issues)


class RepairTranslationTests(unittest.TestCase):
    def test_repair_explains_cause_and_action_in_both_languages(self) -> None:
        import json

        root = Path(__file__).resolve().parents[1] / "custom_components/ha_encoding_fixer/translations"
        for lang, action in (("en", "What to do"), ("pl", "Co zrobić")):
            issue = json.loads((root / f"{lang}.json").read_text(encoding="utf-8"))["issues"]["rollback_failed"]
            with self.subTest(lang=lang):
                self.assertIn(action, issue["description"])
                self.assertIn("{backup_id}", issue["description"])
                self.assertTrue(issue["title"])


if __name__ == "__main__":
    unittest.main()
