"""Serve the bundled card and keep exactly one source of it, without asking anyone.

The card can come from two places: the integration's own copy and a Dashboard
(HACS plugin) download in ``www/community/ha-encoding-fixer``. The newer copy
serves the card; with the same version the integration's copy does. Only
resources at three exact paths are ever changed: the integration's own path,
``/hacsfiles/ha-encoding-fixer/ha-encoding-fixer.js`` and
``/local/community/ha-encoding-fixer/ha-encoding-fixer.js``. A copy anywhere
else belongs to the administrator and is left alone. YAML-managed resources are
never edited; there the integration only adds its module when no listed copy
can load. The sidebar panel imports the module the dashboards load.
"""

from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import timedelta
import logging
import os
from pathlib import Path
import re
from typing import Any

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import CoreState, HomeAssistant, callback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store

from .const import (
    CARD_ELEMENT,
    CARD_FILENAME,
    CARD_URL,
    CARD_URL_PATH,
    PANEL_ICON,
    PANEL_TITLE,
    PANEL_URL_PATH,
    VERSION,
)

_LOGGER = logging.getLogger(__name__)

DATA_STATIC = "ha_encoding_fixer_static_registered"
DATA_OWNERSHIP = "ha_encoding_fixer_frontend_ownership"
OWNERSHIP_KEY = "ha_encoding_fixer.frontend"
# The current versioned URL changes with every release, so browsers may keep
# it. Any other URL (older ``?v=`` values, no version) must revalidate so an
# upgrade is never hidden behind a stale cached module.
CACHE_VERSIONED = "public, max-age=31536000, immutable"
CACHE_REVALIDATE = "no-cache"

# The Dashboard (HACS plugin) download of this repository: the same card under
# the repository's file name.
PLUGIN_DIRECTORY = "ha-encoding-fixer"
PLUGIN_FILENAME = "ha-encoding-fixer.js"
OWN_PATH = CARD_URL
HACS_PATH = f"/hacsfiles/{PLUGIN_DIRECTORY}/{PLUGIN_FILENAME}"
COMMUNITY_PATH = f"/local/community/{PLUGIN_DIRECTORY}/{PLUGIN_FILENAME}"
PLUGIN_PATHS = (HACS_PATH, COMMUNITY_PATH)
MANAGED_PATHS = (OWN_PATH, *PLUGIN_PATHS)
COPY_FILENAMES = (CARD_FILENAME, PLUGIN_FILENAME)
# Resource changes come in short bursts; one pass after the burst is enough,
# and it never runs inside the caller's own resource change.
RECONCILE_DELAY = 1.0
# YAML resources do not change at runtime, but the Dashboard download can be
# removed or downloaded again; its file is checked this often.
YAML_RECHECK_INTERVAL = timedelta(seconds=15)
_HEADER = re.compile(rb"ha-encoding-fixer v(\d+)\.(\d+)\.(\d+)\b")

INTEGRATION = "integration"
PLUGIN = "plugin"


class CardView(HomeAssistantView):
    """Serve the bundled card file from its fixed package path."""

    url = CARD_URL_PATH
    name = "ha_encoding_fixer:card"
    requires_auth = False

    def __init__(self, hass: HomeAssistant, path: Path, identity: tuple[int, int]) -> None:
        self._hass = hass
        self._path = path
        # File identity when this version was loaded. If the file is replaced
        # (for example an update waiting for a restart), the old version URL
        # must not be cached with the new content.
        self._identity = identity

    async def get(self, request: Any) -> Any:
        from aiohttp import web  # noqa: PLC0415 - provided by Home Assistant

        cache = CACHE_REVALIDATE
        if request.query.get("v") == VERSION:
            info = await self._hass.async_add_executor_job(self._path.stat)
            if (info.st_size, info.st_mtime_ns) == self._identity:
                cache = CACHE_VERSIONED
        return web.FileResponse(self._path, headers={"Cache-Control": cache})


class _ResourceOwnership:
    """Serialize resource changes and retain durable creation receipts.

    A receipt names the resource the integration created. It is kept while that
    resource serves the integration's copy and dropped when the resource goes
    to the Dashboard download, is removed, or is edited by someone else.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.lock = asyncio.Lock()

    def store(self) -> Store:
        return Store(self.hass, 1, OWNERSHIP_KEY, private=True, atomic_writes=True)

    async def load(self) -> list[dict[str, str]]:
        data = await self.store().async_load()
        if data is None:
            return []
        records = data.get("owned_resources") if isinstance(data, dict) else None
        if not isinstance(records, list) or any(
            not isinstance(record, dict)
            or any(not isinstance(record.get(key), str) or not record[key]
                   for key in ("id", "url", "type"))
            for record in records
        ):
            raise ValueError("Invalid Encoding Fixer resource ownership receipt")
        return deepcopy(records)

    async def save(self, records: list[dict[str, str]]) -> None:
        if self.hass.state is CoreState.stopping:
            raise ValueError("Cannot save resource ownership while HA is stopping")
        data = {"owned_resources": deepcopy(records)}
        await self.store().async_save(data)
        if await self.store().async_load() != data:
            raise ValueError("Encoding Fixer resource ownership save was not confirmed")


def _ownership(hass: HomeAssistant) -> _ResourceOwnership:
    if DATA_OWNERSHIP not in hass.data:
        hass.data[DATA_OWNERSHIP] = _ResourceOwnership(hass)
    return hass.data[DATA_OWNERSHIP]


def _receipt(item: dict[str, Any]) -> dict[str, str]:
    return {key: item[key] for key in ("id", "url", "type")}


async def _reconcile_owned(state: _ResourceOwnership, resources: Any) -> list[dict[str, str]]:
    saved = await state.load()
    # Store I/O yields; re-read the collection afterward to avoid stale ownership.
    current = {item["id"]: item for item in resources.async_items()}
    owned = [record for record in saved if record["id"] in current
             and all(current[record["id"]].get(key) == record[key]
                     for key in ("url", "type"))]
    if owned != saved:
        await state.save(owned)
    return owned


async def _delete_owned(
    state: _ResourceOwnership, resources: Any,
    owned: list[dict[str, str]], record: dict[str, str],
) -> None:
    remaining = [item for item in owned if item["id"] != record["id"]]
    current = next((item for item in resources.async_items()
                    if item.get("id") == record["id"]), None)
    if current is not None and _receipt(current) == record:
        await resources.async_delete_item(record["id"])
    await state.save(remaining)
    owned[:] = remaining


def versioned_card_url() -> str:
    """Return the cache-busting URL of the bundled card."""
    return f"{CARD_URL}?v={VERSION}"


async def async_register_static(hass: HomeAssistant) -> None:
    """Serve the bundled card once per HA run."""
    if hass.data.get(DATA_STATIC):
        return
    www = Path(__file__).parent / "www"
    if not await hass.async_add_executor_job((www / CARD_FILENAME).is_file):
        raise FileNotFoundError(f"Bundled Encoding Fixer card missing: {CARD_FILENAME}")
    info = await hass.async_add_executor_job((www / CARD_FILENAME).stat)
    hass.http.register_view(
        CardView(hass, www / CARD_FILENAME, (info.st_size, info.st_mtime_ns))
    )
    hass.data[DATA_STATIC] = True


def _resources(hass: HomeAssistant) -> Any | None:
    lovelace = hass.data.get("lovelace")
    if lovelace is None:
        return None
    return getattr(lovelace, "resources", None) or (
        lovelace.get("resources") if isinstance(lovelace, dict) else None
    )


def _lovelace_mode(hass: HomeAssistant) -> str | None:
    lovelace = hass.data.get("lovelace")
    if lovelace is None:
        return None
    for attr in ("resource_mode", "mode"):
        if (mode := getattr(lovelace, attr, None)) is not None:
            return mode
    return lovelace.get("mode") if isinstance(lovelace, dict) else None


async def _async_ensure_loaded(resources: Any) -> None:
    if not getattr(resources, "loaded", True):
        await resources.async_load()
        resources.loaded = True


def _path(url: Any) -> str:
    return url.split("?", 1)[0] if isinstance(url, str) else ""


def _is_copy(url: Any) -> bool:
    return _path(url).rsplit("/", 1)[-1] in COPY_FILENAMES


def _is_managed(item: dict[str, Any]) -> bool:
    # A stylesheet entry on one of these paths is not a card source; leave it.
    return item.get("type", "module") == "module" and _path(item.get("url", "")) in MANAGED_PATHS


def _components(hass: HomeAssistant) -> Any:
    return getattr(getattr(hass, "config", None), "components", None) or ()


def _extra_urls(hass: HomeAssistant) -> Any:
    # HA exposes a UrlManager with a public .urls frozenset; it is not iterable.
    extra_modules = hass.data.get(frontend.DATA_EXTRA_MODULE_URL)
    return getattr(extra_modules, "urls", extra_modules) or ()


def _plugin_file(hass: HomeAssistant) -> str:
    return hass.config.path("www", "community", PLUGIN_DIRECTORY, PLUGIN_FILENAME)


def _read_plugin_version(path: str) -> tuple[int, ...] | None:
    """None when the Dashboard download is absent, () when its version is unknown."""
    try:
        with open(path, "rb") as file:
            first = file.readline(512)
    except OSError:
        return None
    match = _HEADER.search(first)
    return tuple(int(part) for part in match.groups()) if match else ()


async def async_plugin_version(hass: HomeAssistant) -> tuple[int, ...] | None:
    """Version in the first line of the Dashboard download's card file."""
    return await hass.async_add_executor_job(_read_plugin_version, _plugin_file(hass))


def _own_version() -> tuple[int, ...]:
    try:
        return tuple(int(part) for part in VERSION.split("."))
    except ValueError:
        return ()


def _winner(plugin_version: tuple[int, ...] | None) -> str:
    """The newer copy wins; the same (or an unreadable) version goes to the integration."""
    if plugin_version and plugin_version > _own_version():
        return PLUGIN
    return INTEGRATION


def _engine_path(hass: HomeAssistant) -> str:
    # HACS serves /hacsfiles; Home Assistant's own catalog uses /local/community.
    # Either keeps managing a resource under its path on its next update.
    return HACS_PATH if "hacs" in _components(hass) else COMMUNITY_PATH


def _plugin_url(hass: HomeAssistant, plugin_version: tuple[int, ...] | None) -> str:
    version = ".".join(str(part) for part in plugin_version) if plugin_version else VERSION
    return f"{_engine_path(hass)}?v={version}"


def _foreign_copies(
    hass: HomeAssistant, items: list[dict[str, Any]], receipt: dict[str, Any],
) -> list[str]:
    """Copies the integration never changes: other paths and frontend extra modules."""
    urls = [url for url in _extra_urls(hass) if url != receipt.get("extra_url")]
    urls.extend(item.get("url", "") for item in items
                if item.get("type", "module") == "module" and not _is_managed(item))
    return [url for url in urls if _is_copy(url)]


def _served_file(hass: HomeAssistant, path: str) -> str | None:
    """The file behind a /local or /hacsfiles path, or None for any other path."""
    for prefix, base in (("/hacsfiles/", ("www", "community")), ("/local/", ("www",))):
        if path.startswith(prefix):
            parts = path[len(prefix):].split("/")
            # A traversal, absolute or odd component never names a served file:
            # "" is a path that cannot exist, so the copy counts as not loading.
            if any(part in {"", ".", ".."} or "\\" in part or "\x00" in part for part in parts):
                return ""
            return hass.config.path(*base, *parts)
    return None


def new_receipt() -> dict[str, Any]:
    """What one run of the integration added and follows."""
    return {"extra_url": None, "card_url": versioned_card_url(), "panel": None,
            "panel_snapshot": None, "closed": False, "pending": None, "unsubscribe": [],
            "result": None, "created": None}


async def async_reconcile_card(hass: HomeAssistant, receipt: dict[str, Any]) -> str:
    """Make the card load from exactly one source; safe to call any number of times."""
    state = _ownership(hass)
    async with state.lock:
        if receipt["closed"]:
            return "unavailable"
        resources = _resources(hass)
        if resources is None:
            result = _set_extra(hass, receipt, True)
        elif _lovelace_mode(hass) == "yaml" or not hasattr(resources, "async_create_item"):
            # Resources this integration cannot change are read, never edited.
            result = await _async_reconcile_yaml(hass, receipt, resources)
        else:
            await _async_ensure_loaded(resources)
            if receipt["closed"]:
                return "unavailable"
            result = await _async_reconcile_storage(hass, receipt, state, resources)
        if result != "unavailable":
            receipt["result"] = result
            _sync_panel(hass, receipt)
        return result


def _set_extra(hass: HomeAssistant, receipt: dict[str, Any], wanted: bool) -> str:
    """Add or remove only the module URL this run added (YAML, or no resources)."""
    url = versioned_card_url()
    if receipt["extra_url"] and (not wanted or receipt["extra_url"] != url):
        if receipt["extra_url"] in _extra_urls(hass):
            frontend.remove_extra_js_url(hass, receipt["extra_url"])
        receipt["extra_url"] = None
    if wanted and not receipt["extra_url"] and url not in _extra_urls(hass):
        # Extra modules are a set: an existing URL belongs to whoever added it.
        frontend.add_extra_js_url(hass, url)
        receipt["extra_url"] = url
    receipt["card_url"] = url
    return "extra_module" if wanted else "existing_resource"


def _listed_copy_loads(url: str, files: dict[str, str | None], root: str | None = None) -> bool:
    """A YAML copy loads when it is the integration's or its file is on disk.

    With ``root`` (the configuration folder) a file that resolves outside it,
    for example through a symlink, does not count. Runs in the executor.
    """
    if _path(url) == OWN_PATH:
        return True
    path = files.get(url)
    if path is None:
        return True
    if not path or not os.path.isfile(path):
        return False
    if root is not None:
        base = os.path.realpath(root)
        if os.path.commonpath([base, os.path.realpath(path)]) != base:
            return False
    return True


async def _async_reconcile_yaml(
    hass: HomeAssistant, receipt: dict[str, Any], resources: Any,
) -> str:
    """Never edit YAML; add the module only when no listed copy can load."""
    copies = [item.get("url", "") for item in resources.async_items() or ()
              if item.get("type", "module") == "module" and _is_copy(item.get("url", ""))]
    copies += _foreign_copies(hass, [], receipt)
    files = {url: _served_file(hass, _path(url)) for url in copies}
    working = await hass.async_add_executor_job(
        lambda: [url for url in copies if _listed_copy_loads(url, files, hass.config.path())])
    if receipt["closed"]:
        return "unavailable"
    result = _set_extra(hass, receipt, not working)
    managed = [url for url in working if _path(url) in MANAGED_PATHS]
    if managed:
        receipt["card_url"] = managed[0]
    if len(working) > 1:
        _LOGGER.debug("Encoding Fixer card is listed more than once: %s", working)
    return result


async def _async_reconcile_storage(
    hass: HomeAssistant, receipt: dict[str, Any], state: _ResourceOwnership, resources: Any,
) -> str:
    plugin_version = await async_plugin_version(hass)
    owned = await _reconcile_owned(state, resources)
    if receipt["closed"]:
        return "unavailable"
    # In storage mode one resource serves the card, never an extra module.
    _set_extra(hass, receipt, False)
    url = versioned_card_url()
    items = list(resources.async_items())
    managed = [item for item in items if _is_managed(item)]
    foreign = _foreign_copies(hass, items, receipt)
    if foreign:
        _LOGGER.debug("Encoding Fixer card copies left as they are: %s", foreign)
    owned_ids = {record["id"] for record in owned}
    winner = _winner(plugin_version)
    if winner == PLUGIN:
        preferred = _engine_path(hass)
        plugin_items = sorted((item for item in managed if _path(item["url"]) in PLUGIN_PATHS),
                              key=lambda item: _path(item["url"]) != preferred)
        if plugin_items:
            keep, target = plugin_items[0], plugin_items[0]["url"]  # HACS keeps managing it
        else:
            keep, target = (managed[0] if managed else None), _plugin_url(hass, plugin_version)
    else:
        # The resource the integration created serves its copy first, then any other on its path.
        own = sorted((item for item in managed if _path(item["url"]) == OWN_PATH),
                     key=lambda item: item["id"] not in owned_ids)
        keep, target = (own[0] if own else managed[0] if managed else None), url
    if keep is None and foreign:
        # The administrator's own copy loads the card; adding one would load it twice.
        receipt["card_url"] = url
        return "foreign_resource"
    if keep is None:
        if winner == PLUGIN:
            created = await resources.async_create_item({"res_type": "module", "url": target})
        else:
            created = await _async_create_owned(state, resources, target)
        # Removed again only if the setup that added it fails.
        receipt["created"] = _receipt(created)
        receipt["card_url"] = target
        return winner
    if keep["url"] != target:
        # In place: the resource keeps its ID, so dashboards never lose the card.
        updated = await resources.async_update_item(
            keep["id"], {"res_type": "module", "url": target})
        keep = {**keep, **(updated or {}), "url": target}
    for item in managed:
        if item["id"] != keep["id"]:
            await resources.async_delete_item(item["id"])
    # The receipt follows the created resource while it serves the integration's copy.
    next_owned = ([_receipt({**keep, "type": "module"})]
                  if keep["id"] in owned_ids and winner == INTEGRATION else [])
    if next_owned != owned:
        await state.save(next_owned)
    receipt["card_url"] = target
    return winner


async def _async_create_owned(
    state: _ResourceOwnership, resources: Any, url: str,
) -> dict[str, Any]:
    """Create the integration's resource and keep a durable receipt of it."""
    created = await resources.async_create_item({"res_type": "module", "url": url})
    if not isinstance(created.get("id"), str) or not created["id"]:
        raise ValueError("Lovelace did not return a created resource ID")
    record = _receipt(created)
    try:
        await state.save([record])
    except Exception:
        # Store I/O yields; a user may have edited this same ID meanwhile.
        current = next((item for item in resources.async_items()
                        if item.get("id") == record["id"]), None)
        if current is not None and _receipt(current) == record:
            await resources.async_delete_item(record["id"])
        raise
    return created


def _sync_panel(hass: HomeAssistant, receipt: dict[str, Any]) -> None:
    """Let the sidebar panel import the card module the dashboards load."""
    panel = receipt.get("panel")
    if (panel is None or hass.data.get(frontend.DATA_PANELS, {}).get(PANEL_URL_PATH) is not panel
            or panel.to_response() != receipt.get("panel_snapshot")):
        return
    url = receipt.get("card_url") or versioned_card_url()
    custom = panel.config.get("_panel_custom")
    if isinstance(custom, dict) and custom.get("module_url") != url:
        custom["module_url"] = url
        receipt["panel_snapshot"] = deepcopy(panel.to_response())
        bus = getattr(hass, "bus", None)
        if bus is not None:
            # Open browsers fetch the panel list again and import the new module.
            bus.async_fire(frontend.EVENT_PANELS_UPDATED)


def _schedule(hass: HomeAssistant, receipt: dict[str, Any]) -> None:
    if receipt["closed"] or receipt.get("pending"):
        return

    async def run() -> None:
        await asyncio.sleep(RECONCILE_DELAY)
        receipt["pending"] = None
        try:
            await async_reconcile_card(hass, receipt)
        except Exception:  # noqa: BLE001 - the next change or start tries again
            _LOGGER.warning("Encoding Fixer card resource could not be updated", exc_info=True)

    receipt["pending"] = hass.async_create_background_task(run(), "ha_encoding_fixer card source")


def _watch(hass: HomeAssistant, receipt: dict[str, Any]) -> None:
    """Follow Dashboard downloads being removed, updated or downloaded again."""
    resources = _resources(hass)
    if resources is None:
        return
    if _lovelace_mode(hass) == "yaml":
        @callback
        def recheck(_now: Any) -> None:
            _schedule(hass, receipt)

        receipt["unsubscribe"].append(
            async_track_time_interval(hass, recheck, YAML_RECHECK_INTERVAL))
    elif hasattr(resources, "async_add_change_set_listener"):
        async def changed(_change_set: Any) -> None:
            # Never change resources inside the caller's notification (it may
            # still iterate them); the pass runs after the burst instead.
            _schedule(hass, receipt)

        receipt["unsubscribe"].append(resources.async_add_change_set_listener(changed))


async def async_remove_card_resources(hass: HomeAssistant) -> str | None:
    """Integration removed or disabled: hand its resource back to the Dashboard download.

    With the download on disk the integration's resource is pointed at it in
    place; without it the resource is removed, since its path is gone after the
    next restart. Other resources are not touched; YAML is never edited.
    """
    resources = _resources(hass)
    if (resources is None or not hasattr(resources, "async_delete_item")
            or _lovelace_mode(hass) == "yaml"):
        return None
    state = _ownership(hass)
    async with state.lock:
        await _async_ensure_loaded(resources)
        items = list(resources.async_items())
        own = [item for item in items if _is_managed(item) and _path(item["url"]) == OWN_PATH]
        if not own:
            return None
        plugin_version = await async_plugin_version(hass)
        result = "removed"
        if plugin_version is not None and not any(
                _is_managed(item) and _path(item["url"]) in PLUGIN_PATHS for item in items):
            await resources.async_update_item(
                own[0]["id"], {"res_type": "module", "url": _plugin_url(hass, plugin_version)})
            own, result = own[1:], PLUGIN
        for item in own:
            await resources.async_delete_item(item["id"])
        return result


async def async_unregister_card(hass: HomeAssistant) -> None:
    """Delete only resources with still-valid durable creation receipts."""
    state = _ownership(hass)
    async with state.lock:
        resources = _resources(hass)
        if resources is None or not hasattr(resources, "async_delete_item"):
            # A missing collection does not prove the resources were removed.
            if await state.load():
                raise ValueError("Lovelace resources unavailable for ownership cleanup")
            return
        await _async_ensure_loaded(resources)
        owned = await _reconcile_owned(state, resources)
        for record in list(owned):
            await _delete_owned(state, resources, owned, record)


async def async_register(hass: HomeAssistant) -> dict[str, Any]:
    """Settle the card source, follow later resource changes and add the panel."""
    receipt = new_receipt()
    try:
        await async_reconcile_card(hass, receipt)
        _watch(hass, receipt)
        await _async_register_panel(hass, receipt)
    except BaseException:
        await async_discard(hass, receipt)
        raise
    return receipt


async def async_discard(hass: HomeAssistant, receipt: dict[str, Any]) -> None:
    """Undo a failed registration, with the resource that attempt created.

    Resources that existed before stay, as does one changed since.
    """
    try:
        await async_unregister(hass, receipt)
        created, receipt["created"] = receipt["created"], None
        resources = _resources(hass)
        if created is None or resources is None:
            return
        state = _ownership(hass)
        async with state.lock:
            await _delete_owned(state, resources, await _reconcile_owned(state, resources), created)
    except Exception:  # noqa: BLE001 - the setup error is the one to report
        _LOGGER.warning("Encoding Fixer cleanup after a failed setup was incomplete", exc_info=True)


async def _async_register_panel(hass: HomeAssistant, receipt: dict[str, Any]) -> None:
    """Add the admin-only sidebar panel unless the URL path is already taken."""
    if PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {}):
        _LOGGER.info("Sidebar path /%s is already in use; not adding the Encoding Fixer panel",
                     PANEL_URL_PATH)
        return
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=CARD_ELEMENT,
        sidebar_title=PANEL_TITLE,
        sidebar_icon=PANEL_ICON,
        # The module the dashboards load: the integration's copy or a newer Dashboard download.
        module_url=receipt.get("card_url") or versioned_card_url(),
        embed_iframe=False,
        require_admin=True,
        config={},
    )
    receipt["panel"] = hass.data[frontend.DATA_PANELS].get(PANEL_URL_PATH)
    receipt["panel_snapshot"] = deepcopy(receipt["panel"].to_response())


async def async_unregister(hass: HomeAssistant, receipt: dict[str, Any] | None) -> None:
    """Stop following changes and remove only what this run added.

    Resources stay: unloading also happens on every reload.
    """
    if receipt is None:
        return
    receipt["closed"] = True
    unsubscribe = receipt.get("unsubscribe") or []
    while unsubscribe:
        unsubscribe.pop()()
    pending = receipt.get("pending")
    if pending is not None and not pending.done():
        pending.cancel()
    async with _ownership(hass).lock:
        url = receipt.get("extra_url")
        if url and url in _extra_urls(hass):
            frontend.remove_extra_js_url(hass, url)
        receipt["extra_url"] = None
        panel = receipt.get("panel")
        if (panel is not None and hass.data.get(frontend.DATA_PANELS, {}).get(PANEL_URL_PATH) is panel
                and panel.to_response() == receipt.get("panel_snapshot")):
            frontend.async_remove_panel(hass, PANEL_URL_PATH, warn_if_unknown=False)
        receipt["panel"] = None
