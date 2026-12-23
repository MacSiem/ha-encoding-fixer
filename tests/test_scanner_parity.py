"""The card's read-only check detects exactly what the integration's scanner does.

`tests/fixtures/mojibake-parity.json` holds inputs with the answers of
`scanner.detect_mojibake`. This test
keeps the fixture equal to the Python scanner; `scanner-parity.test.mjs` runs
the card's port on the same fixture. Regenerate after a scanner change with
`python tests/test_scanner_parity.py --write`.
"""

from __future__ import annotations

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


RANGES = ((0x00A0, 0x0180), (0x2000, 0x2070), (0x2190, 0x2200), (0x2300, 0x2400),
          (0x2500, 0x27C0), (0xFE00, 0xFE10), (0x1F300, 0x1FB00))
POOL = "".join(chr(cp) for start, end in RANGES for cp in range(start, end))


def _windows(text: str, encoding: str) -> str:
    """Decode like Windows does: undefined bytes become C1 controls."""
    out = []
    for byte in text.encode("utf-8"):
        try:
            out.append(bytes([byte]).decode(encoding))
        except UnicodeDecodeError:
            out.append(chr(byte))
    return "".join(out)


def build_cases() -> list[str]:
    cases: list[str] = ["", "plain ascii", "light.kitchen", "﻿BOM name", "AÃ B",
                        "Ã\u0080", "Ä¿ only", "Å\u0081", "Ã alone", "â€™", "â€\u009d",
                        "\\U0001F512 Lock", "\\u0141azienka", "\\uD800 bad", "\\U00110000 too big",
                        "\\U0000005Cu0041", "\\U0000D800", "mixed \\u00e9 and Ã©", "caf\\u00e9 Å›wiat",
                        "Ã´â\x82¬â\x80°Â\xad 1", "l'Ã©tage d'en haut", "'Ã©tage' x", "\"PiÄ™tro\"", "ð\u009f\u0094\u0092",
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
    pool = POOL
    for _ in range(400):
        text = "".join(rng.choice(pool) if rng.random() < 0.6 else rng.choice("abc XYZ-_.") for _ in range(rng.randint(1, 6)))
        encoding = rng.choice(("latin-1", "cp1252", "cp1250", None))
        broken = _break(text, encoding) if encoding else text
        cases.append(broken if broken is not None else text)
    def broken_char() -> str:
        return _windows(rng.choice(pool), rng.choice(("latin-1", "cp1252", "cp1250")))

    for _ in range(300):
        cases.append(rng.choice(("", "a", "A", "„", " ")) + broken_char()
                     + rng.choice(("", " x", "Ã", "a", "Ö", "s ", broken_char())))
    corpus = json.loads((ROOT / "tests" / "fixtures" / "correct-texts.json").read_text(encoding="utf-8"))
    for text in corpus:
        cases.append(text)
        for encoding in ("latin-1", "cp1252", "cp1250"):
            once = _windows(text, encoding)
            cases += [once, _windows(once, encoding), text[: len(text) // 2] + _windows(text[len(text) // 2 :], encoding)]
    for text in spacing_texts():
        cases += [text, _windows(text, rng.choice(("latin-1", "cp1252", "cp1250")))]
    return list(dict.fromkeys(cases))


def spacing_texts() -> list[str]:
    """Correct French, Romanian, Portuguese, Czech and Polish with no-break spaces."""
    data = json.loads((ROOT / "tests" / "fixtures" / "correct-spacing.json").read_text(encoding="utf-8"))
    return [
        template.format(w=word, a=data["plain"])
        for words in data["words"].values()
        for word in words
        for template in data["templates"]
    ]


def build_fixture() -> dict:
    return {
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

    def test_no_break_space_in_correct_text_is_no_evidence(self) -> None:
        texts = spacing_texts()
        self.assertGreater(len(texts), 700)
        for text in texts:
            for key in ("name: {}", "- alias: '{}'"):
                line = key.format(text)
                with self.subTest(text=text, line=line):
                    self.assertEqual(scanner.fix_mojibake(text), text)
                    self.assertEqual(scanner.fix_mojibake(line, yaml_line=True), line)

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
