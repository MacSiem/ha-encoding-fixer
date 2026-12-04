import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// Audit 2026-12-04 P2: a preview above the per-operation limit explains the next step.
test('truncated preview tells the user to apply and preview again', async () => {
  const dom = new JSDOM('', { runScripts: 'dangerously', url: 'https://ha.local/' });
  try {
    dom.window.eval(readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8'));
    const findings = Array.from({ length: 3 }, (_, index) => ({
      change_id: `qa-change-${index}-${'x'.repeat(24)}`, target_id: 'configuration', line: index + 1, kind: 'mojibake', file_ref: 'qa-ref' }));
    const card = dom.window.document.createElement('ha-encoding-fixer');
    card.hass = { language: 'en', user: { id: 'qa-large', is_admin: true }, connection: {},
      callWS: async (command) => command.type.endsWith('/targets') ? { targets: [{ target_id: 'configuration', available: true }] }
        : command.type.endsWith('/list_backups') ? { backups: [] }
        : { preview_id: 'qa-preview-123456', findings, total_findings: 2500, truncated: true, completeness: 'complete' } };
    await new Promise(resolve => setImmediate(resolve));
    await card._preview();
    const warning = card.shadowRoot.querySelector('[data-truncated]');
    assert.ok(warning, 'truncation warning is shown');
    assert.match(warning.textContent, /first 3 of 2500 findings\. Apply them, then create a new preview for the rest\./);
    assert.equal(card._selectedChanges.size, 3);
    card.hass = { ...card.hass, language: 'pl' };
    assert.match(card.shadowRoot.querySelector('[data-truncated]').textContent, /3 z 2500/);
    card._previewState = { ...card._previewState, truncated: false, total_findings: 3 };
    card._render();
    assert.equal(card.shadowRoot.querySelector('[data-truncated]'), null);
  } finally { dom.window.close(); }
});
