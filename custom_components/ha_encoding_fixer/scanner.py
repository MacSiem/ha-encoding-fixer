"""Pure scanning and mojibake repair helpers for HA Encoding Fixer."""

from __future__ import annotations

import hashlib
import os
import re
import secrets
import stat
from pathlib import Path
from typing import Any
from urllib.parse import unquote

try:
    from .const import BACKUP_DIR_NAME
except ImportError:  # pragma: no cover - direct pure-test import
    BACKUP_DIR_NAME = "ha_encoding_fixer_backups"

CONFIG_EXTENSIONS = {".yaml", ".yml"}
EXCLUDED_DIRS = {
    ".git",
    "__pycache__",
    BACKUP_DIR_NAME,
    "deps",
    "tts",
}
MAX_SCAN_BYTES = 2_000_000
TARGET_CATALOG = {
    "configuration": "configuration.yaml",
    "automations": "automations.yaml",
    "scripts": "scripts.yaml",
    "scenes": "scenes.yaml",
    "packages": "packages",
}
DEFAULT_TARGET_IDS = tuple(TARGET_CATALOG)

_SUSPICIOUS_RE = re.compile(r"[\u00C3\u00C4\u00C5][\u0080-\u00BF]")
_ESCAPE_RE = re.compile(r"\\+(?:U([0-9A-Fa-f]{8})|u([0-9A-Fa-f]{4}))")
_SAFE_TEXT_KEY_RE = re.compile(
    r"^\s*(?:-\s*)?(?:name|friendly_name|alias|title|description|message|label|emoji)\s*:",
    re.IGNORECASE,
)


_ENCODINGS = ("latin-1", "cp1252", "cp1250")


def _byte_table(encoding: str) -> dict[str, int]:
    """Map a character to the byte (0x80-0xFF) it was decoded from.

    Bytes a Windows code page leaves undefined are read as the C1 control of
    the same number, as Windows and browsers do.
    """
    table: dict[str, int] = {}
    for byte in range(0x80, 0x100):
        try:
            char = bytes([byte]).decode(encoding)
        except UnicodeDecodeError:
            char = chr(byte)
        table[char] = byte
    return table


_TABLES = {encoding: _byte_table(encoding) for encoding in _ENCODINGS}
# The start of any broken character in any of the code pages. Most text has
# none and needs no closer look.
_PAIR_RE = re.compile(
    "[{}][{}]".format(
        *(
            "".join(
                re.escape(char)
                for char in sorted(
                    {c for table in _TABLES.values() for c in table if table[c] in span}
                )
            )
            for span in (range(0xC2, 0xF5), range(0x80, 0xC0))
        )
    )
)

# Characters that correct text also puts right after a letter: closing quotes,
# dashes, an ellipsis, guillemets, a no-break space, signs and exponents.
_TYPOGRAPHIC = frozenset(
    "\u201c\u201d\u2018\u2019\u2026\u2013\u2014\u2122\u2039\u203a"
    "\u00ab\u00bb\u00a0\u00ae\u00a9\u00b0\u00b7\u2022\u00b9\u00b2\u00b3"
)
# Behind these only a lower-case letter tells a broken character from a range
# ("A–Ö"), an apostrophe or a unit.
_EXPONENTS = frozenset("\u00b9\u00b2\u00b3")
_JOINERS = frozenset("\u2013\u2014\u2019\u00a0")
_OPENERS = frozenset(
    "\u201e\u201c\u2018\u201a\u00ab\u2039\u00a0\"'(["
)
_LEADS_2 = frozenset(range(0xC2, 0xC6))
# Upper-case letters that start most broken characters.
_BROKEN_LEADS = "\u00c3\u00c2\u00c4\u00c5\u0139\u0102"
_CUT_OFF_RE = re.compile(
    rf"[{_BROKEN_LEADS}]|\u00e2[\u20ac\u201e\u2020\u2021\u2026\u2013\u201d]|\u00f0\u0178|\u0111\u017a"
)
_C1_RE = re.compile(r"[\u0080-\u009f]")


def _is_upper(char: str) -> bool:
    return char != "" and char.lower() != char


def _is_lower(char: str) -> bool:
    return char != "" and char.lower() == char and char.upper() != char


def _is_letter(char: str) -> bool:
    return char != "" and (char.lower() != char or char.upper() != char)


def _decode_at(data: list[int], index: int) -> tuple[int, int] | None:
    """Decode one strict multi-byte UTF-8 character: (code point, length)."""
    lead = data[index]
    low, high = 0x80, 0xBF
    if 0xC2 <= lead <= 0xDF:
        size, codepoint = 2, lead & 0x1F
    elif 0xE0 <= lead <= 0xEF:
        size, codepoint = 3, lead & 0x0F
        if lead == 0xE0:
            low = 0xA0
        elif lead == 0xED:
            high = 0x9F
    elif lead == 0xF0:
        size, codepoint, low = 4, 0, 0x90
    else:
        return None
    if index + size > len(data):
        return None
    for position in range(index + 1, index + size):
        byte = data[position]
        if not low <= byte <= high:
            return None
        low, high = 0x80, 0xBF
        codepoint = codepoint << 6 | byte & 0x3F
    return codepoint, size


def _is_certain(
    value: str, data: list[int], start: int, size: int, before: str
) -> bool:
    """Whether a sequence can only be broken text, not correct writing.

    Correct text can hold the same characters: a quoted German letter, a
    Swedish range from one letter to another, a Slovak word in capitals, French
    guillemets after an accented letter. Those are never evidence. ``before``
    is the character in front of the sequence, already repaired.
    """
    lead = data[start]
    if lead in (0xE2, 0xF0):
        return True
    end = start + size
    tail = value[start + 1 : end]
    if size == 3:
        return any(not _is_letter(char) and char not in _TYPOGRAPHIC for char in tail)
    if _is_lower(before):
        return True
    first = value[start]
    after = value[end] if end < len(value) else ""
    following = None
    if after and data[end] >= 0xC2 and (following := _decode_at(data, end)):
        after = chr(following[0])
    if _is_letter(tail):
        if _is_lower(tail) or first not in "\u00c4\u0139":
            # Accented capitals of other languages do precede such letters.
            return lead in _LEADS_2
        return _is_lower(after)
    if tail not in _TYPOGRAPHIC or tail in _EXPONENTS and first != "\u00c5":
        return True
    if tail in _JOINERS and first not in "\u00c3\u0102":
        if _is_lower(after) and not (tail == "\u2019" and after == "s"):
            return True
    elif _is_letter(after):
        return True
    if first in "\u00c3\u0102":
        if tail == "\u2026" and following and data[end] == 0xE2:
            # The next broken character follows at once.
            return True
        return not _is_upper(before) and before not in _OPENERS
    if first == "\u00c2":
        if before in _OPENERS:
            return False
        return tail in "\u00a0\u00b0" or not _is_upper(before)
    return False


def _decode_pass(value: str, encoding: str) -> tuple[str, int, bool] | None:
    """Undo one wrong decoding of the broken parts of a value.

    Returns the text, the number of repaired characters and whether they were
    everything outside ASCII; ``None`` when that is not safe to say.
    """
    table = _TABLES[encoding]
    data = [ord(char) if char < "\x80" else table.get(char, -1) for char in value]
    parts: list[str] = []
    repaired = 0
    complete = True
    certain = 0
    doubtful = False
    scripts = 0  # characters outside Latin text and symbols
    single = 0  # those of two bytes
    index = 0
    while index < len(value):
        if value[index] < "\x80":
            parts.append(value[index])
            index += 1
            continue
        decoded = _decode_at(data, index) if data[index] >= 0xC2 else None
        if decoded is None:
            if value[index] in _BROKEN_LEADS:
                # Half of a broken character, or a correct letter among broken
                # ones: the original cannot be told exactly.
                return None
            parts.append(value[index])
            complete = False
            index += 1
            continue
        codepoint, size = decoded
        lead = data[index]
        if codepoint in (0x2028, 0x2029) or codepoint & 0xFFFE in (0xFFFC, 0xFFFE):
            # Lost characters, and line breaks that YAML would act on.
            return None
        if size == 2 and lead not in _LEADS_2 and chr(codepoint) in table:
            # Marks such as "\u02c6" and "\u02dd": text broken twice.
            pass
        elif size == 2 and lead not in _LEADS_2:
            # Greek and Cyrillic; other two-byte scripts look like ordinary
            # capitals of Central European languages.
            if not 0x370 <= codepoint <= 0x45F:
                return None
            scripts += 1
            single += 1
        elif size == 3 and lead not in (0xE2, 0xEF):
            scripts += 1
        if _is_certain(value, data, index, size, parts[-1] if parts else ""):
            certain += 1
        elif lead in (0xC3, 0xC4, 0xC5):
            doubtful = True
        parts.append(chr(codepoint))
        repaired += 1
        index += size
    if not certain or doubtful:
        return None
    if not complete and (scripts or certain < repaired):
        return None
    if single == scripts == 1:
        # One Greek or Cyrillic letter is no evidence.
        return None
    return "".join(parts), repaired, complete


def _is_leftover(value: str, *, repaired: bool = False) -> bool:
    """Whether a value still holds broken or lost characters.

    After a repair even a doubtful remainder counts: the repair would have
    stopped halfway.
    """
    if _C1_RE.search(value) or "\ufffd" in value:
        return True
    for match in _CUT_OFF_RE.finditer(value):
        if len(match.group()) == 2 or (
            match.start() and _is_lower(value[match.start() - 1])
        ):
            return True
    if not _PAIR_RE.search(value):
        return False
    for table in _TABLES.values():
        data = [table.get(char, 0) for char in value]
        for index, byte in enumerate(data):
            if byte >= 0xC2 and (decoded := _decode_at(data, index)) is not None:
                if repaired or _is_certain(
                    value, data, index, decoded[1], value[index - 1] if index else ""
                ):
                    return True
    return False


def _repair_encoding(value: str) -> tuple[str, str] | None:
    """Return the exact original text and the method, or ``None``.

    A repair is all or nothing: when any part would stay broken, or could just
    as well be correct text, the value is left as it is.
    """
    if value.isascii() or "\ufffd" in value or not _PAIR_RE.search(value):
        return None
    text = value
    method = "pattern-replace"
    for step in range(4):
        best: tuple[str, int, bool] | None = None
        for encoding in _ENCODINGS:
            result = _decode_pass(text, encoding)
            if result is not None and (best is None or result[1] > best[1]):
                best = result
                if step == 0:
                    method = f"{encoding}-roundtrip" if result[2] else "pattern-replace"
        if best is None:
            break
        text = best[0]
    if text == value or _is_leftover(text, repaired=True):
        return None
    return text, method


def _decode_python_escapes(value: str, *, yaml_line: bool = False) -> str:
    """Decode literal ``\\uXXXX`` escapes, all of them or none.

    In a YAML line an escape is left alone where it is already correct (a
    double-quoted scalar, a template) and where the character it stands for
    could change the meaning of the line.
    """
    if "\\" not in value:
        return value
    if yaml_line and (
        re.match(r'[^:]*:\s*"', value) or "{{" in value or "{%" in value
    ):
        return value
    safe = True

    def decode(match: re.Match[str]) -> str:
        nonlocal safe
        codepoint = int(match.group(1) or match.group(2), 16)
        slashes = len(match.group(0)) - (9 if match.group(1) else 5)
        if (
            slashes != 1
            or codepoint > 0x10FFFF
            or codepoint < 0x20
            or codepoint == 0x5C
            or 0x7F <= codepoint < 0xA0
            or 0x2028 <= codepoint <= 0x202E
            or 0x2066 <= codepoint <= 0x2069
            or 0xD800 <= codepoint <= 0xDFFF
            or codepoint in (0xFEFF, 0xFFFD)
            or codepoint & 0xFFFE == 0xFFFE
            or yaml_line and codepoint < 0x80 and not chr(codepoint).isalnum()
        ):
            safe = False
            return match.group(0)
        return chr(codepoint)

    fixed = _ESCAPE_RE.sub(decode, value)
    return fixed if safe else value


def _repair(value: str, *, yaml_line: bool = False) -> tuple[str, str]:
    repaired = _repair_encoding(value)
    text, method = repaired or (value, "pattern-replace")
    if repaired is None and _is_leftover(value):
        return value, method
    return _decode_python_escapes(text, yaml_line=yaml_line), method


def fix_mojibake(value: str, *, yaml_line: bool = False) -> str:
    """Return the exact original text, or the value unchanged."""
    if not value or not isinstance(value, str):
        return value
    return _repair(value, yaml_line=yaml_line)[0]


def detect_mojibake(value: str) -> dict[str, Any] | None:
    """Detect mojibake and return the fixed value when confident."""
    if not value or not isinstance(value, str):
        return None
    fixed, method = _repair(value)
    if fixed != value:
        return {
            "original": value,
            "fixed": fixed,
            "method": method,
            "uncertain": False,
        }

    if _SUSPICIOUS_RE.search(value):
        return {
            "original": value,
            "fixed": value,
            "method": "suspicious",
            "uncertain": True,
        }
    return None


# Only these end a line. ``str.splitlines`` would also cut at U+0085, which is
# the second half of a broken character.
_LINE_RE = re.compile(r"[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+")


def _split_lines(text: str) -> list[str]:
    return _LINE_RE.findall(text)


def _split_line_ending(line: str) -> tuple[str, str]:
    if line.endswith("\r\n"):
        return line[:-2], "\r\n"
    if line.endswith("\n") or line.endswith("\r"):
        return line[:-1], line[-1]
    return line, ""


def build_file_changes(
    relative_path: str, text: str
) -> tuple[str, list[dict[str, Any]]]:
    """Build a fixed text copy and line-level changes without writing."""
    fixed_lines: list[str] = []
    changes: list[dict[str, Any]] = []

    lines = _split_lines(text) or [text]
    for index, line in enumerate(lines, start=1):
        body, ending = _split_line_ending(line)
        fixed_body = body
        if index == 1 and fixed_body.startswith("\ufeff"):
            fixed_body = fixed_body.lstrip("\ufeff")
        # Never rewrite arbitrary YAML values (tokens, URLs, IDs, selectors,
        # templates, etc.). Only explicit human-facing text fields are
        # eligible; a leading BOM is handled independently.
        if _SAFE_TEXT_KEY_RE.match(fixed_body):
            fixed_body = fix_mojibake(fixed_body, yaml_line=True)
        fixed_lines.append(fixed_body + ending)
        if fixed_body != body:
            changes.append(
                {
                    "type": "file",
                    "file": relative_path,
                    "line": index,
                    "before": body,
                    "after": fixed_body,
                }
            )

    return "".join(fixed_lines), changes


def _change_key(change: dict[str, Any]) -> tuple[Any, ...]:
    return (
        change.get("type"),
        change.get("file"),
        change.get("line"),
        change.get("before"),
        change.get("after"),
    )


def apply_selected_file_changes(
    text: str, selected_changes: list[dict[str, Any]]
) -> tuple[str, list[dict[str, Any]]]:
    """Apply exact line changes from a prior dry-run to current text."""
    selected_by_line = {
        int(change["line"]): change
        for change in selected_changes
        if change.get("type") == "file"
    }
    fixed_lines: list[str] = []
    applied: list[dict[str, Any]] = []

    for index, line in enumerate(_split_lines(text), start=1):
        body, ending = _split_line_ending(line)
        selected = selected_by_line.get(index)
        if selected and body == selected.get("before"):
            fixed_lines.append(str(selected["after"]) + ending)
            applied.append(selected)
        else:
            fixed_lines.append(line)

    return "".join(fixed_lines), applied


def _validate_target_ids(target_ids: list[str] | tuple[str, ...] | None) -> list[str]:
    requested = list(target_ids or DEFAULT_TARGET_IDS)
    if not requested or len(requested) > len(TARGET_CATALOG):
        raise ValueError("invalid target selection")
    clean: list[str] = []
    for target_id in requested:
        if not isinstance(target_id, str) or target_id not in TARGET_CATALOG:
            raise ValueError("unknown target id")
        if target_id not in clean:
            clean.append(target_id)
    return clean


def _safe_relative_path(value: str) -> str:
    """Validate an internal catalog path without accepting encoded traversal."""
    if not isinstance(value, str) or not value or "\x00" in value:
        raise ValueError("invalid path")
    decoded = unquote(value)
    if decoded != value or "\\" in value or re.match(r"^[A-Za-z]:", value):
        raise ValueError("invalid path")
    path = Path(value)
    if path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise ValueError("invalid path")
    if any(part in EXCLUDED_DIRS for part in path.parts):
        raise ValueError("excluded path")
    # A name that is not valid UTF-8 cannot be reported or backed up.
    value.encode("utf-8")
    if path.name.casefold() == "secrets.yaml":
        raise ValueError("excluded path")
    return path.as_posix()


def _assert_regular_under_root(config_root: Path, relative_path: str) -> Path:
    """Resolve a regular file while rejecting every symlink component."""
    root = config_root.resolve(strict=True)
    current = root
    for part in Path(_safe_relative_path(relative_path)).parts:
        current = current / part
        info = current.lstat()
        if stat.S_ISLNK(info.st_mode):
            raise OSError("symlink targets are not allowed")
    resolved = current.resolve(strict=True)
    if resolved != root and root not in resolved.parents:
        raise OSError("target escapes config root")
    info = resolved.stat()
    if not stat.S_ISREG(info.st_mode):
        raise OSError("target is not a regular file")
    if info.st_size > MAX_SCAN_BYTES:
        raise OSError("target exceeds size limit")
    return resolved


def read_regular_bytes(config_root: Path, relative_path: str) -> bytes:
    """Read one catalog file without following a final symlink."""
    target = _assert_regular_under_root(config_root, relative_path)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(target, flags)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SCAN_BYTES:
            raise OSError("unsafe target")
        chunks: list[bytes] = []
        remaining = MAX_SCAN_BYTES + 1
        while remaining:
            chunk = os.read(descriptor, min(65_536, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        raw = b"".join(chunks)
        if len(raw) > MAX_SCAN_BYTES:
            raise OSError("target exceeds size limit")
        return raw
    finally:
        os.close(descriptor)


def _inventory_config_files(
    config_root: Path,
    target_ids: list[str] | tuple[str, ...] | None = None,
) -> tuple[list[str], set[str]]:
    """Collect files and skipped logical targets in a single traversal."""
    root = config_root.resolve(strict=True)
    files: list[str] = []
    skipped: set[str] = set()
    for target_id in _validate_target_ids(target_ids):
        relative = TARGET_CATALOG[target_id]
        candidate = root / relative
        if target_id != "packages":
            try:
                _assert_regular_under_root(root, relative)
                files.append(relative)
            except OSError:
                skipped.add(target_id)
            continue
        if candidate.is_symlink() or not candidate.is_dir():
            skipped.add(target_id)
            continue
        def failed(_error: OSError) -> None:
            skipped.add(target_id)
        for directory, directories, filenames in os.walk(
            candidate, topdown=True, followlinks=False, onerror=failed
        ):
            directory_path = Path(directory)
            for name in directories:
                if name not in EXCLUDED_DIRS and (directory_path / name).is_symlink():
                    skipped.add(target_id)
            directories[:] = [
                name for name in directories
                if name not in EXCLUDED_DIRS and not (directory_path / name).is_symlink()
            ]
            for filename in filenames:
                path = directory_path / filename
                if path.suffix.lower() not in CONFIG_EXTENSIONS or filename.casefold() == "secrets.yaml":
                    continue
                if path.is_symlink():
                    skipped.add(target_id)
                    continue
                relative_path = path.relative_to(root).as_posix()
                try:
                    _assert_regular_under_root(root, relative_path)
                except (OSError, ValueError):
                    # One file with an unusual name does not stop the scan.
                    skipped.add(target_id)
                    continue
                files.append(relative_path)
    return sorted(set(files)), skipped


def iter_config_files(
    config_root: Path,
    target_ids: list[str] | tuple[str, ...] | None = None,
) -> list[str]:
    """Return only regular, allowlisted YAML files without following links."""
    files, _ = _inventory_config_files(config_root, target_ids)
    return files


def _target_id(relative_path: str) -> str:
    if relative_path.startswith("packages/"):
        return "packages"
    for target_id, catalog_path in TARGET_CATALOG.items():
        if relative_path == catalog_path:
            return target_id
    raise ValueError("file is not in catalog")


def target_id_for_path(relative_path: str) -> str:
    """Return the catalog target that owns an allowlisted relative path."""
    return _target_id(relative_path)


def _public_file_ref(relative_path: str) -> str:
    """Return only the logical target; never a path-derived identifier."""
    return _target_id(relative_path)


def redact_change(change: dict[str, Any]) -> dict[str, Any]:
    """Return an opaque finding without content-derived public hashes."""
    return {
        "change_id": secrets.token_urlsafe(24),
        "target_id": _target_id(str(change["file"])),
        "file_ref": _public_file_ref(str(change["file"])),
        "line": int(change.get("line") or 0),
        "kind": str(change.get("kind") or "mojibake"),
    }


def scan_config_files(
    config_root: Path,
    target_ids: list[str] | tuple[str, ...] | None = None,
    *,
    include_sensitive: bool = False,
) -> dict[str, Any]:
    """Scan allowlisted YAML targets and redact returned line contents by default."""
    changes: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    scanned_files = 0

    source_hashes: dict[str, str] = {}
    files, omitted = _inventory_config_files(config_root, target_ids)
    present = {_target_id(path) for path in files}
    skipped_targets = [target for target in _validate_target_ids(target_ids) if target not in present or target in omitted]
    for relative_path in files:
        scanned_files += 1
        try:
            raw = read_regular_bytes(config_root, relative_path)
            if b"\x00" in raw:
                errors.append(
                    {
                        "target_id": _target_id(relative_path),
                        "file_ref": _public_file_ref(relative_path),
                        "error": "binary_file",
                    }
                )
                continue
            text = raw.decode("utf-8")
            source_hashes[relative_path] = hashlib.sha256(raw).hexdigest()
        except UnicodeDecodeError:
            errors.append(
                {
                    "target_id": _target_id(relative_path),
                    "file_ref": _public_file_ref(relative_path),
                    "error": "invalid_utf8",
                }
            )
            continue
        except OSError:
            errors.append(
                {
                    "target_id": _target_id(relative_path),
                    "file_ref": _public_file_ref(relative_path),
                    "error": "unsafe_or_unavailable",
                }
            )
            continue

        _, file_changes = build_file_changes(relative_path, text)
        for change in file_changes:
            change["kind"] = (
                "bom" if int(change.get("line") or 0) == 1
                and str(change.get("before") or "").startswith("\ufeff")
                else "mojibake"
            )
        changes.extend(
            file_changes
            if include_sensitive
            else [redact_change(change) for change in file_changes]
        )

    return {
        "scanned_files": scanned_files,
        "changes": changes,
        "errors": errors,
        "source_hashes": source_hashes if include_sensitive else {},
        "completeness": "partial" if errors or skipped_targets else "complete",
        "skipped_targets": skipped_targets,
    }


def filter_changes(
    current_changes: list[dict[str, Any]],
    selected_changes: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """Filter current changes to exact prior dry-run items if provided."""
    if selected_changes is None:
        return current_changes
    selected = {_change_key(change) for change in selected_changes}
    return [change for change in current_changes if _change_key(change) in selected]
