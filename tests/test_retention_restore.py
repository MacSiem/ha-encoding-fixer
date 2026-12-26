"""6.4.2: the newest copy of everything stays, and mixed copies give back their files."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

# Same module object as the discovered test_file_workflow (shared stubs).
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_file_workflow import _ExecutorHass, _Hass, _load_websocket_module, backup  # noqa: E402

REGISTRY = ".storage/core.entity_registry"


def _registry(**names: str) -> str:
    return json.dumps(
        {"data": {"entities": [
            {"id": key, "entity_id": f"light.{key}", "name": name} for key, name in names.items()
        ]}},
        ensure_ascii=False,
    )


class _Copies(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.backups = self.root / backup.BACKUP_DIR_NAME
        self.hass = _Hass(self.root)

    def copy(self, minute: int, **files: str | bytes) -> str:
        """One dated copy; keyword names are file stems, ``registry`` is the registry."""
        backup_id = f"20261201-{minute // 60:02d}{minute % 60:02d}00"
        (self.backups / backup_id).mkdir(parents=True)
        for stem, content in files.items():
            relative = REGISTRY if stem == "registry" else f"{stem}.yaml"
            path = self.backups / backup_id / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content.encode() if isinstance(content, str) else content)
        return backup_id

    def kept(self) -> list[str]:
        return sorted(path.name for path in self.backups.iterdir())


class RetentionTests(_Copies):
    def test_only_copy_of_a_rarely_repaired_file_survives_frequent_repairs(self) -> None:
        rare = self.copy(0, scenes="- name: rare\n")
        often = [self.copy(minute, automations=f"- alias: {minute}\n") for minute in range(1, 31)]
        removed = backup.prune_backups(self.hass, 10)
        # Newest automations copy + 10 others + the only copy of scenes.
        self.assertEqual(self.kept(), sorted([rare, *often[-11:]]))
        self.assertEqual(sorted(removed), often[:-11])
        self.assertEqual(backup.prune_backups(self.hass, 10), [])

    def test_repeated_repairs_do_not_grow_the_directory(self) -> None:
        self.copy(0, scenes="x: 1\n")
        for minute in range(1, 60):
            self.copy(minute, automations=f"- alias: {minute}\n")
            backup.prune_backups(self.hass, 10)
            self.assertLessEqual(len(self.kept()), 10 + 2)

    def test_copy_of_several_files_stays_while_newest_for_any_of_them(self) -> None:
        several = self.copy(0, automations="a: 1\n", scripts="b: 1\n")
        for minute in range(1, 20):
            self.copy(minute, automations=f"a: {minute}\n")
        backup.prune_backups(self.hass, 2)
        self.assertIn(several, self.kept())
        # A newer copy of scripts makes it an ordinary old copy.
        self.copy(30, scripts="b: 2\n")
        self.assertIn(several, backup.prune_backups(self.hass, 2))

    def test_newest_copy_of_every_broken_entity_name_stays(self) -> None:
        lamp = self.copy(0, registry=_registry(lamp="Å»arÃ³wka", fan="Wentylator"))
        fan = self.copy(1, registry=_registry(lamp="Żarówka", fan="WÅ‚Ä…cznik"))
        for minute in range(2, 20):
            self.copy(minute, registry=_registry(lamp="Żarówka", fan="Włącznik"))
        backup.prune_backups(self.hass, 3)
        self.assertIn(lamp, self.kept())
        self.assertIn(fan, self.kept())
        self.assertEqual(len(self.kept()), 2 + 1 + 3)

    def test_damaged_copy_never_causes_another_one_to_be_removed(self) -> None:
        damaged = {
            "empty file": {"scenes": b""},
            "not UTF-8": {"scenes": b"\xff\xfe\x00"},
        }
        for label, content in damaged.items():
            with self.subTest(label):
                self.setUp()
                good = self.copy(0, scenes="- name: good\n")
                self.copy(1, **content)
                for minute in range(2, 20):
                    self.copy(minute, automations=f"a: {minute}\n")
                backup.prune_backups(self.hass, 2)
                self.assertIn(good, self.kept())

    def test_damaged_registry_copy_never_causes_another_one_to_be_removed(self) -> None:
        for label, content in {"cut off": '{"data": {"enti', "other shape": "[]"}.items():
            with self.subTest(label):
                self.setUp()
                good = self.copy(0, registry=_registry(lamp="Å»arÃ³wka"))
                self.copy(1, registry=content)
                for minute in range(2, 20):
                    self.copy(minute, automations=f"a: {minute}\n")
                backup.prune_backups(self.hass, 2)
                self.assertIn(good, self.kept())

    @unittest.skipIf(os.geteuid() == 0, "root reads everything")
    def test_unreadable_copy_never_causes_another_one_to_be_removed(self) -> None:
        good = self.copy(0, scenes="- name: good\n")
        unreadable = self.backups / self.copy(1, scenes="- name: newer\n") / "scenes.yaml"
        unreadable.chmod(0)
        for minute in range(2, 20):
            self.copy(minute, automations=f"a: {minute}\n")
        backup.prune_backups(self.hass, 2)
        self.assertIn(good, self.kept())

    def test_removes_only_what_the_old_limit_removed_too(self) -> None:
        ids = []
        for minute in range(40):
            stem = ("automations", "scripts", "scenes")[minute % 3 if minute % 7 else 2]
            ids.append(self.copy(minute, **{stem: f"x: {minute}\n"}))
        ids.append(self.copy(41))  # left empty by a failed attempt
        removed = backup.prune_backups(self.hass, 10)
        self.assertTrue(removed)
        self.assertLessEqual(set(removed), set(sorted(ids)[:-10]))


class _MixedCopy(_Copies):
    def setUp(self) -> None:
        super().setUp()
        self.ws = _load_websocket_module()
        self.ws.ir.issues.clear()
        self.hass = _ExecutorHass(self.root, self.ws)
        self.service = self.ws.EncodingFixerWorkflow(self.hass)
        self.admin = self.user("admin-1")
        self.old = {"automations.yaml": b"- alias: Before\r\n", "scenes.yaml": b"- name: Before\n"}
        self.now = {"automations.yaml": b"- alias: Now\n", "scenes.yaml": b"- name: Now\n"}
        for name, content in self.now.items():
            (self.root / name).write_bytes(content)
        (self.root / ".storage").mkdir()
        self.live_registry = _registry(lamp="Żarówka").encode()
        (self.root / REGISTRY).write_bytes(self.live_registry)
        self.backup_id = self.copy(
            0,
            automations=self.old["automations.yaml"],
            scenes=self.old["scenes.yaml"],
            registry=_registry(lamp="Å»arÃ³wka"),
        )

    @staticmethod
    def user(user_id: str, is_admin: bool = True):
        return types.SimpleNamespace(user=types.SimpleNamespace(id=user_id, is_admin=is_admin))

    def preview(self, connection=None) -> dict:
        return asyncio.run(
            self.service.async_preview_restore(connection or self.admin, self.backup_id)
        )

    def restore(self, preview_id=None, *, connection=None, op="operation-restore-0001", confirmed=True):
        return asyncio.run(
            self.service.async_restore(
                connection or self.admin, self.backup_id, op, confirmed, preview_id
            )
        )

    def refused(self, code: str, *args, **kwargs) -> None:
        with self.assertRaises(self.ws.workflow.WorkflowError) as caught:
            self.restore(*args, **kwargs)
        self.assertEqual(caught.exception.code, code)

    def files(self) -> dict[str, bytes]:
        return {name: (self.root / name).read_bytes() for name in self.now}


class MixedRestoreTests(_MixedCopy):
    def test_files_come_back_exactly_and_entity_names_stay(self) -> None:
        listed = backup.list_backups(self.hass)[0]
        self.assertEqual(
            (listed["restorable"], listed["files_only"], listed["restorable_files"]), (False, True, 2)
        )
        preview = self.preview()
        self.assertEqual(preview["counts"], {"automations": 1, "scenes": 1})
        self.assertEqual((preview["files"], preview["different"], preview["missing"]), (2, 2, 0))
        self.assertIs(preview["entity_names"], True)
        self.assertNotIn(".yaml", json.dumps(preview))
        self.assertEqual(self.files(), self.now)
        self.assertEqual(self.kept(), [self.backup_id])

        result = self.restore(preview["preview_id"])

        self.assertEqual(result["restored"], 2)
        self.assertEqual(self.files(), self.old)
        self.assertEqual((self.root / REGISTRY).read_bytes(), self.live_registry)
        rollback = self.backups / result["rollback_backup_id"]
        self.assertEqual({name: (rollback / name).read_bytes() for name in self.now}, self.now)
        self.assertFalse((rollback / REGISTRY).exists())

    def test_mixed_copy_is_refused_without_its_preview(self) -> None:
        self.refused("restore_failed")
        self.assertEqual(self.files(), self.now)

    def test_confirmation_is_required(self) -> None:
        self.refused("confirmation_required", self.preview()["preview_id"], confirmed=False)
        self.assertEqual(self.files(), self.now)

    def test_file_changed_after_the_preview_stops_everything(self) -> None:
        preview_id = self.preview()["preview_id"]
        (self.root / "scenes.yaml").write_bytes(b"- name: Edited\n")
        self.refused("stale_restore_preview", preview_id)
        self.assertEqual(self.files(), {**self.now, "scenes.yaml": b"- name: Edited\n"})
        self.assertEqual(self.kept(), [self.backup_id])

    def test_copy_changed_after_the_preview_stops_everything(self) -> None:
        preview_id = self.preview()["preview_id"]
        (self.backups / self.backup_id / "scenes.yaml").write_bytes(b"- name: Swapped\n")
        self.refused("stale_restore_preview", preview_id)
        self.assertEqual(self.files(), self.now)

    def test_preview_belongs_to_one_administrator_and_one_restore(self) -> None:
        preview_id = self.preview()["preview_id"]
        self.refused("restore_preview_unavailable", preview_id, connection=self.user("admin-2"))
        self.restore(preview_id)
        self.refused("restore_preview_unavailable", preview_id, op="operation-restore-0002")

    def test_expired_preview_is_refused(self) -> None:
        preview_id = self.preview()["preview_id"]
        self.service._restore_previews[preview_id]["expires_monotonic"] = 0
        self.refused("restore_preview_unavailable", preview_id)
        self.assertEqual(self.files(), self.now)

    def test_failure_halfway_puts_every_file_back(self) -> None:
        preview_id = self.preview()["preview_id"]
        real = backup._atomic_write
        writes = []

        def failing(target, data, mode):
            if target.parent == self.root.resolve():
                writes.append(target.name)
                if len(writes) == 2:
                    raise OSError("synthetic")
            return real(target, data, mode)

        with mock.patch.object(backup, "_atomic_write", failing):
            self.refused("restore_failed", preview_id)
        self.assertGreaterEqual(len(writes), 2)
        self.assertEqual(self.files(), self.now)
        self.assertEqual((self.root / REGISTRY).read_bytes(), self.live_registry)
        self.assertEqual(self.ws.ir.issues, {})

    def test_symlinks_and_foreign_files_block_the_preview(self) -> None:
        with tempfile.TemporaryDirectory() as outside_name:
            outside = Path(outside_name) / "private.yaml"
            outside.write_bytes(b"x: 1\n")
            target = self.root / "scenes.yaml"
            target.unlink()
            target.symlink_to(outside)
            with self.assertRaises(self.ws.workflow.WorkflowError) as caught:
                self.preview()
            self.assertEqual(caught.exception.code, "restore_preview_failed")
            self.assertEqual(outside.read_bytes(), b"x: 1\n")
            target.unlink()
            (self.backups / self.backup_id / "secrets.yaml").write_bytes(b"x: 1\n")
            with self.assertRaises(self.ws.workflow.WorkflowError):
                self.preview()
            self.assertIs(backup.list_backups(self.hass)[0]["files_only"], False)

    def test_household_member_gets_neither_preview_nor_restore(self) -> None:
        sent = []
        member = self.user("member", False)
        member.send_error = lambda _id, code, *_args, **_kwargs: sent.append(code)
        member.send_result = lambda *_args: sent.append("result")
        self.hass.data[self.ws.DOMAIN][self.ws.DATA_WORKFLOW] = self.service
        for handler in (self.ws._ws_restore_preview, self.ws._ws_restore):
            asyncio.run(handler(self.hass, member, {
                "id": 1, "backup_id": self.backup_id,
                "operation_id": "operation-restore-0001", "confirmed": True,
            }))
        self.assertEqual(sent, ["unauthorized", "unauthorized"])
        self.assertEqual(self.files(), self.now)

    def test_copy_of_entity_names_alone_stays_offline_only(self) -> None:
        self.backup_id = self.copy(5, registry=_registry(lamp="Å»arÃ³wka"))
        listed = backup.list_backups(self.hass)[0]
        self.assertEqual((listed["restorable"], listed["files_only"]), (False, False))
        with self.assertRaises(self.ws.workflow.WorkflowError):
            self.preview()


class CancelledCleanupTests(_MixedCopy):
    def test_unverified_cleanup_after_an_interrupted_fix_opens_a_repair(self) -> None:
        (self.root / "automations.yaml").write_text("- alias: WÅ‚Ä…cznik\n", encoding="utf-8")
        self.hass.registry = types.SimpleNamespace(entities={})
        ws, service = self.ws, self.service
        plain = type(self.hass).async_add_executor_job

        async def scenario() -> None:
            preview = await service.async_preview(self.admin, ["automations"])
            started, release = asyncio.Event(), asyncio.Event()

            async def gated(function, *args):
                if function is ws.workflow.commit_file_transaction:
                    started.set()
                    await release.wait()
                return await plain(self.hass, function, *args)

            self.hass.async_add_executor_job = gated
            task = asyncio.create_task(service.async_apply(
                self.admin, preview["preview_id"],
                [item["change_id"] for item in preview["findings"]], "operation-cancel-000001",
            ))
            await asyncio.wait_for(started.wait(), timeout=2)
            task.cancel()
            await asyncio.sleep(0)
            release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task

        with mock.patch.object(
            ws.workflow, "rollback_file_transaction", return_value=False
        ):
            asyncio.run(scenario())
        self.assertTrue(any(domain == ws.DOMAIN and name.startswith("rollback_failed_") for domain, name in ws.ir.issues))


if __name__ == "__main__":
    unittest.main()
