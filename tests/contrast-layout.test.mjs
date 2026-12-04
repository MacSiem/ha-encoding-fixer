import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// Audit 2026-12-04 P2: warning/success text >= 4.5:1 and a bounded findings list on phones.
const HA_THEMES = {
  light: { '--primary-text-color': '#212121', '--warning-color': '#ff9800', '--success-color': '#4caf50', background: '#ffffff' },
  dark: { '--primary-text-color': '#e1e1e1', '--warning-color': '#ff9800', '--success-color': '#4caf50', background: '#1c1c1c' },
};
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

function styles() {
  const dom = new JSDOM('', { runScripts: 'dangerously', url: 'https://ha.local/' });
  dom.window.eval(readFileSync(new URL('../ha-encoding-fixer.js', import.meta.url), 'utf8'));
  const card = dom.window.document.createElement('ha-encoding-fixer');
  const css = card._styles();
  dom.window.close();
  return css;
}
const rule = (css, selector) => {
  const match = css.match(new RegExp(`(?:^|[}\\s])${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(match, `rule ${selector} exists`);
  return match[1];
};
const textColorVar = (declarations) => {
  const match = declarations.match(/(?:^|[;\s])color:\s*var\((--[a-z-]+)/);
  assert.ok(match, 'text color uses a theme variable');
  return match[1];
};

test('warning and success state text meets 4.5:1 in default light and dark themes', () => {
  const css = styles();
  for (const selector of ['.success-empty', '.notice.warning', '.notice.success']) {
    const variable = textColorVar(rule(css, selector));
    for (const [name, theme] of Object.entries(HA_THEMES)) {
      const ratio = contrast(theme[variable], theme.background);
      assert.ok(ratio >= 4.5, `${selector} in ${name}: ${variable} ${ratio.toFixed(2)}:1`);
    }
  }
  assert.doesNotMatch(css, /(?:^|[;\s{])color:\s*var\(--(?:warning|success)-color/, 'state colors are used only for borders and tints');
});

test('findings list is bounded to 60vh on narrow layouts', () => {
  const css = styles();
  const blocks = [...css.matchAll(/@(?:media \(max-width:600px\)|container family-encoding \(width < 600px\)) \{([\s\S]*?)\n      \}/g)];
  assert.equal(blocks.length, 2);
  for (const [, block] of blocks) assert.match(block, /\.findings \{ max-height:60vh; \}/);
});
