"""Scan service, binary sensor and completion event in a real Home Assistant core."""

from __future__ import annotations

import pytest

from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_capture_events

from custom_components.ha_encoding_fixer.const import DOMAIN, EVENT_SCAN_COMPLETED


async def _setup(hass: HomeAssistant) -> MockConfigEntry:
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "lovelace", {})
    entry = MockConfigEntry(domain=DOMAIN, data={}, unique_id=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def _write(hass: HomeAssistant, name: str, text: str) -> None:
    with open(hass.config.path(name), "w", encoding="utf-8") as handle:
        handle.write(text)


async def test_scan_service_returns_summary_and_fires_event(hass: HomeAssistant) -> None:
    await hass.async_add_executor_job(_write, hass, "automations.yaml", "- alias: WÅ‚Ä…cznik\n")
    await _setup(hass)
    events = async_capture_events(hass, EVENT_SCAN_COMPLETED)
    response = await hass.services.async_call(
        DOMAIN, "scan", {"targets": ["automations"]}, blocking=True, return_response=True
    )
    assert response["found"] is True
    assert response["counts"] == {"automations": 1}
    assert response["locations"] == [
        {"target_id": "automations", "file": "automations.yaml", "line": 1, "kind": "mojibake"}
    ]
    assert "WÅ" not in str(response)
    await hass.async_block_till_done()
    assert len(events) == 1
    assert events[0].data == {
        "source": "service",
        "target_ids": ["automations"],
        "found": True,
        "total_findings": 1,
        "counts": {"automations": 1},
        "completeness": "complete",
    }
    # Optional response: an automation can call it without reading the result.
    assert await hass.services.async_call(DOMAIN, "scan", {}, blocking=True) is None
    with open(hass.config.path("automations.yaml"), encoding="utf-8") as handle:
        assert handle.read() == "- alias: WÅ‚Ä…cznik\n"


async def test_scan_service_is_admin_only_and_validates_targets(
    hass: HomeAssistant, hass_read_only_user, hass_admin_user
) -> None:
    await _setup(hass)
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN, "scan", {}, blocking=True, return_response=True,
            context=Context(user_id=hass_read_only_user.id),
        )
    response = await hass.services.async_call(
        DOMAIN, "scan", {"targets": ["entity_registry"]}, blocking=True, return_response=True,
        context=Context(user_id=hass_admin_user.id),
    )
    assert response["counts"] == {"entity_registry": 0}
    # Schema validation (voluptuous or its successor, by core version).
    with pytest.raises(Exception) as raised:
        await hass.services.async_call(
            DOMAIN, "scan", {"targets": ["secrets"]}, blocking=True, return_response=True
        )
    assert "targets" in str(raised.value)


async def test_binary_sensor_is_opt_in_and_follows_scans(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    registry = er.async_get(hass)
    entity_id = registry.async_get_entity_id(
        "binary_sensor", DOMAIN, f"{entry.entry_id}_mojibake_found"
    )
    assert entity_id is not None
    reg_entry = registry.async_get(entity_id)
    assert reg_entry.disabled
    assert reg_entry.translation_key == "mojibake_found"
    assert reg_entry.entity_category == "diagnostic"
    device = dr.async_get(hass).async_get(reg_entry.device_id)
    assert device is not None and (DOMAIN, entry.entry_id) in device.identifiers
    for suffix in ("last_preview", "last_backup"):
        sensor_id = registry.async_get_entity_id("sensor", DOMAIN, f"{entry.entry_id}_{suffix}")
        assert registry.async_get(sensor_id).device_id == reg_entry.device_id

    registry.async_update_entity(entity_id, disabled_by=None)
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "unknown"
    await hass.async_add_executor_job(_write, hass, "scripts.yaml", "greet:\n  alias: CzeÅ›Ä‡\n")
    await hass.services.async_call(DOMAIN, "scan", {"targets": ["scripts"]}, blocking=True)
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "on"
    await hass.async_add_executor_job(_write, hass, "scripts.yaml", "greet:\n  alias: Hello\n")
    await hass.services.async_call(DOMAIN, "scan", {"targets": ["scripts"]}, blocking=True)
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "off"
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "off"


async def test_service_stays_after_unload_and_is_translated(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    assert hass.services.has_service(DOMAIN, "scan")
    for language, name in (("en", "Find broken characters"), ("pl", "Znajdź krzaczki zamiast polskich liter")):
        services = await async_get_translations(hass, language, "services", [DOMAIN])
        assert services[f"component.{DOMAIN}.services.scan.name"] == name
        assert f"component.{DOMAIN}.services.scan.fields.targets.name" in services
        entity = await async_get_translations(hass, language, "entity", [DOMAIN])
        assert f"component.{DOMAIN}.entity.binary_sensor.mojibake_found.name" in entity
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert hass.services.has_service(DOMAIN, "scan")


async def test_scan_service_refuses_inactive_and_unknown_users_but_allows_automations(
    hass: HomeAssistant, hass_admin_user
) -> None:
    """Same boundary as Config Auditor 6.2.6: no user = automation, anyone else must be an active admin."""
    from homeassistant.exceptions import UnknownUser

    await hass.async_add_executor_job(_write, hass, "automations.yaml", "- alias: WÅ‚Ä…cznik\n")
    await _setup(hass)
    # An automation or script carries no user and may scan; the answer holds no file text.
    response = await hass.services.async_call(
        DOMAIN, "scan", {"targets": ["automations"]}, blocking=True, return_response=True
    )
    assert response["total_findings"] == 1
    assert "WÅ" not in str(response)
    await hass.auth.async_update_user(hass_admin_user, is_active=False)
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN, "scan", {}, blocking=True, return_response=True,
            context=Context(user_id=hass_admin_user.id),
        )
    with pytest.raises(UnknownUser):
        await hass.services.async_call(
            DOMAIN, "scan", {}, blocking=True, return_response=True,
            context=Context(user_id="0" * 32),
        )
