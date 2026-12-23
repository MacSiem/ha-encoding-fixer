"""Transactional, allowlisted file workflow for HA Encoding Fixer."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from collections import defaultdict
from copy import deepcopy
from functools import cache
from pathlib import Path
from typing import Any, Callable

from . import backup, scanner


class WorkflowError(Exception):
    """A redacted client-safe workflow failure."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@cache
def _yaml_loader() -> type:
    """Return PyYAML's safe loader, the base of Home Assistant's own one.

    Home Assistant's tags (``!secret``, ``!include`` and others) are accepted
    without being followed: Home Assistant's loader would open ``secrets.yaml``
    and every included file, and reject a correct file because of them.
    """
    import yaml

    class SyntaxLoader(getattr(yaml, "CSafeLoader", yaml.SafeLoader)):
        """Checks one document and reads nothing else."""

    SyntaxLoader.add_multi_constructor("!", lambda _loader, _suffix, _node: None)
    return SyntaxLoader


def validate_yaml_bytes(
    _config_root: Path,
    _relative_path: str,
    content: bytes,
) -> None:
    """Validate the YAML of one file without opening any other file."""
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError as err:
        raise WorkflowError("invalid_utf8") from err

    try:
        import yaml

        yaml.load(text, Loader=_yaml_loader())  # noqa: S506 - a safe loader
    except Exception as err:  # noqa: BLE001 - never expose parser/file details
        raise WorkflowError("invalid_yaml") from err


def _same_yaml(before: str, after: str) -> bool:
    """Whether two versions of a file differ only in the text of some values."""
    import yaml

    loader = _yaml_loader()
    # Halves of broken characters that YAML does not read, or reads as line ends.
    readable = {code: "x" for code in range(0x7F, 0xA0)}
    try:
        first = yaml.compose(before.translate(readable), Loader=loader)
    except (yaml.YAMLError, ValueError, RecursionError):
        # Not a file Home Assistant can load; the result is checked on its own.
        return True
    try:
        second = yaml.compose(after, Loader=loader)
    except (yaml.YAMLError, ValueError, RecursionError):
        return False
    pairs = [(first, second, False)]
    seen: set[tuple[int, int]] = set()
    while pairs:
        one, two, key = pairs.pop()
        if one is None or two is None:
            if one is not two:
                return False
            continue
        if (id(one), id(two)) in seen:
            continue
        seen.add((id(one), id(two)))
        if type(one) is not type(two) or one.tag != two.tag:
            return False
        if isinstance(one, yaml.ScalarNode):
            if one.value != two.value and (key or one.style != two.style):
                return False
            continue
        if len(one.value) != len(two.value):
            return False
        for left, right in zip(one.value, two.value):
            if isinstance(one, yaml.MappingNode):
                pairs.append((left[0], right[0], True))
                pairs.append((left[1], right[1], False))
            else:
                pairs.append((left, right, key))
    return True


def _drop_unsafe_changes(
    config_root: Path, changes: list[dict[str, Any]], source_hashes: dict[str, str]
) -> list[dict[str, Any]]:
    """Offer no change that would alter the structure or a type of a file."""
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for change in changes:
        grouped[str(change["file"])].append(change)
    unsafe: set[str] = set()
    for relative_path, file_changes in grouped.items():
        try:
            raw = scanner.read_regular_bytes(config_root, relative_path)
        except OSError:
            continue  # reported as changed when it is applied
        if hashlib.sha256(raw).hexdigest() != source_hashes.get(relative_path):
            continue
        text = raw.decode("utf-8")
        fixed, _applied = scanner.apply_selected_file_changes(text, file_changes)
        if not _same_yaml(text.removeprefix("\ufeff"), fixed.removeprefix("\ufeff")):
            unsafe.add(relative_path)
    return [change for change in changes if str(change["file"]) not in unsafe]


def build_file_preview(
    config_root: Path,
    target_ids: list[str] | None,
) -> dict[str, Any]:
    """Build an internal and public preview without mutating files."""
    try:
        scan = scanner.scan_config_files(
            config_root,
            target_ids,
            include_sensitive=True,
        )
    except (OSError, ValueError) as err:
        raise WorkflowError("invalid_target_selection") from err
    scan["changes"] = _drop_unsafe_changes(
        config_root, scan["changes"], scan["source_hashes"]
    )

    internal_changes: list[dict[str, Any]] = []
    public_findings: list[dict[str, Any]] = []
    privacy_key = secrets.token_bytes(32)
    file_refs = {
        relative_path: secrets.token_urlsafe(12)
        for relative_path in scan["source_hashes"]
    }
    for raw_change in scan["changes"]:
        public = scanner.redact_change(raw_change)
        public["file_ref"] = file_refs[str(raw_change["file"])]
        internal = deepcopy(raw_change)
        internal["change_id"] = public["change_id"]
        internal["file_ref"] = public["file_ref"]
        if public["target_id"] == "packages":
            # The only target of many files. Administrators only, like every
            # answer of the preview.
            public["file"] = str(raw_change["file"])
        internal_changes.append(internal)
        public_findings.append(public)

    public_source_hashes = [
        {
            "file_ref": file_refs[relative_path],
            "source_hash": hmac.new(
                privacy_key,
                source_hash.encode(),
                hashlib.sha256,
            ).hexdigest(),
        }
        for relative_path, source_hash in sorted(scan["source_hashes"].items())
    ]

    return {
        "target_ids": list(target_ids or scanner.DEFAULT_TARGET_IDS),
        "internal_changes": internal_changes,
        "findings": public_findings,
        "source_hashes": deepcopy(scan["source_hashes"]),
        "public_source_hashes": public_source_hashes,
        "errors": deepcopy(scan["errors"]),
        "scanned_files": int(scan["scanned_files"]),
        "completeness": scan["completeness"],
        "skipped_targets": scan["skipped_targets"],
    }


def build_file_scan(
    config_root: Path,
    target_ids: list[str] | None,
) -> dict[str, Any]:
    """Run the preview's read-only file scan and keep only locations.

    Returned locations name the file relative to the configuration folder,
    the line and the finding kind. File contents never leave this function.
    """
    try:
        scan = scanner.scan_config_files(
            config_root,
            target_ids,
            include_sensitive=True,
        )
    except (OSError, ValueError) as err:
        raise WorkflowError("invalid_target_selection") from err
    scan["changes"] = _drop_unsafe_changes(
        config_root, scan["changes"], scan["source_hashes"]
    )
    return {
        "locations": [
            {
                "target_id": scanner.target_id_for_path(str(change["file"])),
                "file": str(change["file"]),
                "line": int(change.get("line") or 0),
                "kind": str(change.get("kind") or "mojibake"),
            }
            for change in scan["changes"]
        ],
        "errors": [
            {"target_id": str(item["target_id"]), "error": str(item["error"])}
            for item in scan["errors"]
        ],
        "scanned_files": int(scan["scanned_files"]),
        "completeness": scan["completeness"],
        "skipped_targets": list(scan["skipped_targets"]),
    }


def prepare_file_transaction(
    hass: Any,
    preview: dict[str, Any],
    selected_change_ids: set[str],
    backup_id: str,
    *,
    validator: Callable[[Path, str, bytes], None] = validate_yaml_bytes,
) -> list[dict[str, Any]]:
    """Validate and back up the complete file write set before any mutation."""
    internal_changes = preview.get("internal_changes") or []
    known_ids = {
        str(change.get("change_id"))
        for change in internal_changes
        if change.get("change_id")
    }
    if not selected_change_ids or not selected_change_ids <= known_ids:
        raise WorkflowError("invalid_change_selection")

    selected = [
        change
        for change in internal_changes
        if change.get("change_id") in selected_change_ids
    ]
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for change in selected:
        grouped[str(change["file"])].append(change)

    config_root = Path(hass.config.path()).resolve(strict=True)
    plans: list[dict[str, Any]] = []
    for relative_path, file_changes in sorted(grouped.items()):
        try:
            original, mode = backup.read_config_file(hass, relative_path)
            backup.ensure_writable_config_file(hass, relative_path)
        except backup.ReadOnlyTarget as err:
            raise WorkflowError("read_only_target") from err
        except (OSError, ValueError) as err:
            raise WorkflowError("unsafe_or_unavailable_target") from err
        if hashlib.sha256(original).hexdigest() != preview["source_hashes"].get(
            relative_path
        ):
            raise WorkflowError("stale_preview")
        try:
            original_text = original.decode("utf-8")
        except UnicodeDecodeError as err:
            raise WorkflowError("invalid_utf8") from err
        fixed_text, applied = scanner.apply_selected_file_changes(
            original_text,
            file_changes,
        )
        if len(applied) != len(file_changes):
            raise WorkflowError("stale_preview")
        if not _same_yaml(
            original_text.removeprefix("\ufeff"), fixed_text.removeprefix("\ufeff")
        ):
            raise WorkflowError("invalid_yaml")
        updated = fixed_text.encode("utf-8")
        validator(config_root, relative_path, updated)
        plans.append(
            {
                "relative_path": relative_path,
                "file_ref": str(file_changes[0]["file_ref"]),
                "original": original,
                "updated": updated,
                "mode": mode,
                "updated_hash": hashlib.sha256(updated).hexdigest(),
                "change_ids": [str(item["change_id"]) for item in file_changes],
            }
        )

    # Back up only after the complete candidate write set has passed stale,
    # decoding, exact-change and YAML validation checks.
    for plan in plans:
        try:
            backup_copy = backup.copy_file_to_backup(
                hass,
                backup_id,
                plan["relative_path"],
            )
        except (OSError, ValueError) as err:
            raise WorkflowError("backup_failed") from err
        plan["backup_path"] = backup_copy.backup_relative_path
        try:
            copied, copied_mode = backup.read_config_file(hass, plan["backup_path"])
            if copied != plan["original"] or copied_mode != plan["mode"]:
                raise WorkflowError("backup_failed")
        except (OSError, ValueError) as err:
            raise WorkflowError("backup_failed") from err
    return plans


def rollback_file_transaction(hass: Any, plans: list[dict[str, Any]]) -> bool:
    """Restore every file plan to its exact original bytes."""
    restored = True
    for plan in reversed(plans):
        try:
            current = backup.read_config_file(hass, plan["relative_path"])
            if current == (plan["original"], plan["mode"]):
                continue
            if current != (plan["updated"], plan["mode"]):
                restored = False
                continue
            backup.atomic_write_config_file(
                hass,
                plan["relative_path"],
                plan["original"],
                plan["mode"],
            )
            readback = backup.read_config_file(hass, plan["relative_path"])
            if readback != (plan["original"], plan["mode"]):
                restored = False
        except Exception:  # noqa: BLE001 - caller reports rollback_failed
            restored = False
    return restored


def commit_file_transaction(
    hass: Any,
    plans: list[dict[str, Any]],
    *,
    validator: Callable[[Path, str, bytes], None] = validate_yaml_bytes,
) -> list[dict[str, Any]]:
    """Atomically write and verify all plans, rolling all back on failure."""
    config_root = Path(hass.config.path()).resolve(strict=True)
    changed: list[dict[str, Any]] = []
    try:
        for plan in plans:
            # A post-preview symlink swap is rejected immediately before write.
            current = backup.read_config_file(hass, plan["relative_path"])
            if current != (plan["original"], plan["mode"]):
                raise WorkflowError("stale_preview")
            # Include the current target in rollback even if replace succeeds
            # but a later fsync/readback step raises.
            changed.append(plan)
            backup.atomic_write_config_file(
                hass,
                plan["relative_path"],
                plan["updated"],
                plan["mode"],
            )
            readback, readback_mode = backup.read_config_file(hass, plan["relative_path"])
            if (hashlib.sha256(readback).hexdigest() != plan["updated_hash"]
                or readback_mode != plan["mode"]):
                raise WorkflowError("readback_failed")
            validator(config_root, plan["relative_path"], readback)
    except Exception as err:  # noqa: BLE001
        if not rollback_file_transaction(hass, changed):
            raise WorkflowError("rollback_failed") from err
        if isinstance(err, WorkflowError):
            raise
        raise WorkflowError("write_failed") from err

    return [
        {
            "target_id": (
                "packages"
                if plan["relative_path"].startswith("packages/")
                else Path(plan["relative_path"]).stem
            ),
            "file_ref": plan["file_ref"],
            "changed": True,
            "verified": True,
            "restored": False,
            "change_count": len(plan["change_ids"]),
        }
        for plan in plans
    ]
