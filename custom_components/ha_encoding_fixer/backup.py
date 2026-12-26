"""Backup and restore helpers for HA Encoding Fixer.

All Home Assistant runtime paths are resolved by callers through
``hass.config.path()``.  The pure path helpers are intentionally kept
separate so they can be tested without importing Home Assistant.
"""

from __future__ import annotations

import hashlib
import json
import re
import os
import stat
import tempfile
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path, PurePosixPath
from typing import Any, Callable
from urllib.parse import unquote

try:
    from .const import BACKUP_DIR_NAME
except ImportError:  # pragma: no cover - direct pure-test import
    BACKUP_DIR_NAME = "ha_encoding_fixer_backups"
try:
    from . import scanner
except ImportError:  # pragma: no cover - direct pure-test import
    scanner = None

ENTITY_REGISTRY_PATH = ".storage/core.entity_registry"
# Present only while several files are being written, or after a stop in between.
_OPERATION_PATH = f"{BACKUP_DIR_NAME}/.operation.json"
BACKUP_ID_RE = re.compile(r"^\d{8}-\d{6}$")
FIXED_ALLOWLIST = {
    "configuration.yaml",
    "automations.yaml",
    "scripts.yaml",
    "scenes.yaml",
    ENTITY_REGISTRY_PATH,
}
EXCLUDED_PACKAGE_DIRS = {
    ".git",
    "__pycache__",
    BACKUP_DIR_NAME,
    "deps",
    "tts",
}


class RollbackIncomplete(OSError):
    """A failed restore whose own rollback could not be verified.

    ``backup_id`` is the copy of the files as they were before the restore.
    """

    def __init__(self, backup_id: str, *, complete: bool = False) -> None:
        super().__init__("restore failed and rollback was incomplete")
        self.backup_id = backup_id
        self.complete = complete


class RestoreStale(OSError):
    """The copy or a target file is not what the restore preview showed."""


class ReadOnlyTarget(OSError):
    """The administrator made the target file read-only."""


@dataclass(frozen=True)
class BackupCopy:
    """A copied file inside one timestamped backup directory."""

    backup_id: str
    relative_path: str
    backup_relative_path: str


def format_backup_id(now: datetime | None = None) -> str:
    """Return the timestamp directory name used for one backup operation."""
    return (now or datetime.now()).strftime("%Y%m%d-%H%M%S")


def validate_relative_path(relative_path: str) -> str:
    """Return a safe POSIX-style relative path or raise ``ValueError``."""
    if not isinstance(relative_path, str) or not relative_path or "\x00" in relative_path:
        raise ValueError("Unsafe relative path")
    if unquote(relative_path) != relative_path:
        raise ValueError("Unsafe relative path")
    if "\\" in relative_path or re.match(r"^[A-Za-z]:", relative_path):
        raise ValueError("Unsafe relative path")
    posix_path = PurePosixPath(relative_path)
    if posix_path.is_absolute() or any(
        part in {"", ".", ".."} for part in posix_path.parts
    ):
        raise ValueError("Unsafe relative path")
    normalized = str(posix_path)
    if not normalized or normalized == ".":
        raise ValueError("Relative path is required")
    return normalized


def validate_backup_content_path(relative_path: str) -> str:
    """Accept only files the integration is explicitly allowed to restore."""
    normalized = validate_relative_path(relative_path)
    if normalized in FIXED_ALLOWLIST:
        return normalized
    path = PurePosixPath(normalized)
    if (
        len(path.parts) >= 2
        and path.parts[0] == "packages"
        and path.suffix.casefold() in {".yaml", ".yml"}
        and path.name.casefold() != "secrets.yaml"
        and not any(part in EXCLUDED_PACKAGE_DIRS for part in path.parts)
    ):
        return normalized
    raise ValueError("Backup content is outside the allowlist")


def validate_restore_content_path(relative_path: str) -> str:
    """Accept only targets that are safe to restore while HA is running."""
    normalized = validate_backup_content_path(relative_path)
    if normalized == ENTITY_REGISTRY_PATH:
        raise ValueError("Entity registry backups require offline recovery")
    return normalized


def build_backup_destination(
    config_root: Path, backup_id: str, relative_path: str
) -> Path:
    """Build the destination path for a backed-up config file."""
    if not BACKUP_ID_RE.match(backup_id):
        raise ValueError(f"Invalid backup id: {backup_id}")
    safe_relative_path = validate_relative_path(relative_path)
    return config_root / BACKUP_DIR_NAME / backup_id / safe_relative_path


def _config_root(hass: Any) -> Path:
    return Path(hass.config.path()).resolve(strict=True)


def _target_path(hass: Any, relative_path: str) -> Path:
    return Path(hass.config.path(validate_relative_path(relative_path)))


def _assert_no_symlink_path(
    root: Path, relative_path: str, *, regular: bool, missing_parent: bool = False
) -> Path:
    """Return a contained path and reject symlinks in every existing component.

    With ``missing_parent`` a folder that no longer exists is accepted; nothing
    is created here.
    """
    resolved_root = root.resolve(strict=True)
    current = resolved_root
    parts = PurePosixPath(validate_relative_path(relative_path)).parts
    for index, part in enumerate(parts):
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            if index != len(parts) - 1:
                if missing_parent:
                    return current.joinpath(*parts[index + 1 :])
                raise
            break
        if stat.S_ISLNK(info.st_mode):
            raise OSError("symlink paths are not allowed")
    parent = current.parent.resolve(strict=True)
    if parent != resolved_root and resolved_root not in parent.parents:
        raise OSError("path escapes root")
    if current.exists() and regular:
        info = current.stat()
        if not stat.S_ISREG(info.st_mode):
            raise OSError("path is not a regular file")
    return current


def _ensure_safe_parent(
    root: Path, relative_path: str, created: list[Path] | None = None
) -> Path:
    """Create missing parent directories without traversing symlinks.

    Folders are private to Home Assistant; with ``created`` they are folders of
    the configuration itself: they get the rights of the folder around them and
    are added to the list.
    """
    resolved_root = root.resolve(strict=True)
    parts = PurePosixPath(validate_relative_path(relative_path)).parts[:-1]
    current = resolved_root
    for part in parts:
        current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            current.mkdir(mode=0o700)
            if created is not None:
                created.append(current)
                current.chmod(stat.S_IMODE(current.parent.lstat().st_mode))
                _copy_owner(current.parent, current)
            _fsync_directory(current.parent)
            info = current.lstat()
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise OSError("unsafe parent directory")
    resolved_parent = current.resolve(strict=True)
    if resolved_parent != resolved_root and resolved_root not in resolved_parent.parents:
        raise OSError("path escapes root")
    return resolved_parent


def _read_regular(path: Path) -> tuple[bytes, int]:
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode):
            raise OSError("path is not a regular file")
        chunks: list[bytes] = []
        while chunk := os.read(descriptor, 65_536):
            chunks.append(chunk)
        return b"".join(chunks), stat.S_IMODE(info.st_mode)
    finally:
        os.close(descriptor)


def _fsync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def ensure_writable(path: Path) -> None:
    """Reject an existing file its owner protected against writing.

    Replacing a file needs only a writable directory, and root passes every
    permission check, so the protection has to be read from the mode.
    """
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if not info.st_mode & 0o222 or not os.access(path, os.W_OK):
        raise ReadOnlyTarget("target is read-only")


def ensure_writable_config_file(hass: Any, relative_path: str) -> None:
    """Reject a read-only config file before anything is written."""
    ensure_writable(
        _assert_no_symlink_path(_config_root(hass), relative_path, regular=True)
    )


def _keep_owner(descriptor: int, path: Path) -> None:
    """Give a new file the owner of the file it replaces.

    A replaced file never changes hands silently: without the right to keep the
    owner the write fails before anything is replaced.
    """
    try:
        wanted = path.lstat()
    except FileNotFoundError:
        return
    created = os.fstat(descriptor)
    if (created.st_uid, created.st_gid) != (wanted.st_uid, wanted.st_gid):
        os.fchown(descriptor, wanted.st_uid, wanted.st_gid)


def _copy_owner(source: Path, created: Path) -> None:
    """Give a file created from a copy the owner of its source, if allowed."""
    wanted = source.lstat()
    info = created.lstat()
    if (info.st_uid, info.st_gid) == (wanted.st_uid, wanted.st_gid):
        return
    try:
        os.chown(created, wanted.st_uid, wanted.st_gid, follow_symlinks=False)
        # Changing the owner can clear mode bits.
        os.chmod(created, stat.S_IMODE(info.st_mode))
    except OSError:
        pass


def _atomic_write(path: Path, data: bytes, mode: int = 0o600) -> None:
    """Write and fsync a regular file via a same-directory atomic replace."""
    parent_info = path.parent.lstat()
    if stat.S_ISLNK(parent_info.st_mode) or not stat.S_ISDIR(parent_info.st_mode):
        raise OSError("unsafe destination directory")
    descriptor, temp_name = tempfile.mkstemp(
        prefix=".encoding-fixer-",
        suffix=".tmp",
        dir=path.parent,
    )
    temp_path = Path(temp_name)
    try:
        with os.fdopen(descriptor, "wb", closefd=True) as handle:
            handle.write(data)
            handle.flush()
            _keep_owner(handle.fileno(), path)
            # After the owner: changing it can clear mode bits.
            os.fchmod(handle.fileno(), mode)
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
        _fsync_directory(path.parent)
    finally:
        if temp_path.exists():
            temp_path.unlink()


def read_config_file(hass: Any, relative_path: str) -> tuple[bytes, int]:
    """Read a contained regular config file without following links."""
    root = _config_root(hass)
    path = _assert_no_symlink_path(root, relative_path, regular=True)
    return _read_regular(path)


def atomic_write_config_file(
    hass: Any,
    relative_path: str,
    data: bytes,
    mode: int,
) -> None:
    """Atomically replace one contained non-symlink config target."""
    root = _config_root(hass)
    path = _assert_no_symlink_path(root, relative_path, regular=False)
    _atomic_write(path, data, mode)


def create_backup_dir(hass: Any, now: datetime | None = None) -> str:
    """Create and return a never-overwritten timestamped backup directory."""
    config_root = _config_root(hass).resolve(strict=True)
    backup_parent = config_root / BACKUP_DIR_NAME
    if backup_parent.is_symlink():
        raise OSError("backup root must not be a symlink")
    backup_parent.mkdir(mode=0o700, parents=False, exist_ok=True)
    parent_info = backup_parent.lstat()
    if stat.S_ISLNK(parent_info.st_mode) or not stat.S_ISDIR(parent_info.st_mode):
        raise OSError("unsafe backup root")
    base_time = now or datetime.now()
    # The dates order the copies, so a clock that went back (also the end of
    # summer time) must not make the newest copy look like an old one.
    for entry in backup_parent.iterdir():
        if BACKUP_ID_RE.match(entry.name):
            try:
                taken = datetime.strptime(entry.name, "%Y%m%d-%H%M%S")
                base_time = max(base_time, taken + timedelta(seconds=1))
            except (ValueError, OverflowError):
                continue
    for offset in range(0, 120):
        backup_id = format_backup_id(base_time + timedelta(seconds=offset))
        backup_root = backup_parent / backup_id
        try:
            backup_root.mkdir(mode=0o700, parents=True, exist_ok=False)
        except FileExistsError:
            continue
        # The copy must survive a power cut that the repaired file survives.
        _fsync_directory(backup_parent)
        _fsync_directory(config_root)
        return backup_id
    raise FileExistsError("Could not allocate a unique timestamped backup dir")


def copy_file_to_backup(
    hass: Any, backup_id: str, relative_path: str
) -> BackupCopy:
    """Copy one config file into the given backup directory before writes."""
    safe_relative_path = validate_backup_content_path(relative_path)
    config_root = _config_root(hass)
    source = _assert_no_symlink_path(
        config_root,
        safe_relative_path,
        regular=True,
    )
    data, mode = _read_regular(source)

    destination = build_backup_destination(
        config_root, backup_id, safe_relative_path
    )
    _ensure_safe_parent(
        config_root,
        str(destination.relative_to(config_root)),
    )
    destination = _assert_no_symlink_path(
        config_root,
        str(destination.relative_to(config_root)),
        regular=False,
    )
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(str(destination.relative_to(config_root)))
    _atomic_write(destination, data, mode)
    _copy_owner(source, destination)
    return BackupCopy(
        backup_id=backup_id,
        relative_path=safe_relative_path,
        backup_relative_path=str(destination.relative_to(config_root)),
    )


def begin_operation(
    hass: Any,
    action: str,
    backup_id: str,
    files: dict[str, tuple[bytes, int]],
    names: int = 0,
) -> None:
    """Leave a note that several files are about to be written.

    ``files`` maps each path to what it will hold. The note is removed by
    ``end_operation``; one found at start-up means Home Assistant was stopped
    in between.
    """
    config_root = _config_root(hass)
    (config_root / BACKUP_DIR_NAME).mkdir(mode=0o700, exist_ok=True)
    marker = _assert_no_symlink_path(config_root, _OPERATION_PATH, regular=True)
    note = {
        "action": action,
        "backup_id": backup_id,
        "files": {path: _digest(content) for path, content in files.items()},
        "names": names,
    }
    _atomic_write(marker, json.dumps(note).encode(), 0o600)


def end_operation(hass: Any) -> None:
    """Remove the note of a finished operation."""
    marker = _assert_no_symlink_path(_config_root(hass), _OPERATION_PATH, regular=True)
    marker.unlink(missing_ok=True)
    _fsync_directory(marker.parent)


def interrupted_operation(hass: Any) -> dict[str, Any] | None:
    """Say which files an interrupted operation wrote and which it did not.

    ``None`` when nothing was interrupted, or when either no file or every file
    was written.
    """
    try:
        note = json.loads(read_config_file(hass, _OPERATION_PATH)[0])
        backup_id = str(note["backup_id"])
        if not BACKUP_ID_RE.match(backup_id):
            raise ValueError("invalid backup id")
        written: dict[bool, list[str]] = {True: [], False: []}
        for path, digest in sorted(note["files"].items()):
            path = validate_restore_content_path(path)
            try:
                current = _digest(read_config_file(hass, path))
            except OSError:
                current = None
            written[current == digest].append(path)
        names = int(note["names"])
        action = str(note["action"])
    except FileNotFoundError:
        return None
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        return None
    if not names and not (written[True] and written[False]):
        return None
    return {
        "action": action,
        "backup_id": backup_id,
        "done": written[True],
        "left": written[False],
        "names": names,
    }


def restore_file_from_backup(
    hass: Any, backup_id: str, relative_path: str
) -> dict[str, Any]:
    """Restore one file from a backup directory and verify the copied bytes."""
    safe_relative_path = validate_backup_content_path(relative_path)
    config_root = _config_root(hass)
    source = build_backup_destination(
        config_root, backup_id, safe_relative_path
    )
    source = _assert_no_symlink_path(
        config_root,
        str(source.relative_to(config_root)),
        regular=True,
    )
    if not source.exists():
        raise FileNotFoundError(str(source.relative_to(config_root)))
    data, mode = _read_regular(source)
    target = _assert_no_symlink_path(
        config_root,
        safe_relative_path,
        regular=False,
    )
    ensure_writable(target)
    _atomic_write(target, data, mode)
    verified = _read_regular(target)
    if (data, mode) != verified:
        raise OSError(f"Verification failed restoring {safe_relative_path}")

    return {
        "file": safe_relative_path,
        "backup_id": backup_id,
        "restored": True,
    }


def _backup_inventory(
    root: Path, *, files_only: bool = False
) -> dict[str, tuple[bytes, int]]:
    """Read every entry, rejecting incomplete or unsafe inventories.

    With ``files_only`` a copy of the entity registry is left out.
    """
    entries: dict[str, tuple[bytes, int]] = {}
    def fail(error: OSError) -> None:
        raise OSError("backup inventory unavailable") from error
    for current, directories, filenames in os.walk(root, topdown=True, followlinks=False, onerror=fail):
        current_path = Path(current)
        for name in directories:
            path = current_path / name
            if path.is_symlink() or not path.is_dir():
                raise OSError("unsafe backup entry")
        for name in filenames:
            path = current_path / name
            if path.is_symlink():
                raise OSError("unsafe backup entry")
            relative = path.relative_to(root).as_posix()
            if files_only and relative == ENTITY_REGISTRY_PATH:
                continue
            validate_restore_content_path(relative)
            entries[relative] = _read_regular(path)
    return entries


def list_backups(hass: Any, *, _include_mtime: bool = False) -> list[dict[str, Any]]:
    """Return available backup directories with content-free file counts.

    ``restorable``: everything in the copy can be restored while Home Assistant
    runs. ``files_only``: the copy also holds the entity registry, so only its
    files can. Neither: offline recovery only.
    """
    config_root = _config_root(hass)
    backup_root = config_root / BACKUP_DIR_NAME
    if not backup_root.exists():
        return []
    if backup_root.is_symlink() or not backup_root.is_dir():
        raise OSError("unsafe backup root")

    backups: list[dict[str, Any]] = []
    for directory in sorted(backup_root.iterdir(), reverse=True):
        if (
            directory.is_symlink()
            or not directory.is_dir()
            or not BACKUP_ID_RE.match(directory.name)
        ):
            continue
        file_count = 0
        registry = False
        latest_mtime = None
        restorable = True
        def incomplete(_error: OSError) -> None:
            nonlocal restorable
            restorable = False
        for current, directories, filenames in os.walk(
            directory,
            topdown=True,
            followlinks=False,
            onerror=incomplete,
        ):
            current_path = Path(current)
            if any((current_path / name).is_symlink() for name in directories):
                restorable = False
            directories[:] = [
                name for name in directories if not (current_path / name).is_symlink()
            ]
            for filename in filenames:
                path = current_path / filename
                if path.is_symlink() or not path.is_file():
                    restorable = False
                    continue
                relative_path = path.relative_to(directory).as_posix()
                try:
                    validate_backup_content_path(relative_path)
                except ValueError:
                    restorable = False
                    continue
                file_count += 1
                if _include_mtime:
                    try:
                        safe = _assert_no_symlink_path(config_root, path.relative_to(config_root).as_posix(), regular=True)
                        info = safe.stat()
                        if not stat.S_ISREG(info.st_mode):
                            raise OSError("unsafe backup entry")
                        latest_mtime = max(latest_mtime or info.st_mtime, info.st_mtime)
                    except OSError:
                        restorable = False
                if relative_path == ENTITY_REGISTRY_PATH:
                    registry = True
        restorable_files = file_count - int(registry)
        item = {
            "backup_id": directory.name,
            "file_count": file_count,
            "restorable": restorable and not registry and file_count > 0,
            "files_only": restorable and registry and restorable_files > 0,
            "restorable_files": restorable_files,
        }
        if _include_mtime:
            item["_latest_mtime"] = latest_mtime
        backups.append(item)
    return backups


def _removable_backup_tree(directory: Path) -> list[Path] | None:
    """Return a bottom-up removal plan, or ``None`` if anything is unexpected.

    Only plain directories and regular, allowlisted backup files are removed.
    A symlink, special file or unknown file name keeps the whole directory.
    """
    plan: list[Path] = []
    failed = False

    def fail(_error: OSError) -> None:
        nonlocal failed
        failed = True

    for current, directories, filenames in os.walk(
        directory, topdown=False, followlinks=False, onerror=fail
    ):
        current_path = Path(current)
        for name in filenames:
            path = current_path / name
            if not stat.S_ISREG(path.lstat().st_mode):
                return None
            try:
                validate_backup_content_path(path.relative_to(directory).as_posix())
            except ValueError:
                return None
            plan.append(path)
        for name in directories:
            if not stat.S_ISDIR((current_path / name).lstat().st_mode):
                return None
        plan.append(current_path)
    return None if failed else plan


def _broken_registry_names(raw: bytes) -> set[str] | None:
    """Return a key per entity whose name a repair may have replaced.

    ``None`` when the copy cannot be read as an entity registry.
    """
    if scanner is None:
        return None
    try:
        entities = json.loads(raw)["data"]["entities"]
        keys: set[str] = set()
        for entity in entities:
            name = entity.get("name")
            # Also names that only an earlier version took for broken ones: this
            # copy may hold the only correct spelling.
            if isinstance(name, str) and scanner.may_be_broken(name):
                keys.add(f"name:{entity.get('id') or entity['entity_id']}")
        return keys
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return None


def _backup_subjects(directory: Path, plan: list[Path]) -> tuple[set[str], set[str]]:
    """Return what a copy holds and the part of it that is proven readable.

    Subjects are relative file paths and, for a copy of the entity registry,
    the entities whose broken name it preserves. Only a proven subject makes an
    older copy of the same subject dispensable.
    """
    subjects: set[str] = set()
    proven: set[str] = set()
    for path in plan:
        if stat.S_ISDIR(path.lstat().st_mode):
            continue
        relative_path = path.relative_to(directory).as_posix()
        subjects.add(relative_path)
        try:
            raw, _mode = _read_regular(path)
            raw.decode("utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if not raw:
            continue
        if relative_path == ENTITY_REGISTRY_PATH:
            names = _broken_registry_names(raw)
            if names is None:
                continue
            subjects |= names
            proven |= names
        proven.add(relative_path)
    return subjects, proven


def prune_backups(
    hass: Any,
    keep: int,
    *,
    protected: set[str] | frozenset[str] = frozenset(),
) -> list[str]:
    """Remove old copies that no file and no entity name depends on.

    The newest copy of every file, and of every entity whose broken name is
    preserved, always stays; a copy of several files stays while it is the
    newest one of any of them. Of the other copies the newest ``keep`` stay.
    ``protected`` IDs and directories with unexpected content are never
    removed, and a copy that cannot be read never makes another one
    dispensable. Everything removed here was also beyond the newest ``keep``
    directories, the limit used up to 6.4.1. Returns the removed backup IDs.
    """
    if keep < 1:
        raise ValueError("At least one backup must be kept")
    config_root = _config_root(hass)
    backup_root = config_root / BACKUP_DIR_NAME
    try:
        info = backup_root.lstat()
    except FileNotFoundError:
        return []
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        raise OSError("unsafe backup root")
    candidates = sorted(
        (
            entry
            for entry in backup_root.iterdir()
            if BACKUP_ID_RE.match(entry.name)
            and not entry.is_symlink()
            and entry.is_dir()
        ),
        key=lambda entry: entry.name,
        reverse=True,
    )
    if len(candidates) <= keep:
        return []
    covered: set[str] = set()
    others: list[tuple[Path, list[Path]]] = []
    removable: list[tuple[Path, list[Path]]] = []
    for position, directory in enumerate(candidates):
        try:
            plan = _removable_backup_tree(directory)
            if plan is None:
                continue
            subjects, proven = _backup_subjects(directory, plan)
        except OSError:
            continue
        if not subjects:
            # Left by a failed attempt: it holds nothing and uses no place.
            if position >= keep:
                removable.append((directory, plan))
            continue
        newest_of_something = bool(subjects - covered)
        covered |= proven
        if not newest_of_something:
            others.append((directory, plan))
    removable.extend(others[keep:])

    removed: list[str] = []
    for directory, plan in removable:
        if directory.name in protected:
            continue
        try:
            for path in plan:
                info = path.lstat()
                if stat.S_ISDIR(info.st_mode):
                    path.rmdir()
                elif stat.S_ISREG(info.st_mode):
                    path.unlink()
                else:
                    raise OSError("unsafe backup entry")
        except OSError:
            continue
        removed.append(directory.name)
    return removed


def _plan_restore(
    hass: Any,
    backup_id: str,
    validator: Callable[[Path, str, bytes], None] | None,
    files_only: bool,
) -> tuple[Path, Path, list[dict[str, Any]], bool]:
    """Read and validate one complete restore without writing anything.

    Returns the configuration root, the backup directory, one plan per file and
    whether the copy also holds the entity registry (only with ``files_only``;
    otherwise such a copy is rejected).
    """
    if not BACKUP_ID_RE.match(backup_id):
        raise ValueError(f"Invalid backup id: {backup_id}")

    config_root = _config_root(hass)
    if (config_root / BACKUP_DIR_NAME).is_symlink():
        raise OSError("unsafe backup root")
    backup_root = config_root / BACKUP_DIR_NAME / backup_id
    if backup_root.is_symlink() or not backup_root.is_dir():
        raise FileNotFoundError(backup_id)

    plans: list[dict[str, Any]] = []
    registry = False
    def fail_inventory(error: OSError) -> None:
        raise OSError("backup inventory unavailable") from error
    for current, directories, filenames in os.walk(
        backup_root,
        topdown=True,
        followlinks=False,
        onerror=fail_inventory,
    ):
        current_path = Path(current)
        if any((current_path / name).is_symlink() for name in directories):
            raise OSError("unsafe backup entry")
        for filename in filenames:
            source = current_path / filename
            if source.is_symlink() or not source.is_file():
                raise OSError("unsafe backup entry")
            relative_path = source.relative_to(backup_root).as_posix()
            if files_only and relative_path == ENTITY_REGISTRY_PATH:
                # Home Assistant holds the registry in memory: never written here.
                registry = True
                continue
            validate_restore_content_path(relative_path)
            data, source_mode = _read_regular(source)
            if validator is not None and Path(relative_path).suffix.casefold() in {
                ".yaml",
                ".yml",
            }:
                validator(config_root, relative_path, data)
            target = _assert_no_symlink_path(
                config_root,
                relative_path,
                regular=False,
                missing_parent=True,
            )
            original = _read_regular(target) if target.exists() else None
            mode = original[1] if original is not None else source_mode
            if original is not None and original != (data, mode):
                ensure_writable(target)
            plans.append(
                {
                    "relative_path": relative_path,
                    "target": target,
                    "data": data,
                    "mode": mode,
                    "source_mode": source_mode,
                    "original": original,
                }
            )

    if not plans:
        raise ValueError("Backup contains no restorable files")
    # os.walk order depends on the file system: list and write in name order.
    plans.sort(key=lambda plan: plan["relative_path"])
    return config_root, backup_root, plans, registry


def _digest(content: tuple[bytes, int] | None) -> str | None:
    if content is None:
        return None
    data, mode = content
    return hashlib.sha256(f"{mode:o}:".encode() + data).hexdigest()


def _restore_digests(
    plans: list[dict[str, Any]],
) -> dict[str, tuple[str | None, str | None]]:
    return {
        plan["relative_path"]: (
            _digest((plan["data"], plan["source_mode"])),
            _digest(plan["original"]),
        )
        for plan in plans
    }


def preview_restore(
    hass: Any,
    backup_id: str,
    *,
    validator: Callable[[Path, str, bytes], None] | None = None,
) -> dict[str, Any]:
    """Describe what restoring the files of one copy would do; writes nothing.

    ``digests`` binds a later restore to exactly the bytes read here and is for
    the server only.
    """
    _root, _backup_root, plans, registry = _plan_restore(
        hass, backup_id, validator, True
    )
    return {
        "digests": _restore_digests(plans),
        "entity_names": registry,
        "files": [
            {
                "file": plan["relative_path"],
                "state": (
                    "missing"
                    if plan["original"] is None
                    else "same"
                    if plan["original"] == (plan["data"], plan["mode"])
                    else "different"
                ),
            }
            for plan in plans
        ],
    }


def restore_backup(
    hass: Any,
    backup_id: str,
    *,
    validator: Callable[[Path, str, bytes], None] | None = None,
    files_only: bool = False,
    expected: dict[str, tuple[str | None, str | None]] | None = None,
) -> dict[str, Any]:
    """Restore every file from a named backup directory.

    The current version of each target file is backed up first, because
    restore is also a write path. A copy that also holds the entity registry is
    rejected unless ``files_only`` is set; the registry is then left alone.
    ``expected`` (from ``preview_restore``) stops the restore before any write
    if the copy or a target file changed since the preview.
    """
    config_root, backup_root, plans, _registry = _plan_restore(
        hass, backup_id, validator, files_only
    )
    if expected is not None and _restore_digests(plans) != expected:
        raise RestoreStale("changed since the preview")

    expected_inventory = {plan["relative_path"]: (plan["data"], plan["source_mode"]) for plan in plans}
    if _backup_inventory(backup_root, files_only=files_only) != expected_inventory:
        raise OSError("backup changed")

    # Only after every backup entry, destination and YAML document has passed
    # validation do we allocate and populate the rollback snapshot.
    rollback_backup_id = create_backup_dir(hass)
    for plan in plans:
        rollback_path = None
        if plan["original"] is not None:
            rollback = copy_file_to_backup(
                hass,
                rollback_backup_id,
                plan["relative_path"],
            )
            rollback_path = rollback.backup_relative_path
            copied = read_config_file(hass, rollback_path)
            if copied != plan["original"]:
                raise OSError("rollback snapshot changed")
        plan["rollback_path"] = rollback_path

    changed: list[dict[str, Any]] = []
    folders: list[Path] = []
    write_plans = [plan for plan in plans if plan["original"] != (plan["data"], plan["mode"])]
    several = len(write_plans) > 1
    if several:
        begin_operation(
            hass,
            "restore",
            backup_id,
            {plan["relative_path"]: (plan["data"], plan["mode"]) for plan in write_plans},
        )
    try:
        if _backup_inventory(backup_root, files_only=files_only) != expected_inventory:
            raise OSError("backup changed")
        for plan in plans:
            # Roll back this target even if replace succeeded but fsync or
            # readback verification raises before the write helper returns.
            source = _assert_no_symlink_path(config_root, str((backup_root / plan["relative_path"]).relative_to(config_root)), regular=True)
            if _read_regular(source) != (plan["data"], plan["source_mode"]):
                raise OSError("backup changed")
            _ensure_safe_parent(config_root, plan["relative_path"], folders)
            target = _assert_no_symlink_path(config_root, plan["relative_path"], regular=False)
            current = _read_regular(target) if target.exists() else None
            if current != plan["original"]:
                raise OSError("target changed")
            if current == (plan["data"], plan["mode"]):
                continue
            if current is not None:
                ensure_writable(target)
            changed.append(plan)
            _atomic_write(target, plan["data"], plan["mode"])
            if plan["original"] is None:
                _copy_owner(source, target)
            verified = _read_regular(plan["target"])
            if verified != (plan["data"], plan["mode"]):
                raise OSError("restore verification failed")
    except Exception:
        rollback_failed = False
        for plan in reversed(changed):
            try:
                target = _assert_no_symlink_path(config_root, plan["relative_path"], regular=False)
                current = _read_regular(target) if target.exists() else None
                if current == plan["original"]:
                    continue
                if current != (plan["data"], plan["mode"]):
                    rollback_failed = True
                    continue
                if plan["original"] is None:
                    target.unlink()
                    if target.exists() or target.is_symlink():
                        rollback_failed = True
                else:
                    original_data, original_mode = plan["original"]
                    _atomic_write(target, original_data, original_mode)
                    if _read_regular(target) != plan["original"]:
                        rollback_failed = True
            except Exception:
                rollback_failed = True
        for folder in reversed(folders):
            try:
                folder.rmdir()
            except OSError:
                pass
        if rollback_failed:
            raise RollbackIncomplete(rollback_backup_id, complete=all(plan["original"] is not None for plan in plans))
        raise
    finally:
        if several:
            try:
                end_operation(hass)
            except OSError:
                # Every file is as it should be; the note then says so too.
                pass

    results = [
        {
            "file": plan["relative_path"],
            "restored": True,
            "rollback_backup_path": plan["rollback_path"],
        }
        for plan in plans
    ]

    return {
        "backup_id": backup_id,
        "rollback_backup_id": rollback_backup_id,
        "results": results,
    }
