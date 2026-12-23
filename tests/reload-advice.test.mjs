import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// Audit 2026-12-04 P2: reloadable targets offer "Reload" instead of a restart.
async function fixture(response, language = 'en') {
  const dom = new JSDOM('', { runScripts: 'dangerously', url: 'https://ha.local/' });
  dom.window.eval(readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8'));
  const card = dom.window.document.createElement('ha-encoding-fixer');
  const services = [];
  card.hass = { language, user: { id: 'qa-reload', is_admin: true }, connection: {},
    callService: async (domain, service) => { services.push(`${domain}.${service}`); },
    callWS: async command => command.type.endsWith('/targets') ? { targets: [] }
      : command.type.endsWith('/list_backups') ? { backups: [] } : response };
  await new Promise(resolve => setImmediate(resolve));
  return { dom, card, services };
}

test('automations-only apply offers Reload, not a restart, and calls only allowlisted reloads', async () => {
  const { dom, card, services } = await fixture({ status: 'success', changed: 1, failed: 0,
    backup_id: '20261204-000001', results: [], restart_recommended: false,
    reload_domains: ['automation', 'homeassistant', 'shell_command'] });
  try {
    card._previewState = { preview_id: 'qa-preview', findings: [] };
    card._selectedChanges.add('qa-change'); card._confirmed = true;
    await card._apply();
    const text = card.shadowRoot.textContent;
    assert.doesNotMatch(text, /Restart Home Assistant/);
    assert.match(text, /Reload Automations to see the result/);
    const button = card.shadowRoot.querySelector('[data-action="reload"]');
    assert.ok(button, 'reload button is shown');
    assert.equal(button.textContent, 'Reload Automations');
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(services, ['automation.reload']);
    assert.match(card.shadowRoot.textContent, /Reloaded: Automations\./);
    assert.equal(card.shadowRoot.querySelector('[data-action="reload"]'), null);
  } finally { dom.window.close(); }
});

test('restart advice wins over reload domains and Polish copy is translated', async () => {
  const { dom, card, services } = await fixture({ status: 'success', changed: 2, failed: 0,
    backup_id: '20261204-000002', results: [], restart_recommended: true, reload_domains: ['automation'] }, 'pl');
  try {
    card._previewState = { preview_id: 'qa-preview', findings: [] };
    card._selectedChanges.add('qa-change'); card._confirmed = true;
    await card._apply();
    assert.match(card.shadowRoot.textContent, /Uruchom ponownie Home Assistant/);
    assert.equal(card.shadowRoot.querySelector('[data-action="reload"]'), null);
    assert.deepEqual(services, []);
  } finally { dom.window.close(); }
});

test('restore of scripts offers a translated reload', async () => {
  const { dom, card } = await fixture({ status: 'success', restored: 1, backup_id: '20261204-000003',
    rollback_backup_id: '20261204-000004', restart_recommended: false, reload_domains: ['script'] }, 'pl');
  try {
    card._selectedBackup = '20261204-000003'; card._restoreConfirmed = true;
    card._restoreSummary = { backupId: '20261204-000003', status: 'ready', preview_id: 'qa-restore-preview', files: 1, counts: { scripts: 1 } };
    await card._restore();
    assert.match(card.shadowRoot.textContent, /Aby zobaczyć wynik, załaduj ponownie: Skrypty/);
    assert.ok(card.shadowRoot.querySelector('[data-action="reload"]'));
  } finally { dom.window.close(); }
});
