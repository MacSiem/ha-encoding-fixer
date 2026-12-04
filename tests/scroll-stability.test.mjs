import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const sources = ['ha-encoding-fixer.js', 'custom_components/ha_encoding_fixer/www/ha-encoding-fixer-card.js'];
const findings = (prefix, count) => Array.from({length: count}, (_, index) => ({
  change_id: `${prefix}-change-${index}-${'x'.repeat(24)}`, target_id: 'configuration', line: index + 1, kind: 'mojibake', file_ref: 'configuration',
}));

for (const source of sources) {
  const setup = () => {
    const dom = new JSDOM('', {runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://synthetic.invalid/'});
    dom.window.eval(fs.readFileSync(source, 'utf8'));
    const card = dom.window.document.createElement('ha-encoding-fixer');
    dom.window.document.body.append(card);
    card._hass = {language: 'en', user: {id: 'admin', is_admin: true}, themes: {darkMode: false}, callWS: async () => ({})};
    card._initialized = true;
    card._userId = 'admin';
    card._admin = true;
    card._targets = [{target_id: 'configuration', available: true}];
    card._selectedTargets.add('configuration');
    card._backups = [{backup_id: '20261204T101010Z', file_count: 1, restorable: true}];
    card._previewState = {preview_id: 'synthetic-preview-a', findings: findings('a', 60), completeness: 'complete', errors: []};
    card._selectedChanges = new Set(card._previewState.findings.map((item) => item.change_id));
    card._render();
    return {dom, card};
  };
  const change = (dom, element) => element.dispatchEvent(new dom.window.Event('change', {bubbles: true}));

  test(`${source}: toggling a finding keeps the findings list and its scroll position`, () => {
    const {dom, card} = setup();
    try {
      const list = card.shadowRoot.querySelector('.findings');
      list.scrollTop = 900;
      const confirm = card.shadowRoot.querySelector('[data-confirm]');
      confirm.checked = true; change(dom, confirm);
      assert.equal(card._confirmed, true);
      assert.equal(card.shadowRoot.querySelector('[data-action=apply]').disabled, false);
      const box = card.shadowRoot.querySelectorAll('[data-change]')[40];
      box.checked = false; change(dom, box);
      assert.equal(card.shadowRoot.querySelector('.findings'), list, 'findings list must not be rebuilt');
      assert.equal(list.scrollTop, 900);
      assert.equal(card._selectedChanges.size, 59);
      assert.equal(card.shadowRoot.querySelector('[data-confirm]').checked, false, 'changing the selection clears the confirmation');
      const apply = card.shadowRoot.querySelector('[data-action=apply]');
      assert.equal(apply.disabled, true);
      assert.equal(apply.textContent, 'Apply selected fixes: 59');
      assert.match(card.shadowRoot.querySelector('[data-confirm]').parentElement.textContent, /I reviewed 59 selected findings/);
      card.shadowRoot.querySelector('[data-action=select-all]').click();
      assert.equal(card.shadowRoot.querySelector('.findings'), list);
      assert.equal(box.checked, true);
      assert.equal(card.shadowRoot.querySelector('[data-action=apply]').textContent, 'Apply selected fixes: 60');
    } finally { dom.window.close(); }
  });

  test(`${source}: a full re-render restores the findings scroll position synchronously`, () => {
    const {dom, card} = setup();
    try {
      card.shadowRoot.querySelector('.findings').scrollTop = 700;
      const select = card.shadowRoot.querySelector('[data-backup-select]');
      select.value = '20261204T101010Z'; change(dom, select);
      assert.equal(card._selectedBackup, '20261204T101010Z');
      assert.equal(card.shadowRoot.querySelector('[data-backup-select]').value, '20261204T101010Z');
      assert.equal(card.shadowRoot.querySelector('.findings').scrollTop, 700);
      card._previewState = {preview_id: 'synthetic-preview-b', findings: findings('b', 60), completeness: 'complete', errors: []};
      card._render();
      assert.equal(card.shadowRoot.querySelector('.findings').scrollTop, 0, 'a new preview starts at the top');
    } finally { dom.window.close(); }
  });

  test(`${source}: an unchanged render leaves the DOM in place`, () => {
    const {dom, card} = setup();
    try {
      const list = card.shadowRoot.querySelector('.findings');
      card._render();
      assert.equal(card.shadowRoot.querySelector('.findings'), list);
      card.hass = {...card._hass, states: {'sensor.synthetic': {state: '1'}}};
      assert.equal(card.shadowRoot.querySelector('.findings'), list);
    } finally { dom.window.close(); }
  });

  test(`${source}: the colour scheme follows only a new themes object`, () => {
    const {dom, card} = setup();
    try {
      const themes = {darkMode: true};
      card.hass = {...card._hass, themes};
      assert.equal(card.style.colorScheme, 'dark');
      card.style.colorScheme = 'light';
      card.hass = {...card._hass, themes, states: {}};
      assert.equal(card.style.colorScheme, 'light', 'same themes object must not touch styles');
      card.hass = {...card._hass, themes: {darkMode: true}};
      assert.equal(card.style.colorScheme, 'dark');
    } finally { dom.window.close(); }
  });

  test(`${source}: editor keeps in-progress values across hass updates`, () => {
    const {dom, card} = setup();
    try {
      const editor = card.constructor.getConfigElement();
      editor.setConfig({type: 'custom:ha-encoding-fixer', default_tab: 'review'});
      const themes = {darkMode: false};
      editor.hass = {language: 'en', themes};
      const select = editor.shadowRoot.querySelector('[data-default-tab]');
      const support = editor.shadowRoot.querySelector('[data-show-support]');
      select.value = 'recovery';
      support.checked = false;
      editor.hass = {language: 'en', themes, states: {}};
      assert.equal(select.value, 'recovery', 'a hass update must not reset the select');
      assert.equal(support.checked, false, 'a hass update must not reset the checkbox');
      editor.hass = {language: 'en', themes: {darkMode: true}};
      assert.equal(editor.style.colorScheme, 'dark');
      assert.equal(select.value, 'recovery');
      editor.hass = {language: 'pl', themes};
      assert.equal(editor.shadowRoot.querySelector('[data-section-label]').textContent, 'Sekcja początkowa');
    } finally { dom.window.close(); }
  });

  test(`${source}: card picker registration is guarded`, () => {
    const dom = new JSDOM('', {runScripts: 'outside-only', url: 'http://synthetic.invalid/'});
    try {
      dom.window.customCards = [null, {type: 'other-card'}];
      const code = fs.readFileSync(source, 'utf8');
      dom.window.eval(code);
      dom.window.eval(code);
      assert.equal(dom.window.customCards.filter((item) => item?.type === 'ha-encoding-fixer').length, 1);
      assert.equal(dom.window.customCards.length, 3);
    } finally { dom.window.close(); }
  });
}
