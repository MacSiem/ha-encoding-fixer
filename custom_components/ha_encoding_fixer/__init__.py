"""HA Encoding Fixer integration entry points."""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.const import Platform
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.typing import ConfigType

from .const import (
    DATA_FRONTEND,
    DATA_WORKFLOW,
    DOMAIN,
)
from . import frontend
from .diagnostics import Diagnostics
from .services import async_register_services
from .websocket_api import (
    EncodingFixerWorkflow,
    async_register_commands,
    async_report_interrupted,
)

_LOGGER = logging.getLogger(__name__)

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]
# Repair of 6.2.0-6.3.0. The card source is now settled automatically, so an open
# issue is removed on start-up after an update instead of staying in Repairs.
_RETIRED_ISSUES = ("legacy_card_resource",)


def _delete_retired_issues(hass: HomeAssistant) -> None:
    for issue_id in _RETIRED_ISSUES:
        ir.async_delete_issue(hass, DOMAIN, issue_id)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the action and the WebSocket commands once per Home Assistant run.

    They exist without a loaded entry and then answer ``not_loaded``, always
    after checking permissions.
    """
    async_register_commands(hass)
    async_register_services(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up HA Encoding Fixer from a config entry."""
    _delete_retired_issues(hass)
    bucket = hass.data.setdefault(DOMAIN, {})
    diagnostics = Diagnostics(hass, entry.entry_id)
    await diagnostics.async_load()
    bucket[entry.entry_id] = {"diagnostics": diagnostics}
    receipt = None
    try:
        await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
        if bucket.get(DATA_FRONTEND) is None:
            await frontend.async_register_static(hass)
            # One source of the card (the newer of the integration's copy and a
            # Dashboard download), followed while HA runs; the panel imports the
            # same module. It undoes its own steps when it fails.
            receipt = await frontend.async_register(hass)
        # Last, so commands answer only once everything above is in place.
        if DATA_WORKFLOW not in bucket:
            await async_report_interrupted(hass)
            bucket[DATA_WORKFLOW] = EncodingFixerWorkflow(hass, diagnostics)
        if receipt is not None:
            bucket[DATA_FRONTEND] = receipt
    except BaseException:
        await _async_undo_setup(hass, entry, receipt)
        raise
    _LOGGER.debug("HA Encoding Fixer set up (entry_id=%s)", entry.entry_id)
    return True


async def _async_undo_setup(
    hass: HomeAssistant, entry: ConfigEntry, receipt: dict[str, Any] | None
) -> None:
    """Undo what a failed setup created; backups and earlier resources stay.

    The card's HTTP view cannot be removed; its flag stays, so a retry does
    not register it twice.
    """
    if receipt is not None:
        await frontend.async_discard(hass, receipt)
    # One by one: some platforms may never have been set up.
    for platform in PLATFORMS:
        try:
            await hass.config_entries.async_unload_platforms(entry, [platform])
        except ValueError:  # "Config entry was never loaded"
            _LOGGER.debug("Encoding Fixer platform %s was not loaded", platform)
        except Exception:  # noqa: BLE001 - the setup error is the one to report
            _LOGGER.warning("Encoding Fixer cleanup after a failed setup was incomplete", exc_info=True)
    hass.data[DOMAIN].pop(entry.entry_id, None)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload the config entry."""
    bucket = hass.data.get(DOMAIN, {})
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    bucket.pop(entry.entry_id, None)
    loaded_entry_ids = {
        key
        for key in bucket
        if key
        not in {
            DATA_FRONTEND,
            DATA_WORKFLOW,
        }
    }
    if not loaded_entry_ids:
        # Commands and the action stay registered (see async_setup) and answer
        # not_loaded from here on. Close first so already captured handlers drain
        # before a later setup can create a workflow with an independent lock.
        service = bucket.get(DATA_WORKFLOW)
        if isinstance(service, EncodingFixerWorkflow):
            await service.async_close()
        if bucket.get(DATA_WORKFLOW) is service:
            bucket.pop(DATA_WORKFLOW, None)
        # Resources stay: unloading also happens on every reload.
        await frontend.async_unregister(hass, bucket.pop(DATA_FRONTEND, None))
        if entry.disabled_by is not None:
            # Disabled: hand the card back to the Dashboard download (if any), as on removal.
            await _async_hand_back_card(hass)
    _LOGGER.debug("HA Encoding Fixer unloaded (entry_id=%s)", entry.entry_id)
    return True


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Hand the card back to a Dashboard download and drop what the integration created."""
    _delete_retired_issues(hass)
    await _async_hand_back_card(hass)
    try:
        await frontend.async_unregister_card(hass)
    except Exception:  # noqa: BLE001 - removal must not fail on a resource error
        _LOGGER.warning("Encoding Fixer resource could not be removed", exc_info=True)


async def _async_hand_back_card(hass: HomeAssistant) -> None:
    try:
        # With the Dashboard download on disk its resource takes over in place;
        # otherwise the integration's resource goes, since its path is gone after a restart.
        await frontend.async_remove_card_resources(hass)
    except Exception:  # noqa: BLE001 - removal must not fail on a resource error
        _LOGGER.warning("Encoding Fixer resource could not be handed back", exc_info=True)
