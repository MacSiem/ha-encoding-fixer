"""Shared device grouping for Encoding Fixer entities."""

from __future__ import annotations

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo

from .const import DOMAIN, PANEL_TITLE, VERSION


def device_info(entry_id: str) -> DeviceInfo:
    """Group the integration's entities under one service device."""
    return DeviceInfo(
        identifiers={(DOMAIN, entry_id)},
        name=PANEL_TITLE,
        manufacturer="MacSiem",
        entry_type=DeviceEntryType.SERVICE,
        sw_version=VERSION,
    )
