"""Regressions for the four 6.4.2 review findings."""
import asyncio
import unittest
from unittest import mock

from test_interrupted import _Server, ADMIN, BROKEN
from test_file_workflow import backup, workflow


class RestoreModes(_Server):
    def make_copy(self, old_mode=0o644):
        self.files(automations=BROKEN)
        target = self.root / 'automations.yaml'
        target.chmod(old_mode)
        copy = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, copy, 'automations.yaml')
        return copy, target

    def test_existing_mode_and_preview(self):
        copy, target = self.make_copy()
        target.write_text('- alias: changed\n')
        target.chmod(0o600)
        preview = backup.preview_restore(self.hass, copy)
        self.assertEqual(preview['files'][0]['state'], 'different')
        backup.restore_backup(self.hass, copy, expected=preview['digests'])
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)
        self.assertEqual(target.read_text(), BROKEN)

    def test_identical_readonly_is_not_replaced(self):
        copy, target = self.make_copy(0o444)
        inode = target.stat().st_ino
        with mock.patch.object(backup, '_atomic_write', wraps=backup._atomic_write) as write:
            backup.restore_backup(self.hass, copy)
        self.assertEqual(target.stat().st_ino, inode)
        self.assertFalse(any(call.args[0] == target for call in write.call_args_list))

    def test_preview_detects_changed_source_mode_and_target_mode(self):
        copy, target = self.make_copy()
        preview = backup.preview_restore(self.hass, copy)
        target.chmod(0o600)
        with self.assertRaises(backup.RestoreStale):
            backup.restore_backup(self.hass, copy, expected=preview['digests'])
        preview = backup.preview_restore(self.hass, copy)
        (self.root / backup.BACKUP_DIR_NAME / copy / 'automations.yaml').chmod(0o600)
        with self.assertRaises(backup.RestoreStale):
            backup.restore_backup(self.hass, copy, expected=preview['digests'])

    def test_different_readonly_is_refused(self):
        copy, target = self.make_copy()
        target.write_text('- alias: changed\n')
        target.chmod(0o444)
        with self.assertRaises(backup.ReadOnlyTarget):
            backup.preview_restore(self.hass, copy)

    def test_marker_and_rollback_use_current_modes(self):
        copy, target = self.make_copy()
        self.files(scripts='x: old\n')
        backup.copy_file_to_backup(self.hass, copy, 'scripts.yaml')
        target.write_text('- alias: now\n')
        target.chmod(0o600)
        scripts = self.root / 'scripts.yaml'
        scripts.write_text('x: now\n')
        scripts.chmod(0o640)
        marker, real = [], backup._atomic_write
        def fail_second(path, data, mode):
            if path.name == scripts.name and path.parent == self.root.resolve():
                raise OSError('synthetic')
            return real(path, data, mode)
        def note(hass, action, backup_id, files, names=0):
            marker.append(files)
        with mock.patch.object(backup, 'begin_operation', note), mock.patch.object(backup, '_atomic_write', fail_second):
            with self.assertRaises(OSError):
                backup.restore_backup(self.hass, copy)
        self.assertEqual(marker[0]['automations.yaml'][1], 0o600)
        self.assertEqual(marker[0]['scripts.yaml'][1], 0o640)
        self.assertEqual(target.read_text(), '- alias: now\n')
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)

    def test_missing_target_uses_backup_mode(self):
        copy, target = self.make_copy(0o640)
        target.unlink()
        backup.restore_backup(self.hass, copy)
        self.assertEqual(target.stat().st_mode & 0o777, 0o640)


class YamlRefusal(_Server):
    def test_unparseable_before_is_not_offered_or_applied(self):
        before = '- alias: Å»uk\n  broken: [\n'
        self.files(automations=before)
        self.assertFalse(workflow._same_yaml(before, '- alias: Żuk\n'))
        self.assertEqual(self.preview('automations')['findings'], [])

    def test_control_character_cannot_be_compared(self):
        self.assertFalse(workflow._same_yaml('name: Ã\x81\n', 'name: Á\n'))

    def test_secret_and_include_are_compared_without_reading_files(self):
        before = 'secret: !secret absent\nmore: !include absent.yaml\nname: Å»uk\n'
        self.files(automations=before)
        self.assertEqual(len(self.preview('automations')['findings']), 1)
        self.assertTrue(workflow._same_yaml(before, before.replace('Å»uk', 'Żuk')))


class Warnings(_Server):
    def test_independent_fix_and_restore_keep_prior_warning_and_copy(self):
        self.files(automations=BROKEN, scripts='x:\n  alias: Å»uk\n', scenes='- name: Å»uk\n')
        old = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, old, 'automations.yaml')
        backup.copy_file_to_backup(self.hass, old, 'scripts.yaml')
        backup.begin_operation(self.hass, 'fix', old, {'automations.yaml': (b'changed', 0o644), 'scripts.yaml': ((self.root / 'scripts.yaml').read_bytes(), 0o644)})
        asyncio.run(self.ws.async_report_interrupted(self.hass))
        other = self.fix('scenes')['backup_id']
        asyncio.run(self.service.async_restore(ADMIN, other, 'operation-restore-other', True))
        self.assertTrue(any(x.get('translation_placeholders', {}).get('backup_id') == old for x in self.ws.ir.issues.values()))
        self.assertIn(old, {x['backup_id'] for x in backup.list_backups(self.hass)})
        asyncio.run(self.ws.async_report_interrupted(self.hass))
        self.assertTrue(any(x.get('translation_placeholders', {}).get('backup_id') == old for x in self.ws.ir.issues.values()))
        asyncio.run(self.service.async_restore(ADMIN, old, 'operation-restore-original', True))
        self.assertTrue(any(x.get('translation_placeholders', {}).get('backup_id') == old for x in self.ws.ir.issues.values()))

    def test_two_interrupted_operations_keep_both_warnings(self):
        self.files(automations=BROKEN, scripts='x:\n  alias: Å»uk\n')
        ids = []
        for _ in range(2):
            copy = backup.create_backup_dir(self.hass)
            ids.append(copy)
            backup.copy_file_to_backup(self.hass, copy, 'automations.yaml')
            backup.copy_file_to_backup(self.hass, copy, 'scripts.yaml')
            backup.begin_operation(self.hass, 'fix', copy, {'automations.yaml': (b'changed', 0o644), 'scripts.yaml': ((self.root / 'scripts.yaml').read_bytes(), 0o644)})
            asyncio.run(self.ws.async_report_interrupted(self.hass))
        shown = {x.get('translation_placeholders', {}).get('backup_id') for x in self.ws.ir.issues.values()}
        self.assertTrue(set(ids) <= shown)

    def test_names_warning_is_not_cleared_by_files_only_recovery(self):
        self.files(automations=BROKEN, scripts='x:\n  alias: Å»uk\n')
        copy = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, copy, 'automations.yaml')
        backup.begin_operation(self.hass, 'fix', copy, {'automations.yaml': (b'changed', 0o644)}, names=1)
        asyncio.run(self.ws.async_report_interrupted(self.hass))
        asyncio.run(self.service.async_restore(ADMIN, copy, 'operation-restore-names', True))
        self.assertTrue(any(x.get('translation_placeholders', {}).get('backup_id') == copy for x in self.ws.ir.issues.values()))

    def test_rollback_warning_recovers_only_matching_copy(self):
        self.files(automations=BROKEN, scenes='- name: Å»uk\n')
        first = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, first, 'automations.yaml')
        second = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, second, 'scenes.yaml')
        self.ws._report_rollback_failed(self.hass, first, recoverable=True)
        self.ws._report_rollback_failed(self.hass, second, recoverable=True)
        asyncio.run(self.service.async_restore(ADMIN, first, 'operation-restore-first', True))
        ids = {x.get('translation_placeholders', {}).get('backup_id') for x in self.ws.ir.issues.values()}
        self.assertIn(first, ids)
        self.assertIn(second, ids)

    def test_manual_rollback_warning_survives_matching_file_restore(self):
        self.files(automations=BROKEN)
        copy = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, copy, 'automations.yaml')
        self.ws._report_rollback_failed(self.hass, copy)
        asyncio.run(self.service.async_restore(ADMIN, copy, 'operation-restore-manual', True))
        self.assertTrue(self.ws.ir.issues)

    def test_warning_backup_survives_retention_pressure(self):
        self.files(automations=BROKEN)
        copy = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, copy, 'automations.yaml')
        self.ws._report_rollback_failed(self.hass, copy, recoverable=True)
        for _ in range(14):
            newer = backup.create_backup_dir(self.hass)
            backup.copy_file_to_backup(self.hass, newer, 'automations.yaml')
        asyncio.run(self.service._async_prune_backups())
        self.assertTrue((self.root / backup.BACKUP_DIR_NAME / copy).is_dir())
        self.assertLess(len(backup.list_backups(self.hass)), 15)

    def test_substituted_copy_cannot_close_a_warning(self):
        self.files(automations=BROKEN)
        copy = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, copy, 'automations.yaml')
        self.ws._report_rollback_failed(self.hass, copy, recoverable=True)
        (self.root / backup.BACKUP_DIR_NAME / copy / 'automations.yaml').write_text('- alias: different valid YAML\n')
        preview = asyncio.run(self.service.async_preview_restore(ADMIN, copy))
        asyncio.run(self.service.async_restore(ADMIN, copy, 'operation-replaced-copy', True, preview['preview_id']))
        self.assertTrue(self.ws.ir.issues)

    def test_ignored_warning_does_not_permanently_protect_copy(self):
        self.files(automations=BROKEN)
        copy = backup.create_backup_dir(self.hass)
        backup.copy_file_to_backup(self.hass, copy, 'automations.yaml')
        self.ws._report_rollback_failed(self.hass, copy, recoverable=True)
        entry = next(iter(self.ws.ir.issues.values()))
        entry['dismissed_version'] = '2026.10.0'
        self.assertEqual(self.ws._warning_entries(self.hass), [])
        entry['dismissed_version'] = None
        self.assertEqual(self.ws._warning_entries(self.hass)[0][1]['backup_id'], copy)
        entry['dismissed_version'] = '2026.10.0'
        for _ in range(25):
            newer = backup.create_backup_dir(self.hass)
            backup.copy_file_to_backup(self.hass, newer, 'automations.yaml')
        asyncio.run(self.service._async_prune_backups())
        self.assertFalse((self.root / backup.BACKUP_DIR_NAME / copy).exists())
        self.assertTrue(self.ws.ir.issues)  # Ignoring is not deleting the issue.
