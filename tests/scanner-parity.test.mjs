import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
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

test('the replacement table equals the integration scanner table, in order', () => {
  const { dom, mojibake } = detector();
  try {
    const table = mojibake.table();
    assert.equal(table.length, FIXTURE.map_count);
    const joined = table.map(([broken, fixed]) => `${broken}\u0000${fixed}\u0001`).join('');
    assert.equal(createHash('sha256').update(Buffer.from(joined, 'utf8')).digest('hex'), FIXTURE.map_sha256);
  } finally { dom.window.close(); }
});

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

test('strict UTF-8 decoding rejects what Python rejects', () => {
  const { dom, mojibake } = detector();
  try {
    for (const bytes of [[0xC0, 0x80], [0xE0, 0x80, 0x80], [0xED, 0xA0, 0x80], [0xF4, 0x90, 0x80, 0x80], [0xC3], [0x80], [0xF5, 0x80, 0x80, 0x80]]) {
      assert.equal(mojibake.decodeUtf8(bytes), null, JSON.stringify(bytes));
    }
    assert.equal(mojibake.decodeUtf8([0xEF, 0xBB, 0xBF, 0x41]), '﻿A', 'a BOM is kept, as in Python');
    assert.equal(mojibake.decodeUtf8([0xF0, 0x9F, 0x94, 0x92]), '🔒');
  } finally { dom.window.close(); }
});
