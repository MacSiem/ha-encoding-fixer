"""Admin-only, privacy-preserving WebSocket workflow for Encoding Fixer."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import secrets
import time
from collections import Counter, OrderedDict
from contextlib import asynccontextmanager
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from functools import partial, wraps
from pathlib import Path
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir

from . import backup, scanner, workflow
from .const import (
    BACKUP_RETENTION,
    DATA_WORKFLOW,
    DOMAIN,
    ENTITY_REGISTRY_STORAGE,
    EVENT_SCAN_COMPLETED,
    MAX_SCAN_LOCATIONS,
)

_LOGGER = logging.getLogger(__name__)

PREVIEW_TTL_SECONDS = 15 * 60
MAX_PREVIEWS = 32
MAX_OPERATIONS = 256
MAX_CHANGES = 2_000
# The card offers Undo for UNDO_SECONDS after a fix. The server keeps the exact
# previous values a little longer so a tap at the last second still arrives.
UNDO_SECONDS = 30
UNDO_GRACE_SECONDS = 15
# Repairs entry raised only when an automatic rollback could not be verified:
# then the administrator has to act (restore the dated backup).
ISSUE_ROLLBACK_FAILED = "rollback_failed"
# Raised at start-up when Home Assistant was stopped while several files or
# names were being written: says which files were written and which were not.
ISSUE_INTERRUPTED = "interrupted"
# Answer of every command and action while no config entry is loaded. The key
# is translated in translations/*.json; permissions are always checked first.
NOT_LOADED = "not_loaded"
ENTITY_TARGET_ID = "entity_registry"
ALL_TARGET_IDS = (*scanner.DEFAULT_TARGET_IDS, ENTITY_TARGET_ID)
# Targets whose changes Home Assistant can apply with a reload service.
RELOADABLE_TARGETS = {
    "automations": "automation",
    "scripts": "script",
    "scenes": "scene",
}


def _file_target_id(relative_path: str) -> str:
    return "packages" if relative_path.startswith("packages/") else Path(relative_path).stem


def _broken_names(names: list[tuple[str, str]]) -> list[tuple[str, str, str]]:
    """Return the names with a certain fix; runs in the executor."""
    return [
        (entity_id, name, detected["fixed"])
        for entity_id, name in names
        if (detected := scanner.detect_mojibake(name)) and not detected["uncertain"]
    ]


def _activation_advice(file_target_ids: list[str]) -> dict[str, Any]:
    """Recommend reload services when they cover every changed file."""
    targets = set(file_target_ids)
    if targets and targets <= RELOADABLE_TARGETS.keys():
        return {
            "restart_recommended": False,
            "reload_domains": sorted(RELOADABLE_TARGETS[item] for item in targets),
        }
    return {"restart_recommended": bool(targets), "reload_domains": []}


def _warning_id(kind: str, *, recoverable: bool = False) -> str:
    # Separate persistent issues prevent one interruption replacing another.
    return f"{kind}_{'files_' if recoverable else 'manual_'}{secrets.token_hex(8)}"


def _warning_entries(hass: HomeAssistant) -> list[tuple[str, dict[str, Any]]]:
    """Read persistent Repairs; callers fail closed if the registry is unavailable."""
    result = []
    for (domain, issue_id), issue in ir.async_get(hass).issues.items():
        if domain != DOMAIN or not any(issue_id == kind or issue_id.startswith(kind + "_") for kind in (ISSUE_INTERRUPTED, ISSUE_ROLLBACK_FAILED)):
            continue
        placeholders = issue.get("translation_placeholders", {}) if isinstance(issue, dict) else issue.translation_placeholders
        result.append((issue_id, placeholders or {}))
    return result


def _report_rollback_failed(hass: HomeAssistant, backup_id: str, *, recoverable: bool = False) -> None:
    """Keep every incomplete rollback, including its own recovery copy."""
    try:
        ir.async_create_issue(
            hass, DOMAIN, _warning_id(ISSUE_ROLLBACK_FAILED, recoverable=recoverable),
            is_fixable=False, is_persistent=True, severity=ir.IssueSeverity.ERROR,
            translation_key=ISSUE_ROLLBACK_FAILED,
            translation_placeholders={"backup_id": backup_id},
        )
    except Exception:  # noqa: BLE001
        _LOGGER.warning("Encoding Fixer could not create the Repairs entry")


def _clear_recovered_issues(hass: HomeAssistant, backup_id: str) -> None:
    """Only a verified restoration of the named complete file copy resolves it."""
    try:
        for issue_id, values in _warning_entries(hass):
            if values.get("backup_id") == backup_id and (
                issue_id.startswith(ISSUE_INTERRUPTED + "_files_")
                or issue_id.startswith(ISSUE_ROLLBACK_FAILED + "_files_")
            ):
                ir.async_delete_issue(hass, DOMAIN, issue_id)
    except Exception:  # noqa: BLE001 - never silently clear uncertain warnings
        _LOGGER.warning("Encoding Fixer could not check recovery warnings")


async def async_report_interrupted(hass: HomeAssistant) -> None:
    """At start-up, report each interruption without losing earlier reports."""
    try:
        found = await hass.async_add_executor_job(backup.interrupted_operation, hass)
        if found is not None:
            ir.async_create_issue(
                hass, DOMAIN, _warning_id(ISSUE_INTERRUPTED, recoverable=not found["names"]),
                is_fixable=False, is_persistent=True, severity=ir.IssueSeverity.WARNING,
                translation_key=("interrupted_fix" if found["action"] == "fix" else "interrupted_restore"),
                translation_placeholders={
                    "backup_id": found["backup_id"],
                    "done": "\n".join(f"- {path}" for path in found["done"]) or "-",
                    "left": "\n".join(f"- {path}" for path in found["left"]) or "-",
                    "names": str(found["names"]),
                },
            )
        await hass.async_add_executor_job(backup.end_operation, hass)
    except FileNotFoundError:
        pass
    except Exception:  # noqa: BLE001
        _LOGGER.warning("Encoding Fixer could not check for an interrupted operation")


def _requires_active(method):
    """Reject new work after lifecycle close and drain tracked operations."""

    @wraps(method)
    async def wrapped(self, *args, **kwargs):
        async with self._activity():
            return await method(self, *args, **kwargs)

    return wrapped


def _read_session(method):
    """Keep a cancelled read alive until its executor and lifecycle finish."""
    @wraps(method)
    async def wrapped(self, *args, **kwargs):
        task = asyncio.ensure_future(method(self, *args, **kwargs))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            while not task.done():
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    continue
                except Exception:
                    break
            if not task.cancelled():
                task.exception()
            raise
    return wrapped


def _prepare_undo_plans(hass: HomeAssistant, plans: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return the inverted file plans of one fix; runs in the executor.

    Each file must still hold exactly the bytes the fix wrote, otherwise
    ``undo_conflict`` is raised before anything is written.
    """
    inverted_plans = [
        {
            **plan,
            "original": plan["updated"],
            "updated": plan["original"],
            "updated_hash": hashlib.sha256(plan["original"]).hexdigest(),
        }
        for plan in plans
    ]
    for plan in inverted_plans:
        current = backup.read_config_file(hass, plan["relative_path"])
        if current != (plan["original"], plan["mode"]):
            raise workflow.WorkflowError("undo_conflict")
    return inverted_plans


class EncodingFixerWorkflow:
    """Own previews and exactly-once operations for one HA runtime."""

    def __init__(self, hass: HomeAssistant, diagnostics=None) -> None:
        self.hass = hass
        self._diagnostics = diagnostics
        self._lock = asyncio.Lock()
        self._previews: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._operations: OrderedDict[tuple[str, str], dict[str, Any]] = OrderedDict()
        # owner -> exact previous values of that owner's latest fix (Undo).
        self._undo: dict[str, dict[str, Any]] = {}
        # Restore previews: digests of the copy and of the files it replaces.
        self._restore_previews: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._closed = False
        self._active_operations = 0
        self._drained = asyncio.Event()
        self._drained.set()

    @asynccontextmanager
    async def _activity(self):
        """Track one full public workflow operation for lifecycle draining."""
        if self._closed:
            raise workflow.WorkflowError(NOT_LOADED)
        self._active_operations += 1
        self._drained.clear()
        try:
            yield
        finally:
            self._active_operations -= 1
            if self._active_operations == 0:
                self._drained.set()

    async def async_close(self) -> None:
        """Fail closed for new work and wait for existing work to finish."""
        self._closed = True
        wait_task = asyncio.create_task(self._drained.wait())
        cancellation: asyncio.CancelledError | None = None
        try:
            await asyncio.shield(wait_task)
        except asyncio.CancelledError as err:
            cancellation = err
            while not wait_task.done():
                try:
                    await asyncio.shield(wait_task)
                except asyncio.CancelledError:
                    continue
        self._previews.clear()
        self._operations.clear()
        self._undo.clear()
        self._restore_previews.clear()
        if cancellation is not None:
            raise cancellation

    @staticmethod
    def _owner(connection: websocket_api.ActiveConnection) -> str:
        user = getattr(connection, "user", None)
        user_id = getattr(user, "id", None)
        if not isinstance(user_id, str) or not user_id:
            raise workflow.WorkflowError("authorization_required")
        return user_id

    @staticmethod
    def _fingerprint(action: str, payload: dict[str, Any]) -> str:
        canonical = json.dumps(
            {"action": action, "payload": payload},
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(canonical.encode()).hexdigest()

    def _clean_previews(self) -> None:
        now = time.monotonic()
        for previews in (self._previews, self._restore_previews):
            for preview_id in list(previews):
                if previews[preview_id]["expires_monotonic"] <= now:
                    previews.pop(preview_id, None)
            while len(previews) > MAX_PREVIEWS:
                previews.popitem(last=False)

    def _remember_operation(
        self,
        owner: str,
        operation_id: str,
        fingerprint: str,
        *,
        result: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> None:
        key = (owner, operation_id)
        self._operations[key] = {
            "fingerprint": fingerprint,
            "result": deepcopy(result),
            "error": error,
        }
        self._operations.move_to_end(key)
        while len(self._operations) > MAX_OPERATIONS:
            self._operations.popitem(last=False)

    def _replay_operation(
        self,
        owner: str,
        operation_id: str,
        fingerprint: str,
    ) -> dict[str, Any] | None:
        record = self._operations.get((owner, operation_id))
        if record is None:
            return None
        if record["fingerprint"] != fingerprint:
            raise workflow.WorkflowError("operation_id_reused")
        if record["error"]:
            raise workflow.WorkflowError(str(record["error"]))
        return deepcopy(record["result"])

    @asynccontextmanager
    async def _noted(
        self, action: str, backup_id: str, plans: list[dict[str, Any]], names: int
    ):
        """Keep a note on disk while more than one file or name is written."""
        if len(plans) + names < 2:
            yield
            return
        try:
            await self.hass.async_add_executor_job(
                backup.begin_operation,
                self.hass,
                action,
                backup_id,
                {
                    plan["relative_path"]: (plan["updated"], plan["mode"])
                    for plan in plans
                },
                names,
            )
        except (OSError, ValueError) as err:
            raise workflow.WorkflowError("write_failed") from err
        try:
            yield
        finally:
            try:
                await self.hass.async_add_executor_job(backup.end_operation, self.hass)
            except OSError:
                _LOGGER.warning("Encoding Fixer could not remove its operation note")

    async def _async_prune_backups(self, *protected: str) -> None:
        """Apply backup retention after a verified operation; never fail it."""
        try:
            warnings = _warning_entries(self.hass)
            protected_ids = {values.get("backup_id") for _, values in warnings}
            if any(not item for item in protected_ids):
                return  # An older or damaged warning has no safe copy ID.
            await self.hass.async_add_executor_job(
                partial(
                    backup.prune_backups,
                    self.hass,
                    BACKUP_RETENTION,
                    protected=frozenset(item for item in (*protected, *protected_ids) if item),
                )
            )
        except Exception:  # noqa: BLE001 - retention is best effort
            _LOGGER.warning("Encoding Fixer could not apply backup retention")

    @_requires_active
    @_read_session
    async def async_targets(self) -> dict[str, Any]:
        root = Path(self.hass.config.path())
        available_files = await self.hass.async_add_executor_job(
            scanner.iter_config_files,
            root,
            list(scanner.DEFAULT_TARGET_IDS),
        )
        available_ids = {
            "packages" if path.startswith("packages/") else Path(path).stem
            for path in available_files
        }
        targets = [
            {
                "target_id": target_id,
                "available": target_id == ENTITY_TARGET_ID or target_id in available_ids,
            }
            for target_id in ALL_TARGET_IDS
        ]
        return {"schema_version": 1, "targets": targets}

    async def _async_mojibake_entities(self) -> list[tuple[str, str, str]]:
        """Return (entity ID, name, fixed name) for names with a certain fix.

        Checking thousands of names is work for the executor, not the event loop.
        """
        registry = er.async_get(self.hass)
        names = [
            (entry.entity_id, entry.name)
            for entry in registry.entities.values()
            if entry.name
        ]
        return await self.hass.async_add_executor_job(_broken_names, names)

    async def _async_entity_preview(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        internal: list[dict[str, Any]] = []
        public: list[dict[str, Any]] = []
        for entity_id, name, fixed in await self._async_mojibake_entities():
            change_id = secrets.token_urlsafe(24)
            entity_ref = secrets.token_urlsafe(12)
            internal.append(
                {
                    "change_id": change_id,
                    "entity_ref": entity_ref,
                    "entity_id": entity_id,
                    "before": name,
                    "after": fixed,
                }
            )
            public.append(
                {
                    "change_id": change_id,
                    "target_id": ENTITY_TARGET_ID,
                    "entity_ref": entity_ref,
                    "kind": "mojibake",
                    # Names are shown in Home Assistant to every user anyway;
                    # the confirmation uses them as "before → after" examples.
                    # File lines stay redacted (they may hold secrets).
                    "before": name,
                    "after": fixed,
                }
            )
        return internal, public

    @staticmethod
    def _selected_targets(target_ids: list[str]) -> list[str]:
        selected_targets = list(dict.fromkeys(target_ids))
        if (
            not selected_targets
            or len(selected_targets) > len(ALL_TARGET_IDS)
            or any(target_id not in ALL_TARGET_IDS for target_id in selected_targets)
        ):
            raise workflow.WorkflowError("invalid_target_selection")
        return selected_targets

    async def _async_scan_completed(
        self,
        source: str,
        target_ids: list[str],
        counts: dict[str, int],
        completeness: str,
    ) -> None:
        """Update the opt-in binary sensor and announce counts only."""
        total = sum(counts.values())
        if self._diagnostics is not None:
            await self._diagnostics.async_record_scan(total > 0)
        self.hass.bus.async_fire(
            EVENT_SCAN_COMPLETED,
            {
                "source": source,
                "target_ids": list(target_ids),
                "found": total > 0,
                "total_findings": total,
                "counts": dict(counts),
                "completeness": completeness,
            },
        )

    @_requires_active
    @_read_session
    async def async_scan(self, target_ids: list[str] | None = None) -> dict[str, Any]:
        """Run the card's read-only scan and return a content-free summary.

        Nothing is stored for a later repair: fixes stay in the card.
        """
        selected_targets = self._selected_targets(
            list(target_ids) if target_ids else list(ALL_TARGET_IDS)
        )
        file_targets = [
            target_id for target_id in selected_targets if target_id != ENTITY_TARGET_ID
        ]
        if file_targets:
            file_scan = await self.hass.async_add_executor_job(
                workflow.build_file_scan,
                Path(self.hass.config.path()),
                file_targets,
            )
        else:
            file_scan = {
                "locations": [],
                "errors": [],
                "scanned_files": 0,
                "completeness": "complete",
                "skipped_targets": [],
            }
        locations = list(file_scan["locations"])
        if ENTITY_TARGET_ID in selected_targets:
            locations.extend(
                {
                    "target_id": ENTITY_TARGET_ID,
                    "entity_id": entity_id,
                    "kind": "mojibake",
                }
                for entity_id, _name, _fixed in await self._async_mojibake_entities()
            )
        counts = {target_id: 0 for target_id in selected_targets}
        for location in locations:
            counts[location["target_id"]] = counts.get(location["target_id"], 0) + 1
        total = len(locations)
        summary = {
            "schema_version": 1,
            "target_ids": selected_targets,
            "found": total > 0,
            "total_findings": total,
            "counts": counts,
            "kinds": dict(Counter(location["kind"] for location in locations)),
            "locations": locations[:MAX_SCAN_LOCATIONS],
            "locations_truncated": total > MAX_SCAN_LOCATIONS,
            "scanned_files": file_scan["scanned_files"],
            "completeness": file_scan["completeness"],
            "skipped_targets": file_scan["skipped_targets"],
            "errors": file_scan["errors"],
        }
        await self._async_scan_completed(
            "service", selected_targets, counts, file_scan["completeness"]
        )
        return summary

    @_requires_active
    @_read_session
    async def async_preview(
        self,
        connection: websocket_api.ActiveConnection,
        target_ids: list[str],
    ) -> dict[str, Any]:
        owner = self._owner(connection)
        selected_targets = self._selected_targets(target_ids)

        file_targets = [
            target_id for target_id in selected_targets if target_id != ENTITY_TARGET_ID
        ]
        if file_targets:
            file_preview = await self.hass.async_add_executor_job(
                workflow.build_file_preview,
                Path(self.hass.config.path()),
                file_targets,
            )
        else:
            file_preview = {
                "internal_changes": [],
                "findings": [],
                "source_hashes": {},
                "public_source_hashes": [],
                "errors": [],
                "scanned_files": 0,
                "completeness": "complete",
                "skipped_targets": [],
            }

        entity_internal: list[dict[str, Any]] = []
        entity_public: list[dict[str, Any]] = []
        if ENTITY_TARGET_ID in selected_targets:
            entity_internal, entity_public = await self._async_entity_preview()

        all_findings = [*file_preview["findings"], *entity_public]
        # A preview larger than one operation is not rejected: it offers the
        # first MAX_CHANGES findings, and a new preview after applying them
        # shows the rest. Only offered change IDs can be applied.
        total_findings = len(all_findings)
        findings = all_findings[:MAX_CHANGES]
        preview_id = secrets.token_urlsafe(24)
        expires_at = datetime.now(UTC) + timedelta(seconds=PREVIEW_TTL_SECONDS)
        record = {
            "owner": owner,
            "expires_monotonic": time.monotonic() + PREVIEW_TTL_SECONDS,
            "target_ids": selected_targets,
            "file_preview": file_preview,
            "entity_changes": entity_internal,
            "findings": findings,
            "source_hashes": file_preview["public_source_hashes"],
        }
        async with self._lock:
            self._clean_previews()
            self._previews[preview_id] = record
            self._previews.move_to_end(preview_id)

        if self._diagnostics is not None:
            await self._diagnostics.async_record_preview(len(findings), file_preview["completeness"])
        counts = {target_id: 0 for target_id in selected_targets}
        for finding in all_findings:
            counts[finding["target_id"]] = counts.get(finding["target_id"], 0) + 1
        await self._async_scan_completed(
            "card", selected_targets, counts, file_preview["completeness"]
        )

        return {
            "schema_version": 1,
            "preview_id": preview_id,
            "expires_at": expires_at.isoformat(),
            "target_ids": selected_targets,
            "findings": findings,
            "total_findings": total_findings,
            "truncated": total_findings > len(findings),
            "errors": file_preview["errors"],
            "scanned_files": file_preview["scanned_files"],
            "completeness": file_preview["completeness"],
            "skipped_targets": file_preview["skipped_targets"],
        }

    async def _async_apply_entities(
        self,
        changes: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        if not changes:
            return []
        registry = er.async_get(self.hass)
        applied: list[dict[str, Any]] = []
        for change in changes:
            entry = registry.async_get(change["entity_id"])
            if entry is None or entry.name != change["before"]:
                raise workflow.WorkflowError("stale_preview")
        try:
            for change in changes:
                registry.async_update_entity(change["entity_id"], name=change["after"])
                updated = registry.async_get(change["entity_id"])
                if updated is None or updated.name != change["after"]:
                    raise workflow.WorkflowError("entity_update_failed")
                applied.append(change)
        except Exception as err:  # noqa: BLE001 - converted to a safe code
            if not await self._async_rollback_entities(applied):
                raise workflow.WorkflowError("rollback_failed") from err
            if isinstance(err, workflow.WorkflowError):
                raise
            raise workflow.WorkflowError("entity_update_failed") from err
        return applied

    async def _async_rollback_entities(self, changes: list[dict[str, Any]]) -> bool:
        registry = er.async_get(self.hass)
        restored = True
        for change in reversed(changes):
            try:
                current = registry.async_get(change["entity_id"])
                if current is None:
                    restored = False
                    continue
                registry.async_update_entity(change["entity_id"], name=change["before"])
                verified = registry.async_get(change["entity_id"])
                if verified is None or verified.name != change["before"]:
                    restored = False
            except Exception:  # noqa: BLE001 - caller gets rollback_failed only
                restored = False
        return restored

    async def _async_cleanup_cancelled_apply(
        self,
        commit_task: asyncio.Task[list[dict[str, Any]]],
        plans: list[dict[str, Any]],
        applied_entities: list[dict[str, Any]],
    ) -> bool:
        """Wait for an in-flight commit and restore the mixed transaction."""
        file_commit_succeeded = False
        files_restored = True
        try:
            await commit_task
            file_commit_succeeded = True
        except workflow.WorkflowError as err:
            # commit_file_transaction rolls its own changed-file set back before
            # raising. Only rollback_failed means that invariant was not met.
            if err.code == "rollback_failed":
                files_restored = False
        except Exception:  # noqa: BLE001 - the commit owns its own rollback
            pass

        if file_commit_succeeded:
            files_restored = await self.hass.async_add_executor_job(
                workflow.rollback_file_transaction,
                self.hass,
                plans,
            )
        entities_restored = await self._async_rollback_entities(applied_entities)
        return files_restored and entities_restored

    @_requires_active
    async def async_apply(
        self,
        connection: websocket_api.ActiveConnection,
        preview_id: str,
        change_ids: list[str],
        operation_id: str,
    ) -> dict[str, Any]:
        owner = self._owner(connection)
        selected_ids = sorted(set(change_ids))
        fingerprint = self._fingerprint(
            "apply",
            {"preview_id": preview_id, "change_ids": selected_ids},
        )

        async with self._lock:
            replay = self._replay_operation(owner, operation_id, fingerprint)
            if replay is not None:
                return replay
            backup_id: str | None = None
            try:
                self._clean_previews()
                preview = self._previews.get(preview_id)
                if preview is None or preview["owner"] != owner:
                    raise workflow.WorkflowError("preview_unavailable")
                known_ids = {finding["change_id"] for finding in preview["findings"]}
                if (
                    not selected_ids
                    or len(selected_ids) > MAX_CHANGES
                    or not set(selected_ids) <= known_ids
                ):
                    raise workflow.WorkflowError("invalid_change_selection")

                backup_id = await self.hass.async_add_executor_job(
                    backup.create_backup_dir,
                    self.hass,
                )
                file_change_ids = {
                    item["change_id"]
                    for item in preview["file_preview"]["internal_changes"]
                }
                file_ids = set(selected_ids) & file_change_ids
                entity_changes = [
                    item
                    for item in preview["entity_changes"]
                    if item["change_id"] in selected_ids
                ]
                plans = (
                    await self.hass.async_add_executor_job(
                        workflow.prepare_file_transaction,
                        self.hass,
                        preview["file_preview"],
                        file_ids,
                        backup_id,
                    )
                    if file_ids
                    else []
                )

                if entity_changes:
                    await self.hass.async_add_executor_job(
                        backup.copy_file_to_backup,
                        self.hass,
                        backup_id,
                        ENTITY_REGISTRY_STORAGE,
                    )
                async with self._noted("fix", backup_id, plans, len(entity_changes)):
                    applied_entities = await self._async_apply_entities(entity_changes)
                    commit_task = asyncio.ensure_future(
                        self.hass.async_add_executor_job(
                            workflow.commit_file_transaction,
                            self.hass,
                            plans,
                        )
                    )
                    try:
                        # Keep the executor result alive if the WebSocket task is
                        # cancelled. A thread cannot be stopped safely mid-replace;
                        # cancellation therefore waits for it and restores both the
                        # file and entity halves before it propagates.
                        file_results = await asyncio.shield(commit_task)
                    except asyncio.CancelledError as cancel_err:
                        cleanup_task = asyncio.create_task(
                            self._async_cleanup_cancelled_apply(
                                commit_task,
                                plans,
                                applied_entities,
                            )
                        )
                        while not cleanup_task.done():
                            try:
                                await asyncio.shield(cleanup_task)
                            except asyncio.CancelledError:
                                continue
                        cleanup_ok = cleanup_task.result()
                        if not cleanup_ok:
                            _LOGGER.error(
                                "Encoding Fixer cancellation cleanup failed (rollback_failed)"
                            )
                            _report_rollback_failed(self.hass, backup_id, recoverable=not entity_changes)
                        raise cancel_err
                    except Exception as err:  # noqa: BLE001
                        if not await self._async_rollback_entities(applied_entities):
                            raise workflow.WorkflowError("rollback_failed") from err
                        raise

                entity_results = [
                    {
                        "target_id": ENTITY_TARGET_ID,
                        "entity_ref": item["entity_ref"],
                        "changed": True,
                        "verified": True,
                    }
                    for item in applied_entities
                ]
                self._previews.pop(preview_id, None)
                # Exactly what this fix changed, for Undo: the verified
                # original bytes (identical to the backup copy) and names.
                self._undo[owner] = {
                    "apply_operation_id": operation_id,
                    "expires_monotonic": time.monotonic()
                    + UNDO_SECONDS
                    + UNDO_GRACE_SECONDS,
                    "backup_id": backup_id,
                    "plans": plans,
                    "entities": list(applied_entities),
                }
                result = {
                    "status": "success",
                    "operation_id": operation_id,
                    "backup_id": backup_id,
                    # Lines and names, as counted in the preview.
                    "changed": len(selected_ids),
                    "failed": 0,
                    "results": [*file_results, *entity_results],
                    "undo_seconds": UNDO_SECONDS,
                    **_activation_advice(
                        [str(item["target_id"]) for item in file_results]
                    ),
                }
                self._remember_operation(
                    owner,
                    operation_id,
                    fingerprint,
                    result=result,
                )
                await self._async_prune_backups(backup_id)
                return result
            except workflow.WorkflowError as err:
                self._remember_operation(
                    owner,
                    operation_id,
                    fingerprint,
                    error=err.code,
                )
                if err.code == "rollback_failed" and backup_id:
                    _report_rollback_failed(self.hass, backup_id, recoverable=not entity_changes)
                raise
            except Exception as err:  # noqa: BLE001
                self._remember_operation(
                    owner,
                    operation_id,
                    fingerprint,
                    error="apply_failed",
                )
                raise workflow.WorkflowError("apply_failed") from err

    async def _async_undo_writes(self, record: dict[str, Any]) -> list[str]:
        """Put back exactly the previous values of one fix, all or nothing.

        Each file must still hold exactly the bytes the fix wrote and each
        name exactly the fixed name; otherwise nothing is changed.
        """
        # Hashing and reading whole files is blocking work: off the event loop.
        # Everything is checked before the first write, so a conflict changes nothing.
        inverted_plans = await self.hass.async_add_executor_job(
            _prepare_undo_plans, self.hass, record["plans"]
        )
        inverted_entities = [
            {**item, "before": item["after"], "after": item["before"]}
            for item in record["entities"]
        ]
        async with self._noted(
            "undo", record["backup_id"], inverted_plans, len(inverted_entities)
        ):
            try:
                applied_entities = await self._async_apply_entities(inverted_entities)
            except workflow.WorkflowError as err:
                if err.code == "stale_preview":
                    raise workflow.WorkflowError("undo_conflict") from err
                raise
            try:
                await self.hass.async_add_executor_job(
                    workflow.commit_file_transaction, self.hass, inverted_plans
                )
            except Exception as err:  # noqa: BLE001
                if not await self._async_rollback_entities(applied_entities):
                    raise workflow.WorkflowError("rollback_failed") from err
                if isinstance(err, workflow.WorkflowError) and err.code == "stale_preview":
                    raise workflow.WorkflowError("undo_conflict") from err
                raise
        return [_file_target_id(plan["relative_path"]) for plan in inverted_plans]

    @_requires_active
    async def async_undo(
        self,
        connection: websocket_api.ActiveConnection,
        apply_operation_id: str,
        operation_id: str,
    ) -> dict[str, Any]:
        """Undo the caller's latest fix within UNDO_SECONDS, exactly once."""
        owner = self._owner(connection)
        fingerprint = self._fingerprint(
            "undo", {"apply_operation_id": apply_operation_id}
        )
        async with self._lock:
            replay = self._replay_operation(owner, operation_id, fingerprint)
            if replay is not None:
                return replay
            record = self._undo.get(owner)
            if record is not None and record["expires_monotonic"] <= time.monotonic():
                self._undo.pop(owner, None)
                record = None
            if record is None or record["apply_operation_id"] != apply_operation_id:
                self._remember_operation(
                    owner, operation_id, fingerprint, error="undo_unavailable"
                )
                raise workflow.WorkflowError("undo_unavailable")
            # One undo per fix, whatever its outcome.
            self._undo.pop(owner, None)
            task = asyncio.ensure_future(self._async_undo_writes(record))
            cancellation = None
            # A thread cannot be stopped mid-write: cancellation waits for the
            # undo (and its own rollback) to finish before it propagates.
            while not task.done():
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError as err:
                    cancellation = err
                except Exception:  # noqa: BLE001 - read from the task below
                    break
            try:
                file_target_ids = task.result()
            except Exception as err:  # noqa: BLE001
                code = (
                    err.code
                    if isinstance(err, workflow.WorkflowError)
                    else "undo_failed"
                )
                self._remember_operation(owner, operation_id, fingerprint, error=code)
                if code == "rollback_failed":
                    _report_rollback_failed(self.hass, record["backup_id"], recoverable=not record["entities"])
                if cancellation is not None:
                    raise cancellation from err
                raise workflow.WorkflowError(code) from err
            result = {
                "status": "success",
                "operation_id": operation_id,
                "undone": sum(len(plan["change_ids"]) for plan in record["plans"])
                + len(record["entities"]),
                **_activation_advice(file_target_ids),
            }
            self._remember_operation(owner, operation_id, fingerprint, result=result)
            if cancellation is not None:
                raise cancellation
            return result

    @_requires_active
    @_read_session
    async def async_list_backups(self) -> dict[str, Any]:
        backups = await self.hass.async_add_executor_job(
            backup.list_backups,
            self.hass,
        )
        return {"schema_version": 1, "backups": backups}

    @_requires_active
    @_read_session
    async def async_preview_restore(
        self,
        connection: websocket_api.ActiveConnection,
        backup_id: str,
    ) -> dict[str, Any]:
        """Say what restoring the files of one copy would change; writes nothing.

        The browser gets counts per target, never paths or contents. The
        preview ID binds the restore to exactly the bytes read here.
        """
        owner = self._owner(connection)
        async with self._lock:
            try:
                preview = await self.hass.async_add_executor_job(
                    partial(
                        backup.preview_restore,
                        self.hass,
                        backup_id,
                        validator=workflow.validate_yaml_bytes,
                    )
                )
            except workflow.WorkflowError:
                raise
            except backup.ReadOnlyTarget as err:
                raise workflow.WorkflowError("read_only_target") from err
            except Exception as err:  # noqa: BLE001 - no paths in the answer
                raise workflow.WorkflowError("restore_preview_failed") from err
            preview_id = secrets.token_urlsafe(24)
            self._restore_previews[preview_id] = {
                "owner": owner,
                "expires_monotonic": time.monotonic() + PREVIEW_TTL_SECONDS,
                "backup_id": backup_id,
                "digests": preview["digests"],
            }
            self._clean_previews()
        files = preview["files"]
        states = Counter(item["state"] for item in files)
        return {
            "schema_version": 1,
            "preview_id": preview_id,
            "backup_id": backup_id,
            "files": len(files),
            "counts": dict(Counter(_file_target_id(item["file"]) for item in files)),
            "different": states["different"],
            "missing": states["missing"],
            # The copy also holds entity names; the restore leaves them alone.
            "entity_names": preview["entity_names"],
        }

    @_requires_active
    async def async_restore(
        self,
        connection: websocket_api.ActiveConnection,
        backup_id: str,
        operation_id: str,
        confirmed: bool,
        preview_id: str | None = None,
    ) -> dict[str, Any]:
        """Restore a copy, bound to its preview when ``preview_id`` is given.

        A copy that also holds entity names needs the preview, which says that
        only the files are restored.
        """
        owner = self._owner(connection)
        payload = {"backup_id": backup_id}
        if preview_id is not None:
            payload["preview_id"] = preview_id
        fingerprint = self._fingerprint("restore", payload)
        async with self._lock:
            replay = self._replay_operation(owner, operation_id, fingerprint)
            if replay is not None:
                return replay
            if not confirmed:
                raise workflow.WorkflowError("confirmation_required")
            try:
                expected = None
                if preview_id is not None:
                    self._clean_previews()
                    preview = self._restore_previews.get(preview_id)
                    if (
                        preview is None
                        or preview["owner"] != owner
                        or preview["backup_id"] != backup_id
                    ):
                        raise workflow.WorkflowError("restore_preview_unavailable")
                    # One restore per preview, whatever its outcome.
                    self._restore_previews.pop(preview_id, None)
                    expected = preview["digests"]
                restore_task = asyncio.ensure_future(
                    self.hass.async_add_executor_job(
                        partial(
                            backup.restore_backup,
                            self.hass,
                            backup_id,
                            validator=workflow.validate_yaml_bytes,
                            files_only=preview_id is not None,
                            expected=expected,
                        )
                    )
                )
                cancellation = None
                while not restore_task.done():
                    try:
                        await asyncio.shield(restore_task)
                    except asyncio.CancelledError as err:
                        cancellation = err
                restored = restore_task.result()
                result = {
                    "status": "success",
                    "operation_id": operation_id,
                    "backup_id": backup_id,
                    "rollback_backup_id": restored["rollback_backup_id"],
                    "restored": len(restored["results"]),
                    **_activation_advice(
                        [_file_target_id(str(item["file"])) for item in restored["results"]]
                    ),
                }
                self._remember_operation(
                    owner,
                    operation_id,
                    fingerprint,
                    result=result,
                )
                await self._async_prune_backups(
                    backup_id, restored["rollback_backup_id"]
                )
                _clear_recovered_issues(self.hass, backup_id)
                if cancellation is not None:
                    raise cancellation
                return result
            except Exception as err:  # noqa: BLE001
                if isinstance(err, backup.RollbackIncomplete):
                    code = "rollback_failed"
                    # The files as they were before this restore.
                    _report_rollback_failed(self.hass, err.backup_id, recoverable=err.complete)
                elif isinstance(err, backup.RestoreStale):
                    code = "stale_restore_preview"
                elif isinstance(err, backup.ReadOnlyTarget):
                    code = "read_only_target"
                else:
                    code = (
                        err.code
                        if isinstance(err, workflow.WorkflowError)
                        else "restore_failed"
                    )
                self._remember_operation(
                    owner,
                    operation_id,
                    fingerprint,
                    error=code,
                )
                if isinstance(err, workflow.WorkflowError):
                    raise
                raise workflow.WorkflowError(code) from err


def _service(hass: HomeAssistant) -> EncodingFixerWorkflow:
    service = hass.data.get(DOMAIN, {}).get(DATA_WORKFLOW)
    if not isinstance(service, EncodingFixerWorkflow):
        raise workflow.WorkflowError(NOT_LOADED)
    return service


def _send_error(
    connection: websocket_api.ActiveConnection,
    message_id: int,
    err: Exception,
) -> None:
    code = err.code if isinstance(err, workflow.WorkflowError) else "request_failed"
    if code == NOT_LOADED:
        connection.send_error(
            message_id,
            NOT_LOADED,
            "Encoding Fixer is not loaded",
            translation_key=NOT_LOADED,
            translation_domain=DOMAIN,
        )
        return
    _LOGGER.warning("Encoding Fixer request failed (%s)", code)
    connection.send_error(message_id, code, "The request could not be completed safely.")


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/targets"})
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_targets(hass, connection, msg) -> None:
    try:
        connection.send_result(msg["id"], await _service(hass).async_targets())
    except Exception as err:  # noqa: BLE001
        _send_error(connection, msg["id"], err)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/preview",
        vol.Required("target_ids"): vol.All(
            [str],
            vol.Length(min=1, max=len(ALL_TARGET_IDS)),
        ),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_preview(hass, connection, msg) -> None:
    try:
        result = await _service(hass).async_preview(connection, msg["target_ids"])
        connection.send_result(msg["id"], result)
    except Exception as err:  # noqa: BLE001
        _send_error(connection, msg["id"], err)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/apply",
        vol.Required("preview_id"): vol.All(str, vol.Length(min=16, max=128)),
        vol.Required("change_ids"): vol.All(
            [vol.All(str, vol.Length(min=32, max=128))],
            vol.Length(min=1, max=MAX_CHANGES),
        ),
        vol.Required("operation_id"): vol.All(str, vol.Length(min=16, max=128)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_apply(hass, connection, msg) -> None:
    try:
        result = await _service(hass).async_apply(
            connection,
            msg["preview_id"],
            msg["change_ids"],
            msg["operation_id"],
        )
        connection.send_result(msg["id"], result)
    except Exception as err:  # noqa: BLE001
        _send_error(connection, msg["id"], err)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/undo",
        vol.Required("apply_operation_id"): vol.All(str, vol.Length(min=16, max=128)),
        vol.Required("operation_id"): vol.All(str, vol.Length(min=16, max=128)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_undo(hass, connection, msg) -> None:
    try:
        result = await _service(hass).async_undo(
            connection,
            msg["apply_operation_id"],
            msg["operation_id"],
        )
        connection.send_result(msg["id"], result)
    except Exception as err:  # noqa: BLE001
        _send_error(connection, msg["id"], err)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/list_backups"})
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_list_backups(hass, connection, msg) -> None:
    try:
        connection.send_result(
            msg["id"],
            await _service(hass).async_list_backups(),
        )
    except Exception as err:  # noqa: BLE001
        _send_error(connection, msg["id"], err)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/restore_preview",
        vol.Required("backup_id"): vol.Match(backup.BACKUP_ID_RE),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_restore_preview(hass, connection, msg) -> None:
    try:
        result = await _service(hass).async_preview_restore(connection, msg["backup_id"])
        connection.send_result(msg["id"], result)
    except Exception as err:  # noqa: BLE001
        _send_error(connection, msg["id"], err)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/restore",
        vol.Required("backup_id"): vol.Match(backup.BACKUP_ID_RE),
        vol.Required("operation_id"): vol.All(str, vol.Length(min=16, max=128)),
        vol.Required("confirmed"): bool,
        vol.Optional("preview_id"): vol.All(str, vol.Length(min=16, max=128)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _ws_restore(hass, connection, msg) -> None:
    try:
        result = await _service(hass).async_restore(
            connection,
            msg["backup_id"],
            msg["operation_id"],
            msg["confirmed"],
            msg.get("preview_id"),
        )
        connection.send_result(msg["id"], result)
    except Exception as err:  # noqa: BLE001
        _send_error(connection, msg["id"], err)


@callback
def async_register_commands(hass: HomeAssistant) -> None:
    """Register the integration-only command surface."""
    for handler in (
        _ws_targets,
        _ws_preview,
        _ws_apply,
        _ws_undo,
        _ws_list_backups,
        _ws_restore_preview,
        _ws_restore,
    ):
        websocket_api.async_register_command(hass, handler)
