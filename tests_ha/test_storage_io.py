"""Event-loop guarantees: file system work never runs directly inside an async function."""

from __future__ import annotations

import ast
from pathlib import Path
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_encoding_fixer.const import DOMAIN

PACKAGE = Path(__file__).resolve().parents[1] / "custom_components" / DOMAIN
BLOCKING_NAMES = {
    "open", "glob", "rglob", "listdir", "scandir", "walk", "isfile", "isdir", "islink",
    "realpath", "stat", "lstat", "makedirs", "mkdir", "remove", "replace", "unlink", "rename",
    "read_bytes", "read_text", "write_text", "write_bytes", "exists", "is_file", "is_dir",
    "is_symlink", "resolve", "fsync", "mkstemp", "copyfile", "copy2", "rmtree",
}
# Our own synchronous helpers: a direct call from an async function is as blocking as os.*.
OWN_BLOCKING_HELPERS = {
    "read_config_file", "atomic_write_config_file", "create_backup_dir", "copy_file_to_backup",
    "restore_file_from_backup", "list_backups", "prune_backups", "restore_backup",
    "prepare_file_transaction", "commit_file_transaction", "rollback_file_transaction",
    "build_file_scan", "build_file_preview", "scan_config_files", "read_regular_bytes",
    "_prepare_undo_plans", "preview_restore", "_plan_restore", "_read_plugin_version", "latest_restorable_backup",
}


def _blocking_calls(path: Path) -> list[str]:
    found = []
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for func in ast.walk(tree):
        if not isinstance(func, ast.AsyncFunctionDef):
            continue
        for node in ast.walk(func):
            if not isinstance(node, ast.Call):
                continue
            target = node.func
            name = target.attr if isinstance(target, ast.Attribute) else getattr(target, "id", "")
            owner = target.value.id if isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name) else ""
            # `resolve`/`replace` are common on non-path objects; flag them only on os/Path-like owners.
            if name in {"resolve", "replace"} and owner not in {"os", "path", "Path"}:
                continue
            if name in BLOCKING_NAMES or name in OWN_BLOCKING_HELPERS:
                found.append(f"{path.name}:{node.lineno} {name}")
    return found


def test_no_file_system_call_runs_directly_inside_an_async_function():
    blocking: list[str] = []
    for path in sorted(PACKAGE.glob("*.py")):
        blocking += _blocking_calls(path)
    # `await hass.async_add_executor_job(path.stat)` passes a reference, not a call.
    assert blocking == []


def test_the_ast_check_detects_a_direct_call():
    source = "async def f(p):\n    return p.read_bytes()\n"
    tree = ast.parse(source)
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)]
    assert calls and calls[0].func.attr in BLOCKING_NAMES


async def test_scan_preview_and_backup_listing_go_through_the_executor(hass: HomeAssistant, hass_ws_client) -> None:
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "lovelace", {})
    entry = MockConfigEntry(domain=DOMAIN, data={}, unique_id=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    jobs: list[str] = []
    original = hass.async_add_executor_job

    def spy(func, *args):
        jobs.append(getattr(func, "__name__", str(func)))
        return original(func, *args)

    client = await hass_ws_client(hass)
    with patch.object(hass, "async_add_executor_job", side_effect=spy):
        await client.send_json({"id": 1, "type": f"{DOMAIN}/preview", "target_ids": ["configuration"]})
        assert (await client.receive_json())["success"]
        await client.send_json({"id": 2, "type": f"{DOMAIN}/list_backups"})
        assert (await client.receive_json())["success"]
        await hass.services.async_call(DOMAIN, "scan", {}, blocking=True, return_response=True)
    assert "build_file_preview" in jobs
    assert "list_backups" in jobs
    assert "build_file_scan" in jobs
