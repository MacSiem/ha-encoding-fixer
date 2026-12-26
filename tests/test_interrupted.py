"""6.4.2: a stop in the middle, the right copy in Repairs, equal counts, safe YAML."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import types
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_file_workflow import (  # noqa: E402
    ROOT, _ExecutorHass, _Hass, _load_websocket_module, backup, scanner, workflow,
)

BROKEN = "- alias: WÅ‚Ä…cznik\n- alias: Å»uk\n"
FIXED = "- alias: Włącznik\n- alias: Żuk\n"
ADMIN = types.SimpleNamespace(user=types.SimpleNamespace(id="admin-1", is_admin=True))
REGISTRY = ".storage/core.entity_registry"


class _Server(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.ws = _load_websocket_module()
        self.ws.ir.issues.clear()
        self.hass = _ExecutorHass(self.root, self.ws)
        self.service = self.ws.EncodingFixerWorkflow(self.hass)
        self.marker = self.root / backup.BACKUP_DIR_NAME / ".operation.json"

    def files(self, **contents: str) -> None:
        for name, content in contents.items():
            path = self.root / name.replace("__", "/")
            path = path.with_name(f"{path.name}.yaml")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")

    def preview(self, *targets: str) -> dict:
        return asyncio.run(self.service.async_preview(ADMIN, list(targets)))

    def fix(self, *targets: str, operation: str = "operation-apply-0001") -> dict:
        preview = self.preview(*targets)
        ids = [item["change_id"] for item in preview["findings"]]
        return asyncio.run(self.service.async_apply(ADMIN, preview["preview_id"], ids, operation))

    def start(self) -> dict | None:
        """What a start of Home Assistant reports."""
        before = set(self.ws.ir.issues)
        asyncio.run(self.ws.async_report_interrupted(self.hass))
        new = set(self.ws.ir.issues) - before
        return self.ws.ir.issues[next(iter(new))] if new else None


class InterruptedTests(_Server):
    def test_killed_between_two_files_is_reported_at_the_next_start(self) -> None:
        script = textwrap.dedent(
            """
            import asyncio, os, sys, types
            sys.path[:0] = [sys.argv[1]]
            from pathlib import Path
            import test_file_workflow as t
            root, wanted = Path(sys.argv[2]).resolve(), sys.argv[3]
            real, seen = t.backup._atomic_write, []
            def write(path, data, mode):
                if path.parent == root or path.parent == root / "packages":
                    seen.append(path)
                    if len(seen) == 2:
                        os._exit(9)
                return real(path, data, mode)
            ws = t._load_websocket_module()
            service = ws.EncodingFixerWorkflow(t._ExecutorHass(root, ws))
            admin = types.SimpleNamespace(user=types.SimpleNamespace(id="admin-1", is_admin=True))
            async def fix():
                preview = await service.async_preview(admin, ["automations", "packages"])
                ids = [item["change_id"] for item in preview["findings"]]
                if wanted == "fix":
                    t.backup._atomic_write = write
                return await service.async_apply(admin, preview["preview_id"], ids, "operation-apply-0001")
            async def run():
                result = await fix()
                t.backup._atomic_write = write
                if wanted == "undo":
                    await service.async_undo(admin, "operation-apply-0001", "operation-undo-0001")
                await service.async_restore(admin, result["backup_id"], "operation-restore-0001", True)
            asyncio.run(run())
            """
        )
        for wanted, key in (("fix", "interrupted_fix"), ("undo", "interrupted_restore"),
                            ("restore", "interrupted_restore")):
            with self.subTest(wanted):
                self.setUp()
                self.files(automations=BROKEN, packages__a=BROKEN)
                code = subprocess.run(
                    [sys.executable, "-B", "-c", script, str(ROOT / "tests"), str(self.root), wanted],
                    capture_output=True, check=False,
                ).returncode
                self.assertEqual(code, 9)
                issue = self.start()
                self.assertEqual(issue["translation_key"], key)
                self.assertTrue(issue["is_persistent"])
                texts = issue["translation_placeholders"]
                self.assertEqual(texts["names"], "0")
                target = FIXED if wanted == "fix" else BROKEN
                now = {
                    name: (self.root / name).read_text(encoding="utf-8") == target
                    for name in ("automations.yaml", "packages/a.yaml")
                }
                self.assertEqual(sorted(now.values()), [False, True])
                self.assertEqual(texts["done"], "- " + next(name for name, done in now.items() if done))
                self.assertEqual(texts["left"], "- " + next(name for name, done in now.items() if not done))
                copy = self.root / backup.BACKUP_DIR_NAME / texts["backup_id"] / "automations.yaml"
                self.assertEqual(copy.read_text(encoding="utf-8"), BROKEN)
                # Said once; the entry itself stays until a successful fix or restore.
                self.assertFalse(self.marker.exists())
                self.assertIsNone(self.start())

    def test_next_fix_keeps_unresolved_legacy_entry(self) -> None:
        self.files(automations=BROKEN, scripts="x:\n  alias: Å»uk\n")
        self.ws.ir.issues[(self.ws.DOMAIN, "interrupted")] = {}
        self.fix("automations", "scripts")
        self.assertIn((self.ws.DOMAIN, "interrupted"), self.ws.ir.issues)

    def test_nothing_is_reported_after_a_finished_or_failed_operation(self) -> None:
        self.files(automations=BROKEN, scripts="x:\n  alias: Å»uk\n")
        self.assertIsNone(self.start())
        seen = []
        real = workflow.commit_file_transaction

        def commit(*args, **kwargs):
            seen.append(json.loads(self.marker.read_text(encoding="utf-8")))
            return real(*args, **kwargs)

        with mock.patch.object(self.ws.workflow, "commit_file_transaction", commit):
            self.fix("automations", "scripts")
        self.assertEqual(sorted(seen[0]["files"]), ["automations.yaml", "scripts.yaml"])
        self.assertNotIn("uk", json.dumps(seen[0]))
        self.assertFalse(self.marker.exists())
        self.files(automations=BROKEN, scripts="x:\n  alias: Å»uk\n")
        with mock.patch.object(self.ws.workflow, "commit_file_transaction", side_effect=OSError):
            with self.assertRaises(self.ws.workflow.WorkflowError):
                self.fix("automations", "scripts", operation="operation-apply-0002")
        self.assertFalse(self.marker.exists())

    def test_damaged_note_does_not_stop_the_start(self) -> None:
        self.marker.parent.mkdir()
        for content in ("", "[]", '{"files": 1}', '{"backup_id": "x", "files": {}, "names": 0, "action": "fix"}',
                        '{"backup_id": "20261216-101010", "files": {"../secrets.yaml": "x"}, "names": 1, "action": "fix"}'):
            with self.subTest(content):
                self.marker.write_text(content)
                self.assertIsNone(self.start())
                self.assertFalse(self.marker.exists())

    def test_note_is_no_backup(self) -> None:
        self.files(automations=BROKEN)
        self.fix("automations")
        self.marker.write_text("{}")
        self.assertEqual(len(backup.list_backups(self.hass)), 1)
        self.assertEqual(backup.prune_backups(self.hass, 1), [])

    def test_texts_name_files_copy_and_the_next_step(self) -> None:
        for lang, action in (("en", "What to do"), ("pl", "Co zrobić")):
            issues = json.loads((ROOT / f"custom_components/ha_encoding_fixer/translations/{lang}.json")
                                .read_text(encoding="utf-8"))["issues"]
            for key in ("interrupted_fix", "interrupted_restore"):
                with self.subTest(lang=lang, key=key):
                    for part in ("{done}", "{left}", "{names}", "{backup_id}", action):
                        self.assertIn(part, issues[key]["description"])


class RightCopyTests(_Server):
    def test_failed_undo_names_the_copy_of_the_fix(self) -> None:
        self.files(automations=BROKEN)
        backup_id = self.fix("automations")["backup_id"]
        error = self.ws.workflow.WorkflowError("rollback_failed")
        registry = mock.patch.object(self.ws.er, "async_get", lambda _hass: None, create=True)
        with registry, mock.patch.object(self.ws.workflow, "commit_file_transaction", side_effect=error):
            with self.assertRaises(self.ws.workflow.WorkflowError) as caught:
                asyncio.run(self.service.async_undo(ADMIN, "operation-apply-0001", "operation-undo-0001"))
        self.assertEqual(caught.exception.code, "rollback_failed")
        issue = next(value for (domain, name), value in self.ws.ir.issues.items() if domain == self.ws.DOMAIN and name.startswith("rollback_failed_"))
        self.assertEqual(issue["translation_placeholders"], {"backup_id": backup_id})

    def test_failed_restore_names_the_copy_made_just_before_it(self) -> None:
        self.files(automations=BROKEN, scripts="x:\n  alias: Å»uk\n")
        restored = self.fix("automations", "scripts")["backup_id"]
        now = (self.root / "automations.yaml").read_bytes()
        real, broken = backup._atomic_write, []

        def write(path, data, mode):
            if path.name == "scripts.yaml" and path.parent == self.root.resolve():
                broken.append(path)
            if broken and path.parent == self.root.resolve():
                raise OSError("synthetic")
            return real(path, data, mode)

        with mock.patch.object(backup, "_atomic_write", write):
            with self.assertRaises(self.ws.workflow.WorkflowError) as caught:
                asyncio.run(self.service.async_restore(ADMIN, restored, "operation-restore-0001", True))
        self.assertEqual(caught.exception.code, "rollback_failed")
        named = next(value for (domain, name), value in self.ws.ir.issues.items() if domain == self.ws.DOMAIN and name.startswith("rollback_failed_"))["translation_placeholders"]["backup_id"]
        self.assertNotEqual(named, restored)
        copy = self.root / backup.BACKUP_DIR_NAME / named / "automations.yaml"
        self.assertEqual(copy.read_bytes(), now)


class CountAndNameTests(_Server):
    def test_result_and_undo_count_what_the_preview_counted(self) -> None:
        self.files(automations=BROKEN, packages__sub__a=BROKEN)
        preview = self.preview("automations", "packages")
        self.assertEqual(len(preview["findings"]), 4)
        self.assertEqual(self.fix("automations", "packages")["changed"], 4)
        undone = asyncio.run(self.service.async_undo(ADMIN, "operation-apply-0001", "operation-undo-0001"))
        self.assertEqual(undone["undone"], 4)

    def test_only_files_under_packages_are_named(self) -> None:
        self.files(automations=BROKEN, packages__sub__a=BROKEN)
        named = [item.get("file") for item in self.preview("automations", "packages")["findings"]]
        self.assertEqual(named, [None, None, "packages/sub/a.yaml", "packages/sub/a.yaml"])

    def test_household_member_gets_no_file_name(self) -> None:
        self.files(packages__a=BROKEN)
        sent = []
        member = types.SimpleNamespace(
            user=types.SimpleNamespace(id="member", is_admin=False),
            send_error=lambda *args, **_kwargs: sent.append(args),
            send_result=lambda *args: sent.append(args),
        )
        self.hass.data[self.ws.DOMAIN][self.ws.DATA_WORKFLOW] = self.service
        asyncio.run(self.ws._ws_preview(self.hass, member, {"id": 1, "target_ids": ["packages"]}))
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][1], "unauthorized")
        self.assertNotIn("packages/", repr(sent))


class YamlTests(_Server):
    def test_change_of_a_type_or_the_structure_is_never_offered(self) -> None:
        self.assertTrue(workflow._same_yaml("name: Å»uk\n", "name: Żuk\n"))
        self.assertTrue(workflow._same_yaml("a: !secret x\nname: &n Å»uk\nb: *n\n", "a: !secret x\nname: &n Żuk\nb: *n\n"))
        for after in ("name: 12\n", "name: true\n", "name: [a]\n", "name: a: b\n", "other: Żuk\n",
                      "name: Żuk\nb: 1\n", "name: 'Żuk'\n", "- Żuk\n", "name:\n"):
            with self.subTest(after=after):
                self.assertFalse(workflow._same_yaml("name: Å»uk\n", after))
        self.files(automations="- alias: Å»uk\n")
        with mock.patch.object(scanner, "fix_mojibake", lambda *_args, **_kwargs: "- alias: 12"):
            self.assertEqual(self.preview("automations")["findings"], [])
            self.assertEqual(workflow.build_file_scan(self.root, ["automations"])["locations"], [])

    def test_changed_type_is_refused_when_applied(self) -> None:
        self.files(automations="- alias: Å»uk\n")
        preview = workflow.build_file_preview(self.root, ["automations"])
        preview["internal_changes"][0]["after"] = "- alias: 12"
        with self.assertRaises(workflow.WorkflowError):
            workflow.prepare_file_transaction(
                self.hass, preview, {preview["findings"][0]["change_id"]}, backup.create_backup_dir(self.hass))


class CopyTests(_Server):
    def test_registry_copy_with_a_name_an_earlier_version_replaced_stays(self) -> None:
        def copy(names: list[str], now: datetime) -> str:
            path = self.root / REGISTRY
            path.parent.mkdir(exist_ok=True)
            path.write_text(json.dumps({"data": {"entities": [
                {"id": str(index), "entity_id": f"light.{index}", "name": name} for index, name in enumerate(names)
            ]}}, ensure_ascii=False), encoding="utf-8")
            backup_id = backup.create_backup_dir(self.hass, now)
            backup.copy_file_to_backup(self.hass, backup_id, REGISTRY)
            return backup_id

        start = datetime(2026, 1, 1)
        first = copy(["DĹŽKA", "LUMINĂ\u00a0BAIE"], start)
        for day in range(1, 14):
            copy(["DžKA", "Å›wiatÅ‚o"], start + timedelta(days=day))
        self.assertNotIn(first, backup.prune_backups(self.hass, 10))

    def test_newest_copy_stays_after_the_clock_went_back(self) -> None:
        for index in range(13):
            self.files(scripts=f"a: {index}\n")
            newest = backup.create_backup_dir(self.hass, datetime(2026, 10, 25, 2, 50 - index))
            backup.copy_file_to_backup(self.hass, newest, "scripts.yaml")
        removed = backup.prune_backups(self.hass, 10)
        self.assertTrue(removed)
        self.assertNotIn(newest, removed)
        self.assertEqual(backup.list_backups(self.hass)[0]["backup_id"], newest)

    def test_restore_order_does_not_depend_on_the_file_system(self) -> None:
        self.files(automations=BROKEN, scripts="x:\n  alias: Å»uk\n")
        copy = self.fix("automations", "scripts")["backup_id"]
        walk = os.walk

        def reversed_walk(*args, **kwargs):
            for current, directories, filenames in walk(*args, **kwargs):
                yield current, directories, sorted(filenames, reverse=True)

        with mock.patch.object(backup.os, "walk", reversed_walk):
            listed = backup.preview_restore(self.hass, copy)["files"]
        self.assertEqual([item["file"] for item in listed], ["automations.yaml", "scripts.yaml"])

    def test_restore_creates_a_removed_folder_again(self) -> None:
        self.files(packages__sub__deep__a=BROKEN)
        backup_id = self.fix("packages")["backup_id"]
        shutil.rmtree(self.root / "packages" / "sub")
        (self.root / "packages").chmod(0o755)
        summary = asyncio.run(self.service.async_preview_restore(ADMIN, backup_id))
        self.assertEqual((summary["files"], summary["missing"]), (1, 1))
        self.assertFalse((self.root / "packages/sub").exists())
        result = asyncio.run(self.service.async_restore(
            ADMIN, backup_id, "operation-restore-0001", True, summary["preview_id"]))
        self.assertEqual(result["restored"], 1)
        self.assertEqual((self.root / "packages/sub/deep/a.yaml").read_text(encoding="utf-8"), BROKEN)
        self.assertEqual((self.root / "packages/sub/deep").stat().st_mode & 0o777, 0o755)

    def test_failed_restore_leaves_no_new_folder(self) -> None:
        self.files(packages__sub__a=BROKEN)
        backup_id = self.fix("packages")["backup_id"]
        shutil.rmtree(self.root / "packages" / "sub")
        real = backup._atomic_write

        def write(path, data, mode):
            if path.parent.name == "sub" and backup.BACKUP_DIR_NAME not in path.parts:
                raise OSError("synthetic")
            return real(path, data, mode)

        with mock.patch.object(backup, "_atomic_write", write):
            with self.assertRaises(OSError):
                backup.restore_backup(self.hass, backup_id)
        self.assertFalse((self.root / "packages/sub").exists())

    def test_link_in_place_of_a_removed_folder_is_refused(self) -> None:
        self.files(packages__sub__a=BROKEN)
        backup_id = self.fix("packages")["backup_id"]
        shutil.rmtree(self.root / "packages" / "sub")
        with tempfile.TemporaryDirectory() as outside:
            (self.root / "packages" / "sub").symlink_to(outside)
            with self.assertRaises(OSError):
                backup.restore_backup(self.hass, backup_id)
            self.assertEqual(list(Path(outside).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
