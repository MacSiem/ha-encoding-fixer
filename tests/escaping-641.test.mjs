// 6.4.1: server-controlled text (entity names, backup IDs, kinds, refs, reload domains)
// must never become markup in the new effect summary, the Undo bar, notices or Recovery.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const sources = ['ha-encoding-fixer.js', 'custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js'];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const IMG = '<img src=x onerror=alert(1)>';
const SCRIPT = '"><script>alert(2)</script>';
const NON_STRING = [IMG];

const FINDINGS = [
  {change_id: 'name-a'.padEnd(32, 'x'), target_id: 'entity_registry', entity_ref: SCRIPT, kind: IMG, before: IMG, after: SCRIPT},
  {change_id: 'name-b'.padEnd(32, 'x'), target_id: 'entity_registry', entity_ref: NON_STRING, kind: NON_STRING, before: NON_STRING, after: NON_STRING},
  {change_id: 'file-a'.padEnd(32, 'x'), target_id: 'automations', file_ref: NON_STRING, line: 3, kind: SCRIPT},
];

for (const source of sources) {
  test(`${source}: hostile and non-string server values stay inert text everywhere`, async () => {
    const dom = new JSDOM('', {runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://synthetic.invalid/'});
    dom.window.eval(fs.readFileSync(source, 'utf8'));
    const card = dom.window.document.createElement('ha-encoding-fixer');
    dom.window.document.body.append(card);
    card.hass = {
      language: 'en', user: {id: 'admin', is_admin: true}, connection: {}, themes: {darkMode: false},
      config: {components: ['ha_encoding_fixer']},
      callWS: async (message) => {
        if (message.type.endsWith('/targets')) return {targets: [{target_id: 'automations', available: true}, {target_id: 'entity_registry', available: true}]};
        if (message.type.endsWith('/list_backups')) return {backups: [{backup_id: IMG, file_count: IMG, restorable: true}, {backup_id: NON_STRING, restorable: true}]};
        if (message.type.endsWith('/preview')) return {preview_id: 'preview-123456789012345', findings: FINDINGS, completeness: 'complete', errors: [{target_id: IMG, error: SCRIPT}]};
        if (message.type.endsWith('/apply')) return {status: 'success', changed: 3, backup_id: IMG, undo_seconds: 30, restart_recommended: false, reload_domains: [IMG, NON_STRING]};
        return {};
      },
    };
    try {
      await tick();
      const inert = (label) => {
        assert.equal(card.shadowRoot.querySelector('img,script,[onerror]'), null, `${label}: no active markup`);
      };
      inert('start');
      card.shadowRoot.querySelector('[data-action=preview]').click();
      await tick(); await tick();
      inert('preview');
      const confirm = card.shadowRoot.querySelector('[data-confirm]');
      confirm.checked = true;
      confirm.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
      inert('effect summary');
      // The effect summary shows the hostile entity name as text.
      assert.match(card.shadowRoot.querySelector('[data-effect-summary]').textContent, /<img src=x onerror=alert\(1\)>/);
      card.shadowRoot.querySelector('[data-action=apply]').click();
      await tick(); await tick(); await tick();
      inert('after apply (notice, Undo bar)');
      assert.ok(card.shadowRoot.querySelector('[data-action="undo"]'), 'Undo is offered');
      card._render();
      inert('re-render');
    } finally {
      dom.window.close();
    }
  });
}
