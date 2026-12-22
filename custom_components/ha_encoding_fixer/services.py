"""Read-only, administrator-only services for Encoding Fixer.

Only scanning is exposed to automations. Previewing and applying fixes stay
interactive in the card, behind its review and confirmation steps.
"""

from __future__ import annotations

import voluptuous as vol

from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
    UnknownUser,
)
from homeassistant.helpers import config_validation as cv

from . import workflow
from .const import DOMAIN, SERVICE_SCAN
from .websocket_api import ALL_TARGET_IDS, NOT_LOADED, _service

SCAN_SCHEMA = vol.Schema(
    {
        vol.Optional("targets"): vol.All(
            cv.ensure_list,
            [vol.In(ALL_TARGET_IDS)],
            vol.Length(min=1),
        ),
    }
)


@callback
def async_register_services(hass: HomeAssistant) -> None:
    """Register the scan service once per Home Assistant runtime.

    It stays registered without a loaded entry and then answers ``not_loaded``.
    """

    async def async_scan(call: ServiceCall) -> ServiceResponse:
        # Same rule as Home Assistant's admin services: a call made by a
        # user must come from an active administrator; automations have no user.
        if call.context.user_id:
            user = await hass.auth.async_get_user(call.context.user_id)
            if user is None:
                raise UnknownUser(context=call.context, user_id=call.context.user_id)
            if not user.is_active or not user.is_admin:
                raise Unauthorized(context=call.context)
        try:
            return await _service(hass).async_scan(call.data.get("targets"))
        except workflow.WorkflowError as err:
            if err.code == "invalid_target_selection":
                raise ServiceValidationError(
                    translation_domain=DOMAIN,
                    translation_key="invalid_target_selection",
                ) from err
            if err.code == NOT_LOADED:
                raise ServiceValidationError(
                    translation_domain=DOMAIN,
                    translation_key=NOT_LOADED,
                ) from err
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="scan_failed",
            ) from err

    hass.services.async_register(
        DOMAIN,
        SERVICE_SCAN,
        async_scan,
        schema=SCAN_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )
