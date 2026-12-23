// 6.4.1 (V7): the confirmation states the effect in words, a fix offers Undo
// for 30 s (one tap = one request), and household members see the fix
// actions greyed out with the reason.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const sources = ['ha-encoding-fixer.js', 'custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js'];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const FINDINGS = [
  {change_id: 'file-a'.padEnd(32, 'x'), target_id: 'automations', file_ref: 'ref-a', line: 3, kind: 'mojibake'},
  {change_id: 'file-b'.padEnd(32, 'x'), target_id: 'automations', file_ref: 'ref-a', line: 9, kind: 'mojibake'},
  {change_id: 'name-a'.padEnd(32, 'x'), target_id: 'entity_registry', entity_ref: 'ref-n', kind: 'mojibake', before: 'Å»arÃ³wka', after: 'Żarówka'},
  {change_id: 'name-b'.padEnd(32, 'x'), target_id: 'entity_registry', entity_ref: 'ref-m', kind: 'mojibake', before: 'Ã\u0081rea', after: 'Área'},
];

for (const source of sources) {
  const setup = ({language = 'en', admin = true, reply} = {}) => {
    const dom = new JSDOM('', {runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://synthetic.invalid/'});
    let now = 1000;
    dom.window.performance.now = () => now;
    dom.window.eval(fs.readFileSync(source, 'utf8'));
    const calls = [];
    const card = dom.window.document.createElement('ha-encoding-fixer');
    dom.window.document.body.append(card);
    card.hass = {
      language, user: {id: 'admin', is_admin: admin}, connection: {}, themes: {darkMode: false},
      config: {components: ['ha_encoding_fixer']},
      callWS: async (message) => {
        calls.push(message);
        if (reply) return reply(message);
        if (message.type.endsWith('/targets')) return {targets: [{target_id: 'automations', available: true}, {target_id: 'entity_registry', available: true}]};
        if (message.type.endsWith('/list_backups')) return {backups: []};
        if (message.type.endsWith('/preview')) return {preview_id: 'preview-123456789012345', findings: FINDINGS, completeness: 'complete', errors: []};
        if (message.type.endsWith('/apply')) return {status: 'success', changed: 2, backup_id: '20261216-101010', undo_seconds: 30, restart_recommended: false, reload_domains: ['automation']};
        if (message.type.endsWith('/undo')) return {status: 'success', undone: 4, restart_recommended: false, reload_domains: ['automation']};
        return {};
      },
    };
    return {dom, card, calls, advance: (ms) => { now += ms; }};
  };
  const prepare = async (card) => {
    await tick();
    card.shadowRoot.querySelector('[data-action=preview]').click();
    await tick(); await tick();
  };
  const fix = async (dom, card) => {
    const confirm = card.shadowRoot.querySelector('[data-confirm]');
    confirm.checked = true;
    confirm.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
    card.shadowRoot.querySelector('[data-action=apply]').click();
    await tick(); await tick(); await tick();
  };

  test(`${source}: the confirmation states the effect, examples and the copy`, async () => {
    const {dom, card} = setup();
    try {
      await prepare(card);
      const text = card.shadowRoot.querySelector('[data-effect-summary]').textContent;
      assert.match(text, /This fixes 4 places: Automations: 2 lines, Entity names: 2 names\./);
      assert.match(text, /"Å»arÃ³wka" → "Żarówka"/);
      assert.match(text, /"Ã\\u0081rea" → "Área"/, 'invisible control characters are shown as marks');
      assert.match(text, /The text from files is not shown here/);
      assert.match(text, /A backup is made first/);
      assert.match(text, /30 seconds/);
      assert.match(text, /Entity names can be undone only within those 30 seconds/);
      assert.match(card.shadowRoot.querySelector('[data-confirm]').parentElement.textContent, /I want to fix 4 places/);
      // Selecting only files updates the summary in place.
      for (const id of ['name-a', 'name-b']) {
        const box = card.shadowRoot.querySelector(`[data-change^="${id}"]`);
        box.checked = false;
        box.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
      }
      const after = card.shadowRoot.querySelector('[data-effect-summary]').textContent;
      assert.match(after, /This fixes 2 places: Automations: 2 lines\./);
      assert.doesNotMatch(after, /For example|Entity names/);
    } finally { dom.window.close(); }
  });

  test(`${source}: the summary is in Polish for a Polish user`, async () => {
    const {dom, card} = setup({language: 'pl'});
    try {
      await prepare(card);
      const text = card.shadowRoot.querySelector('[data-effect-summary]').textContent;
      assert.match(text, /Ta naprawa poprawi 4 miejsca: Automatyzacje: 2 wiersze, Nazwy encji: 2 nazwy/);
      assert.match(text, /Na przykład:/);
      assert.match(text, /kopia zapasowa/);
      assert.match(text, /Cofnij/);
    } finally { dom.window.close(); }
  });

  test(`${source}: Undo for 30 s, one tap = one request, double tap ignored`, async () => {
    const {dom, card, calls} = setup();
    try {
      await prepare(card);
      await fix(dom, card);
      const apply = calls.find((item) => item.type.endsWith('/apply'));
      const button = card.shadowRoot.querySelector('[data-action=undo]');
      assert.ok(button, 'Undo is offered after the fix');
      assert.equal(button.textContent, 'Undo (30 s)');
      button.click();
      button.click();
      card._undoFix();
      await tick(); await tick();
      const undos = calls.filter((item) => item.type.endsWith('/undo'));
      assert.equal(undos.length, 1);
      assert.equal(undos[0].apply_operation_id, apply.operation_id);
      assert.ok(undos[0].operation_id && undos[0].operation_id !== apply.operation_id);
      assert.equal(card.shadowRoot.querySelector('[data-action=undo]'), null);
      assert.match(card.shadowRoot.textContent, /Undone: 4 places\. Everything is as before the fix\. Reload Automations/);
      assert.ok(card.shadowRoot.querySelector('[data-action=reload]'));
    } finally { dom.window.close(); }
  });

  test(`${source}: Undo disappears after 30 s and sends nothing`, async () => {
    const {dom, card, calls, advance} = setup();
    try {
      await prepare(card);
      await fix(dom, card);
      advance(12_100);
      card._tickUndo();
      assert.equal(card.shadowRoot.querySelector('[data-action=undo]').textContent, 'Undo (18 s)');
      advance(18_000);
      card._tickUndo();
      assert.equal(card.shadowRoot.querySelector('[data-action=undo]'), null);
      await card._undoFix();
      assert.equal(calls.filter((item) => item.type.endsWith('/undo')).length, 0);
    } finally { dom.window.close(); }
  });

  test(`${source}: an undo conflict explains the cause and what to do`, async () => {
    const {dom, card} = setup({language: 'pl'});
    const base = card.hass.callWS;
    card.hass = {...card.hass, callWS: async (message) => {
      if (message.type.endsWith('/undo')) throw {code: 'undo_conflict'};
      return base(message);
    }};
    try {
      await prepare(card);
      await fix(dom, card);
      card.shadowRoot.querySelector('[data-action=undo]').click();
      await tick(); await tick();
      assert.match(card.shadowRoot.textContent, /Niczego nie cofnięto, bo naprawiony plik lub nazwa zmieniły się/);
      assert.equal(card.shadowRoot.querySelector('[data-action=undo]'), null);
    } finally { dom.window.close(); }
  });

  test(`${source}: household members see the fix actions greyed out with the reason`, async () => {
    for (const language of ['en', 'pl']) {
      const {dom, card, calls} = setup({admin: false, language});
      try {
        await tick();
        const buttons = [...card.shadowRoot.querySelectorAll('[data-locked-actions] button')];
        assert.equal(buttons.length, 2);
        assert.ok(buttons.every((button) => button.disabled));
        assert.deepEqual(buttons.map((button) => button.textContent), language === 'pl' ? ['Sprawdź', 'Napraw'] : ['Check', 'Fix']);
        const reason = card.shadowRoot.querySelector('#locked-reason').textContent;
        assert.match(reason, language === 'pl' ? /Poproś administratora/ : /Ask an administrator/);
        buttons.forEach((button) => button.click());
        await tick();
        assert.deepEqual(calls, []);
      } finally { dom.window.close(); }
    }
  });
}
