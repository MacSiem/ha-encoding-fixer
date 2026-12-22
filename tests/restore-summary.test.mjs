// 6.4.2: choosing a copy shows what restoring it changes; the restore is bound
// to that summary. A copy with entity names gives back only its files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const MIXED = { backup_id: '20261201-000000', file_count: 3, restorable: false, files_only: true, restorable_files: 2 };
const NAMES = { backup_id: '20261130-000000', file_count: 1, restorable: false, files_only: false, restorable_files: 0 };
const FILES = { backup_id: '20261129-000000', file_count: 1, restorable: true, files_only: false, restorable_files: 1 };
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

async function fixture(answers = {}, language = 'en') {
  const dom = new JSDOM('', { runScripts: 'outside-only', url: 'https://ha.local/' });
  dom.window.eval(readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8'));
  const card = dom.window.document.createElement('ha-encoding-fixer');
  dom.window.document.body.append(card);
  const calls = [];
  let previews = 0;
  card.hass = {
    language, user: { id: 'admin', is_admin: true }, connection: {}, themes: {},
    config: { components: ['ha_encoding_fixer'] },
    callWS: async (message) => {
      const name = message.type.split('/')[1];
      calls.push({ ...message, name });
      if (answers[name]) return answers[name](message);
      if (name === 'targets') return { targets: [{ target_id: 'automations', available: true }] };
      if (name === 'list_backups') return { backups: [MIXED, NAMES, FILES] };
      if (name === 'restore_preview') {
        previews += 1;
        return { preview_id: `restore-preview-${previews}`, backup_id: message.backup_id, files: 2,
          counts: { automations: 1, scenes: 1 }, different: 1, missing: 1, entity_names: message.backup_id === MIXED.backup_id };
      }
      return { status: 'success', restored: 2, restart_recommended: false, reload_domains: [] };
    },
  };
  await settle();
  const $ = (selector) => card.shadowRoot.querySelector(selector);
  const change = async (input) => { input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await settle(); };
  const choose = async (id) => { const select = $('[data-backup-select]'); select.value = id; await change(select); };
  const confirm = async () => { const box = $('[data-restore-confirm]'); box.checked = true; await change(box); };
  return { dom, card, calls, $, choose, confirm };
}

test('a copy with files and entity names restores its files after its own summary', async () => {
  const { dom, calls, $, choose, confirm } = await fixture();
  try {
    const option = (id) => $(`option[value="${id}"]`);
    assert.equal(option(MIXED.backup_id).disabled, false);
    assert.match(option(MIXED.backup_id).textContent, /Files: 2.*files only, without entity names/);
    assert.equal(option(NAMES.backup_id).disabled, true);
    assert.match(option(NAMES.backup_id).textContent, /offline recovery only/);
    await choose(MIXED.backup_id);
    const summary = $('[data-restore-summary]').textContent;
    assert.match(summary, /files: 2 \(Automations: 1, Scenes: 1\)/);
    assert.match(summary, /Different from the current files: 1\. Missing now, so created again: 1\./);
    assert.match($('[data-names-not-restored]').textContent, /They are not restored here and stay as they are/);
    assert.match($('[data-restore-confirm]').parentElement.textContent, /only the files from this copy are restored, not the entity names/);
    assert.equal($('[data-action="restore"]').disabled, true, 'nothing without the confirmation');
    await confirm();
    $('[data-action="restore"]').click();
    await settle();
    const restore = calls.find((call) => call.name === 'restore');
    assert.equal(restore.preview_id, 'restore-preview-1');
    assert.equal(restore.confirmed, true);
    assert.match($('.notice').textContent, /Entity names were not changed\./);
    assert.equal($('[data-restore-confirm]').checked, false);
  } finally { dom.window.close(); }
});

test('the statement about entity names is in Polish for a Polish user', async () => {
  const { dom, $, choose } = await fixture({}, 'pl');
  try {
    await choose(MIXED.backup_id);
    assert.match($('[data-names-not-restored]').textContent, /Nie są tu przywracane i zostają bez zmian/);
    assert.match($('[data-restore-summary]').textContent, /odtworzy pliki: 2/);
    assert.match($('[data-restore-confirm]').parentElement.textContent, /tylko pliki, bez nazw encji/);
  } finally { dom.window.close(); }
});

test('an ordinary copy says nothing about entity names', async () => {
  const { dom, $, choose } = await fixture();
  try {
    await choose(FILES.backup_id);
    assert.ok($('[data-restore-summary]'));
    assert.equal($('[data-names-not-restored]'), null);
  } finally { dom.window.close(); }
});

test('a file changed after the summary: message, new summary, new confirmation', async () => {
  const { dom, calls, $, choose, confirm } = await fixture({ restore: () => { throw { code: 'stale_restore_preview' }; } });
  try {
    await choose(MIXED.backup_id);
    await confirm();
    $('[data-action="restore"]').click();
    await settle();
    assert.match($('.notice').textContent, /changed after the summary was made\. Nothing was restored/);
    assert.equal(calls.filter((call) => call.name === 'restore_preview').length, 2);
    assert.equal($('[data-restore-confirm]').checked, false);
    assert.equal($('[data-action="restore"]').disabled, true);
  } finally { dom.window.close(); }
});

test('a copy that cannot be read safely cannot be confirmed', async () => {
  const { dom, $, choose } = await fixture({ restore_preview: () => { throw { code: 'restore_preview_failed' }; } });
  try {
    await choose(MIXED.backup_id);
    assert.ok($('[data-restore-blocked]'));
    assert.equal($('[data-restore-confirm]').disabled, true);
    assert.equal($('[data-action="restore"]').disabled, true);
  } finally { dom.window.close(); }
});

test('an older integration without summaries restores ordinary copies as before', async () => {
  const { dom, calls, $, choose, confirm } = await fixture({
    restore_preview: () => { throw { code: 'unknown_command' }; },
    list_backups: () => ({ backups: [{ backup_id: FILES.backup_id, file_count: 1, restorable: true }] }),
  });
  try {
    await choose(FILES.backup_id);
    await confirm();
    $('[data-action="restore"]').click();
    await settle();
    assert.equal('preview_id' in calls.find((call) => call.name === 'restore'), false);
  } finally { dom.window.close(); }
});

for (const [language, text] of [['en', /The Encoding Fixer integration is not loaded\. Add or reload it/], ['pl', /Integracja Encoding Fixer nie jest załadowana\. Dodaj ją lub załaduj ponownie/]]) {
  test(`${language}: an integration that is not loaded is named as such`, async () => {
    const notLoaded = () => { throw { code: 'not_loaded' }; };
    const { dom, $ } = await fixture({ targets: notLoaded, list_backups: notLoaded }, language);
    try {
      assert.match($('[data-not-loaded]').textContent, text);
      assert.equal($('[data-action="apply"]'), null);
    } finally { dom.window.close(); }
  });
}
