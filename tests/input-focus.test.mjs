// 6.4.2: a held key or a second tap runs one action, the keyboard focus is
// never lost, and the result with Undo survives a rebuilt card.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const sources = ['ha-encoding-fixer.js', 'custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js'];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 6; i += 1) await tick(); };
const CHANGE = 'file-a'.padEnd(32, 'x');

for (const source of sources) {
  const setup = ({language = 'en', reply = () => undefined} = {}) => {
    const dom = new JSDOM('', {runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://synthetic.invalid/'});
    dom.window.eval(fs.readFileSync(source, 'utf8'));
    const calls = [];
    const hass = {
      language, user: {id: 'admin', is_admin: true}, connection: {}, themes: {darkMode: false},
      config: {components: ['ha_encoding_fixer']},
      callService: async (domain) => { calls.push({type: `service/${domain}`}); },
      callWS: async (message) => {
        calls.push(message);
        const own = await reply(message);
        if (own !== undefined) return own;
        if (message.type.endsWith('/targets')) return {targets: [{target_id: 'automations', available: true}]};
        if (message.type.endsWith('/list_backups')) return {backups: [{backup_id: '20261216-101010', file_count: 1, restorable: true}]};
        if (message.type.endsWith('/restore_preview')) return {preview_id: 'restore-1', files: 1, counts: {automations: 1}, different: 1, missing: 0, entity_names: false};
        if (message.type.endsWith('/preview')) return {preview_id: 'preview-1', findings: [{change_id: CHANGE, target_id: 'automations', file_ref: 'ref', line: 3, kind: 'mojibake'}, {change_id: CHANGE.replace('a', 'b'), target_id: 'automations', file_ref: 'ref', line: 1, kind: 'bom'}], completeness: 'complete', errors: []};
        if (message.type.endsWith('/apply')) return {status: 'success', changed: 1, backup_id: '20261216-101011', undo_seconds: 30, restart_recommended: false, reload_domains: ['automation']};
        if (message.type.endsWith('/undo')) return {status: 'success', undone: 1, restart_recommended: false, reload_domains: ['automation']};
        if (message.type.endsWith('/restore')) return {status: 'success', restored: 1, restart_recommended: false, reload_domains: ['automation']};
        return {};
      },
    };
    const add = () => {
      const card = dom.window.document.createElement('ha-encoding-fixer');
      dom.window.document.body.append(card);
      card.hass = hass;
      return card;
    };
    const card = add();
    const root = card.shadowRoot;
    const q = (selector) => root.querySelector(selector);
    const count = (suffix) => calls.filter((item) => item.type.endsWith(suffix)).length;
    // A finger or mouse: `detail` counts taps and the time stamp is the event's own.
    const tap = (element, at) => {
      const event = new dom.window.MouseEvent('click', {bubbles: true, composed: true, cancelable: true, detail: 1});
      Object.defineProperty(event, 'timeStamp', {value: at});
      element.dispatchEvent(event);
    };
    const check = (selector) => {
      const box = q(selector);
      box.checked = true;
      box.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
    };
    const ready = async () => { await settle(); q('[data-action=preview]').click(); await settle(); check('[data-confirm]'); };
    return {dom, hass, add, card, root, q, count, calls, tap, check, ready};
  };

  for (const gap of [70, 250, 600]) {
    test(`${source}: a second tap after ${gap} ms does nothing, whatever is under the finger`, async () => {
      const {dom, root, q, count, tap, check, ready} = setup();
      try {
        await ready();
        tap(q('[data-action=apply]'), 10_000);
        await settle();
        for (const button of root.querySelectorAll('button:not([disabled])')) tap(button, 10_000 + gap);
        await settle();
        assert.equal(count('/apply'), 1);
        assert.equal(count('/undo') + count('service/automation') + count('/restore') + count('/preview'), 1, 'only the first preview');
        // Undo moves "Reload" into its own place.
        tap(q('[data-action=undo]'), 20_000);
        await settle();
        tap(q('[data-action=reload]'), 20_000 + gap);
        await settle();
        assert.equal(count('/undo'), 1);
        assert.equal(count('service/automation'), 0);
        // A deliberate tap later works.
        tap(q('[data-action=reload]'), 21_000);
        await settle();
        assert.equal(count('service/automation'), 1);
        const select = q('[data-backup-select]');
        select.value = '20261216-101010';
        select.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
        await settle();
        check('[data-restore-confirm]');
        tap(q('[data-action=restore]'), 30_000);
        await settle();
        for (const button of root.querySelectorAll('button:not([disabled])')) tap(button, 30_000 + gap);
        await settle();
        assert.equal(count('/restore'), 1);
        assert.equal(count('service/automation'), 1);
      } finally { dom.window.close(); }
    });
  }

  test(`${source}: a held Enter or Space does not press a button again`, async () => {
    const {dom, q, ready} = setup();
    try {
      await ready();
      for (const action of ['apply', 'preview', 'list-backups']) {
        for (const key of ['Enter', ' ']) {
          const send = (repeat) => {
            const event = new dom.window.KeyboardEvent('keydown', {key, repeat, bubbles: true, composed: true, cancelable: true});
            q(`[data-action=${action}]`).dispatchEvent(event);
            return event.defaultPrevented;
          };
          assert.equal(send(false), false);
          assert.equal(send(true), true);
        }
      }
    } finally { dom.window.close(); }
  });

  test(`${source}: the focus goes to the result, not to the page, and is not taken back`, async () => {
    const {dom, root, q, ready, check} = setup();
    try {
      await settle();
      q('[data-action=preview]').focus();
      q('[data-action=preview]').click();
      await settle();
      assert.equal(root.activeElement?.dataset.action, 'preview', 'the same button again');
      check('[data-confirm]');
      q('[data-action=apply]').focus();
      q('[data-action=apply]').click();
      await settle();
      assert.ok(root.activeElement?.matches('[data-notice]'));
      q('[data-action=undo]').focus();
      q('[data-action=undo]').click();
      await settle();
      assert.ok(root.activeElement?.matches('[data-notice]'));
      const select = q('[data-backup-select]');
      select.value = '20261216-101010';
      select.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
      await settle();
      check('[data-restore-confirm]');
      q('[data-action=restore]').focus();
      q('[data-action=restore]').click();
      await settle();
      assert.ok(root.activeElement?.matches('[data-notice]'), 'also after the summary is read again');
      // A user who moved on keeps the focus.
      const other = dom.window.document.body.appendChild(dom.window.document.createElement('input'));
      await ready();
      q('[data-action=apply]').focus();
      q('[data-action=apply]').click();
      other.focus();
      await settle();
      assert.equal(dom.window.document.activeElement, other);
    } finally { dom.window.close(); }
  });

  test(`${source}: the findings are one Tab stop with arrows inside`, async () => {
    const {dom, root, ready} = setup();
    try {
      await ready();
      const boxes = () => [...root.querySelectorAll('[data-change]')];
      const stops = () => boxes().map((box) => box.tabIndex);
      const press = (key) => root.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key, bubbles: true, composed: true, cancelable: true}));
      assert.deepEqual(stops(), [0, -1]);
      boxes()[0].focus();
      press('ArrowDown');
      assert.equal(root.activeElement, boxes()[1]);
      assert.deepEqual(stops(), [-1, 0]);
      press('ArrowDown');
      assert.equal(root.activeElement, boxes()[1], 'stays on the last one');
      press('Home');
      assert.equal(root.activeElement, boxes()[0]);
    } finally { dom.window.close(); }
  });

  test(`${source}: nothing about the running fix can be changed`, async () => {
    let finish;
    const {dom, q, ready} = setup({reply: (message) => message.type.endsWith('/apply') ? new Promise((resolve) => { finish = resolve; }) : undefined});
    try {
      await ready();
      q('[data-action=apply]').click();
      await settle();
      for (const selector of ['[data-action=clear-preview]', '[data-action=select-all]', '[data-confirm]', '[data-change]', '[data-action=apply]']) {
        assert.equal(q(selector).disabled, true, selector);
      }
      finish({status: 'success', changed: 1, backup_id: 'x', undo_seconds: 30, restart_recommended: true, reload_domains: []});
      await settle();
    } finally { dom.window.close(); }
  });

  test(`${source}: a rebuilt card still shows the result and Undo`, async () => {
    const {dom, hass, add, card, q, count, ready} = setup();
    try {
      await ready();
      q('[data-action=apply]').click();
      await settle();
      const apply = card._undo.applyOperationId;
      card.remove();
      const next = add();
      await settle();
      assert.match(next.shadowRoot.querySelector('[data-notice]').textContent, /Applied and verified/);
      next.shadowRoot.querySelector('[data-action=undo]').click();
      await settle();
      assert.equal(count('/undo'), 1);
      assert.equal(next._undo, null);
      assert.ok(apply);
      // Another user on the same page never gets it.
      next.remove();
      hass.user = {id: 'other', is_admin: true};
      const foreign = add();
      await settle();
      assert.equal(foreign.shadowRoot.querySelector('[data-notice]'), null);
    } finally { dom.window.close(); }
  });

  test(`${source}: a fix that ends after the card was rebuilt is shown in the new card`, async () => {
    let finish;
    const {dom, hass, add, card, q, ready} = setup({reply: (message) => message.type.endsWith('/apply') ? new Promise((resolve) => { finish = resolve; }) : undefined});
    try {
      await ready();
      q('[data-action=apply]').click();
      await settle();
      card.remove();
      const next = add();
      await settle();
      finish({status: 'success', changed: 1, backup_id: '20261216-101011', undo_seconds: 30, restart_recommended: true, reload_domains: []});
      await settle();
      next.hass = {...hass};
      assert.match(next.shadowRoot.querySelector('[data-notice]').textContent, /20261216-101011/);
      assert.ok(next.shadowRoot.querySelector('[data-action=undo]'));
    } finally { dom.window.close(); }
  });

  test(`${source}: errors are announced and a lost connection does not claim that nothing changed`, async () => {
    let error = {code: 3, message: 'Connection lost'};
    const {dom, q, ready} = setup({language: 'pl', reply: (message) => { if (message.type.endsWith('/apply')) throw error; }});
    try {
      await ready();
      q('[data-action=apply]').click();
      await settle();
      assert.equal(q('[data-notice]').getAttribute('role'), 'alert');
      assert.match(q('[data-notice]').textContent, /zmiana mogła zostać zapisana/);
      assert.equal(q('[data-confirm]'), null, 'the used preview is gone');
      error = {code: 'read_only_target'};
      await ready();
      q('[data-action=apply]').click();
      await settle();
      assert.match(q('[data-notice]').textContent, /tylko do odczytu\. Niczego nie zmieniono/);
    } finally { dom.window.close(); }
  });

  test(`${source}: Polish texts use words of Home Assistant`, async () => {
    const {dom, root, ready} = setup({language: 'pl'});
    try {
      await ready();
      const findings = root.querySelector('.findings').textContent;
      assert.match(findings, /błędne znaki/);
      assert.match(findings, /niewidoczny znacznik na początku pliku/);
      assert.doesNotMatch(findings, /mojibake|bom/i);
      const text = fs.readFileSync(source, 'utf8');
      const polish = text.slice(text.indexOf('const PL = '), text.indexOf('class HAEncodingFixer '));
      assert.doesNotMatch(polish.replace(/^ *"[^"]*": /gm, ''), /dashboard|w Ustawienia →/i);
    } finally { dom.window.close(); }
  });
}
