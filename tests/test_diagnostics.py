"""Focused diagnostics privacy, lifecycle and inventory regression tests."""
import asyncio
import json
import os
import sys
import tempfile
import types
import unittest
from datetime import UTC
from pathlib import Path

from test_file_workflow import _Hass, _load, _load_websocket_module, backup, workflow

storage = types.ModuleType('homeassistant.helpers.storage')
class Store:
    data = {}
    def __init__(self, hass, version, key): self.key = key
    async def async_load(self): return self.data.get(self.key)
    async def async_save(self, value): self.data[self.key] = dict(value)
storage.Store = Store
sys.modules['homeassistant.helpers.storage'] = storage

diagnostics = _load('encoding_fixer_security.diagnostics', 'custom_components/ha_encoding_fixer/diagnostics.py')


def _stub_device_registry():
    module = types.ModuleType('homeassistant.helpers.device_registry')
    module.DeviceEntryType = types.SimpleNamespace(SERVICE='service')
    module.DeviceInfo = dict
    sys.modules['homeassistant.helpers.device_registry'] = module

class DiagnosticTests(unittest.TestCase):
    def setUp(self): Store.data.clear()

    def test_preview_persistence_unknown_and_minimal_data(self):
        async def run():
            state = diagnostics.Diagnostics(None, 'entry')
            await state.async_load()
            self.assertIsNone(state.count); self.assertIsNone(state.completeness)
            await state.async_record_preview(3, 'partial')
            self.assertEqual(Store.data[state._store.key], {'count': 3, 'completeness': 'partial'})
            loaded = diagnostics.Diagnostics(None, 'entry'); await loaded.async_load()
            self.assertEqual((loaded.count, loaded.completeness), (3, 'partial'))
            Store.data[state._store.key] = {'count': -1, 'completeness': 'complete', 'path': 'secret'}
            invalid = diagnostics.Diagnostics(None, 'entry'); await invalid.async_load()
            self.assertIsNone(invalid.count)
        asyncio.run(run())

    def test_real_backups_ignore_empty_and_offline_and_removed(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); hass = _Hass(root)
            empty = backup.create_backup_dir(hass)
            self.assertIsNone(diagnostics.latest_restorable_backup(hass))
            target = root / 'configuration.yaml'; target.write_text('a: 1\n')
            bid = backup.create_backup_dir(hass); copy = backup.copy_file_to_backup(hass, bid, 'configuration.yaml')
            copy_path = root / copy.backup_relative_path
            os.utime(copy_path, (1700000000, 1700000000))
            value = diagnostics.latest_restorable_backup(hass)
            self.assertEqual(value.tzinfo, UTC); self.assertEqual(value.timestamp(), 1700000000)
            (root / backup.BACKUP_DIR_NAME / empty / '.storage').mkdir()
            (root / backup.BACKUP_DIR_NAME / empty / '.storage/core.entity_registry').write_text('{}')
            self.assertEqual(diagnostics.latest_restorable_backup(hass), value)
            copy_path.unlink()
            self.assertIsNone(diagnostics.latest_restorable_backup(hass))

    def test_preview_hook_only_completed_and_redacted(self):
        module = _load_websocket_module()
        async def run(root):
            class Hass(_Hass):
                async def async_add_executor_job(self, f, *args): return f(*args)
            hass = Hass(root); state = diagnostics.Diagnostics(hass, 'entry')
            service = module.EncodingFixerWorkflow(hass, state)
            conn = types.SimpleNamespace(user=types.SimpleNamespace(id='private-user'))
            result = await service.async_preview(conn, ['configuration'])
            self.assertEqual(result['completeness'], 'partial')
            self.assertEqual((state.count, state.completeness), (0, 'partial'))
            self.assertNotIn('private-user', json.dumps(Store.data))
            self.assertNotIn(str(root), json.dumps(Store.data))
            with self.assertRaises(workflow.WorkflowError): await service.async_preview(conn, ['invalid'])
            self.assertEqual((state.count, state.completeness), (0, 'partial'))
            await service.async_close()
        with tempfile.TemporaryDirectory() as name: asyncio.run(run(Path(name)))

    def test_sensor_defaults_and_values(self):
        _load_websocket_module()
        sensor_module = types.ModuleType('homeassistant.components.sensor')
        class SensorEntity: pass
        sensor_module.SensorEntity = SensorEntity
        sensor_module.SensorDeviceClass = types.SimpleNamespace(TIMESTAMP='timestamp')
        const_module = types.ModuleType('homeassistant.const')
        const_module.EntityCategory = types.SimpleNamespace(DIAGNOSTIC='diagnostic')
        sys.modules['homeassistant.components.sensor'] = sensor_module
        sys.modules['homeassistant.const'] = const_module
        _stub_device_registry()
        sensor = _load('encoding_fixer_security.sensor', 'custom_components/ha_encoding_fixer/sensor.py')
        state = diagnostics.Diagnostics(None, 'entry')
        preview = sensor.PreviewSensor('entry', state); backups = sensor.BackupSensor('entry')
        self.assertFalse(preview._attr_entity_registry_enabled_default)
        self.assertFalse(backups._attr_entity_registry_enabled_default)
        self.assertIsNone(preview.native_value)
        self.assertEqual(preview.extra_state_attributes, {'completeness':'unknown'})
        self.assertNotEqual(preview._attr_unique_id, backups._attr_unique_id)
        self.assertEqual(preview._attr_entity_category, 'diagnostic')
        self.assertEqual(preview._attr_device_info, backups._attr_device_info)
        self.assertEqual(preview._attr_device_info['identifiers'], {('ha_encoding_fixer', 'entry')})

    def test_binary_sensor_follows_last_scan_and_persists(self):
        _load_websocket_module()
        binary_module = types.ModuleType('homeassistant.components.binary_sensor')
        class BinarySensorEntity: pass
        binary_module.BinarySensorEntity = BinarySensorEntity
        binary_module.BinarySensorDeviceClass = types.SimpleNamespace(PROBLEM='problem')
        const_module = types.ModuleType('homeassistant.const')
        const_module.EntityCategory = types.SimpleNamespace(DIAGNOSTIC='diagnostic')
        sys.modules['homeassistant.components.binary_sensor'] = binary_module
        sys.modules['homeassistant.const'] = const_module
        _stub_device_registry()
        module = _load('encoding_fixer_security.binary_sensor', 'custom_components/ha_encoding_fixer/binary_sensor.py')
        async def run():
            state = diagnostics.Diagnostics(None, 'entry')
            await state.async_load()
            entity = module.MojibakeFoundSensor('entry', state)
            self.assertFalse(entity._attr_entity_registry_enabled_default)
            self.assertTrue(entity._attr_has_entity_name)
            self.assertEqual(entity._attr_translation_key, 'mojibake_found')
            self.assertEqual(entity._attr_unique_id, 'entry_mojibake_found')
            self.assertEqual(entity._attr_device_class, 'problem')
            self.assertEqual(entity._attr_entity_category, 'diagnostic')
            self.assertEqual(entity._attr_device_info['identifiers'], {('ha_encoding_fixer', 'entry')})
            self.assertIsNone(entity.is_on)
            writes = []
            unsubscribe = state.subscribe(lambda: writes.append(entity.is_on))
            await state.async_record_scan(True)
            self.assertTrue(entity.is_on)
            await state.async_record_preview(4, 'complete')
            self.assertEqual(Store.data[state._store.key], {'count': 4, 'completeness': 'complete', 'found': True})
            await state.async_record_scan(False)
            self.assertEqual(writes, [True, True, False])
            unsubscribe()
            loaded = diagnostics.Diagnostics(None, 'entry'); await loaded.async_load()
            self.assertIs(loaded.found, False)
            Store.data[state._store.key] = {'found': 'yes'}
            invalid = diagnostics.Diagnostics(None, 'entry'); await invalid.async_load()
            self.assertIsNone(invalid.found)
        asyncio.run(run())

    def test_package_scan_one_walk_and_skipped_symlink_is_partial(self):
        with tempfile.TemporaryDirectory() as name, tempfile.TemporaryDirectory() as outside:
            root = Path(name); packages = root / 'packages'; packages.mkdir()
            (packages / 'good.yaml').write_text('name: good\n')
            (packages / 'hidden.yaml').symlink_to(Path(outside) / 'private.yaml')
            original = workflow.scanner.os.walk
            calls = []
            def counted(*args, **kwargs):
                calls.append(args[0]); return original(*args, **kwargs)
            workflow.scanner.os.walk = counted
            try:
                preview = workflow.build_file_preview(root, ['packages'])
            finally:
                workflow.scanner.os.walk = original
            self.assertEqual(len(calls), 1)
            self.assertEqual(preview['completeness'], 'partial')

    def test_package_walk_exception_is_partial(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); packages = root / 'packages'; packages.mkdir()
            (packages / 'good.yaml').write_text('name: good\n')
            original = workflow.scanner.os.walk
            def broken(*args, **kwargs):
                yield next(original(*args, **kwargs))
                if kwargs.get('onerror'): kwargs['onerror'](PermissionError('private path'))
            workflow.scanner.os.walk = broken
            try: preview = workflow.build_file_preview(root, ['packages'])
            finally: workflow.scanner.os.walk = original
            self.assertEqual(preview['completeness'], 'partial')
            self.assertNotIn('private path', json.dumps(preview))

    def test_backup_diagnostic_never_reads_backup_bytes(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); hass = _Hass(root)
            (root / 'configuration.yaml').write_text('a: 1\n')
            bid = backup.create_backup_dir(hass)
            backup.copy_file_to_backup(hass, bid, 'configuration.yaml')
            original = backup._read_regular
            def forbidden(*args): raise AssertionError('unexpected byte read')
            backup._read_regular = forbidden
            try: self.assertIsNotNone(diagnostics.latest_restorable_backup(hass))
            finally: backup._read_regular = original

    def test_backup_metadata_walk_error_returns_unknown(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); hass = _Hass(root)
            (root / 'configuration.yaml').write_text('a: 1\n')
            bid = backup.create_backup_dir(hass); backup.copy_file_to_backup(hass, bid, 'configuration.yaml')
            original = backup.os.walk
            def broken(*args, **kwargs):
                yield next(original(*args, **kwargs))
                if kwargs.get('onerror'): kwargs['onerror'](PermissionError('private path'))
            backup.os.walk = broken
            try: self.assertIsNone(diagnostics.latest_restorable_backup(hass))
            finally: backup.os.walk = original

    def test_preview_websocket_walks_packages_once(self):
        module = _load_websocket_module()
        async def run(root):
            class Hass(_Hass):
                async def async_add_executor_job(self, f, *args): return f(*args)
            packages = root / 'packages'; packages.mkdir()
            (packages / 'good.yaml').write_text('name: good\n')
            hass = Hass(root); state = diagnostics.Diagnostics(hass, 'entry')
            service = module.EncodingFixerWorkflow(hass, state)
            conn = types.SimpleNamespace(user=types.SimpleNamespace(id='admin'))
            original = workflow.scanner.os.walk; calls = []
            def counted(*args, **kwargs):
                calls.append(args[0]); return original(*args, **kwargs)
            workflow.scanner.os.walk = counted
            try: result = await service.async_preview(conn, ['packages'])
            finally: workflow.scanner.os.walk = original
            self.assertEqual(len(calls), 1)
            self.assertEqual(result['completeness'], state.completeness)
            await service.async_close()
        with tempfile.TemporaryDirectory() as name: asyncio.run(run(Path(name)))

    def test_backup_timestamp_refresh_tracks_new_and_removed_copies(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); hass = _Hass(root)
            target = root / 'configuration.yaml'; target.write_text('a: 1\n')
            first = backup.create_backup_dir(hass); one = backup.copy_file_to_backup(hass, first, 'configuration.yaml')
            first_path = root / one.backup_relative_path; os.utime(first_path, (1700000000, 1700000000))
            self.assertEqual(diagnostics.latest_restorable_backup(hass).timestamp(), 1700000000)
            target.write_text('a: 2\n')
            result = backup.restore_backup(hass, first)
            second_path = root / backup.BACKUP_DIR_NAME / result['rollback_backup_id'] / 'configuration.yaml'
            os.utime(second_path, (1750000000, 1750000000))
            self.assertEqual(diagnostics.latest_restorable_backup(hass).timestamp(), 1750000000)
            second_path.unlink()
            self.assertEqual(diagnostics.latest_restorable_backup(hass).timestamp(), 1700000000)
