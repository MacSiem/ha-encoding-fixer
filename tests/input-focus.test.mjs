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
      assert.match(next.shadowRoot.querySelector('[data-notice]').textContent, /Fixed 1 place\./);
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
      assert.match(q('[data-notice]').textContent, /nie wiadomo, czy zmiana się zapisała/);
      assert.equal(q('[data-confirm]'), null, 'the used preview is gone');
      error = {code: 'read_only_target'};
      await ready();
      q('[data-action=apply]').click();
      await settle();
      assert.match(q('[data-notice]').textContent, /tylko do odczytu\)\. Niczego nie zmieniono/);
    } finally { dom.window.close(); }
  });

  test(`${source}: Polish texts use words of Home Assistant`, async () => {
    const {dom, root, ready} = setup({language: 'pl'});
    try {
      await ready();
      const findings = root.querySelector('.findings').textContent;
      assert.match(findings, /krzaczki/);
      assert.match(findings, /niewidoczny znak na początku pliku/);
      assert.doesNotMatch(findings, /mojibake|bom/i);
      const text = fs.readFileSync(source, 'utf8');
      const polish = text.slice(text.indexOf('const PL = '), text.indexOf('class HAEncodingFixer '));
      assert.doesNotMatch(polish.replace(/^ *"[^"]*": /gm, ''), /dashboard|w Ustawienia →/i);
    } finally { dom.window.close(); }
  });

  test(`${source}: a failed backup list never hides the result of a fix or a restore`, async () => {
    let broken = false;
    const {dom, root, q, check, ready} = setup({reply: (message) => {
      if (broken && message.type.endsWith('/list_backups')) throw {code: 'request_failed'};
      return undefined;
    }});
    try {
      await ready();
      broken = true;
      q('[data-action=apply]').click();
      await settle();
      assert.match(q('[data-notice]').textContent, /Fixed 1 place\. Backup: 20261216-101011/);
      assert.equal(q('[data-notice]').getAttribute('role'), 'status');
      assert.ok(q('[data-action=undo]'));
      const list = q('[data-backup-select]');
      list.value = '20261216-101010';
      list.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
      await settle();
      check('[data-restore-confirm]');
      q('[data-action=restore]').click();
      await settle();
      assert.match(q('[data-notice]').textContent, /Restored 1 file\./);
      // Asked for on its own, the failure is reported.
      root.host._notice = null;
      q('[data-action=list-backups]').click();
      await settle();
      assert.equal(q('[data-notice]').getAttribute('role'), 'alert');
    } finally { dom.window.close(); }
  });

  test(`${source}: after an unknown result the backup list is read again, also after reconnecting`, async () => {
    let lost = false;
    const {dom, hass, card, q, count, ready} = setup({reply: (message) => {
      if (message.type.endsWith('/apply')) { lost = true; throw {code: 3}; }
      if (message.type.endsWith('/list_backups')) {
        if (lost) throw {code: 3};
        if (card._backupsStale) return {backups: [{backup_id: '20261216-111111', file_count: 1, restorable: true}]};
      }
      return undefined;
    }});
    try {
      await ready();
      const before = count('/list_backups');
      q('[data-action=apply]').click();
      await settle();
      assert.equal(count('/list_backups'), before + 1);
      assert.match(q('[data-notice]').textContent, /not known whether the change was saved/);
      lost = false;
      card.hass = {...hass, connected: false};
      card.hass = {...hass, connected: true};
      await settle();
      assert.equal(count('/list_backups'), before + 2);
      assert.ok(q('option[value="20261216-111111"]'));
      assert.match(q('[data-notice]').textContent, /not known whether the change was saved/);
      card.hass = {...hass, connected: true};
      await settle();
      assert.equal(count('/list_backups'), before + 2, 'only once');
    } finally { dom.window.close(); }
  });

  test(`${source}: results name the file under packages and show the name itself, never an identifier`, async () => {
    const {dom, root, ready} = setup({reply: (message) => message.type.endsWith('/preview') ? {preview_id: 'preview-1', completeness: 'complete', findings: [
      {change_id: CHANGE, target_id: 'packages', file_ref: 'Wd4Jm7Xe2Pa9Qz1L', file: 'packages/<b>salon</b>.yaml', line: 8, kind: 'mojibake'},
      {change_id: CHANGE.replace('a', 'b'), target_id: 'entity_registry', entity_ref: 'Zz4Jm7Xe2Pa9Qz1L', kind: 'mojibake', before: 'Ã\u0081rea', after: 'Área'},
    ]} : undefined});
    try {
      await ready();
      const rows = [...root.querySelectorAll('.finding')].map((row) => row.textContent.replace(/\s+/g, ' '));
      assert.match(rows[0], /Packages ?packages\/<b>salon<\/b>\.yaml ?Line 8/);
      assert.match(rows[1], /Ã\\u0081rea ?→ ?Área/);
      assert.equal(root.querySelector('.finding b'), null);
      assert.doesNotMatch(root.querySelector('.findings').textContent, /4Jm7Xe2/);
    } finally { dom.window.close(); }
  });

  test(`${source}: the same number and unit before and after, with the right word form`, async () => {
    const {dom, card, root, ready} = setup({language: 'pl'});
    try {
      await ready();
      assert.match(root.querySelector('[data-effect-summary]').textContent, /poprawi 2 miejsca: Automatyzacje: 2 wiersze\./);
      assert.equal(root.querySelector('[data-action=apply]').textContent.trim(), 'Napraw 2 miejsca');
      const forms = [1, 2, 4, 5, 12, 21, 22, 112, 122].map((count) => card._t('{count:lines}', {count}));
      assert.deepEqual(forms, ['1 wiersz', '2 wiersze', '4 wiersze', '5 wierszy', '12 wierszy', '21 wierszy', '22 wiersze', '112 wierszy', '122 wiersze']);
      card._language = 'en';
      assert.deepEqual([1, 2].map((count) => card._t('{target}: {count:lines}', {target: 'Scripts', count})), ['Scripts: 1 line', 'Scripts: 2 lines']);
    } finally { dom.window.close(); }
  });

  test(`${source}: texts use everyday words`, async () => {
    const text = fs.readFileSync(source, 'utf8');
    const dictionary = text.slice(text.indexOf('const PL = '), text.indexOf('const UNITS'));
    const values = [...dictionary.matchAll(/^ *("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*")/gm)].map((item) => [JSON.parse(item[1]), JSON.parse(item[2])]);
    assert.ok(values.length > 100);
    const folder = 'custom_components/ha_encoding_fixer/translations/';
    const strings = (node) => typeof node === 'string' ? [node] : Object.values(node).flatMap(strings);
    const [en, pl] = ['en', 'pl'].map((name) => strings(JSON.parse(fs.readFileSync(`${folder}${name}.json`, 'utf8'))));
    for (const message of [...values.map((item) => item[0]), ...en]) assert.doesNotMatch(message, /mojibake|allowlist|redact|transaction|offline|metadata|rollback|registry|preview|\btargets?\b(?!\})/i);
    for (const message of [...values.map((item) => item[1]), ...pl]) assert.doesNotMatch(message, /mojibake|dozwolon|ukrytą treścią|\bcele?\b|identyfikator|offline|metadan|zweryfikowan|błęd\S* kodowania|rejestr|podgląd/i);
    assert.ok(values.some((item) => item[1].includes('krzaczki zamiast polskich liter (Å‚ → ł)')));
  });
}
