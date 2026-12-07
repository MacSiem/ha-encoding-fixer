"""The card's read-only check detects exactly what the integration's scanner does.

`tests/fixtures/mojibake-parity.json` holds inputs with the answers of
`scanner.detect_mojibake`, plus a digest of the replacement table. This test
keeps the fixture equal to the Python scanner; `scanner-parity.test.mjs` runs
the card's port on the same fixture. Regenerate after a scanner change with
`python tests/test_scanner_parity.py --write`.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import random
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "fixtures" / "mojibake-parity.json"
CARD = ROOT / "custom_components" / "ha_encoding_fixer" / "www" / "ha-encoding-fixer-card.js"


def _scanner():
    spec = importlib.util.spec_from_file_location(
        "ha_encoding_fixer_scanner_parity", ROOT / "custom_components/ha_encoding_fixer/scanner.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


scanner = _scanner()

BASE = [
    "Łazienka", "Kuchnia – światło", "Sypialnia 🛏️", "Temperatura °C", "Garaż",
    "Größe", "Café", "naïve", "„Cytat”", "Czekam…", "€ 5", "Zażółć gęślą jaźń",
    "→ status", "✓ ok", "⚡ Energia", "Привет", "ΑΒΓ", "ąęśćżźńół ĄĘŚĆŻŹŃÓŁ",
    "🔒 Zamek", "💡 Lampa", "🏠 Dom", "Wilgotność %", "Señal", "Ærø", "©®™",
    "‘single’ “double”", "Pokój dziecięcy", "Ściemniacz ▲▼", "±½¾", "Žluťoučký kůň",
]


def _break(text: str, encoding: str) -> str | None:
    try:
        return text.encode("utf-8").decode(encoding)
    except UnicodeDecodeError:
        return None


def build_cases() -> list[str]:
    cases: list[str] = ["", "plain ascii", "light.kitchen", "﻿BOM name", "AÃ B",
                        "Ã\u0080", "Ä¿ only", "Å\u0081", "Ã alone", "â€™", "â€\u009d",
                        "\\U0001F512 Lock", "\\u0141azienka", "\\uD800 bad", "\\U00110000 too big",
                        "\\U0000005Cu0041", "\\U0000D800", "mixed \\u00e9 and Ã©", "ð\u009f\u0094\u0092",
                        "Ä\u0085", "Å\u0081Ä\u0085ka", "đź”’ zamek", "Ĺ‚azienka", "�", "Ÿ"]
    for text in BASE:
        cases.append(text)
        for encoding in ("latin-1", "cp1252", "cp1250"):
            once = _break(text, encoding)
            if once is None:
                continue
            cases.append(once)
            cases.append(f"Salon {once} 2")
            twice = _break(once, encoding) if all(ord(c) < 0x110000 for c in once) else None
            if twice is not None:
                cases.append(twice)
    rng = random.Random(640)
    pool = scanner._characters_to_map()
    for _ in range(400):
        text = "".join(rng.choice(pool) if rng.random() < 0.6 else rng.choice("abc XYZ-_.") for _ in range(rng.randint(1, 6)))
        encoding = rng.choice(("latin-1", "cp1252", "cp1250", None))
        broken = _break(text, encoding) if encoding else text
        cases.append(broken if broken is not None else text)
    keys = list(scanner.MOJIBAKE_MAP)
    for _ in range(150):
        cases.append(rng.choice(keys) + rng.choice(("", " x", "Ã", rng.choice(keys))))
    return list(dict.fromkeys(cases))


def map_digest() -> str:
    joined = "".join(f"{broken}\x00{fixed}\x01" for broken, fixed in scanner.MOJIBAKE_MAP.items())
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def build_fixture() -> dict:
    return {
        "map_count": len(scanner.MOJIBAKE_MAP),
        "map_sha256": map_digest(),
        "cases": [{"input": text, "expected": scanner.detect_mojibake(text)} for text in build_cases()],
    }


def _card_table(name: str) -> list[int]:
    source = CARD.read_text(encoding="utf-8")
    match = re.search(rf"const {name} = \[([^\]]+)\];", source)
    assert match, name
    return [int(item, 16) if item.strip() != "0" else 0 for item in match.group(1).split(",")]


class ScannerParityFixture(unittest.TestCase):
    def test_fixture_matches_python_scanner(self) -> None:
        committed = json.loads(FIXTURE.read_text(encoding="utf-8"))
        self.assertEqual(committed, json.loads(json.dumps(build_fixture())))
        self.assertGreater(len(committed["cases"]), 600)
        detected = [case for case in committed["cases"] if case["expected"] and not case["expected"]["uncertain"]]
        self.assertGreater(len(detected), 300)

    def test_card_codepages_equal_python_codecs(self) -> None:
        for name, encoding in (("CP1252_HIGH", "cp1252"), ("CP1250_HIGH", "cp1250")):
            expected = []
            for byte in range(0x80, 0x100):
                try:
                    expected.append(ord(bytes([byte]).decode(encoding)))
                except UnicodeDecodeError:
                    expected.append(0)
            with self.subTest(table=name):
                self.assertEqual(_card_table(name), expected)


if __name__ == "__main__" and "--write" in sys.argv:
    FIXTURE.write_text(json.dumps(build_fixture(), ensure_ascii=True, indent=0) + "\n", encoding="utf-8")
    print("written", FIXTURE)
