import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// The card on its own checks names with a port of the integration's scanner.
// tests/fixtures/mojibake-parity.json holds the Python answers
// (test_scanner_parity.py keeps it equal to scanner.py).
const SOURCE = readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8');
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/mojibake-parity.json', import.meta.url), 'utf8'));

function detector() {
  const dom = new JSDOM('', { runScripts: 'dangerously', url: 'https://ha.local/' });
  dom.window.console.info = () => {};
  dom.window.eval(SOURCE);
  const mojibake = dom.window.customElements.get('ha-encoding-fixer').mojibake;
  return { dom, mojibake };
}

test('detection matches scanner.detect_mojibake on every shared case', () => {
  const { dom, mojibake } = detector();
  try {
    let detected = 0;
    for (const { input, expected } of FIXTURE.cases) {
      const actual = mojibake.detect(input);
      assert.deepEqual(actual === null ? null : { ...actual }, expected, `input ${JSON.stringify(input)}`);
      if (expected && !expected.uncertain) detected += 1;
    }
    assert.ok(FIXTURE.cases.length > 600 && detected > 300);
  } finally { dom.window.close(); }
});

test('the card changes no correct text, also with no-break spaces', () => {
  const { dom, mojibake } = detector();
  const read = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
  const { words, templates, plain } = read('correct-spacing');
  const spacing = Object.values(words).flat().flatMap((word) => templates.map((text) => text.replaceAll('{w}', word).replaceAll('{a}', plain)));
  try {
    assert.ok(spacing.length > 700);
    for (const text of [...read('correct-texts'), ...spacing]) assert.equal(mojibake.fix(text), text);
  } finally { dom.window.close(); }
});

test('strict UTF-8 decoding rejects what Python rejects', () => {
  const { dom, mojibake } = detector();
  try {
    for (const bytes of [[0xC0, 0x80], [0xE0, 0x80, 0x80], [0xED, 0xA0, 0x80], [0xF4, 0x90, 0x80, 0x80], [0xC3], [0x80], [0xF5, 0x80, 0x80, 0x80]]) {
      assert.equal(mojibake.decodeAt(bytes, 0), null, JSON.stringify(bytes));
    }
    assert.deepEqual([...mojibake.decodeAt([0xEF, 0xBB, 0xBF, 0x41], 0)], [0xFEFF, 3]);
    assert.deepEqual([...mojibake.decodeAt([0xF0, 0x9F, 0x94, 0x92], 0)], [0x1F512, 4]);
  } finally { dom.window.close(); }
});
