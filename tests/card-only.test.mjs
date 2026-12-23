import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// A Dashboard download on its own: the card loads, but Home Assistant has no
// Encoding Fixer integration to answer. The card states that neutrally, sends
// nothing to the integration and shows nothing as an error. Since 6.4.0 it
// offers a read-only check of names (card-only-readonly.test.mjs).
const settle = () => new Promise(resolve => setImmediate(resolve));
const SOURCE = readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8');

function fixture(components, language = 'en', answer = null) {
  const dom = new JSDOM('', { runScripts: 'dangerously', url: 'https://ha.local/' });
  const messages = [];
  dom.window.console.info = (...args) => messages.push(args.join(' '));
  dom.window.eval(SOURCE);
  const calls = [];
  const card = dom.window.document.createElement('ha-encoding-fixer');
  dom.window.document.body.append(card);
  card.setConfig({});
  const connection = {};
  const hass = (list) => ({
    language, user: { id: 'qa-admin', is_admin: true }, connection, config: { components: list },
    callWS: async (command) => {
      calls.push(command.type);
      if (answer) return answer(command);
      if (command.type.endsWith('/targets')) return { targets: [{ target_id: 'packages', available: true }] };
      if (command.type.endsWith('/list_backups')) return { backups: [] };
      throw { code: 'unknown_command' };
    },
  });
  card.hass = hass(components);
  return { dom, card, calls, hass, messages };
}

test('without the integration the card sends no requests until asked and shows one neutral line', async () => {
  const { dom, card, calls } = fixture(['lovelace', 'frontend']);
  try {
    await settle();
    assert.deepEqual(calls, [], 'nothing is sent before the administrator starts the check');
    assert.equal(card._notice, null);
    const root = card.shadowRoot;
    assert.equal(root.querySelectorAll('[data-card-only]').length, 1);
    assert.match(root.querySelector('[data-card-only]').textContent, /Fixing needs the Encoding Fixer integration/);
    assert.equal(root.querySelectorAll('.notice').length, 0, 'no banner or error notice');
    const actions = [...root.querySelectorAll('button[data-action]')].map((button) => button.dataset.action).sort();
    assert.deepEqual(actions, ['close-integration-info', 'dismiss-support', 'local-scan'], 'no preview, apply or restore that would fail');
    assert.doesNotMatch(root.querySelector('[data-card-only]').textContent, /could not|failed|migrat|HACS|README|legacy/i);
    assert.doesNotMatch(root.querySelector('ha-card').textContent, /could not|failed|legacy/i);
    assert.doesNotMatch(root.querySelector('ha-card').textContent, /Settings → Repairs/, 'no pointer to Settings → Repairs');
  } finally { dom.window.close(); }
});

test('the neutral line is translated', async () => {
  const { dom, card } = fixture(['lovelace'], 'pl');
  try {
    await settle();
    assert.match(card.shadowRoot.querySelector('[data-card-only]').textContent, /integracja Encoding Fixer/);
  } finally { dom.window.close(); }
});

test('adding the integration later loads the server state without a page reload', async () => {
  const { dom, card, calls, hass } = fixture(['lovelace']);
  try {
    await settle();
    card.hass = hass(['lovelace', 'ha_encoding_fixer']);
    await settle();
    assert.deepEqual(calls.sort(), ['ha_encoding_fixer/list_backups', 'ha_encoding_fixer/targets']);
    assert.equal(card.shadowRoot.querySelectorAll('[data-card-only]').length, 0);
    assert.equal(card.shadowRoot.querySelector('[data-target="packages"]').checked, true);
  } finally { dom.window.close(); }
});

test('an integration removed without a restart reads as absent, not as an error, and comes back', async () => {
  // After removal Home Assistant still lists the domain until it restarts and
  // answers every request with integration_unavailable.
  let present = false;
  let now = 1_000_000;
  const answer = (command) => {
    if (!present) throw { code: 'integration_unavailable' };
    if (command.type.endsWith('/targets')) return { targets: [{ target_id: 'packages', available: true }] };
    return { backups: [] };
  };
  const { dom, card, calls, hass } = fixture(['lovelace', 'ha_encoding_fixer'], 'en', answer);
  try {
    await settle();
    assert.equal(card.shadowRoot.querySelectorAll('[data-card-only]').length, 1);
    assert.equal(card.shadowRoot.querySelectorAll('.notice').length, 0, 'no error notice');
    assert.equal(card.shadowRoot.querySelectorAll('[data-action="preview"],[data-action="apply"],[data-action="restore"]').length, 0);
    assert.equal(card.shadowRoot.querySelectorAll('[data-integration-info]').length, 0, 'the integration is installed: no move note');
    dom.window.performance.now = () => now;
    card._absentCheckedAt = now;
    const before = calls.length;
    card.hass = hass(['lovelace', 'ha_encoding_fixer']);  // an ordinary state push soon after
    await settle();
    assert.equal(calls.length, before, 'no new requests within the recheck interval');
    present = true;  // the integration is added back
    now += 31_000;
    card.hass = hass(['lovelace', 'ha_encoding_fixer']);
    await settle();
    assert.ok(calls.length > before);
    assert.equal(card.shadowRoot.querySelectorAll('[data-card-only]').length, 0);
    assert.equal(card.shadowRoot.querySelector('[data-target="packages"]').checked, true);
    assert.equal(card._notice, null);
  } finally { dom.window.close(); }
});

test('other failures while loading still show the error and the retry', async () => {
  const { dom, card } = fixture(['lovelace', 'ha_encoding_fixer'], 'en', () => { throw { code: 'request_failed' }; });
  try {
    await settle();
    assert.equal(card._notice?.kind, 'error');
    assert.equal(card.shadowRoot.querySelectorAll('[data-card-only]').length, 0);
    assert.ok([...card.shadowRoot.querySelectorAll('button')].some(b => /Try again/.test(b.textContent)));
  } finally { dom.window.close(); }
});

test('household members see the same administrator notice with or without the integration', async () => {
  const { dom, card } = fixture(['lovelace']);
  try {
    card.hass = { language: 'en', user: { id: 'member', is_admin: false }, connection: {}, config: { components: ['lovelace'] } };
    await settle();
    assert.match(card.shadowRoot.textContent, /Only an administrator can use this/);
    assert.equal(card.shadowRoot.querySelectorAll('[data-card-only]').length, 0);
  } finally { dom.window.close(); }
});

test('the module names its version once per loaded copy, matching the integration', () => {
  const { dom, messages } = fixture(['lovelace']);
  try {
    const constants = readFileSync(new URL('../custom_components/ha_encoding_fixer/const.py', import.meta.url), 'utf8');
    const version = constants.match(/VERSION = "([^"]+)"/)[1];
    assert.deepEqual(messages, [`Encoding Fixer v${version}`]);
    assert.match(SOURCE.split('\n', 1)[0], new RegExp(`ha-encoding-fixer v${version.replaceAll('.', '\\.')}\\b`),
      'the first line carries the version the integration compares');
  } finally { dom.window.close(); }
});
