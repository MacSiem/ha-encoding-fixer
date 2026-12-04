"""Opt-in "mojibake found" state of the last completed scan."""

from __future__ import annotations

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant

from .const import DOMAIN
from .entity import device_info


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities) -> None:
    diagnostics = hass.data[DOMAIN][entry.entry_id]["diagnostics"]
    async_add_entities([MojibakeFoundSensor(entry.entry_id, diagnostics)])


class MojibakeFoundSensor(BinarySensorEntity):
    """On when the last scan (scan service or card preview) found fixes."""

    _attr_has_entity_name = True
    _attr_translation_key = "mojibake_found"
    _attr_device_class = BinarySensorDeviceClass.PROBLEM
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_entity_registry_enabled_default = False
    _attr_should_poll = False

    def __init__(self, entry_id, diagnostics) -> None:
        self._attr_unique_id = f"{entry_id}_mojibake_found"
        self._attr_device_info = device_info(entry_id)
        self._diagnostics = diagnostics

    @property
    def is_on(self) -> bool | None:
        return self._diagnostics.found

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._diagnostics.subscribe(self.async_write_ha_state))
