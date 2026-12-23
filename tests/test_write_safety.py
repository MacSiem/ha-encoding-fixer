"""6.4.2: a repair gives back the exact original or changes nothing, and never harms a file."""

from __future__ import annotations

import asyncio
import errno
import json
import os
import stat
import subprocess
import sys
import tempfile
import textwrap
import types
import unittest
from pathlib import Path
from unittest import mock

# Same module object as the discovered test_file_workflow (shared stubs).
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_file_workflow import (  # noqa: E402
    ROOT, _ExecutorHass, _Hass, _load_websocket_module, backup, scanner, workflow,
)

CORRECT = json.loads((ROOT / "tests/fixtures/correct-texts.json").read_text(encoding="utf-8"))
BROKEN = "- alias: WÅ‚Ä…cznik\n"
FIXED = "- alias: Włącznik\n"


def _break(text: str, encoding: str) -> str:
    """UTF-8 read in the wrong code page, undefined bytes as Windows reads them."""
    out = []
    for byte in text.encode("utf-8"):
        try:
            out.append(bytes([byte]).decode(encoding))
        except UnicodeDecodeError:
            out.append(chr(byte))
    return "".join(out)


class AccuracyTests(unittest.TestCase):
    def test_correct_text_in_many_languages_is_never_changed(self) -> None:
        self.assertGreaterEqual(len(CORRECT), 100)
        for text in CORRECT:
            for template in ("- alias: {}\n", 'name: "{}"\n', "title: '{}'  # note\n"):
                source = template.format(text)
                with self.subTest(source=source):
                    self.assertEqual(scanner.build_file_changes("automations.yaml", source), (source, []))
            with self.subTest(name=text):
                if "\\u" not in text:
                    self.assertEqual(scanner.fix_mojibake(text), text)

    def test_repair_returns_the_exact_original_or_nothing(self) -> None:
        exact = checked = whole = 0
        for text in (item for item in CORRECT if "\\" not in item):
            middle = len(text) // 2
            for encoding in ("latin-1", "cp1252", "cp1250"):
                once = _break(text, encoding)
                for label, broken in {
                    "once": once,
                    "twice": _break(once, encoding),
                    "second half": text[:middle] + _break(text[middle:], encoding),
                    "first half": _break(text[:middle], encoding) + text[middle:],
                    "half once, half twice": _break(text[:middle], encoding)
                    + _break(_break(text[middle:], encoding), encoding),
                }.items():
                    if broken == text:
                        continue
                    source = f"name: {broken}\n"
                    result, _changes = scanner.build_file_changes("scenes.yaml", source)
                    checked += 1
                    if label in ("once", "twice"):
                        whole += 1
                        exact += result == f"name: {text}\n"
                    with self.subTest(label, text=text, encoding=encoding):
                        self.assertIn(result, (f"name: {text}\n", source))
        self.assertGreater(checked, 1500)
        self.assertGreater(exact / whole, 0.5)

    def test_text_cut_in_the_middle_of_a_character_is_left_alone(self) -> None:
        for text in (item for item in CORRECT if ord(item[-1]) > 0x7F):
            for encoding in ("latin-1", "cp1252", "cp1250"):
                source = f"name: {_break(text, encoding)[:-1]}\n"
                with self.subTest(source=source):
                    self.assertEqual(scanner.build_file_changes("scenes.yaml", source)[1], [])

    def test_everyday_broken_names_are_repaired(self) -> None:
        for text in ("Zażółć gęślą jaźń", "Włącznik", "Żarówka w łazience", "22 °C", "Größe",
                     "Žluťoučký kůň", "Crème brûlée", "L’élève : détecté", "İstanbul ışığı", "Temperatura °C",
                     "Привет, мир", "Θερμοκρασία", "客厅灯", "Sypialnia 🛏️", "„Cytat” – koniec…"):
            for encoding in ("latin-1", "cp1252", "cp1250"):
                with self.subTest(text=text, encoding=encoding):
                    self.assertEqual(scanner.fix_mojibake(_break(text, encoding)), text)
        for text in ("Zażółć gęślą jaźń", "Włącznik", "Żarówka w łazience", "22 °C", "Größe",
                     "Žluťoučký kůň", "Východ slunce", "Crème brûlée", "Café", "İstanbul ışığı"):
            for encoding in ("latin-1", "cp1252", "cp1250"):
                with self.subTest(twice=text, encoding=encoding):
                    twice = _break(_break(text, encoding), encoding)
                    self.assertEqual(scanner.fix_mojibake(twice), text)

    def test_a_line_with_any_doubt_stays_as_it_is(self) -> None:
        # "Å" and "Ã" with a no-break space are correct words as well, and
        # correct letters beside broken ones may be an explanation.
        for text in ("Škola", "Lampe à gauche", "KÖLN"):
            with self.subTest(text=text):
                self.assertEqual(scanner.fix_mojibake(broken := _break(text, "cp1252")), broken)
        for text in ("Światło w Å‚azience", "Litera Å¼ i Å‚", "Caf\\u00e9 cÃ´tÃ©"):
            with self.subTest(text=text):
                self.assertEqual(scanner.fix_mojibake(text), text)

    def test_quotes_and_dashes_come_back_as_they_were(self) -> None:
        # Straight quotes instead of the original ones end a YAML string.
        source = 'alias: "Scena â€œNocâ€\x9d â€“ dom i Å›wiat"\n'
        self.assertEqual(
            scanner.build_file_changes("automations.yaml", source)[0],
            'alias: "Scena “Noc” – dom i świat"\n',
        )

    def test_broken_character_with_a_control_code_does_not_split_the_line(self) -> None:
        # U+0085 is the second half of "ą" read as Latin-1, not a line end.
        source = "- alias: PoÅ\x82Ä\x85czenie Å\x9bwiatÅ\x82a\r\n  id: '1'\r\n  name: Å»\n"
        fixed, changes = scanner.build_file_changes("automations.yaml", source)
        self.assertEqual(fixed.split("\r\n")[0], "- alias: Połączenie światła")
        self.assertEqual(changes[0]["line"], 1)
        self.assertEqual(scanner.apply_selected_file_changes(source, changes)[0], fixed)

    def test_correct_escapes_are_left_alone(self) -> None:
        for source in (
            'name: "Caf\\u00e9 \\U0001F512"\n',
            'name: &x "Caf\\u00e9"\n',
            'title: !t "Caf\\u00e9"\n',
            'title: &a !t "Caf\\u00e9"\n',
            "title: 'regex [\\u0104-\\u017c]'\n",
            "alias: \\u0031\\u0032\n",
            "alias: \\u0074rue\n",
            "name: \\u006e\\u006f\n",
            'name: "a \\u0022 b"\n',
            "message: '{{ \"\\u0142\" }}'\n",
            "name: a \\u000a b \\u0142\n",
            "name: \\u0022quoted\\u0022\n",
            "name: \\\\u0142\n",
            "name: half \\ud83d \\u0142\n",
        ):
            with self.subTest(source=source):
                self.assertEqual(scanner.build_file_changes("scripts.yaml", source), (source, []))
        self.assertEqual(
            scanner.build_file_changes("scripts.yaml", "name: \\U0001F512 Zamek\n")[0], "name: 🔒 Zamek\n"
        )


class _Files(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.hass = _Hass(self.root)
        self.target = self.root / "automations.yaml"

    def preview(self, *targets: str) -> dict:
        return workflow.build_file_preview(self.root, list(targets or ("automations",)))

    def fix(self, preview: dict | None = None) -> list:
        preview = preview or self.preview()
        self.backup_id = backup.create_backup_dir(self.hass)
        plans = workflow.prepare_file_transaction(
            self.hass, preview, {item["change_id"] for item in preview["findings"]}, self.backup_id
        )
        self.plans = plans
        return workflow.commit_file_transaction(self.hass, plans)

    def refused(self, code: str, function, *args) -> None:
        with self.assertRaises(workflow.WorkflowError) as caught:
            function(*args)
        self.assertEqual(caught.exception.code, code)

    def leftovers(self) -> list[str]:
        return [path.name for path in self.root.rglob("*.tmp")]


class ValidationTests(_Files):
    """HA's own loader opened secrets.yaml and includes, and failed on them."""

    CONFIG = (
        "homeassistant:\n  name: ÅšwiatÅ‚o\n  latitude: !secret lat\n"
        "automation: !include automations.yaml\nscript: !include_dir_merge_named scripts/\n"
        "x: !env_var NOT_SET_HERE\n"
    )

    def test_file_with_secrets_and_includes_can_be_fixed_and_restored(self) -> None:
        target = self.root / "configuration.yaml"
        target.write_text(self.CONFIG, encoding="utf-8")
        self.fix(self.preview("configuration"))
        self.assertIn("name: Światło\n", target.read_text(encoding="utf-8"))
        # A broken neighbour does not stop the copy from coming back.
        self.target.write_text('- alias: "cut off\n', encoding="utf-8")
        restored = backup.restore_backup(
            self.hass, self.backup_id, validator=workflow.validate_yaml_bytes
        )
        self.assertEqual(len(restored["results"]), 1)
        self.assertEqual(target.read_text(encoding="utf-8"), self.CONFIG)

    def test_no_other_file_is_opened(self) -> None:
        (self.root / "secrets.yaml").write_text("lat: 1\n")
        self.target.write_text("- alias: x\n")
        target = self.root / "configuration.yaml"
        target.write_text(self.CONFIG, encoding="utf-8")
        opened = []
        real = os.open

        def record(path, *args, **kwargs):
            opened.append(Path(os.fsdecode(path)).name)
            return real(path, *args, **kwargs)

        with mock.patch("os.open", record), mock.patch(
            "builtins.open", side_effect=AssertionError("nothing else is opened")
        ):
            workflow.validate_yaml_bytes(self.root, "configuration.yaml", self.CONFIG.encode())
            self.preview("configuration")
        self.assertNotIn("secrets.yaml", opened)

    def test_invalid_yaml_is_still_rejected(self) -> None:
        for content in ('a: "cut off\n', "a: {{ states('x') }}\n", "a: [1\n", "a: b: c\n", "\ta: 1\n"):
            with self.subTest(content=content):
                self.refused(
                    "invalid_yaml", workflow.validate_yaml_bytes, self.root, "scripts.yaml", content.encode()
                )


class FileSafetyTests(_Files):
    def test_every_byte_outside_the_fix_is_kept(self) -> None:
        cases = {
            "CRLF": (b"- alias: W\xc3\x85\xe2\x80\x9a\r\n  id: '1'\r\n", b"- alias: W\xc5\x82\r\n  id: '1'\r\n"),
            "no newline at the end": (BROKEN.rstrip("\n").encode(), FIXED.rstrip("\n").encode()),
            "BOM": (b"\xef\xbb\xbfa: 1\r\nb: 2", b"a: 1\r\nb: 2"),
            "mixed line ends": (
                b"a: 1\r\n\n" + BROKEN[2:].encode() + b"\r\n\n  \n", b"a: 1\r\n\n" + FIXED[2:].encode() + b"\r\n\n  \n",
            ),
        }
        for label, (before, after) in cases.items():
            with self.subTest(label):
                self.target.write_bytes(before)
                self.fix()
                self.assertEqual(self.target.read_bytes(), after)
                backup.restore_backup(self.hass, self.backup_id)
                self.assertEqual(self.target.read_bytes(), before)

    def test_binary_and_other_encodings_are_left_alone(self) -> None:
        for content in (b"alias: \x00\xc3\x85\n", BROKEN.encode("utf-16"), "alias: Größe\n".encode("latin-1"), b""):
            with self.subTest(content=content):
                self.target.write_bytes(content)
                self.assertEqual(self.preview()["findings"], [])

    def test_read_only_file_is_not_replaced(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        self.target.chmod(0o444)
        self.refused("read_only_target", self.fix)
        self.assertEqual(self.target.read_text(encoding="utf-8"), BROKEN)
        self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o444)
        self.assertEqual(list((self.root / backup.BACKUP_DIR_NAME / self.backup_id).iterdir()), [])
        # The same for a restore; an unchanged file needs no write.
        self.target.chmod(0o644)
        self.fix()
        self.target.chmod(0o444)
        with self.assertRaises(OSError) as caught:
            backup.restore_backup(self.hass, self.backup_id)
        self.assertEqual(type(caught.exception).__name__, "ReadOnlyTarget")
        self.assertEqual(self.target.read_text(encoding="utf-8"), FIXED)

    @unittest.skipIf(len(set(os.getgroups()) | {os.getegid()}) < 2, "needs a second group")
    def test_group_and_mode_stay_through_fix_undo_and_restore(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        own = self.target.stat().st_gid
        for group in (item for item in os.getgroups() if item != own):
            try:
                os.chown(self.target, -1, group)
                break
            except PermissionError:
                continue
        else:
            self.skipTest("no other group can be set")
        self.target.chmod(0o664)
        expected = (self.target.stat().st_uid, group, 0o664)

        def owner(path: Path) -> tuple:
            info = path.stat()
            return info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)

        self.fix()
        self.assertEqual(owner(self.target), expected)
        self.assertTrue(workflow.rollback_file_transaction(self.hass, self.plans))
        self.assertEqual(owner(self.target), expected)
        self.fix()
        backup.restore_backup(self.hass, self.backup_id)
        self.assertEqual(owner(self.target), expected)
        # A deleted file comes back with the owner its copy remembers.
        self.target.unlink()
        backup.restore_backup(self.hass, self.backup_id)
        self.assertEqual(owner(self.target), expected)

    def test_file_of_another_user_keeps_its_owner_or_is_not_touched(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        real, target = Path.lstat, self.target

        def foreign(path):
            info = real(path)
            if path != target:
                return info
            return types.SimpleNamespace(st_uid=4242, st_gid=4343, st_mode=info.st_mode)

        given = []
        with mock.patch.object(Path, "lstat", foreign), mock.patch(
            "os.fchown", side_effect=lambda _fd, uid, gid: given.append((uid, gid))
        ):
            self.fix()
        self.assertEqual(given, [(4242, 4343)])
        self.target.write_text(BROKEN, encoding="utf-8")
        with mock.patch.object(Path, "lstat", foreign), mock.patch(
            "os.fchown", side_effect=PermissionError(errno.EPERM, "synthetic")
        ):
            self.refused("write_failed", self.fix)
        self.assertEqual(self.target.read_text(encoding="utf-8"), BROKEN)
        self.assertEqual(self.leftovers(), [])

    def test_hard_linked_copy_keeps_the_old_content(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        snapshot = self.root / "snapshot"
        os.link(self.target, snapshot)
        self.fix()
        self.assertEqual(self.target.read_text(encoding="utf-8"), FIXED)
        self.assertEqual(snapshot.read_text(encoding="utf-8"), BROKEN)

    def test_file_changed_after_the_preview_is_not_overwritten(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        preview = self.preview()
        self.target.write_text(BROKEN + "- alias: new\n", encoding="utf-8")
        self.refused("stale_preview", self.fix, preview)
        self.assertEqual(self.target.read_text(encoding="utf-8"), BROKEN + "- alias: new\n")

    def test_full_disk_changes_nothing(self) -> None:
        packages = self.root / "packages"
        packages.mkdir()
        for name in ("a", "b", "c"):
            (packages / f"{name}.yaml").write_text(f"name: {name} Å‚Ä…ka\n", encoding="utf-8")
        before = {path.name: path.read_bytes() for path in packages.iterdir()}
        real = os.fsync
        step = 0
        while True:
            step += 1
            count = 0

            def full(descriptor, limit=step):
                nonlocal count
                count += 1
                if count == limit:
                    raise OSError(errno.ENOSPC, "synthetic")
                return real(descriptor)

            with mock.patch("os.fsync", full):
                try:
                    self.fix(self.preview("packages"))
                except (workflow.WorkflowError, OSError):
                    pass
                else:
                    if count < step:
                        break
            with self.subTest(step=step):
                self.assertEqual({path.name: path.read_bytes() for path in packages.iterdir()}, before)
                self.assertEqual(self.leftovers(), [])
        self.assertGreater(step, 10)

    def test_killed_at_any_step_leaves_whole_files_and_the_copy(self) -> None:
        script = textwrap.dedent(
            """
            import os, sys
            sys.path[:0] = [sys.argv[1]]
            from pathlib import Path
            import test_file_workflow as t
            root, limit, count = Path(sys.argv[2]).resolve(), int(sys.argv[3]), 0
            def dying(function):
                def call(*args, **kwargs):
                    global count
                    count += 1
                    if count == limit:
                        os._exit(9)
                    return function(*args, **kwargs)
                return call
            for name in ("fsync", "replace", "open", "fchmod", "chmod"):
                setattr(os, name, dying(getattr(os, name)))
            hass = t._Hass(root)
            preview = t.workflow.build_file_preview(root, ["automations", "scripts"])
            backup_id = t.backup.create_backup_dir(hass)
            plans = t.workflow.prepare_file_transaction(
                hass, preview, {item["change_id"] for item in preview["findings"]}, backup_id)
            t.workflow.commit_file_transaction(hass, plans)
            """
        )
        old = {"automations.yaml": BROKEN.encode(), "scripts.yaml": b"x:\n  alias: \xc3\x85\xc2\xbbuk\n"}
        new = {"automations.yaml": FIXED.encode(), "scripts.yaml": "x:\n  alias: Żuk\n".encode()}
        killed = 0
        for limit in range(1, 200):
            with self.subTest(limit=limit), tempfile.TemporaryDirectory() as name:
                root = Path(name)
                for file, content in old.items():
                    (root / file).write_bytes(content)
                code = subprocess.run(
                    [sys.executable, "-B", "-c", script, str(ROOT / "tests"), name, str(limit)],
                    capture_output=True, check=False,
                ).returncode
                self.assertIn(code, (0, 9))
                copies = {
                    path.name: path.read_bytes()
                    for path in (root / backup.BACKUP_DIR_NAME).rglob("*.yaml")
                } if (root / backup.BACKUP_DIR_NAME).exists() else {}
                for file, content in old.items():
                    now = (root / file).read_bytes()
                    self.assertIn(now, (content, new[file]))
                    if now != content:
                        self.assertEqual(copies[file], content)
                if code == 0:
                    break
                killed += 1
        self.assertGreater(killed, 20)

    def test_copy_directory_is_flushed_before_the_file_changes(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        flushed = []
        real = os.fsync

        def record(descriptor):
            info = os.fstat(descriptor)
            flushed.append((info.st_ino, self.target.read_text(encoding="utf-8") == BROKEN))
            return real(descriptor)

        with mock.patch("os.fsync", record):
            self.fix()
        for folder in (self.root, self.root / backup.BACKUP_DIR_NAME):
            self.assertIn((folder.stat().st_ino, True), flushed)

    def test_unusual_file_name_does_not_stop_the_scan(self) -> None:
        packages = self.root / "packages"
        packages.mkdir()
        (packages / "good.yaml").write_text("name: Å‚Ä…ka\n", encoding="utf-8")
        (packages / "100%25.yaml").write_text("name: x\n")
        (packages / "back\\slash.yaml").write_text("name: x\n")
        result = self.preview("packages")
        self.assertEqual(len(result["findings"]), 1)
        self.assertEqual(result["completeness"], "partial")
        with self.assertRaises(ValueError):
            scanner._safe_relative_path("packages/\udcb3.yaml")


class ServerTests(_Files):
    def setUp(self) -> None:
        super().setUp()
        self.ws = _load_websocket_module()
        self.hass = _ExecutorHass(self.root, self.ws)
        self.service = self.ws.EncodingFixerWorkflow(self.hass)
        self.connection = types.SimpleNamespace(user=types.SimpleNamespace(id="admin", is_admin=True))

    def test_two_repairs_at_once_write_once(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")

        async def run():
            previews = [await self.service.async_preview(self.connection, ["automations"]) for _ in range(2)]
            return await asyncio.gather(*(
                self.service.async_apply(
                    self.connection, item["preview_id"],
                    [finding["change_id"] for finding in item["findings"]], f"operation-{index:020d}",
                )
                for index, item in enumerate(previews)
            ), return_exceptions=True)

        first, second = asyncio.run(run())
        self.assertEqual(first["status"], "success")
        self.assertEqual(getattr(second, "code", None), "stale_preview")
        self.assertEqual(self.target.read_text(encoding="utf-8"), FIXED)

    def test_restore_over_a_newer_file_keeps_that_file_in_a_copy(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        self.fix()
        self.target.write_text("- alias: newer\n")

        async def run():
            summary = await self.service.async_preview_restore(self.connection, self.backup_id)
            return summary, await self.service.async_restore(
                self.connection, self.backup_id, "operation-restore-0001", True, summary["preview_id"]
            )

        summary, result = asyncio.run(run())
        self.assertEqual(summary["different"], 1)
        self.assertEqual(self.target.read_text(encoding="utf-8"), BROKEN)
        kept = self.root / backup.BACKUP_DIR_NAME / result["rollback_backup_id"] / "automations.yaml"
        self.assertEqual(kept.read_text(), "- alias: newer\n")

    def test_read_only_file_is_named_as_the_reason_for_a_restore(self) -> None:
        self.target.write_text(BROKEN, encoding="utf-8")
        self.fix()
        self.target.chmod(0o444)
        with self.assertRaises(self.ws.workflow.WorkflowError) as caught:
            asyncio.run(self.service.async_preview_restore(self.connection, self.backup_id))
        self.assertEqual(caught.exception.code, "read_only_target")

    def test_names_are_checked_outside_the_event_loop(self) -> None:
        registry = types.SimpleNamespace(entities={
            "light.a": types.SimpleNamespace(entity_id="light.a", name="Å»arÃ³wka"),
            "light.b": types.SimpleNamespace(entity_id="light.b", name="Taste „Ä“"),
        })
        real, inside = self.ws.scanner.detect_mojibake, []

        def record(value):
            try:
                asyncio.get_running_loop()
                inside.append(value)
            except RuntimeError:
                pass
            return real(value)

        async def executor(function, *args):
            return await asyncio.get_running_loop().run_in_executor(None, function, *args)

        self.hass.async_add_executor_job = executor
        with mock.patch.object(self.ws.scanner, "detect_mojibake", record), mock.patch.object(
            self.ws.er, "async_get", lambda _hass: registry, create=True
        ):
            result = asyncio.run(self.service.async_preview(self.connection, ["entity_registry"]))
        self.assertEqual([item["after"] for item in result["findings"]], ["Żarówka"])
        self.assertEqual(inside, [])


if __name__ == "__main__":
    unittest.main()
