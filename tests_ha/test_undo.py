"""6.4.1: fix and Undo through the real WebSocket API in Home Assistant core."""

from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_encoding_fixer.const import DOMAIN


async def _setup(hass: HomeAssistant) -> None:
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "lovelace", {})
    entry = MockConfigEntry(domain=DOMAIN, data={}, unique_id=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


def _write(path: str, text: str) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def _store(folder: str) -> None:
    import os

    os.makedirs(folder, exist_ok=True)
    _write(os.path.join(folder, "core.entity_registry"), "{}")


def _read(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


async def test_fix_then_undo_restores_file_and_name(hass: HomeAssistant, hass_ws_client) -> None:
    path = hass.config.path("automations.yaml")
    await hass.async_add_executor_job(_write, path, "- alias: WÅ‚Ä…cznik\n")
    # The registry's store is written lazily; the fix copies it before renaming.
    await hass.async_add_executor_job(_store, hass.config.path(".storage"))
    registry = er.async_get(hass)
    entry = registry.async_get_or_create("light", "demo", "1", suggested_object_id="demo")
    registry.async_update_entity(entry.entity_id, name="Å»arÃ³wka")
    await _setup(hass)
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": f"{DOMAIN}/preview", "target_ids": ["automations", "entity_registry"]})
    preview = (await client.receive_json())["result"]
    names = [item for item in preview["findings"] if item["target_id"] == "entity_registry"]
    assert (names[0]["before"], names[0]["after"]) == ("Å»arÃ³wka", "Żarówka")
    await client.send_json_auto_id({
        "type": f"{DOMAIN}/apply", "preview_id": preview["preview_id"],
        "change_ids": [item["change_id"] for item in preview["findings"]],
        "operation_id": "operation-apply-0000001",
    })
    applied = (await client.receive_json())["result"]
    assert applied["undo_seconds"] == 30
    assert await hass.async_add_executor_job(_read, path) == "- alias: Włącznik\n"
    assert registry.async_get(entry.entity_id).name == "Żarówka"

    await client.send_json_auto_id({
        "type": f"{DOMAIN}/undo", "apply_operation_id": "operation-apply-0000001",
        "operation_id": "operation-undo-00000001",
    })
    undone = await client.receive_json()
    assert undone["success"], undone
    assert undone["result"]["undone"] == 2
    assert await hass.async_add_executor_job(_read, path) == "- alias: WÅ‚Ä…cznik\n"
    assert registry.async_get(entry.entity_id).name == "Å»arÃ³wka"

    # A second tap finds nothing to undo and changes nothing.
    await client.send_json_auto_id({
        "type": f"{DOMAIN}/undo", "apply_operation_id": "operation-apply-0000001",
        "operation_id": "operation-undo-00000002",
    })
    again = await client.receive_json()
    assert again["success"] is False
    assert again["error"]["code"] == "undo_unavailable"


async def test_undo_is_admin_only(hass: HomeAssistant, hass_ws_client, hass_admin_user) -> None:
    await _setup(hass)
    hass_admin_user.groups = []
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({
        "type": f"{DOMAIN}/undo", "apply_operation_id": "operation-apply-0000001",
        "operation_id": "operation-undo-00000001",
    })
    reply = await client.receive_json()
    assert reply["success"] is False
    assert reply["error"]["code"] == "unauthorized"


async def test_repair_text_is_translated(hass: HomeAssistant) -> None:
    await _setup(hass)
    for language, action in (("en", "What to do"), ("pl", "Co zrobić")):
        texts = await async_get_translations(hass, language, "issues", [DOMAIN])
        description = texts[f"component.{DOMAIN}.issues.rollback_failed.description"]
        assert action in description
