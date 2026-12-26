import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// Audit 2026-12-04 P2: on a phone (narrow panel) the sidebar can be opened from the panel.
function load() {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'dangerously', url: 'https://ha.local/' });
  dom.window.eval(readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8'));
  return dom;
}
const hass = (language = 'en') => ({ language, user: { id: 'qa-narrow', is_admin: true }, connection: {},
  callWS: async (command) => command.type.endsWith('/targets') ? { targets: [] } : { backups: [] } });

test('narrow sidebar panel shows a menu button that asks HA to open the sidebar', async () => {
  const dom = load();
  try {
    const constants = readFileSync(new URL('../custom_components/ha_encoding_fixer/const.py', import.meta.url), 'utf8');
    const panel = dom.window.document.createElement(constants.match(/CARD_ELEMENT = "([^"]+)"/)[1]);
    dom.window.document.body.append(panel);
    panel.hass = hass();
    assert.equal(panel.shadowRoot.querySelector('[data-action="toggle-menu"]'), null, 'wide layout keeps HA sidebar');
    panel.narrow = true;
    const button = panel.shadowRoot.querySelector('[data-action="toggle-menu"]');
    assert.ok(button, 'narrow layout shows a menu button');
    assert.equal(button.getAttribute('aria-label'), 'Open sidebar');
    let toggles = 0;
    dom.window.document.addEventListener('hass-toggle-menu', () => { toggles += 1; });
    button.click();
    assert.equal(toggles, 1, 'event crosses the shadow root to the HA app');
    panel.hass = hass('pl');
    assert.equal(panel.shadowRoot.querySelector('[data-action="toggle-menu"]').getAttribute('aria-label'), 'Otwórz pasek boczny');
    panel.narrow = false;
    assert.equal(panel.shadowRoot.querySelector('[data-action="toggle-menu"]'), null);
    panel.hass = { ...hass(), user: { id: 'qa-narrow-user', is_admin: false } };
    panel.narrow = true;
    assert.ok(panel.shadowRoot.querySelector('[data-action="toggle-menu"]'), 'non-admin notice keeps navigation');
  } finally { dom.window.close(); }
});

test('dashboard card never renders the panel menu button', () => {
  const dom = load();
  try {
    const card = dom.window.document.createElement('ha-encoding-fixer');
    card.hass = hass();
    card.narrow = true;
    assert.equal(card.shadowRoot.querySelector('[data-action="toggle-menu"]'), null);
  } finally { dom.window.close(); }
});

test('half-width card keeps whole words: narrow container rules and full-text titles', async () => {
  const dom = load();
  try {
    const source = readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8');
    assert.match(source, /@container family-encoding \(width < 300px\)/);
    assert.match(source, /\.target \{ flex-direction:column/);
    const card = dom.window.document.createElement('ha-encoding-fixer');
    card.hass = { ...hass('pl'), callWS: async () => ({ targets: [{ target_id: 'automations', available: true }] }) };
    dom.window.document.body.append(card);
    await new Promise(resolve => setTimeout(resolve, 50));
    const strong = card.shadowRoot.querySelector('.target strong');
    assert.ok(strong, 'target label rendered');
    assert.equal(strong.getAttribute('title'), strong.textContent);
  } finally { dom.window.close(); }
});

test('narrow cards wrap status, labels and actions without clipping at tiny widths', () => {
  const source = readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8');
  const compact = source.split('@container family-encoding (width < 300px)')[1].split('@container family-encoding (width < 120px)')[0];
  const tiny = source.split('@container family-encoding (width < 120px)')[1].split('`; }')[0];
  assert.match(compact, /ha-card \* \{ min-width:0; overflow-wrap:anywhere;/);
  assert.match(compact, /\.shield,\.status-dot,\.lock \{ display:inline-block; white-space:normal; max-width:100%;/);
  assert.match(compact, /\.target strong,\.target small \{[^}]*overflow-wrap:anywhere/);
  assert.doesNotMatch(compact, /\.target strong,\.target small \{[^}]*text-overflow:ellipsis/);
  assert.match(tiny, /\.panel \{ margin:2px; padding:4px;/);
  assert.match(tiny, /\.integration-info \.info-close \{ position:static/);
  assert.doesNotMatch(tiny, /display\s*:\s*none|font-size\s*:/);
  assert.match(source, /:host button,:host select,[^\n]*min-height:44px !important;min-width:44px !important/);
});
