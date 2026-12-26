"""Commands and the action exist without a loaded entry; a failed setup leaves nothing behind."""

from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

import pytest
from homeassistant.auth.const import GROUP_ID_READ_ONLY
from homeassistant.components import frontend
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

import custom_components.ha_encoding_fixer as integration
from custom_components.ha_encoding_fixer import frontend as card
from custom_components.ha_encoding_fixer.const import (
    BACKUP_DIR_NAME,
    CARD_URL,
    DATA_WORKFLOW,
    DOMAIN,
    PANEL_URL_PATH,
    VERSION,
)

BACKUP_ID = "20261201-000000"
COMMANDS = [
    {"type": f"{DOMAIN}/targets"},
    {"type": f"{DOMAIN}/preview", "target_ids": ["automations"]},
    {"type": f"{DOMAIN}/apply", "preview_id": "p" * 32, "change_ids": ["c" * 32],
     "operation_id": "operation-apply-000001"},
    {"type": f"{DOMAIN}/undo", "apply_operation_id": "operation-apply-000001",
     "operation_id": "operation-undo-0000001"},
    {"type": f"{DOMAIN}/list_backups"},
    {"type": f"{DOMAIN}/restore_preview", "backup_id": BACKUP_ID},
    {"type": f"{DOMAIN}/restore", "backup_id": BACKUP_ID, "confirmed": True,
     "operation_id": "operation-restore-0001"},
]


async def _prepare(hass):
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "lovelace", {})
    resources = hass.data["lovelace"].resources
    await resources.async_load()
    resources.loaded = True
    entry = MockConfigEntry(domain=DOMAIN, data={}, unique_id=DOMAIN)
    entry.add_to_hass(hass)
    return resources, entry


async def _assert_action_not_loaded(hass):
    with pytest.raises(ServiceValidationError) as caught:
        await hass.services.async_call(DOMAIN, "scan", {}, blocking=True)
    assert (caught.value.translation_domain, caught.value.translation_key) == (DOMAIN, "not_loaded")


@pytest.mark.parametrize("state", ["unloaded", "never_added"])
async def test_action_and_commands_say_not_loaded_after_the_permission_check(
    hass, hass_ws_client, hass_read_only_access_token, state
):
    if state == "unloaded":
        _resources, entry = await _prepare(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        assert await hass.config_entries.async_unload(entry.entry_id)
    else:
        assert await async_setup_component(hass, "http", {})
        assert await async_setup_component(hass, DOMAIN, {})
        # Finish frontend's deferred startup before fixture shutdown flushes stores.
        await hass.async_block_till_done()
    await _assert_action_not_loaded(hass)
    admin = await hass_ws_client(hass)
    household = await hass_ws_client(hass, hass_read_only_access_token)
    for number, command in enumerate(COMMANDS, 1):
        await admin.send_json({"id": number, **command})
        error = (await admin.receive_json())["error"]
        assert (command["type"], error["code"]) == (command["type"], "not_loaded")
        assert (error["translation_domain"], error["translation_key"]) == (DOMAIN, "not_loaded")
        await household.send_json({"id": number, **command})
        assert (await household.receive_json())["error"]["code"] == "unauthorized"
    user = await hass.auth.async_create_user("Fixture readonly", group_ids=[GROUP_ID_READ_ONLY])
    with pytest.raises(Unauthorized):
        await hass.services.async_call(DOMAIN, "scan", {}, blocking=True, context=Context(user_id=user.id))


async def test_not_loaded_message_is_translated(hass):
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, DOMAIN, {})
    # Finish frontend's deferred startup before fixture shutdown flushes stores.
    await hass.async_block_till_done()
    for language, expected in (("en", "Encoding Fixer is not loaded."), ("pl", "Encoding Fixer nie jest załadowany.")):
        strings = await async_get_translations(hass, language, "exceptions", [DOMAIN])
        assert strings[f"component.{DOMAIN}.exceptions.not_loaded.message"].startswith(expected)


@contextmanager
def _failing(hass, stage):
    """Make one setup step fail after everything before it has really happened."""
    error = RuntimeError(f"synthetic {stage} failure")
    if stage == "platforms":
        real_forward = hass.config_entries.async_forward_entry_setups

        async def forward(entry, platforms):
            await real_forward(entry, platforms)
            raise error

        with patch.object(hass.config_entries, "async_forward_entry_setups", forward):
            yield
    elif stage == "panel":
        # After the card resource has been created.
        with patch.object(card, "_async_register_panel", side_effect=error):
            yield
    else:
        # The very last step, with the card, its listeners and the panel in place.
        with patch.object(integration, "EncodingFixerWorkflow", side_effect=error):
            yield


def _write_copy(hass) -> Path:
    path = Path(hass.config.path(BACKUP_DIR_NAME, BACKUP_ID, "scenes.yaml"))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("- name: Before\n", encoding="utf-8")
    return path


@pytest.fixture
def config_dir(hass, tmp_path):
    """File operations of these tests stay in a temporary directory."""
    hass.config.config_dir = str(tmp_path)
    return tmp_path


@pytest.mark.parametrize("stage", ["platforms", "panel", "workflow"])
async def test_failed_setup_removes_what_it_created_and_reload_works(hass, config_dir, stage):
    resources, entry = await _prepare(hass)
    copy = await hass.async_add_executor_job(_write_copy, hass)
    manual = deepcopy(await resources.async_create_item({"res_type": "module", "url": "/other.js"}))
    listeners = dict(hass.bus.async_listeners())
    with _failing(hass, stage):
        assert not await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert list(resources.async_items()) == [manual]
    assert PANEL_URL_PATH not in hass.data.get(frontend.DATA_PANELS, {})
    assert DATA_WORKFLOW not in hass.data[DOMAIN] and entry.entry_id not in hass.data[DOMAIN]
    assert hass.bus.async_listeners().get("lovelace_updated") == listeners.get("lovelace_updated")
    assert await hass.async_add_executor_job(copy.read_text) == "- name: Before\n"
    await _assert_action_not_loaded(hass)

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert [item["url"] for item in resources.async_items()] == ["/other.js", f"{CARD_URL}?v={VERSION}"]
    assert PANEL_URL_PATH in hass.data[frontend.DATA_PANELS]
    await hass.services.async_call(DOMAIN, "scan", {}, blocking=True)


@pytest.mark.parametrize("stage", ["platforms", "panel", "workflow"])
async def test_failed_setup_keeps_a_card_resource_that_existed_before(hass, config_dir, stage):
    resources, entry = await _prepare(hass)
    await resources.async_create_item({"res_type": "module", "url": f"{CARD_URL}?v={VERSION}"})
    before = deepcopy(list(resources.async_items()))
    with _failing(hass, stage):
        assert not await hass.config_entries.async_setup(entry.entry_id)
    assert list(resources.async_items()) == before


async def test_mixed_copy_restores_files_over_websocket_for_administrators_only(
    hass, config_dir, hass_ws_client, hass_read_only_access_token
):
    def prepare():
        copy = _write_copy(hass)
        registry = copy.parent / ".storage/core.entity_registry"
        registry.parent.mkdir()
        registry.write_text('{"data": {"entities": []}}', encoding="utf-8")
        (config_dir / "scenes.yaml").write_text("- name: Now\n", encoding="utf-8")

    def content():
        return (config_dir / "scenes.yaml").read_text(encoding="utf-8")

    await hass.async_add_executor_job(prepare)
    _resources, entry = await _prepare(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    admin = await hass_ws_client(hass)
    household = await hass_ws_client(hass, hass_read_only_access_token)

    async def send(client, number, command, **data):
        await client.send_json({"id": number, "type": f"{DOMAIN}/{command}", **data})
        return await client.receive_json()

    restore = {"backup_id": BACKUP_ID, "operation_id": "operation-restore-0001", "confirmed": True}
    assert (await send(household, 1, "restore_preview", backup_id=BACKUP_ID))["error"]["code"] == "unauthorized"
    assert (await send(household, 2, "restore", **restore))["error"]["code"] == "unauthorized"
    assert (await send(admin, 1, "restore", **restore))["error"]["code"] == "restore_failed"
    preview = (await send(admin, 2, "restore_preview", backup_id=BACKUP_ID))["result"]
    assert (preview["files"], preview["entity_names"]) == (1, True)
    assert await hass.async_add_executor_job(content) == "- name: Now\n"
    restore["operation_id"] = "operation-restore-0002"
    result = (await send(admin, 3, "restore", **restore, preview_id=preview["preview_id"]))["result"]
    assert result["restored"] == 1
    assert await hass.async_add_executor_job(content) == "- name: Before\n"


async def test_what_household_members_can_see_names_no_file_entity_or_text(hass, config_dir):
    """States, the event and Repairs are visible to every household member."""
    def write():
        (config_dir / "automations.yaml").write_text("- alias: SekretnaWÅ‚Ä…cznik\n", encoding="utf-8")

    await hass.async_add_executor_job(write)
    _resources, entry = await _prepare(hass)
    events = []
    hass.bus.async_listen(f"{DOMAIN}_scan_completed", lambda event: events.append(event.data))
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.services.async_call(DOMAIN, "scan", {}, blocking=True)
    await hass.async_block_till_done()
    from custom_components.ha_encoding_fixer.websocket_api import _report_rollback_failed

    _report_rollback_failed(hass, BACKUP_ID)
    issues = [issue for (domain, name), issue in ir.async_get(hass).issues.items()
              if domain == DOMAIN and name.startswith("rollback_failed_")]
    assert len(issues) == 1
    assert issues[0].translation_key == "rollback_failed"
    assert issues[0].translation_placeholders == {"backup_id": BACKUP_ID}
    assert events
    visible = str([state.as_dict() for state in hass.states.async_all()]) + str(events)
    for private in ("Sekretna", "automations.yaml"):
        assert private not in visible
