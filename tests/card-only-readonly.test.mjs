import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// 6.4.0 (W4): the card on its own (no integration) checks names read-only and
// tells administrators once that the integration is available in HACS.
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
const SOURCE = readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8');
const SHIPPED = readFileSync(new URL('../custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js', import.meta.url), 'utf8');
const FLAG_ON = 'const INTEGRATION_AVAILABLE = true;';
const READS = ['config/entity_registry/list', 'config/device_registry/list', 'config/area_registry/list',
  'lovelace/resources', 'lovelace/dashboards/list', 'lovelace/config'];
const WRITE = /\/(update|create|delete|remove)\b|call_service|check_config|shell_command|execute_script|fire_event|config_entries\/flow/;
const broken = (text) => Buffer.from(text, 'utf8').toString('latin1');
// How the "before" column shows invisible control characters (display only).
const shown = (text) => text.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function registries(overrides = {}) {
  return {
    'config/entity_registry/list': [
      { entity_id: 'sensor.pokoj', name: broken('Pokój'), original_name: null },
      { entity_id: 'sensor.temp', name: null, original_name: broken('Temperatura °C') },
      { entity_id: 'light.clean', name: 'Kuchnia', original_name: 'Kitchen' },
    ],
    'config/device_registry/list': [
      { id: 'd1', manufacturer: 'Acme', model: 'M1', name: 'Motion', name_by_user: broken('Czujnik – hol') },
      { id: 'd2', name: 'Clean device', name_by_user: null },
    ],
    'config/area_registry/list': [{ area_id: 'lazienka', name: broken('Łazienka') }, { area_id: 'hall', name: 'Hall' }],
    'lovelace/resources': [{ id: 'r1', type: 'module', url: '﻿/local/x.js' }, { id: 'r2', type: 'module', url: '/local/ok.js' }],
    'lovelace/dashboards/list': [{ url_path: 'dom', mode: 'storage', title: 'Dom' }, { url_path: 'yaml-one', mode: 'yaml', title: 'Y' }],
    'lovelace/config': (command) => {
      if (!command.url_path) throw { code: 'config_not_found' };
      if (command.url_path !== 'dom') throw { code: 'unexpected_dashboard' };
      return { views: [{ path: 'parter', title: broken('Parter – salon'), cards: [
        { type: 'entities', title: broken('Światła'), entities: [{ entity: 'light.x', name: broken('Lampa ✓') }, 'light.y'] },
      ] }] };
    },
    ...overrides,
  };
}

function setup({ components = ['lovelace'], admin = true, language = 'en', flag = true, data = registries(), existing = [], storage = {}, dom: shared } = {}) {
  const dom = shared || new JSDOM('', { runScripts: 'dangerously', url: 'https://ha.local/' });
  if (!shared) {
    for (const [key, value] of Object.entries(storage)) dom.window.localStorage.setItem(key, value);
    dom.window.console.info = () => {};
    dom.window.console.debug = () => {};
    const source = flag ? SOURCE : SOURCE.replace(FLAG_ON, 'const INTEGRATION_AVAILABLE = false;');
    assert.notEqual(source.includes(FLAG_ON), !flag);
    dom.window.eval(source);
  }
  const ws = [];
  const services = [];
  const card = dom.window.document.createElement('ha-encoding-fixer');
  dom.window.document.body.append(card);
  card.setConfig({});
  const hass = {
    language, user: { id: admin ? 'qa-admin' : 'qa-member', is_admin: admin }, connection: {}, config: { components },
    callWS: async (command) => {
      ws.push(command);
      if (command.type === 'persistent_notification/get') return existing;
      if (command.type.startsWith('ha_encoding_fixer/')) {
        if (command.type.endsWith('/targets')) return { targets: [{ target_id: 'packages', available: true }] };
        return { backups: [] };
      }
      const answer = data[command.type];
      if (answer === undefined) throw { code: 'unknown_command' };
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer(command) : answer;
    },
    callService: async (domain, service, payload) => {
      services.push({ domain, service, payload });
      if (domain === 'persistent_notification' && service === 'create') existing = [...existing, { notification_id: payload.notification_id }];
    },
  };
  card.hass = hass;
  return { dom, card, ws, services, hass };
}

const types = (ws) => ws.map((command) => command.type);

test('the check reads only Home Assistant registries and dashboards, and writes nothing', async () => {
  const { dom, card, ws, services } = setup({ storage: { 'ha-encoding-fixer-integration-notified': '6.4' } });
  try {
    await settle();
    assert.deepEqual(ws, [], 'nothing is read before the administrator asks');
    card.shadowRoot.querySelector('[data-action="local-scan"]').click();
    await settle();
    assert.deepEqual(services, [], 'no service call');
    assert.ok(types(ws).every((type) => READS.includes(type)), types(ws).join(', '));
    assert.ok(types(ws).every((type) => !WRITE.test(type)));
    assert.deepEqual([...new Set(types(ws))].sort(), [...READS].sort());
    const configs = ws.filter((command) => command.type === 'lovelace/config').map((command) => command.url_path ?? null);
    assert.deepEqual(configs, [null, 'dom'], 'the default dashboard and storage dashboards only');
    const root = card.shadowRoot;
    assert.match(root.querySelector('[data-local-count]').textContent, /Findings: 8/);
    const rows = [...root.querySelectorAll('[data-local-finding]')].map((row) => [
      row.querySelector('strong').textContent, row.querySelector('.before').textContent, row.querySelector('.after').textContent]);
    assert.deepEqual(rows, [
      ['Entity name', shown(broken('Pokój')), 'Pokój'],
      ['Entity name from its integration', shown(broken('Temperatura °C')), 'Temperatura °C'],
      ['Device name', shown(broken('Czujnik – hol')), 'Czujnik – hol'],
      ['Area name', shown(broken('Łazienka')), 'Łazienka'],
      ['Dashboard resource', '﻿/local/x.js', '/local/x.js'],
      ['Dashboard text', shown(broken('Parter – salon')), 'Parter – salon'],
      ['Dashboard text', shown(broken('Światła')), 'Światła'],
      ['Dashboard text', shown(broken('Lampa ✓')), 'Lampa ✓'],
    ]);
    assert.equal(root.querySelectorAll('[data-action="apply"],[data-action="preview"],[data-action="restore"],input[type=checkbox]').length, 0, 'no repair control');
    const note = root.querySelector('[data-repair-needs-integration]');
    assert.match(note.textContent, /Repair with a backup and rollback needs the integration/);
    assert.equal(note.querySelector('a').getAttribute('href'), 'https://github.com/MacSiem/ha-encoding-fixer#move-to-the-integration');
    assert.equal(root.querySelectorAll('[data-local-partial]').length, 0);
  } finally { dom.window.close(); }
});

test('a source that cannot be read makes the result partial and names it', async () => {
  const data = registries({ 'config/device_registry/list': new Error('denied') });
  const { dom, card } = setup({ data, storage: { 'ha-encoding-fixer-integration-notified': '6.4' } });
  try {
    await card._localScan();
    assert.match(card.shadowRoot.querySelector('[data-local-partial]').textContent, /could not be read: device names/);
    assert.match(card.shadowRoot.querySelector('[data-local-count]').textContent, /Findings: 7/);
  } finally { dom.window.close(); }
});

test('clean names: a calm result, translated', async () => {
  const data = registries({
    'config/entity_registry/list': [], 'config/device_registry/list': [], 'config/area_registry/list': [],
    'lovelace/resources': [], 'lovelace/dashboards/list': [],
  });
  const { dom, card } = setup({ data, language: 'pl', storage: { 'ha-encoding-fixer-integration-notified': '6.4' } });
  try {
    await card._localScan();
    assert.match(card.shadowRoot.querySelector('[data-local-count]').textContent, /nie znaleziono błędnych znaków/);
    assert.equal(card.shadowRoot.querySelectorAll('[data-repair-needs-integration]').length, 0);
  } finally { dom.window.close(); }
});

test('flag off: no note and no notification', async () => {
  const { dom, card, ws, services } = setup({ flag: false });
  try {
    await settle();
    assert.equal(card.shadowRoot.querySelectorAll('[data-integration-info]').length, 0);
    assert.deepEqual(ws, []);
    assert.deepEqual(services, []);
  } finally { dom.window.close(); }
});

test('flag on, no integration, administrator: the note and exactly one notification', async () => {
  const first = setup();
  try {
    await settle();
    const root = first.card.shadowRoot;
    const info = root.querySelector('[data-integration-info]');
    assert.ok(info, 'note shown');
    for (const feature of [/dated backup, verification and automatic rollback/, /YAML files/, /restoring a backup/, /scan action/, /sidebar panel/, /Further development and support continue in the integration/]) {
      assert.match(info.textContent, feature);
    }
    assert.equal(info.querySelector('a').getAttribute('href'), 'https://github.com/MacSiem/ha-encoding-fixer#move-to-the-integration');
    assert.equal(info.closest('ha-card').querySelectorAll('.notice.error').length, 0, 'neutral, not an error');
    assert.deepEqual(types(first.ws), ['persistent_notification/get']);
    assert.equal(first.services.length, 1);
    const [created] = first.services;
    assert.equal(created.domain, 'persistent_notification');
    assert.equal(created.service, 'create');
    assert.equal(created.payload.notification_id, 'ha_encoding_fixer_integration_available');
    assert.match(created.payload.message, /available in HACS[\s\S]*\(https:\/\/github\.com\/MacSiem\/ha-encoding-fixer#move-to-the-integration\)/);
    // Home Assistant pushes hass again, and a second card opens on the same page.
    first.card.hass = { ...first.hass, states: { 'sensor.tick': { state: '1' } } };
    const second = setup({ dom: first.dom });
    await settle();
    assert.equal(first.services.length + second.services.length, 1, 'no second notification');
    assert.equal(first.dom.window.localStorage.getItem('ha-encoding-fixer-integration-notified'), '6.4');
  } finally { first.dom.window.close(); }
});

test('another browser does not repeat a notification that is already there', async () => {
  const { dom, ws, services } = setup({ existing: [{ notification_id: 'ha_encoding_fixer_integration_available' }] });
  try {
    await settle();
    assert.deepEqual(types(ws), ['persistent_notification/get']);
    assert.deepEqual(services, []);
  } finally { dom.window.close(); }
});

test('the note closes until the next minor version and is translated', async () => {
  const { dom, card } = setup({ language: 'pl', storage: { 'ha-encoding-fixer-integration-notified': '6.4' } });
  try {
    await settle();
    const info = card.shadowRoot.querySelector('[data-integration-info]');
    assert.match(info.textContent, /działa najlepiej z integracją/);
    assert.equal(info.querySelector('a').getAttribute('href'), 'https://github.com/MacSiem/ha-encoding-fixer#przej%C5%9Bcie-na-integracj%C4%99');
    card.shadowRoot.querySelector('[data-action="close-integration-info"]').click();
    assert.equal(card.shadowRoot.querySelectorAll('[data-integration-info]').length, 0);
    assert.equal(dom.window.localStorage.getItem('ha-encoding-fixer-integration-info-closed'), '6.4');
  } finally { dom.window.close(); }
  const older = setup({ storage: { 'ha-encoding-fixer-integration-info-closed': '6.3', 'ha-encoding-fixer-integration-notified': '6.3' } });
  try {
    await settle();
    assert.ok(older.card.shadowRoot.querySelector('[data-integration-info]'), 'closed in 6.3: shown again in 6.4');
    assert.equal(older.services.length, 1, 'notified in 6.3: notified again in 6.4');
  } finally { older.dom.window.close(); }
});

test('flag on with the integration: no note, no notification, no read-only check', async () => {
  const { dom, card, ws, services } = setup({ components: ['lovelace', 'ha_encoding_fixer'] });
  try {
    await settle();
    assert.equal(card.shadowRoot.querySelectorAll('[data-integration-info],[data-local-check],[data-card-only]').length, 0);
    assert.ok(types(ws).every((type) => type.startsWith('ha_encoding_fixer/')), types(ws).join(', '));
    assert.deepEqual(services, []);
  } finally { dom.window.close(); }
});

test('household member: nothing shown, nothing called, the check does nothing', async () => {
  for (const components of [['lovelace'], ['lovelace', 'ha_encoding_fixer']]) {
    const { dom, card, ws, services } = setup({ admin: false, components });
    try {
      await settle();
      await card._localScan();
      card._notifyIntegrationAvailable();
      await settle();
      assert.deepEqual(ws, []);
      assert.deepEqual(services, []);
      const root = card.shadowRoot;
      assert.equal(root.querySelectorAll('[data-integration-info],[data-local-check],[data-local-finding]').length, 0);
      assert.match(root.textContent, /Administrator access required/);
    } finally { dom.window.close(); }
  }
});

test('the card source sends no write command from the browser', () => {
  for (const source of [SOURCE, SHIPPED]) {
    const literals = [...source.matchAll(/type: ['`]([^'`$]+)['`]/g)].map((match) => match[1]);
    assert.ok(literals.length > 0);
    for (const literal of literals) assert.doesNotMatch(literal, WRITE, literal);
    const reads = source.match(/const LOCAL_READS = Object\.freeze\(\[([\s\S]*?)\]\)/)[1].match(/'[^']+'/g).map((item) => item.slice(1, -1));
    assert.deepEqual(reads, READS);
    for (const forbidden of ['callApi', 'fetch(', 'XMLHttpRequest', 'call_service', 'check_config', 'shell_command', '/api/']) {
      assert.equal(source.includes(forbidden), false, forbidden);
    }
    // The only service the card calls on its own is the one-time notification.
    const services = [...source.matchAll(/callService\(([^)]*)\)/g)].map((match) => match[1].split(',').slice(0, 2).join(',').trim());
    assert.deepEqual(services.sort(), ["'persistent_notification', 'create'", "domain, 'reload'"]);
  }
});

test('invisible control characters are shown as \\uXXXX in the before column only', async () => {
  const name = broken('Łazienka – światło');  // holds U+0081, U+0080, U+0093, U+009B, U+0082
  const data = registries({
    'config/entity_registry/list': [{ entity_id: 'light.l', name: `${name}\u0007\t<b>` }],
    'config/device_registry/list': [], 'config/area_registry/list': [], 'lovelace/resources': [], 'lovelace/dashboards/list': [],
  });
  const { dom, card } = setup({ data, storage: { 'ha-encoding-fixer-integration-notified': '6.4' } });
  try {
    await card._localScan();
    const row = card.shadowRoot.querySelector('[data-local-finding]');
    const before = row.querySelector('.before');
    assert.equal(before.textContent, 'Å\\u0081azienka â\\u0080\\u0093 Å\\u009bwiatÅ\\u0082o\\u0007\t<b>');
    assert.deepEqual([...before.querySelectorAll('.ctl')].map((el) => el.textContent), ['\\u0081', '\\u0080', '\\u0093', '\\u009b', '\\u0082', '\\u0007']);
    assert.equal(before.querySelectorAll('b').length, 0, 'still escaped');
    assert.equal(row.querySelector('.after').textContent, 'Łazienka – światło\u0007\t<b>');
    assert.equal(card._local.findings[0].before, `${name}\u0007\t<b>`, 'the data keeps the raw text');
  } finally { dom.window.close(); }
});
