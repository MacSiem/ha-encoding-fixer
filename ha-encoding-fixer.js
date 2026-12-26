/* HA Tools split — ha-encoding-fixer v6.4.2 (2026-12-22) — single-tool standalone repo */
(() => {
  'use strict';

  const VERSION = '6.4.2';
  const TAG = 'ha-encoding-fixer';
  const API = 'ha_encoding_fixer';
  const _asText = (value) => value == null ? '' : String(value);
  const _escBase = (value) => value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const _esc = (s) => _escBase(_asText(s));
  // File names and entity IDs: a long one wraps between its parts.
  const _escName = (s) => _esc(s).replace(/[/_.]/g, '$&<wbr>');
  // Display only: invisible control characters (C0 except tab and newline,
  // DEL and C1) become a visible \uXXXX mark. Data and comparisons keep the raw text.
  const _escVisible = (s) => _escBase(_asText(s)).replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g,
    (char) => `<span class="ctl">\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}</span>`);
  // The same marks as plain text (for textContent and confirmation sentences).
  const _visibleText = (s) => _asText(s).replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  // Undo is offered this long after a fix (the server keeps the copy a little longer).
  const UNDO_MS = 30000;
  const SUPPORT_KEY = 'ha-encoding-fixer-support-dismissed';
  // Answers that mean no Encoding Fixer integration is running on the server.
  // not_loaded: installed (or removed without a restart), but not running.
  const ABSENT_CODES = new Set(['not_loaded', 'integration_unavailable', 'unknown_command']);
  const ABSENT_RECHECK_MS = 30000;
  // The integration can be downloaded from the HACS catalog. Only then does the
  // card on its own tell administrators about it: a note in the card and one
  // Home Assistant notification per minor version.
  const INTEGRATION_AVAILABLE = true;
  const INTEGRATION_INFO_KEY = 'ha-encoding-fixer-integration-info-closed';
  const INTEGRATION_NOTICE_KEY = 'ha-encoding-fixer-integration-notified';
  const INTEGRATION_NOTIFICATION_ID = 'ha_encoding_fixer_integration_available';
  const MINOR = VERSION.split('.').slice(0, 2).join('.');
  const moveUrl = (pl) => `https://github.com/MacSiem/ha-encoding-fixer#${pl ? 'przej%C5%9Bcie-na-integracj%C4%99' : 'move-to-the-integration'}`;
  let integrationNoticePending = null;
  // The only commands the card sends on its own (without the integration):
  // Home Assistant reads available to administrators. It never writes.
  const LOCAL_READS = Object.freeze([
    'config/entity_registry/list', 'config/device_registry/list', 'config/area_registry/list',
    'lovelace/resources', 'lovelace/dashboards/list', 'lovelace/config',
  ]);
  const LOCAL_MAX_SHOWN = 500;
  const LOCAL_FIELDS = Object.freeze({
    'entity/name': 'Entity name', 'entity/original_name': 'Entity name from its integration',
    'device/name_by_user': 'Device name', 'device/name': 'Device name from its integration',
    'area/name': 'Area name', 'resource/url': 'Dashboard resource',
    'dashboard/title': 'Dashboard text', 'dashboard/name': 'Dashboard text', 'dashboard/heading': 'Dashboard text',
  });
  const LOCAL_SOURCES = Object.freeze({
    entities: 'entity names', devices: 'device names', areas: 'area names',
    resources: 'dashboard resources', dashboards: 'dashboards',
  });
  // What a finding is, in words.
  const KINDS = Object.freeze({ mojibake: 'broken characters', bom: 'invisible character at the start of the file' });
  // A second tap this soon after a button is part of the same gesture: by then
  // the page may have moved and another control may be under the finger.
  const SECOND_TAP_MS = 700;
  const QUICK_ACTIONS = new Set(['section', 'select-all', 'toggle-menu']);
  // The last result and Undo survive when Home Assistant rebuilds the card.
  const RESULT_KEPT_MS = 300000;
  const keptResults = new WeakMap();
  const _clock = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : 0);
  const supportDismissed = () => {
    try { return window.localStorage.getItem(SUPPORT_KEY) === '1'; } catch { return false; }
  };
  const ownDonateFooter = (t) => `
    <footer class="donate" data-source="own-card">
      <a href="https://buymeacoffee.com/macsiem" target="_blank" rel="noopener noreferrer">${_esc(t('Support development'))}</a>
      <button type="button" data-action="dismiss-support" aria-label="${_esc(t('Dismiss support link'))}">×</button>
    </footer>`;

  const LABELS = Object.freeze({
    configuration: 'Configuration', automations: 'Automations', scripts: 'Scripts',
    scenes: 'Scenes', packages: 'Packages', entity_registry: 'Entity names',
  });
  // Reload services the server may recommend instead of a full restart.
  const RELOAD_LABELS = Object.freeze({ automation: 'Automations', script: 'Scripts', scene: 'Scenes' });
  const ERROR_MESSAGES = Object.freeze({
    authorization_required: 'Administrator access is required.',
    not_loaded: 'The Encoding Fixer integration is not running. Add or reload it in Settings → Devices & services, then try again.',
    integration_unavailable: 'The Encoding Fixer integration is not responding. Reload it in Settings → Devices & services and try again.',
    invalid_target_selection: 'Select at least one place to check.',
    invalid_change_selection: 'The selected results are out of date. Check again.',
    preview_unavailable: 'These results are out of date. Check again.',
    stale_preview: 'A file or name changed in the meantime, so nothing was fixed. Check again.',
    invalid_utf8: 'A selected file is saved in a different encoding than UTF-8, so nothing was fixed. Save it as UTF-8 in an editor.',
    invalid_yaml: 'A selected file has an error that Home Assistant cannot read, so nothing was fixed. Correct the file in an editor and check again.',
    unsafe_or_unavailable_target: 'A file cannot be read or is a link to another place, so nothing was fixed.',
    backup_failed: 'The backup could not be made, so nothing was fixed. Check free disk space.',
    rollback_failed: 'Something went wrong and some files may be only partly changed. Do not try again: open Settings → System → Repairs, which says what to do.',
    operation_id_reused: 'This request was already sent. Check again.',
    confirmation_required: 'Tick the box above the button first.',
    too_many_findings: 'Too many results at once. Select fewer.',
    apply_failed: 'The fix failed and nothing was changed. Check again.',
    restore_failed: 'The backup could not be restored. The current files stay as they were.',
    restore_preview_failed: 'This backup cannot be restored: something in it is damaged or missing. Nothing was changed.',
    restore_preview_unavailable: 'The summary of this backup is out of date. Nothing was restored. Read the new one and confirm again.',
    stale_restore_preview: 'A file changed in the meantime. Nothing was restored. Read the new summary and confirm again.',
    request_failed: 'That did not work. Try again.',
    read_only_target: 'A file is protected against changes (read-only). Nothing was changed. Allow writing to it and try again.',
    connection_lost: 'The connection to Home Assistant was lost. Try again when it is back.',
    result_unknown: 'The connection to Home Assistant was lost, so it is not known whether the change was saved. Check again to see. The backup is under Backups.',
    write_failed: 'A file could not be saved, so everything was put back as it was. Check free disk space, then check again.',
    undo_unavailable: 'It is too late to undo. You can still restore the files under Backups.',
    undo_conflict: 'Nothing was undone, because a fixed file or name has changed since. If you still want the earlier files, restore them under Backups.',
    undo_failed: 'Undo did not work and nothing was changed. Restore the files under Backups instead.',
  });

  // ---------------------------------------------------------------------------
  // Mojibake detection: a faithful port of custom_components/ha_encoding_fixer/
  // scanner.py (detect_mojibake and its helpers). The card on its own uses it
  // for its read-only check; tests compare both on shared fixtures.
  // Python codecs cp1252 / cp1250 for bytes 0x80–0xFF; 0 = undefined byte
  // (Python's strict decoder rejects it). Bytes 0x00–0x7F are ASCII.
  const CP1252_HIGH = [0x20AC,0,0x201A,0x0192,0x201E,0x2026,0x2020,0x2021,0x02C6,0x2030,0x0160,0x2039,0x0152,0,0x017D,0,0,0x2018,0x2019,0x201C,0x201D,0x2022,0x2013,0x2014,0x02DC,0x2122,0x0161,0x203A,0x0153,0,0x017E,0x0178,0x00A0,0x00A1,0x00A2,0x00A3,0x00A4,0x00A5,0x00A6,0x00A7,0x00A8,0x00A9,0x00AA,0x00AB,0x00AC,0x00AD,0x00AE,0x00AF,0x00B0,0x00B1,0x00B2,0x00B3,0x00B4,0x00B5,0x00B6,0x00B7,0x00B8,0x00B9,0x00BA,0x00BB,0x00BC,0x00BD,0x00BE,0x00BF,0x00C0,0x00C1,0x00C2,0x00C3,0x00C4,0x00C5,0x00C6,0x00C7,0x00C8,0x00C9,0x00CA,0x00CB,0x00CC,0x00CD,0x00CE,0x00CF,0x00D0,0x00D1,0x00D2,0x00D3,0x00D4,0x00D5,0x00D6,0x00D7,0x00D8,0x00D9,0x00DA,0x00DB,0x00DC,0x00DD,0x00DE,0x00DF,0x00E0,0x00E1,0x00E2,0x00E3,0x00E4,0x00E5,0x00E6,0x00E7,0x00E8,0x00E9,0x00EA,0x00EB,0x00EC,0x00ED,0x00EE,0x00EF,0x00F0,0x00F1,0x00F2,0x00F3,0x00F4,0x00F5,0x00F6,0x00F7,0x00F8,0x00F9,0x00FA,0x00FB,0x00FC,0x00FD,0x00FE,0x00FF];
  const CP1250_HIGH = [0x20AC,0,0x201A,0,0x201E,0x2026,0x2020,0x2021,0,0x2030,0x0160,0x2039,0x015A,0x0164,0x017D,0x0179,0,0x2018,0x2019,0x201C,0x201D,0x2022,0x2013,0x2014,0,0x2122,0x0161,0x203A,0x015B,0x0165,0x017E,0x017A,0x00A0,0x02C7,0x02D8,0x0141,0x00A4,0x0104,0x00A6,0x00A7,0x00A8,0x00A9,0x015E,0x00AB,0x00AC,0x00AD,0x00AE,0x017B,0x00B0,0x00B1,0x02DB,0x0142,0x00B4,0x00B5,0x00B6,0x00B7,0x00B8,0x0105,0x015F,0x00BB,0x013D,0x02DD,0x013E,0x017C,0x0154,0x00C1,0x00C2,0x0102,0x00C4,0x0139,0x0106,0x00C7,0x010C,0x00C9,0x0118,0x00CB,0x011A,0x00CD,0x00CE,0x010E,0x0110,0x0143,0x0147,0x00D3,0x00D4,0x0150,0x00D6,0x00D7,0x0158,0x016E,0x00DA,0x0170,0x00DC,0x00DD,0x0162,0x00DF,0x0155,0x00E1,0x00E2,0x0103,0x00E4,0x013A,0x0107,0x00E7,0x010D,0x00E9,0x0119,0x00EB,0x011B,0x00ED,0x00EE,0x010F,0x0111,0x0144,0x0148,0x00F3,0x00F4,0x0151,0x00F6,0x00F7,0x0159,0x016F,0x00FA,0x0171,0x00FC,0x00FD,0x0163,0x02D9];
  const Mojibake = (() => {
    // One table per wrong decoding: character → byte 0x80–0xFF. A byte the code
    // page leaves undefined stands for the C1 control of the same number.
    const byteTable = (high) => {
      const table = new Map();
      for (let byte = 0x80; byte < 0x100; byte += 1) table.set(String.fromCharCode((high && high[byte - 0x80]) || byte), byte);
      return table;
    };
    const ENCODINGS = [['latin-1', byteTable(null)], ['cp1252', byteTable(CP1252_HIGH)], ['cp1250', byteTable(CP1250_HIGH)]];
    const TYPOGRAPHIC = new Set('\u201c\u201d\u2018\u2019\u2026\u2013\u2014\u2122\u2039\u203a\u00ab\u00bb\u00a0\u00ae\u00a9\u00b0\u00b7\u2022\u00b9\u00b2\u00b3');
    const EXPONENTS = new Set('\u00b9\u00b2\u00b3');
    const JOINERS = new Set('\u2013\u2014\u2019\u2026\u00a0');
    const OPENERS = new Set('\u201e\u201c\u2018\u201a\u00ab\u2039\u00a0"\'([');
    const BROKEN_LEADS = '\u00c3\u00c2\u00c4\u00c5\u0139\u0102';
    const CUT_OFF = new RegExp(`[${BROKEN_LEADS}]|\u00e2[\u20ac\u201e\u2020\u2021\u2026\u2013\u201d]|\u00f0\u0178|\u0111\u017a`, 'g');
    const LAST_A = /\u00e2(?!\p{L})/u;
    const C1 = /[\u0080-\u009f]/;
    const SUSPICIOUS = /[\u00c3\u00c4\u00c5][\u0080-\u00bf]/;
    const between = (low, high) => [...new Set(ENCODINGS.flatMap(([, table]) => [...table].filter(([, byte]) => byte >= low && byte <= high).map(([char]) => char)))]
      .map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
    const PAIR = new RegExp(`[${between(0xC2, 0xF4)}][${between(0x80, 0xBF)}]`);
    const isUpper = (char) => char !== '' && char.toLowerCase() !== char;
    const isLower = (char) => char !== '' && char.toLowerCase() === char && char.toUpperCase() !== char;
    const isLetter = (char) => char !== '' && (char.toLowerCase() !== char || char.toUpperCase() !== char);

    // One strict multi-byte UTF-8 character: [code point, length] or null.
    const decodeAt = (data, index) => {
      const lead = data[index];
      let low = 0x80; let high = 0xBF; let size; let codepoint;
      if (lead >= 0xC2 && lead <= 0xDF) { size = 2; codepoint = lead & 0x1F; }
      else if (lead >= 0xE0 && lead <= 0xEF) { size = 3; codepoint = lead & 0x0F; if (lead === 0xE0) low = 0xA0; else if (lead === 0xED) high = 0x9F; }
      else if (lead >= 0xF0 && lead <= 0xF4) { size = 4; codepoint = lead & 0x07; if (lead === 0xF0) low = 0x90; else if (lead === 0xF4) high = 0x8F; }
      else return null;
      if (index + size > data.length) return null;
      for (let position = index + 1; position < index + size; position += 1) {
        const byte = data[position];
        if (!(byte >= low && byte <= high)) return null;
        low = 0x80; high = 0xBF;
        codepoint = (codepoint << 6) | (byte & 0x3F);
      }
      return [codepoint, size];
    };

    // Whether a sequence can only be broken text, not correct writing
    // (scanner._is_certain).
    const isCertain = (chars, data, start, size, before) => {
      const lead = data[start];
      const end = start + size;
      if (size === 4) return true;
      if (size === 3) {
        if (lead !== 0xE2 && before >= '\u2e80') return true;
        const rest = chars.slice(start + 1, end);
        return rest[0] !== '\u00a0' && !(lead !== 0xE2 && rest.includes('\u20ac'))
          && rest.some((char) => !TYPOGRAPHIC.has(char) && (lead === 0xE2 || !isLetter(char)));
      }
      if (isLower(before)) return true;
      const tail = chars[start + 1];
      const first = chars[start];
      let after = end < chars.length ? chars[end] : '';
      const following = after && data[end] >= 0xC2 ? decodeAt(data, end) : null;
      if (following) after = String.fromCodePoint(following[0]);
      if (lead > 0xC5 && (before >= '\u0370' || (following && following[0] >= 0x370))) return true;
      if (isLetter(tail)) return isLower(tail) || !'\u00c4\u0139'.includes(first) ? lead >= 0xC2 && lead <= 0xC5 : isLower(after);
      if (!TYPOGRAPHIC.has(tail) || (EXPONENTS.has(tail) && first !== '\u00c5')) return true;
      const opened = OPENERS.has(before);
      if (tail === '\u00a0') return first === '\u00c2' && !isLetter(before) && !opened;
      if (tail === '\u2026' && following && data[end] === 0xE2) return true;
      if (JOINERS.has(tail)) {
        if (tail === '\u2026' && isUpper(before) && isLower(after)) return true;
        return '\u00c3\u0102\u00c2'.includes(first) && isLower(after) && !isLetter(before) && !opened && !(tail === '\u2019' && after === 's');
      }
      if (isLetter(after)) return true;
      return '\u00c3\u0102\u00c2'.includes(first) && !isUpper(before) && !opened;
    };

    // Whether a repaired character belongs to a word, a unit or is a symbol
    // (scanner._is_evidence).
    const isEvidence = (parts, index) => {
      if (parts[index].codePointAt(0) >= 0x2000) return true;
      const around = [index ? parts[index - 1] : '', index + 1 < parts.length ? parts[index + 1] : ''];
      return isLetter(parts[index]) ? around.some(isLetter) : around.some((char) => /^[\p{L}\p{N}]$/u.test(char));
    };

    // Undo one wrong decoding of a whole value: [text, repaired characters].
    const decodePass = (value, table) => {
      const chars = [...value];
      const data = chars.map((char) => char < '\x80' ? char.charCodeAt(0) : table.get(char) ?? -1);
      const parts = [];
      const repaired = [];
      let scripts = 0;
      for (let index = 0; index < chars.length;) {
        const char = chars[index];
        if (char < '\x80') { parts.push(char); index += 1; continue; }
        const lead = data[index];
        const decoded = lead >= 0xC2 ? decodeAt(data, index) : null;
        if (!decoded) return null;
        const [codepoint, size] = decoded;
        if ((codepoint >= 0x2000 && codepoint <= 0x200A) || codepoint === 0x2028 || codepoint === 0x2029
          || (codepoint & 0xFFFE) === 0xFFFC || (codepoint & 0xFFFE) === 0xFFFE || codepoint > 0x1FFFF) return null;
        const text = String.fromCodePoint(codepoint);
        if (size === 2 && lead > 0xC5 && !table.has(text)) {
          if (codepoint < 0x370 || codepoint > 0x45F) return null;
          scripts += 1;
        } else if (size === 3 && lead !== 0xE2 && lead !== 0xEF && !(codepoint >= 0x1E00 && codepoint <= 0x1EFF)) scripts += 1;
        // A character that was broken twice: both of its halves in a row.
        const previous = parts.length - 1;
        const continues = (char) => { const byte = table.get(char) || 0; return byte >= 0x80 && byte < 0xC0; };
        const rest = index + size < data.length ? decodeAt(data, index + size) : null;
        const firstHalf = BROKEN_LEADS.includes(text) && rest !== null && rest[0] !== 0xA0 && continues(String.fromCodePoint(rest[0]));
        const secondHalf = repaired.length > 0 && repaired[repaired.length - 1] === previous
          && BROKEN_LEADS.includes(parts[previous]) && continues(text);
        if (!firstHalf && !secondHalf && !isCertain(chars, data, index, size, previous >= 0 ? parts[previous] : '')) return null;
        repaired.push(parts.length);
        parts.push(text);
        index += size;
      }
      if (scripts === 1 || !repaired.some((index) => isEvidence(parts, index))) return null;
      return [parts.join(''), repaired.length];
    };

    // Whether a repaired value still holds a trace of damage.
    const isLeftover = (value) => {
      if (C1.test(value) || value.includes('\ufffd') || LAST_A.test(value)) return true;
      for (const match of value.matchAll(CUT_OFF)) {
        if (match[0].length === 2 || (match.index && isLower(value[match.index - 1]))) return true;
      }
      if (!PAIR.test(value)) return false;
      const chars = [...value];
      return ENCODINGS.some(([, table]) => {
        const data = chars.map((char) => table.get(char) ?? 0);
        return data.some((byte, index) => byte >= 0xC2 && decodeAt(data, index) !== null);
      });
    };

    // Text shown between quotation marks inside a longer one.
    // (No look-behind: older Safari cannot parse it.)
    const QUOTED = '"[^"]*"|(^|[^\\p{L}\\p{N}])\'[^\']*\'(?![\\p{L}\\p{N}])';
    const withoutQuoted = (value) => value.replace(new RegExp(QUOTED, 'gu'), '$1');
    const onlyQuoted = new RegExp(`^(?:${QUOTED})$`, 'u');
    const isAscii = (value) => /^[\x00-\x7f]*$/.test(value);

    // The exact original text and the method, or null: all or nothing.
    const repairEncoding = (value) => {
      if (isAscii(value) || value.includes('\ufffd') || !PAIR.test(value)) return null;
      if (isAscii(withoutQuoted(value)) && !onlyQuoted.test(value)) return null;
      let text = value;
      let method = '';
      for (let step = 0; step < 4; step += 1) {
        let best = null;
        for (const [name, table] of ENCODINGS) {
          const result = decodePass(text, table);
          if (result && (!best || result[1] > best[1])) {
            best = result;
            if (step === 0) method = `${name}-roundtrip`;
          }
        }
        if (!best) break;
        [text] = best;
      }
      return text === value || isLeftover(text) ? null : [text, method];
    };

    // Literal \uXXXX escapes: all of them or none.
    const ESCAPE = /\\+(?:U([0-9A-Fa-f]{8})|u([0-9A-Fa-f]{4}))/g;
    const hasEscape = (value) => value.search(ESCAPE) >= 0;
    const decodeEscapes = (value) => {
      if (!value.includes('\\') || !isAscii(value) || value.includes('{{') || value.includes('{%')
        || /\[[^\]]*\\[uU][^\]]*\]/.test(value)) return value;
      const outside = withoutQuoted(value);
      if (outside !== value && !hasEscape(outside)) return value;
      const parts = [];
      const decoded = [];
      let position = 0;
      for (const match of value.matchAll(ESCAPE)) {
        const cp = parseInt(match[1] || match[2], 16);
        if (match[0].length !== (match[1] ? 10 : 6) || cp > 0x10FFFF || cp < 0xA0
          || (cp >= 0x2028 && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069) || (cp >= 0xD800 && cp <= 0xDFFF)
          || cp === 0xFEFF || cp === 0xFFFD || (cp & 0xFFFE) === 0xFFFE) return value;
        parts.push(...value.slice(position, match.index));
        decoded.push(parts.length);
        parts.push(String.fromCodePoint(cp));
        position = match.index + match[0].length;
      }
      parts.push(...value.slice(position));
      if (!decoded.some((index) => isEvidence(parts, index))) return value;
      const text = parts.join('');
      return isLeftover(text) ? value : text;
    };
    const repair = (value) => {
      const repaired = repairEncoding(value);
      // Escapes next to broken characters: two kinds of damage, no repair.
      if (repaired) return hasEscape(value) ? [value, ''] : repaired;
      return [decodeEscapes(value), 'pattern-replace'];
    };
    const detect = (value) => {
      if (!value || typeof value !== 'string') return null;
      const [fixed, method] = repair(value);
      if (fixed !== value) return { original: value, fixed, method, uncertain: false };
      if (SUSPICIOUS.test(value)) return { original: value, fixed: value, method: 'suspicious', uncertain: true };
      return null;
    };
    const fix = (value) => (value && typeof value === 'string' ? repair(value)[0] : value);
    return Object.freeze({ detect, fix, decodeAt });
  })();

  const PL = Object.freeze({
  "Support development": "Wesprzyj rozwój",
  "Try again": "Spróbuj ponownie",
  "The list of places to check could not be read.": "Nie udało się odczytać listy miejsc do sprawdzenia.",
  "There is nothing to check here.": "Nie ma tu niczego do sprawdzenia.",
  "Fixed {count:places}. Backup: {backup}. Restart Home Assistant to see the result.": "Naprawiono {count:places}. Kopia zapasowa: {backup}. Uruchom ponownie Home Assistant, aby zobaczyć wynik.",
  "Dismiss support link": "Ukryj link wsparcia",
  "Configuration": "Konfiguracja",
  "Automations": "Automatyzacje",
  "Scripts": "Skrypty",
  "Scenes": "Sceny",
  "Packages": "Pakiety",
  "Entity names": "Nazwy encji",
  "Administrator access is required.": "Wymagane uprawnienia administratora.",
  "The Encoding Fixer integration is not responding. Reload it in Settings → Devices & services and try again.": "Integracja Encoding Fixer nie odpowiada. Załaduj ją ponownie w menu Ustawienia → Urządzenia oraz usługi i spróbuj jeszcze raz.",
  "Select at least one place to check.": "Wybierz co najmniej jedno miejsce do sprawdzenia.",
  "The selected results are out of date. Check again.": "Wybrane wyniki są nieaktualne. Sprawdź ponownie.",
  "These results are out of date. Check again.": "Te wyniki są już nieaktualne. Sprawdź ponownie.",
  "A file or name changed in the meantime, so nothing was fixed. Check again.": "W międzyczasie zmienił się plik lub nazwa, więc niczego nie naprawiono. Sprawdź ponownie.",
  "A selected file is saved in a different encoding than UTF-8, so nothing was fixed. Save it as UTF-8 in an editor.": "Wybrany plik jest zapisany w innym kodowaniu niż UTF-8, więc niczego nie naprawiono. Zapisz go w edytorze jako UTF-8.",
  "A selected file has an error that Home Assistant cannot read, so nothing was fixed. Correct the file in an editor and check again.": "Wybrany plik ma błąd, przez który Home Assistant nie może go odczytać, więc niczego nie naprawiono. Popraw plik w edytorze i sprawdź ponownie.",
  "A file cannot be read or is a link to another place, so nothing was fixed.": "Pliku nie można odczytać albo jest odnośnikiem do innego miejsca, więc niczego nie naprawiono.",
  "The backup could not be made, so nothing was fixed. Check free disk space.": "Nie udało się zrobić kopii zapasowej, więc niczego nie naprawiono. Sprawdź wolne miejsce na dysku.",
  "Something went wrong and some files may be only partly changed. Do not try again: open Settings → System → Repairs, which says what to do.": "Coś poszło nie tak i część plików może być zmieniona tylko do połowy. Nie próbuj ponownie: otwórz Ustawienia → System → Problemy, tam jest napisane, co zrobić.",
  "This request was already sent. Check again.": "To polecenie zostało już wysłane. Sprawdź ponownie.",
  "Tick the box above the button first.": "Najpierw zaznacz pole nad przyciskiem.",
  "Too many results at once. Select fewer.": "Za dużo wyników naraz. Zaznacz mniej.",
  "The fix failed and nothing was changed. Check again.": "Naprawa się nie udała i niczego nie zmieniono. Sprawdź ponownie.",
  "The backup could not be restored. The current files stay as they were.": "Nie udało się przywrócić kopii. Obecne pliki zostały bez zmian.",
  "That did not work. Try again.": "Nie udało się. Spróbuj ponownie.",
  "Found {count:places} to fix.": "Znaleziono {count:places} do naprawy.",
  "Nothing to fix was found.": "Nie znaleziono niczego do naprawy.",
  "Select what to fix and tick the box above the button.": "Wybierz, co naprawić, i zaznacz pole nad przyciskiem.",
  "Fixed {count:places}. Backup: {backup}.": "Naprawiono {count:places}. Kopia zapasowa: {backup}.",
  "Choose a backup and tick the box above the button.": "Wybierz kopię i zaznacz pole nad przyciskiem.",
  "Restored {count:files}. Restart Home Assistant to see the result.": "Przywrócono {count:files}. Uruchom ponownie Home Assistant, aby zobaczyć wynik.",
  "Reading what can be checked…": "Odczytuję, co można sprawdzić…",
  "Can be checked": "Można sprawdzić",
  "Not used here": "Nie ma w tej instalacji",
  "Press Check to see what can be fixed. Checking changes nothing.": "Naciśnij Sprawdź, aby zobaczyć, co można naprawić. Samo sprawdzenie niczego nie zmienia.",
  "No broken characters to fix were found.": "Nie znaleziono krzaczków do naprawy.",
  "Found: {count:places}": "Znaleziono: {count:places}",
  "Select all": "Zaznacz wszystkie",
  "Line {line}": "Wiersz {line}",
    "{count:files}": "{count:files}",
  " · cannot be restored here": " · nie można tu przywrócić",
  "Backups": "Kopie zapasowe",
  "Go back to earlier files": "Powrót do wcześniejszych plików",
  "Refresh the list": "Odśwież listę",
  "Every fix first makes a backup here. Its name is the date and time.": "Każda naprawa najpierw robi tu kopię. Jej nazwa to data i godzina.",
  "Only files can be restored here. Correct entity names by hand.": "Tutaj przywrócisz tylko pliki. Nazwy encji popraw ręcznie.",
  " · without entity names": " · bez nazw encji",
  "Reading the copy…": "Odczytywanie kopii…",
  "To be restored: {count:files} ({parts}).": "Do przywrócenia: {count:files} ({parts}).",
  "Different from the current files: {different}. Missing now and created again: {missing}.": "Różnią się od obecnych: {different}. Teraz ich nie ma i powstaną ponownie: {missing}.",
  "The current files are copied first, so you can return to them the same way.": "Najpierw powstaje kopia obecnych plików, więc możesz do nich wrócić w ten sam sposób.",
  "Entity names from this backup are not restored. Correct them by hand.": "Nazwy encji z tej kopii nie wrócą. Popraw je ręcznie.",
  "I want to bring back the files from this backup, without the entity names.": "Chcę przywrócić pliki z tej kopii, bez nazw encji.",
  "Entity names stay as they are.": "Nazwy encji zostały bez zmian.",
  "This backup cannot be restored: something in it is damaged or missing. Nothing was changed.": "Tej kopii nie można przywrócić: coś w niej jest uszkodzone albo czegoś brakuje. Niczego nie zmieniono.",
  "The summary of this backup is out of date. Nothing was restored. Read the new one and confirm again.": "Podsumowanie tej kopii jest nieaktualne. Niczego nie przywrócono. Przeczytaj nowe i potwierdź jeszcze raz.",
  "A file changed in the meantime. Nothing was restored. Read the new summary and confirm again.": "W międzyczasie zmienił się plik. Niczego nie przywrócono. Przeczytaj nowe podsumowanie i potwierdź jeszcze raz.",
  "The Encoding Fixer integration is not running. Add or reload it in Settings → Devices & services, then try again.": "Integracja Encoding Fixer nie działa. Dodaj ją lub załaduj ponownie w menu Ustawienia → Urządzenia oraz usługi, a potem spróbuj ponownie.",
  "Backup": "Kopia zapasowa",
  "Choose a backup…": "Wybierz kopię zapasową…",
  "I want to bring back the files from this backup.": "Chcę przywrócić pliki z tej kopii.",
  "Restore this backup": "Przywróć tę kopię",
  "Connecting to Home Assistant…": "Łączenie z Home Assistant…",
  "For administrators": "Dla administratora",
  "Only an administrator can use this": "Tego może użyć tylko administrator",
  "Checking reads the configuration of Home Assistant, and fixing changes it.": "Sprawdzanie odczytuje konfigurację Home Assistant, a naprawa ją zmienia.",
  "Works only on your Home Assistant": "Działa tylko w Twoim Home Assistant",
  "Finds and fixes broken characters, such as Ã© instead of é, in names and configuration files. Makes a backup before every fix.": "Znajduje i naprawia krzaczki zamiast polskich liter (Å‚ → ł) w nazwach i plikach konfiguracji. Przed każdą naprawą robi kopię zapasową.",
  "Admin": "Administrator",
  "Sections": "Sekcje",
  "Step 1": "Krok 1",
  "What to check": "Co sprawdzić",
  "Not used here: {count}": "Czego tu nie ma: {count}",
  "Changes nothing": "Niczego nie zmienia",
  "Please wait…": "Chwileczkę…",
  "Check": "Sprawdź",
  "Step 2": "Krok 2",
  "What to fix": "Co naprawić",
  "Clear results": "Wyczyść wyniki",
  "Not everything could be checked: a file is missing, cannot be read or is not saved as UTF-8.": "Nie wszystko udało się sprawdzić: któregoś pliku nie ma, nie da się go odczytać albo nie jest zapisany jako UTF-8.",
  "Fix {count:places}": "Napraw {count:places}",
  "Fix": "Napraw",
  "Select what to fix": "Wybierz, co naprawić",
  "Fixed {count:places}. Backup: {backup}. Reload {targets} to see the result.": "Naprawiono {count:places}. Kopia zapasowa: {backup}. Aby zobaczyć wynik, załaduj ponownie: {targets}.",
  "Restored {count:files}. Reload {targets} to see the result.": "Przywrócono {count:files}. Aby zobaczyć wynik, załaduj ponownie: {targets}.",
  "Reload {targets}": "Załaduj ponownie: {targets}",
  "Open sidebar": "Otwórz pasek boczny",
  "Showing the first {count} of {total} results. Fix them, then check again for the rest.": "Widać pierwsze {count} z {total} wyników. Napraw je, a potem sprawdź ponownie, aby zobaczyć resztę.",
  "Reloaded: {targets}.": "Załadowano ponownie: {targets}.",
  "Reloading did not work. Try again or restart Home Assistant.": "Nie udało się załadować ponownie. Spróbuj jeszcze raz albo uruchom ponownie Home Assistant.",
  "On its own this card finds broken characters in names (Ã© instead of é) and changes nothing. Fixing needs the Encoding Fixer integration.": "Sama karta znajduje krzaczki w nazwach (Å‚ zamiast ł) i niczego nie zmienia. Do naprawy potrzebna jest integracja Encoding Fixer.",
  "Check only": "Samo sprawdzenie",
  "Find broken characters in names": "Znajdź krzaczki w nazwach",
  "Checks the names of entities, devices and areas, and the titles on dashboards. Changes nothing.": "Sprawdza nazwy encji, urządzeń i obszarów oraz tytuły na pulpitach. Niczego nie zmienia.",
  "Check names": "Sprawdź nazwy",
  "Check again": "Sprawdź ponownie",
  "Checking…": "Sprawdzanie…",
  "Found: {count:places}": "Znaleziono: {count:places}",
  "No broken characters were found.": "Nie znaleziono krzaczków.",
  "Some places could not be read: {sources}. The rest was checked.": "Nie udało się odczytać: {sources}. Reszta jest sprawdzona.",
  "Showing the first {count} of {total} results.": "Widać pierwsze {count} z {total} wyników.",
  "The check did not work. Try again.": "Nie udało się sprawdzić. Spróbuj ponownie.",
  "Fixing needs the integration. It also makes a backup.": "Do naprawy potrzebna jest integracja. Robi też kopię zapasową.",
  "Move to the integration": "Przejście na integrację",
  "Before": "Przed",
  "After": "Po",
  "Entity name": "Nazwa encji",
  "Entity name from its integration": "Nazwa encji nadana przez jej integrację",
  "Device name": "Nazwa urządzenia",
  "Device name from its integration": "Nazwa urządzenia nadana przez jej integrację",
  "Area name": "Nazwa obszaru",
  "Dashboard resource": "Dodatek pulpitu",
  "Dashboard text": "Tekst na pulpicie",
  "entity names": "nazwy encji",
  "device names": "nazwy urządzeń",
  "area names": "nazwy obszarów",
  "dashboard resources": "dodatki pulpitu",
  "dashboards": "pulpity",
  "Encoding Fixer works best with its integration": "Encoding Fixer działa najlepiej z integracją",
  "Only the integration provides:": "Tylko integracja daje:",
  "fixing, with a backup and Undo": "naprawianie, z kopią zapasową i przyciskiem Cofnij",
  "checking files: configuration, automations, scripts, scenes and packages": "sprawdzanie plików: konfiguracji, automatyzacji, skryptów, scen i pakietów",
  "restoring a backup": "przywracanie kopii zapasowej",
  "checking from an automation, and sensors": "sprawdzanie z automatyzacji i czujniki",
  "a page in the sidebar": "strona w pasku bocznym",
  "New features come only to the integration.": "Nowe funkcje pojawiają się tylko w integracji.",
  "Close": "Zamknij",
  "A file could not be saved, so everything was put back as it was. Check free disk space, then check again.": "Nie udało się zapisać pliku, więc wszystko wróciło do poprzedniego stanu. Zajrzyj, czy jest wolne miejsce na dysku, i sprawdź ponownie.",
  "It is too late to undo. You can still restore the files under Backups.": "Na cofnięcie jest już za późno. Pliki możesz przywrócić w sekcji Kopie zapasowe.",
  "Nothing was undone, because a fixed file or name has changed since. If you still want the earlier files, restore them under Backups.": "Niczego nie cofnięto, bo naprawiony plik lub nazwa zmieniły się od tamtej pory. Jeśli nadal chcesz wcześniejsze pliki, przywróć je w sekcji Kopie zapasowe.",
  "Undo did not work and nothing was changed. Restore the files under Backups instead.": "Nie udało się cofnąć i niczego nie zmieniono. Przywróć pliki w sekcji Kopie zapasowe.",
  "I want to fix {count:places}.": "Chcę naprawić {count:places}.",
  "This fixes {count:places}: {parts}.": "Ta naprawa poprawi {count:places}: {parts}.",
  "{target}: {count:lines}": "{target}: {count:lines}",
  "{target}: {count:names}": "{target}: {count:names}",
  "For example: {examples}.": "Na przykład: {examples}.",
  "The text from files is not shown here, because it may hold passwords.": "Treści plików tu nie widać, bo mogą być w nich hasła.",
  "A backup is made first. For 30 seconds after the fix you can press Undo. Later you can restore the files under Backups.": "Najpierw powstanie kopia zapasowa. Przez 30 sekund po naprawie możesz nacisnąć Cofnij. Później przywrócisz pliki w sekcji Kopie zapasowe.",
  "Entity names can be undone only within those 30 seconds. After that, correct them by hand.": "Nazwy encji cofniesz tylko w ciągu tych 30 sekund. Później popraw je ręcznie.",
  "Undo ({seconds} s)": "Cofnij ({seconds} s)",
  "Undoing…": "Cofanie…",
  "broken characters": "krzaczki",
  "invisible character at the start of the file": "niewidoczny znak na początku pliku",
  "A file is protected against changes (read-only). Nothing was changed. Allow writing to it and try again.": "Plik jest zabezpieczony przed zmianami (tylko do odczytu). Niczego nie zmieniono. Zezwól na jego zapis i spróbuj ponownie.",
  "The connection to Home Assistant was lost. Try again when it is back.": "Utracono połączenie z Home Assistant. Spróbuj ponownie, gdy wróci.",
  "The connection to Home Assistant was lost, so it is not known whether the change was saved. Check again to see. The backup is under Backups.": "Połączenie z Home Assistant zostało przerwane i nie wiadomo, czy zmiana się zapisała. Sprawdź ponownie, aby to zobaczyć. Kopia jest w sekcji Kopie zapasowe.",
  "Undone: {count:places}. Everything is as before the fix.": "Cofnięto: {count:places}. Jest tak jak przed naprawą.",
  "Undone: {count:places}. Everything is as before the fix. Reload {targets} to see the result.": "Cofnięto: {count:places}. Jest tak jak przed naprawą. Aby zobaczyć wynik, załaduj ponownie: {targets}.",
  "Undone: {count:places}. Everything is as before the fix. Restart Home Assistant to see the result.": "Cofnięto: {count:places}. Jest tak jak przed naprawą. Uruchom ponownie Home Assistant, aby zobaczyć wynik.",
  "Ask an administrator of this Home Assistant.": "Poproś administratora tego Home Assistant."
});

  // One; two to four; five and more.
  const UNITS = Object.freeze({
    en: { places: ['place', 'places', 'places'], lines: ['line', 'lines', 'lines'], names: ['name', 'names', 'names'], files: ['file', 'files', 'files'] },
    pl: { places: ['miejsce', 'miejsca', 'miejsc'], lines: ['wiersz', 'wiersze', 'wierszy'], names: ['nazwa', 'nazwy', 'nazw'], files: ['plik', 'pliki', 'plików'] },
  });

  class HAEncodingFixer extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this._hass = null;
      this._admin = false;
      this._language = 'en';
      this._config = {};
      this._epoch = 0;
      this._connection = null;
      this._userId = null;
      this._initialized = false;
      this._busy = false;
      this._targets = [];
      this._targetsLoaded = false;
      this._targetsLoading = false;
      this._targetsError = false;
      this._selectedTargets = new Set();
      this._previewState = null;
      this._selectedChanges = new Set();
      this._confirmed = false;
      this._backups = [];
      this._backupsStale = false;
      this._selectedBackup = '';
      this._restoreConfirmed = false;
      this._restoreSummary = null;
      this._notice = null;
      this._reloadDomains = [];
      this._undo = null;
      this._narrow = false;
      this._integration = true;
      this._serverAbsent = false;
      this._notLoaded = false;
      this._absentCheckedAt = 0;
      this._local = null;
      this._infoClosed = null;
      this._noticeChecked = null;
      this._lastTap = null;
      this._focusWanted = null;
      this._currentChange = null;
      this._bindEvents();
      this._render();
    }

    connectedCallback() {
      if (this._undo && !this._undoTimer) this._undoTimer = setInterval(() => this._tickUndo(), 1000);
    }

    disconnectedCallback() {
      if (this._undoTimer) clearInterval(this._undoTimer);
      this._undoTimer = null;
    }

    setConfig(config) {
      const previous = this._config.default_tab;
      this._config = config || {};
      if (previous !== this._config.default_tab) this._activeSection = null;
      this._render();
    }
    getCardSize() { return 8; }
    getGridOptions() { return {columns:12, min_columns:6, min_rows:3}; }
    static getConfigElement() { return document.createElement('ha-encoding-fixer-editor'); }
    static getStubConfig() { return {type:'custom:ha-encoding-fixer'}; }

    set hass(value) {
      const hadHass = Boolean(this._hass);
      const wasAdmin = this._admin;
      const nextConnection = value?.connection || null;
      const nextUserId = value?.user?.id || null;
      const identityChanged = Boolean(this._hass) && (
        this._connection !== nextConnection || this._userId !== nextUserId ||
        wasAdmin !== Boolean(value?.user?.is_admin)
      );
      const nextLanguage = /^pl(?:[-_]|$)/i.test(value?.language || '') ? 'pl' : 'en';
      const languageChanged = this._language !== nextLanguage;
      this._language = nextLanguage;
      const themesChanged = !this._themeApplied || this._hass?.themes !== value?.themes;
      const reconnected = this._hass?.connected === false && value?.connected === true;
      this._hass = value || null;
      // Only a new HA themes object can change the scheme; ordinary state
      // pushes reuse the same reference and must not touch styles.
      if (themesChanged) {
        this._themeApplied = true;
        this.style.colorScheme = value?.themes?.darkMode ? 'dark' : 'light';
      }
      this._admin = this._isAdmin();
      if (!this._hass || identityChanged) {
        this._epoch += 1;
        this._initialized = false;
        this._busy = false;
        this._targets = [];
        this._targetsLoaded = false;
        this._targetsLoading = false;
        this._targetsError = false;
        this._selectedTargets.clear();
        this._clearPreview(false);
        this._backups = [];
        this._selectedBackup = '';
        this._restoreConfirmed = false;
        this._restoreSummary = null;
        this._notice = null;
        this._reloadDomains = [];
        this._clearUndo();
        this._serverAbsent = false;
        this._notLoaded = false;
        this._local = null;
      }
      this._connection = nextConnection;
      this._userId = nextUserId;
      const adopted = this._adoptResult();
      const integrationChanged = this._integration !== this._hasIntegration();
      this._integration = this._hasIntegration();
      if (!hadHass || !value || identityChanged || languageChanged || integrationChanged || adopted || wasAdmin !== this._isAdmin()) this._render();
      if (reconnected && this._backupsStale) void this._loadBackups();
      if (!this._integration && this._isAdmin()) this._notifyIntegrationAvailable();
      if (this._isAdmin() && this._integration && !this._initialized) {
        this._initialized = true;
        void this._initialize();
      } else if (this._serverAbsent && this._isAdmin() && this._integration
        && _clock() - this._absentCheckedAt > ABSENT_RECHECK_MS) {
        // Removed without a restart, the integration still counts as loaded.
        // Look again now and then, so adding it back needs no page reload.
        this._absentCheckedAt = _clock();
        void this._initialize();
      }
    }
    get hass() { return this._hass; }

    // Remember the result shown now, for the card that replaces this one.
    _keepResult() {
      if (!this._connection) return;
      keptResults.set(this._connection, {
        owner: this, userId: this._userId, until: _clock() + RESULT_KEPT_MS,
        notice: this._notice, reloadDomains: this._reloadDomains, undo: this._undo,
      });
    }

    _adoptResult() {
      const kept = this._connection ? keptResults.get(this._connection) : null;
      if (!kept || kept.owner === this || kept.owner.isConnected || kept.userId !== this._userId
        || !this._admin || this._busy || _clock() > kept.until) return false;
      this._notice = kept.notice;
      this._reloadDomains = kept.reloadDomains;
      if (kept.undo && !kept.undo.sending) {
        this._clearUndo();
        this._undo = kept.undo;
        this._undoTimer = setInterval(() => this._tickUndo(), 1000);
      }
      kept.owner = this;
      return true;
    }

    // Home Assistant sets `narrow` on sidebar panels when its own sidebar is
    // hidden (phones). The panel then needs its own button to open it.
    set narrow(value) {
      const next = Boolean(value);
      if (next === this._narrow) return;
      this._narrow = next;
      this._render();
    }
    get narrow() { return this._narrow; }

    _isPanel() { return false; }

    _toolbar() {
      if (!this._isPanel() || !this._narrow) return '';
      const label = _esc(this._t('Open sidebar'));
      return `<div class="panel-toolbar"><button class="menu-button" data-action="toggle-menu" type="button" aria-label="${label}" title="${label}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3,6H21V8H3V6M3,11H21V13H3V11M3,16H21V18H3V16Z"></path></svg></button><span>Encoding Fixer</span></div>`;
    }

    _t(message, values = {}) {
      const template = this._language === 'pl' ? (PL[message] || message) : message;
      return template.replace(/\{(\w+)(?::(\w+))?\}/g, (match, key, unit) => {
        if (!Object.hasOwn(values, key)) return match;
        return unit ? this._counted(values[key], unit) : _asText(values[key]);
      });
    }

    // "1 line", "2 lines"; "1 wiersz", "2 wiersze", "5 wierszy".
    _counted(value, unit) {
      const count = Number(value) || 0;
      const forms = UNITS[this._language === 'pl' ? 'pl' : 'en'][unit];
      const few = count % 10 >= 2 && count % 10 <= 4 && !(count % 100 >= 12 && count % 100 <= 14);
      return `${count} ${count === 1 ? forms[0] : few ? forms[1] : forms[2]}`;
    }

    _isAdmin() { return Boolean(this._hass?.user?.is_admin); }

    // Without the integration (for example a Dashboard download on its own)
    // there is no server to ask; the card says so instead of failing requests.
    _hasIntegration() {
      const components = this._hass?.config?.components;
      if (!components || typeof components.includes !== 'function') return true;
      return components.includes(API);
    }

    _bindEvents() {
      // A held key would press the button again and again.
      this.shadowRoot.addEventListener('keydown', (event) => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target.closest?.('button,summary,a')) event.preventDefault();
      });
      // The findings list is one Tab stop; arrows, Home and End move in it.
      this.shadowRoot.addEventListener('keydown', (event) => {
        if (!event.target.matches?.('input[data-change]')) return;
        const boxes = [...this.shadowRoot.querySelectorAll('input[data-change]')];
        const index = boxes.indexOf(event.target);
        const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: boxes.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        boxes[next]?.focus();
      });
      this.shadowRoot.addEventListener('focusin', (event) => {
        if (!event.target.matches?.('input[data-change]')) return;
        this._currentChange = event.target.dataset.change;
        this.shadowRoot.querySelectorAll('input[data-change][tabindex="0"]').forEach((box) => { box.tabIndex = -1; });
        event.target.tabIndex = 0;
        this._renderedHtml = null;
      });
      this.shadowRoot.addEventListener('click', (event) => {
        if (!event.detail) return; // keyboard and scripts
        if (this._lastTap !== null && event.timeStamp - this._lastTap < SECOND_TAP_MS) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        const button = event.target.closest?.('button[data-action]');
        this._lastTap = button && !button.disabled && !QUICK_ACTIONS.has(button.dataset.action) ? event.timeStamp : null;
      }, true);
      this.shadowRoot.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button || button.disabled) return;
        const action = button.dataset.action;
        if (action === 'section') { this._activeSection = button.dataset.section; this._render(); }
        if (action === 'preview') void this._preview();
        if (action === 'retry-targets') void this._loadTargets();
        if (action === 'apply') void this._apply();
        if (action === 'list-backups') void this._loadBackups();
        if (action === 'restore') void this._restore();
        if (action === 'reload') void this._reload();
        if (action === 'undo') void this._undoFix();
        if (action === 'toggle-menu') this.dispatchEvent(new CustomEvent('hass-toggle-menu', { bubbles: true, composed: true }));
        if (action === 'select-all') {
          this._selectedChanges = new Set((this._previewState?.findings || []).map((item) => item.change_id));
          this._confirmed = false;
          this._patchSelection();
        }
        if (action === 'clear-preview') this._clearPreview();
        if (action === 'local-scan') void this._localScan();
        if (action === 'close-integration-info') {
          this._infoClosed = MINOR;
          try { window.localStorage.setItem(INTEGRATION_INFO_KEY, MINOR); } catch { /* hidden for this page only */ }
          this._render();
        }
        if (action === 'dismiss-support') {
          try { window.localStorage.setItem(SUPPORT_KEY, '1'); } catch { /* optional preference */ }
          this._render();
        }
      });
      this.shadowRoot.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) && !(input instanceof HTMLSelectElement)) return;
        if (input.matches('[data-target]')) {
          input.checked ? this._selectedTargets.add(input.dataset.target) : this._selectedTargets.delete(input.dataset.target);
          this._clearPreview(false);
        }
        // Selecting findings only changes the confirmation and Apply controls.
        // Patch them in place so the findings list keeps its scroll position.
        if (input.matches('[data-change]')) {
          input.checked ? this._selectedChanges.add(input.dataset.change) : this._selectedChanges.delete(input.dataset.change);
          this._confirmed = false;
          this._patchSelection();
          return;
        }
        if (input.matches('[data-confirm]')) {
          this._confirmed = input.checked;
          this._patchSelection();
          return;
        }
        if (input.matches('[data-backup-select]')) {
          this._selectedBackup = input.value;
          void this._loadRestoreSummary();
          return;
        }
        if (input.matches('[data-restore-confirm]')) this._restoreConfirmed = input.checked;
        this._render();
      });
    }

    async _initialize() {
      const epoch = this._epoch;
      await Promise.allSettled([this._loadTargets(epoch), this._loadBackups(epoch)]);
    }

    async _call(type, payload = {}, epoch = this._epoch) {
      if (!this._isAdmin() || typeof this._hass?.callWS !== 'function') throw { code: 'authorization_required' };
      const result = await this._hass.callWS({ type: `${API}/${type}`, ...payload });
      if (epoch !== this._epoch || !this._hass) throw { code: 'request_cancelled' };
      return result;
    }

    // When the target list (the first request) answers "no integration here",
    // that is not an error: the card shows the same neutral line as without
    // the integration.
    _markAbsent(error) {
      if (!ABSENT_CODES.has(this._errorCode(error))) return false;
      this._serverAbsent = true;
      this._notLoaded = this._errorCode(error) === 'not_loaded';
      this._absentCheckedAt = _clock();
      this._targetsError = false;
      if (this._notice?.scope === 'targets' || this._notice?.scope === 'backups') this._notice = null;
      this._render();
      return true;
    }

    _setNotice(kind, message, values = {}) {
      this._notice = { kind, message, values };
      this._render();
    }

    _errorCode(error) {
      return _asText(error?.code || error?.error?.code || 'request_failed');
    }

    // ``writing``: the request may have changed something before the error.
    _showError(error, writing = false) {
      let code = this._errorCode(error);
      if (code === '3') { // the connection was lost (home-assistant-js-websocket)
        code = writing ? 'result_unknown' : 'connection_lost';
        if (writing) {
          this._clearPreview(false);
          // The copy made before the change may already be there.
          this._backupsStale = true;
          void this._loadBackups();
        }
      }
      this._setNotice('error', ERROR_MESSAGES[code] || ERROR_MESSAGES.request_failed);
    }

    async _loadTargets(epoch = this._epoch) {
      if (this._targetsLoading || epoch !== this._epoch) return;
      this._targetsLoading = true;
      this._render();
      try {
        const response = await this._call('targets', {}, epoch);
        if (!Array.isArray(response?.targets)) throw { code: 'request_failed' };
        const targets = response.targets;
        this._targets = targets.filter((item) => LABELS[item.target_id]);
        this._targetsLoaded = true;
        this._targetsError = false;
        if (this._serverAbsent) {
          this._serverAbsent = false;
          this._notLoaded = false;
          this._notice = null;
        }
        if (this._notice?.scope === 'targets') this._notice = null;
        if (!this._selectedTargets.size) {
          this._targets.filter((item) => item.available).forEach((item) => this._selectedTargets.add(item.target_id));
        }
        this._render();
      } catch (error) {
        if (this._markAbsent(error)) return;
        if (this._errorCode(error) !== 'request_cancelled') {
          this._targetsError = true;
          this._showError(error);
          this._notice.scope = 'targets';
        }
      } finally {
        if (epoch === this._epoch) {
          this._targetsLoading = false;
          this._render();
        }
      }
    }

    async _loadBackups(epoch = this._epoch) {
      if (!this._isAdmin()) return;
      try {
        const response = await this._call('list_backups', {}, epoch);
        // Failed attempts can allocate an empty directory without copying any file.
        // Keep real offline-only snapshots, but do not offer an empty allocation.
        if (!Array.isArray(response?.backups)) throw { code: 'request_failed' };
        this._backupsStale = false;
        this._backups = response.backups.filter((item) => Number.isInteger(item?.file_count) && item.file_count > 0);
        if (this._notice?.scope === 'backups') this._notice = null;
        if (this._selectedBackup && !this._backups.some((item) => item.backup_id === this._selectedBackup && this._canRestore(item))) {
          this._selectedBackup = '';
          this._restoreConfirmed = false;
          this._restoreSummary = null;
        }
        this._render();
      } catch (error) {
        // The result of a fix or a restore is more important than the list.
        if (this._errorCode(error) !== 'request_cancelled' && (!this._notice || this._notice.scope === 'backups')) {
          this._showError(error);
          this._notice.scope = 'backups';
        }
      }
    }

    // files_only: the copy also holds entity names; only its files come back.
    _canRestore(item) {
      return item.restorable !== false || item.files_only === true;
    }

    // Read-only: what restoring the chosen copy would change. The restore is
    // bound to exactly this summary, so a later change on the server stops it.
    async _loadRestoreSummary(epoch = this._epoch) {
      this._restoreConfirmed = false;
      const backupId = this._selectedBackup;
      if (!backupId) { this._restoreSummary = null; this._render(); return; }
      const summary = { backupId, status: 'loading' };
      this._restoreSummary = summary;
      this._render();
      let next;
      try {
        const response = await this._call('restore_preview', { backup_id: backupId }, epoch);
        if (typeof response?.preview_id !== 'string' || !response.preview_id || !Number.isInteger(response.files)) throw { code: 'request_failed' };
        next = { ...response, backupId, status: 'ready' };
      } catch (error) {
        const code = this._errorCode(error);
        if (code === 'request_cancelled') return;
        // An older integration has no summary; it restores ordinary copies as before.
        next = { backupId, status: code === 'unknown_command' ? 'unsupported' : 'error', code };
      }
      if (this._restoreSummary !== summary) return;
      this._restoreSummary = next;
      this._render();
    }

    _restoreReady() {
      const summary = this._restoreSummary;
      return Boolean(this._selectedBackup) && summary?.backupId === this._selectedBackup
        && (summary.status === 'ready' || summary.status === 'unsupported');
    }

    _clearPreview(render = true) {
      this._previewState = null;
      this._selectedChanges.clear();
      this._confirmed = false;
      if (render) this._render();
    }

    async _preview() {
      if (this._busy || !this._isAdmin()) return;
      const targetIds = [...this._selectedTargets];
      if (!targetIds.length) {
        this._setNotice('error', ERROR_MESSAGES.invalid_target_selection);
        return;
      }
      this._busy = true;
      this._notice = null;
      this._render();
      const epoch = this._epoch;
      try {
        const response = await this._call('preview', { target_ids: targetIds }, epoch);
        if (typeof response?.preview_id !== 'string' || !response.preview_id || !Array.isArray(response.findings)) throw { code: 'request_failed' };
        this._previewState = response;
        this._selectedChanges = new Set((response.findings || []).map((item) => item.change_id));
        this._confirmed = false;
        const count = this._selectedChanges.size;
        this._notice = { kind: 'success', message: count ? 'Found {count:places} to fix.' : 'Nothing to fix was found.', values: { count } };
      } catch (error) {
        if (this._errorCode(error) !== 'request_cancelled') this._showError(error);
      } finally {
        if (epoch === this._epoch) {
          this._busy = false;
          this._keepResult();
          this._render();
        }
      }
    }

    _operationId() {
      if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
      if (typeof globalThis.crypto?.getRandomValues !== 'function') {
        throw new Error('secure_random_unavailable');
      }
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
    }

    async _apply() {
      if (this._busy || !this._isAdmin()) return;
      if (!this._previewState?.preview_id || !this._selectedChanges.size || !this._confirmed) {
        this._setNotice('error', 'Select what to fix and tick the box above the button.');
        return;
      }
      this._busy = true;
      this._notice = null;
      this._reloadDomains = [];
      this._clearUndo();
      this._render();
      const epoch = this._epoch;
      const applyOperationId = this._operationId();
      try {
        const response = await this._call('apply', {
          preview_id: this._previewState.preview_id,
          change_ids: [...this._selectedChanges],
          operation_id: applyOperationId,
        }, epoch);
        if (response?.status !== 'success' || !Number.isInteger(response.changed) || response.changed < 0) throw { code: 'request_failed' };
        this._clearPreview(false);
        this._reloadDomains = this._reloadAdvice(response);
        this._notice = { kind: 'success', message: response.restart_recommended
          ? 'Fixed {count:places}. Backup: {backup}. Restart Home Assistant to see the result.'
          : this._reloadDomains.length
            ? 'Fixed {count:places}. Backup: {backup}. Reload {targets} to see the result.'
            : 'Fixed {count:places}. Backup: {backup}.', values: { count: response.changed, backup: _asText(response.backup_id), targets: this._reloadTargets() } };
        if (Number.isInteger(response.undo_seconds) && response.undo_seconds > 0) this._startUndo(applyOperationId);
        await this._loadBackups(epoch);
      } catch (error) {
        if (this._errorCode(error) !== 'request_cancelled') this._showError(error, true);
      } finally {
        if (epoch === this._epoch) {
          this._busy = false;
          this._keepResult();
          this._render();
        }
      }
    }

    async _restore() {
      if (this._busy || !this._isAdmin()) return;
      if (!this._restoreReady() || !this._restoreConfirmed) {
        this._setNotice('error', 'Choose a backup and tick the box above the button.');
        return;
      }
      this._busy = true;
      this._notice = null;
      this._reloadDomains = [];
      this._render();
      const epoch = this._epoch;
      const summary = this._restoreSummary;
      try {
        const response = await this._call('restore', {
          backup_id: this._selectedBackup,
          operation_id: this._operationId(),
          confirmed: true,
          ...(summary.preview_id ? { preview_id: summary.preview_id } : {}),
        }, epoch);
        if (response?.status !== 'success' || !Number.isInteger(response.restored) || response.restored < 0) throw { code: 'request_failed' };
        this._restoreConfirmed = false;
        this._reloadDomains = this._reloadAdvice(response);
        this._notice = { kind: 'success', message: this._reloadDomains.length && response.restart_recommended === false
          ? 'Restored {count:files}. Reload {targets} to see the result.'
          : 'Restored {count:files}. Restart Home Assistant to see the result.', values: { count: response.restored, targets: this._reloadTargets() }, extra: summary.entity_names === true ? 'Entity names stay as they are.' : '' };
        await this._loadBackups(epoch);
      } catch (error) {
        if (this._errorCode(error) !== 'request_cancelled') this._showError(error, true);
      } finally {
        if (epoch === this._epoch) {
          this._busy = false;
          this._keepResult();
          // A summary is used once: read the copy again before another restore.
          await this._loadRestoreSummary(epoch);
        }
      }
    }

    // ---- Undo: one tap = one request, for UNDO_MS after a fix --------------
    _startUndo(applyOperationId) {
      this._clearUndo();
      // The undo request's own ID is fixed now, so a repeated tap or a retry
      // can never become a second, different request.
      this._undo = { applyOperationId, operationId: this._operationId(), deadline: _clock() + UNDO_MS, sending: false };
      this._undoTimer = setInterval(() => this._tickUndo(), 1000);
    }

    _clearUndo() {
      if (this._undoTimer) clearInterval(this._undoTimer);
      this._undoTimer = null;
      this._undo = null;
    }

    _undoSeconds() {
      return this._undo ? Math.max(0, Math.ceil((this._undo.deadline - _clock()) / 1000)) : 0;
    }

    _tickUndo() {
      if (!this._undo || this._undo.sending) return;
      if (this._undoSeconds() <= 0) { this._clearUndo(); this._render(); return; }
      const button = this.shadowRoot?.querySelector('[data-action="undo"]');
      if (!button) return;
      button.textContent = this._t('Undo ({seconds} s)', { seconds: this._undoSeconds() });
      this._renderedHtml = null;
    }

    async _undoFix() {
      const undo = this._undo;
      if (!undo || undo.sending || this._busy || !this._isAdmin()) return;
      if (this._undoSeconds() <= 0) { this._clearUndo(); this._render(); return; }
      undo.sending = true;
      this._busy = true;
      this._notice = null;
      this._reloadDomains = [];
      this._render();
      const epoch = this._epoch;
      try {
        const response = await this._call('undo', { apply_operation_id: undo.applyOperationId, operation_id: undo.operationId }, epoch);
        if (response?.status !== 'success' || !Number.isInteger(response.undone) || response.undone < 0) throw { code: 'request_failed' };
        this._reloadDomains = this._reloadAdvice(response);
        this._notice = { kind: 'success', message: this._reloadDomains.length
          ? 'Undone: {count:places}. Everything is as before the fix. Reload {targets} to see the result.'
          : response.restart_recommended
            ? 'Undone: {count:places}. Everything is as before the fix. Restart Home Assistant to see the result.'
            : 'Undone: {count:places}. Everything is as before the fix.', values: { count: response.undone, targets: this._reloadTargets() } };
      } catch (error) {
        if (this._errorCode(error) !== 'request_cancelled') this._showError(error, true);
      } finally {
        if (epoch === this._epoch) {
          if (this._undo === undo) this._clearUndo();
          this._busy = false;
          this._keepResult();
          this._render();
        }
      }
    }

    _reloadAdvice(response) {
      if (response?.restart_recommended !== false || !Array.isArray(response?.reload_domains)) return [];
      return [...new Set(response.reload_domains.filter((domain) => Object.hasOwn(RELOAD_LABELS, domain)))];
    }

    _reloadTargets() {
      return this._reloadDomains.map((domain) => this._t(RELOAD_LABELS[domain])).join(', ');
    }

    async _reload() {
      const domains = [...this._reloadDomains];
      if (this._busy || !this._isAdmin() || !domains.length || typeof this._hass?.callService !== 'function') return;
      this._busy = true;
      this._render();
      const epoch = this._epoch;
      const targets = this._reloadTargets();
      try {
        for (const domain of domains) {
          await this._hass.callService(domain, 'reload');
          if (epoch !== this._epoch) return;
        }
        this._reloadDomains = [];
        this._notice = { kind: 'success', message: 'Reloaded: {targets}.', values: { targets } };
      } catch {
        if (epoch === this._epoch) this._notice = { kind: 'error', message: 'Reloading did not work. Try again or restart Home Assistant.' };
      } finally {
        if (epoch === this._epoch) {
          this._busy = false;
          this._keepResult();
          this._render();
        }
      }
    }

    // ---- The card on its own (no integration): read-only check -------------
    // Reads names through Home Assistant's own read commands, finds mojibake
    // with the same rules as the integration and shows "before → after".
    // Nothing is written: repairs need the integration (backup and rollback).
    async _localScan() {
      if (this._busy || !this._isAdmin() || typeof this._hass?.callWS !== 'function') return;
      const epoch = this._epoch;
      const hass = this._hass;
      this._busy = true;
      this._local = { status: 'scanning', findings: [], failed: [] };
      this._render();
      const read = async (type, extra = {}) => {
        if (!LOCAL_READS.includes(type)) throw { code: 'request_failed' };
        const result = await hass.callWS({ type, ...extra });
        if (epoch !== this._epoch) throw { code: 'request_cancelled' };
        return result;
      };
      const list = (value) => Array.isArray(value) ? value : [];
      const findings = [];
      const failed = [];
      const check = (source, field, ref, value) => {
        if (typeof value !== 'string' || !value) return;
        let after = value;
        let kind = 'mojibake';
        if (source === 'resource' && after.startsWith('\uFEFF')) { after = after.replace(/^\uFEFF+/, ''); kind = 'bom'; }
        const found = Mojibake.detect(after);
        if (found && !found.uncertain && found.fixed !== after) { after = found.fixed; kind = 'mojibake'; }
        if (after !== value) findings.push({ source, field, ref: _asText(ref), before: value, after, kind });
      };
      const walk = (node, ref, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 16) return;
        if (Array.isArray(node)) { node.forEach((item) => walk(item, ref, depth + 1)); return; }
        for (const key of ['title', 'name', 'heading']) check('dashboard', key, ref, node[key]);
        for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value, ref, depth + 1);
      };
      const sources = {
        entities: async () => {
          for (const item of list(await read('config/entity_registry/list'))) {
            check('entity', 'name', item?.entity_id, item?.name);
            check('entity', 'original_name', item?.entity_id, item?.original_name);
          }
        },
        devices: async () => {
          for (const item of list(await read('config/device_registry/list'))) {
            const ref = [item?.manufacturer, item?.model].filter((part) => typeof part === 'string' && part).join(' ');
            check('device', 'name_by_user', ref, item?.name_by_user);
            check('device', 'name', ref, item?.name);
          }
        },
        areas: async () => {
          for (const item of list(await read('config/area_registry/list'))) check('area', 'name', item?.area_id, item?.name);
        },
        resources: async () => {
          for (const item of list(await read('lovelace/resources'))) check('resource', 'url', item?.type || 'module', item?.url);
        },
        dashboards: async () => {
          let dashboards = [];
          let listFailed = false;
          try { dashboards = list(await read('lovelace/dashboards/list')); } catch (error) {
            if (this._errorCode(error) === 'request_cancelled') throw error;
            listFailed = true;
          }
          for (const item of dashboards) check('dashboard', 'title', item?.url_path, item?.title);
          const storage = dashboards.filter((item) => item?.mode === 'storage' && typeof item.url_path === 'string');
          for (const urlPath of [null, ...storage.map((item) => item.url_path)]) {
            let config;
            try { config = await read('lovelace/config', urlPath ? { url_path: urlPath, force: false } : { force: false }); } catch (error) {
              if (this._errorCode(error) === 'request_cancelled') throw error;
              // The default dashboard may be generated automatically or come from YAML.
              if (urlPath) listFailed = true;
              continue;
            }
            const name = urlPath || 'lovelace';
            check('dashboard', 'title', name, config?.title);
            list(config?.views).forEach((view, index) => walk(view, `${name}/${_asText(view?.path || index)}`));
          }
          if (listFailed) throw { code: 'request_failed' };
        },
      };
      try {
        for (const [id, run] of Object.entries(sources)) {
          try { await run(); } catch (error) {
            if (this._errorCode(error) === 'request_cancelled') throw error;
            failed.push(id);
          }
          // Let the page breathe between sources on large installations.
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (epoch !== this._epoch) throw { code: 'request_cancelled' };
        }
        this._local = { status: failed.length === Object.keys(sources).length ? 'error' : 'done', findings, failed };
      } catch (error) {
        if (this._errorCode(error) !== 'request_cancelled' && epoch === this._epoch) this._local = { status: 'error', findings: [], failed };
      } finally {
        if (epoch === this._epoch) {
          this._busy = false;
          this._keepResult();
          this._render();
        }
      }
    }

    // One Home Assistant notification per minor version, from an administrator's
    // session only, and only if it is not already there.
    _notifyIntegrationAvailable() {
      if (!INTEGRATION_AVAILABLE || this.preview || this._integration || !this._isAdmin()) return;
      if (this._noticeChecked === MINOR) return;
      this._noticeChecked = MINOR;
      try { if (window.localStorage.getItem(INTEGRATION_NOTICE_KEY) === MINOR) return; } catch { /* the existing-notification check still applies */ }
      const hass = this._hass;
      if (integrationNoticePending || typeof hass?.callWS !== 'function' || typeof hass?.callService !== 'function') return;
      const pl = this._language === 'pl';
      integrationNoticePending = (async () => {
        try {
          const existing = await hass.callWS({ type: 'persistent_notification/get' }).catch(() => null);
          if (!Array.isArray(existing) || !existing.some((item) => item?.notification_id === INTEGRATION_NOTIFICATION_ID)) {
            await hass.callService('persistent_notification', 'create', {
              notification_id: INTEGRATION_NOTIFICATION_ID,
              title: 'Encoding Fixer',
              message: pl
                ? `Integracja Encoding Fixer jest dostępna w HACS. Tylko ona naprawia krzaczki (Å‚ → ł) w nazwach i plikach, robi przed tym kopię zapasową i pozwala do niej wrócić. Nowe funkcje pojawiają się tylko w integracji. [Przejście na integrację](${moveUrl(true)})`
                : `The Encoding Fixer integration is available in HACS. Only the integration fixes broken characters (Ã© → é) in names and files, makes a backup first and lets you go back to it. New features come only to the integration. [Move to the integration](${moveUrl(false)})`,
            });
          }
          try { window.localStorage.setItem(INTEGRATION_NOTICE_KEY, MINOR); } catch { /* checked against the notification next time */ }
        } catch (error) {
          console.debug('[ha-encoding-fixer] integration notice not created:', error);
        } finally {
          integrationNoticePending = null;
        }
      })();
    }

    _integrationInfoVisible() {
      if (!INTEGRATION_AVAILABLE || this.preview || this._integration || !this._isAdmin()) return false;
      let closed = this._infoClosed;
      if (!closed) { try { closed = window.localStorage.getItem(INTEGRATION_INFO_KEY); } catch { closed = null; } }
      return closed !== MINOR;
    }

    _integrationInfoHtml() {
      const t = (message, values) => _esc(this._t(message, values));
      const features = [
        'fixing, with a backup and Undo',
        'checking files: configuration, automations, scripts, scenes and packages',
        'restoring a backup',
        'checking from an automation, and sensors',
        'a page in the sidebar',
      ];
      return `<aside class="integration-info" data-integration-info role="note">
          <button type="button" class="info-close" data-action="close-integration-info" aria-label="${t('Close')}" title="${t('Close')}">×</button>
          <strong>${t('Encoding Fixer works best with its integration')}</strong>
          <span>${t('Only the integration provides:')}</span>
          <ul>${features.map((item) => `<li>${t(item)}</li>`).join('')}</ul>
          <span>${t('New features come only to the integration.')} <a href="${_esc(moveUrl(this._language === 'pl'))}" target="_blank" rel="noopener noreferrer">${t('Move to the integration')}</a></span>
        </aside>`;
    }

    _localMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      const local = this._local;
      const scanning = local?.status === 'scanning';
      const button = `<button class="primary" data-action="local-scan" type="button" ${this._busy ? 'disabled' : ''}>${t(scanning ? 'Checking…' : local ? 'Check again' : 'Check names')}</button>`;
      let result = '';
      if (local?.status === 'error') result = `<div class="empty">${t('The check did not work. Try again.')}</div>`;
      else if (local?.status === 'done') {
        const findings = local.findings;
        const partial = local.failed.length ? `<div class="notice warning" data-local-partial>${t('Some places could not be read: {sources}. The rest was checked.', { sources: local.failed.map((id) => this._t(LOCAL_SOURCES[id])).join(', ') })}</div>` : '';
        const shown = findings.slice(0, LOCAL_MAX_SHOWN);
        const more = findings.length > shown.length ? `<div class="notice warning">${t('Showing the first {count} of {total} results.', { count: shown.length, total: findings.length })}</div>` : '';
        const repair = `<p class="repair-note" data-repair-needs-integration>${t('Fixing needs the integration. It also makes a backup.')}${INTEGRATION_AVAILABLE ? ` <a href="${_esc(moveUrl(this._language === 'pl'))}" target="_blank" rel="noopener noreferrer">${t('Move to the integration')}</a>` : ''}</p>`;
        result = partial + (findings.length ? `
          <div class="findings-head"><span data-local-count>${t('Found: {count:places}', { count: findings.length })}</span></div>
          ${more}
          <ul class="findings local-findings">${shown.map((item) => `
            <li class="finding local-finding" data-local-finding>
              <span class="finding-main"><strong>${t(LOCAL_FIELDS[`${item.source}/${item.field}`] || 'Dashboard text')}</strong>${item.ref ? `<small>${_escName(item.ref)}</small>` : ''}</span>
              <span class="change"><span class="before" aria-label="${t('Before')}">${_escVisible(item.before)}</span><span class="arrow" aria-hidden="true">→</span><span class="after" aria-label="${t('After')}">${_esc(item.after)}</span></span>
            </li>`).join('')}</ul>
          ${repair}` : `<div class="empty success-empty" data-local-count>${t('No broken characters were found.')}</div>`);
      }
      return `
          <section class="panel" data-local-check>
            <div class="section-title"><div><span class="eyebrow">${t('Check only')}</span><h2>${t('Find broken characters in names')}</h2></div><span class="status-dot">${t('Changes nothing')}</span></div>
            <p class="muted">${t('Checks the names of entities, devices and areas, and the titles on dashboards. Changes nothing.')}</p>
            ${result}
            ${button}
          </section>`;
    }

    _targetMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      if (this._targetsError) return `<p class="muted">${t('The list of places to check could not be read.')}</p><button class="secondary" data-action="retry-targets" type="button" ${this._targetsLoading ? 'disabled' : ''}>${t('Try again')}</button>`;
      if (!this._targets.length) return `<p class="muted">${t(this._targetsLoaded ? 'There is nothing to check here.' : 'Reading what can be checked…')}</p>`;
      const renderTarget = item => `
        <label class="target ${item.available ? '' : 'disabled'}">
          <input type="checkbox" data-target="${_esc(item.target_id)}" ${this._selectedTargets.has(item.target_id) ? 'checked' : ''} ${!item.available || this._busy ? 'disabled' : ''}>
          <span><strong title="${t(LABELS[item.target_id])}">${t(LABELS[item.target_id])}</strong><small title="${t(item.available ? 'Can be checked' : 'Not used here')}">${t(item.available ? 'Can be checked' : 'Not used here')}</small></span>
        </label>`;
      const available = this._targets.filter(item => item.available);
      const unavailable = this._targets.filter(item => !item.available);
      return available.map(renderTarget).join('') + (unavailable.length ? `
        <details class="unavailable-targets" data-unavailable-targets ${this._unavailableOpen ? 'open' : ''}>
          <summary data-unavailable-toggle>${t('Not used here: {count}', {count:unavailable.length})}</summary>
          <div class="targets">${unavailable.map(renderTarget).join('')}</div>
        </details>` : '');
    }

    _truncatedMarkup() {
      const preview = this._previewState;
      const count = (preview?.findings || []).length;
      const total = preview?.total_findings;
      if (preview?.truncated !== true || !Number.isInteger(total) || total <= count) return '';
      return `<div class="notice warning" data-truncated>${_esc(this._t('Showing the first {count} of {total} results. Fix them, then check again for the rest.', { count, total }))}</div>`;
    }

    // Where a finding is. Files under packages/ are named, because there may be
    // many; the text of a file line never reaches the browser.
    _findingDetails(item) {
      const t = (message, values) => _esc(this._t(message, values));
      const details = [];
      if (item.file) details.push(`<span class="file">${_escName(item.file)}</span>`);
      if (item.line) details.push(`<span>${t('Line {line}', { line: item.line })}</span>`);
      details.push(typeof item.before === 'string' && typeof item.after === 'string'
        ? `<span class="change"><span class="before" aria-label="${t('Before')}">${_escVisible(item.before)}</span><span class="arrow" aria-hidden="true">→</span><span class="after" aria-label="${t('After')}">${_esc(item.after)}</span></span>`
        : `<span>${KINDS[item.kind] ? t(KINDS[item.kind]) : _esc(item.kind || t(KINDS.mojibake))}</span>`);
      return details.join('');
    }

    _findingsMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      const findings = this._previewState?.findings || [];
      if (!this._previewState) return `<div class="empty">${t('Press Check to see what can be fixed. Checking changes nothing.')}</div>`;
      const current = findings.find((item) => item.change_id === this._currentChange) || findings[0];
      if (!findings.length) return `<div class="empty success-empty">${t('No broken characters to fix were found.')}</div>`;
      return `
        <div class="findings-head"><span>${t('Found: {count:places}', { count: findings.length })}</span><button class="link" data-action="select-all" type="button" ${this._busy ? 'disabled' : ''}>${t('Select all')}</button></div>
        <div class="findings" role="group" aria-label="${t('What to fix')}">${findings.map((item) => `
          <label class="finding">
            <input type="checkbox" data-change="${_esc(item.change_id)}" tabindex="${item === current ? 0 : -1}" ${this._selectedChanges.has(item.change_id) ? 'checked' : ''} ${this._busy ? 'disabled' : ''}>
            <span class="finding-main"><strong>${t(LABELS[item.target_id] || item.target_id)}</strong><small>${this._findingDetails(item)}</small></span>
          </label>`).join('')}</div>`;
    }

    _backupMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      const options = this._backups.map((item) => `<option value="${_esc(item.backup_id)}" ${this._selectedBackup === item.backup_id ? 'selected' : ''} ${this._canRestore(item) ? '' : 'disabled'}>${_esc(item.backup_id)} · ${t('{count:files}', { count: Number((item.files_only === true ? item.restorable_files : item.file_count) || 0) })}${item.files_only === true ? t(' · without entity names') : item.restorable === false ? t(' · cannot be restored here') : ''}</option>`).join('');
      const ready = this._restoreReady();
      const filesOnly = this._restoreSummary?.entity_names === true;
      return `
        <section class="panel restore-panel">
          <div class="section-title"><div><span class="eyebrow">${t('Backups')}</span><h2>${t('Go back to earlier files')}</h2></div><button class="secondary" data-action="list-backups" type="button" ${this._busy ? 'disabled' : ''}>${t('Refresh the list')}</button></div>
          <p class="muted">${t('Every fix first makes a backup here. Its name is the date and time.')}</p>
          <p class="muted">${t('Only files can be restored here. Correct entity names by hand.')}</p>
          <select data-backup-select aria-label="${t('Backup')}" ${this._busy ? 'disabled' : ''}><option value="">${t('Choose a backup…')}</option>${options}</select>
          ${this._restoreSummaryMarkup()}
          <label class="confirm"><input type="checkbox" data-restore-confirm ${this._restoreConfirmed ? 'checked' : ''} ${ready && !this._busy ? '' : 'disabled'}><span>${t(filesOnly ? 'I want to bring back the files from this backup, without the entity names.' : 'I want to bring back the files from this backup.')}</span></label>
          <button class="danger" data-action="restore" type="button" ${!ready || !this._restoreConfirmed || this._busy ? 'disabled' : ''}>${t('Restore this backup')}</button>
        </section>`;
    }

    _restoreSummaryMarkup() {
      const summary = this._restoreSummary;
      if (!summary || summary.status === 'unsupported') return '';
      const t = (message, values) => _esc(this._t(message, values));
      if (summary.status === 'loading') return `<div class="effect" data-restore-summary><p>${t('Reading the copy…')}</p></div>`;
      if (summary.status === 'error') return `<div class="effect" data-restore-summary data-restore-blocked role="alert"><p>${t(ERROR_MESSAGES[summary.code] || ERROR_MESSAGES.restore_preview_failed)}</p></div>`;
      const parts = Object.entries(summary.counts || {}).map(([id, count]) => `${this._t(LABELS[id] || id)}: ${_asText(count)}`).join(', ');
      const lines = [
        t('To be restored: {count:files} ({parts}).', { count: summary.files, parts }),
        t('Different from the current files: {different}. Missing now and created again: {missing}.', { different: Number(summary.different || 0), missing: Number(summary.missing || 0) }),
        t('The current files are copied first, so you can return to them the same way.'),
      ];
      const names = summary.entity_names === true ? `<p data-names-not-restored><strong>${t('Entity names from this backup are not restored. Correct them by hand.')}</strong></p>` : '';
      return `<div class="effect" data-restore-summary>${lines.map((line) => `<p>${line}</p>`).join('')}${names}</div>`;
    }

    _confirmText() {
      return this._t('I want to fix {count:places}.', { count: this._selectedChanges.size });
    }

    // The effect of the selected fix in words: how many items of which kind,
    // examples "before → after" (entity names only; file lines stay on the
    // server), and that a copy is kept and Undo is offered.
    _effectLines() {
      const selected = (this._previewState?.findings || []).filter((item) => this._selectedChanges.has(item.change_id));
      if (!selected.length) return [];
      const counts = new Map();
      selected.forEach((item) => counts.set(item.target_id, (counts.get(item.target_id) || 0) + 1));
      const parts = [...counts].map(([id, count]) => this._t(id === 'entity_registry' ? '{target}: {count:names}' : '{target}: {count:lines}', { target: this._t(LABELS[id] || id), count })).join(', ');
      const lines = [this._t('This fixes {count:places}: {parts}.', { count: selected.length, parts })];
      const examples = selected.filter((item) => typeof item.before === 'string' && typeof item.after === 'string').slice(0, 3)
        .map((item) => `"${_visibleText(item.before)}" → "${_visibleText(item.after)}"`);
      if (examples.length) lines.push(this._t('For example: {examples}.', { examples: examples.join('; ') }));
      if (selected.some((item) => item.target_id !== 'entity_registry')) lines.push(this._t('The text from files is not shown here, because it may hold passwords.'));
      lines.push(this._t('A backup is made first. For 30 seconds after the fix you can press Undo. Later you can restore the files under Backups.'));
      if (counts.has('entity_registry')) lines.push(this._t('Entity names can be undone only within those 30 seconds. After that, correct them by hand.'));
      return lines;
    }

    _effectMarkup() {
      return this._effectLines().map((line) => `<p>${_esc(line)}</p>`).join('');
    }

    _applyLabel() {
      const count = this._selectedChanges.size;
      return count ? this._t('Fix {count:places}', { count }) : this._t('Select what to fix');
    }

    // Update only the controls that depend on the finding selection.
    _patchSelection() {
      const root = this.shadowRoot;
      const apply = root?.querySelector('[data-action="apply"]');
      const findings = root?.querySelector('.findings');
      if (!apply || !findings) { this._render(); return; }
      findings.querySelectorAll('input[data-change]').forEach((input) => {
        input.checked = this._selectedChanges.has(input.dataset.change);
      });
      const effect = root.querySelector('[data-effect-summary]');
      if (effect) effect.innerHTML = this._effectMarkup();
      const confirm = root.querySelector('input[data-confirm]');
      if (confirm) {
        confirm.checked = this._confirmed;
        const text = confirm.parentElement?.querySelector('span');
        if (text) text.textContent = this._confirmText();
      }
      apply.textContent = this._applyLabel();
      apply.disabled = !this._previewState || !this._selectedChanges.size || !this._confirmed || this._busy;
      // The DOM no longer matches the last full render.
      this._renderedHtml = null;
    }

    _render() {
      if (!this.shadowRoot) return;
      const active = this.shadowRoot.activeElement;
      // Keep the findings list where the user scrolled it, as long as it
      // still shows the same preview. Restored synchronously below.
      const findingsScroll = this.shadowRoot.querySelector('.findings')?.scrollTop || 0;
      const scrollPreview = this._renderedPreviewId;
      this._unavailableOpen = this.shadowRoot.querySelector('[data-unavailable-targets]')?.open === true;
      const focusAttribute = ['data-section', 'data-action', 'data-target', 'data-change', 'data-confirm', 'data-backup-select', 'data-restore-confirm', 'data-unavailable-toggle', 'data-notice'].find(key => active?.hasAttribute(key));
      const focusValue = focusAttribute ? active.getAttribute(focusAttribute) : null;
      const t = (message, values) => _esc(this._t(message, values));
      if (!this._hass) {
        this._renderedHtml = null;
        this._renderedPreviewId = null;
        this.shadowRoot.innerHTML = `<style>${this._styles()}</style>${this._toolbar()}<ha-card><div class="loading">${t('Connecting to Home Assistant…')}</div></ha-card>`;
        return;
      }
      if (!this._isAdmin()) {
        this._renderedHtml = null;
        this._renderedPreviewId = null;
        this.shadowRoot.innerHTML = `<style>${this._styles()}</style>${this._toolbar()}<ha-card><div class="permission"><span class="lock">${t('For administrators')}</span><h2>${t('Only an administrator can use this')}</h2><p>${t('Checking reads the configuration of Home Assistant, and fixing changes it.')}</p><div class="locked-actions" data-locked-actions><button class="primary" type="button" disabled aria-describedby="locked-reason">${t('Check')}</button><button class="primary" type="button" disabled aria-describedby="locked-reason">${t('Fix')}</button><p id="locked-reason" class="locked-reason">${t('Ask an administrator of this Home Assistant.')}</p></div></div></ha-card>`;
        return;
      }
      if (!this._integration || this._serverAbsent) {
        this._renderedPreviewId = null;
        const html = `<style>${this._styles()}</style>${this._toolbar()}<ha-card><header><div><span class="eyebrow">${t('Works only on your Home Assistant')}</span><h1>Encoding Fixer</h1><p data-card-only>${t('On its own this card finds broken characters in names (Ã© instead of é) and changes nothing. Fixing needs the Encoding Fixer integration.')}</p></div><span class="shield">${t('Admin')}</span></header>${this._integration && this._notLoaded ? `<div class="notice warning not-loaded" data-not-loaded role="status">${t(ERROR_MESSAGES.not_loaded)}</div>` : ''}${this._integrationInfoVisible() ? this._integrationInfoHtml() : ''}${this._localMarkup()}${this._config.show_support !== false && !supportDismissed() ? ownDonateFooter((message) => this._t(message)) : ''}</ha-card>`;
        if (html === this._renderedHtml) return;
        this._renderedHtml = html;
        this.shadowRoot.innerHTML = html;
        this._returnFocus(focusAttribute, focusValue);
        return;
      }
      const tabs = ['targets', 'review', 'recovery'];
      const configuredTab = tabs.includes(this._config.default_tab) ? this._config.default_tab : null;
      const activeTab = configuredTab ? (this._activeSection || configuredTab) : null;
      const nav = activeTab ? `<nav class="sections" aria-label="${t('Sections')}">${tabs.map((id, i) => `<button type="button" data-action="section" data-section="${id}" aria-pressed="${activeTab === id}">${t(['What to check', 'What to fix', 'Backups'][i])}</button>`).join('')}</nav>` : '';
      const selectedCount = this._selectedChanges.size;
      const reload = this._reloadDomains.length ? `<button class="secondary reload" data-action="reload" type="button" ${this._busy ? 'disabled' : ''}>${t('Reload {targets}', { targets: this._reloadTargets() })}</button>` : '';
      const undo = this._undo ? `<button class="secondary undo" data-action="undo" type="button" ${this._busy ? 'disabled' : ''}>${t(this._undo.sending ? 'Undoing…' : 'Undo ({seconds} s)', { seconds: this._undoSeconds() })}</button>` : '';
      const notice = this._notice ? `<div class="notice ${_esc(this._notice.kind)}" data-notice tabindex="-1" role="${this._notice.kind === 'error' ? 'alert' : 'status'}">${_esc(this._t(this._notice.message, this._notice.values))}${this._notice.extra ? ` ${t(this._notice.extra)}` : ''}</div>` : '';
      const preview = this._previewState;
      const confirmation = preview && (preview.findings || []).length ? `
        <div class="effect" data-effect-summary>${this._effectMarkup()}</div>
        <label class="confirm important"><input type="checkbox" data-confirm ${this._confirmed ? 'checked' : ''} ${this._busy ? 'disabled' : ''}><span>${_esc(this._confirmText())}</span></label>` : '';
      const html = `
        <style>${this._styles()}</style>
        ${this._toolbar()}
        <ha-card>
          <header><div><span class="eyebrow">${t('Works only on your Home Assistant')}</span><h1>Encoding Fixer</h1><p>${t('Finds and fixes broken characters, such as Ã© instead of é, in names and configuration files. Makes a backup before every fix.')}</p></div><span class="shield">${t('Admin')}</span></header>
          ${notice}
          ${undo || reload ? `<div class="reload-bar">${undo}${reload}</div>` : ''}
          ${nav}
          <section class="panel" data-section-panel="targets" ${activeTab && activeTab !== 'targets' ? 'hidden' : ''}>
            <div class="section-title"><div><span class="eyebrow">${t('Step 1')}</span><h2>${t('What to check')}</h2></div><span class="status-dot">${t('Changes nothing')}</span></div>
            <div class="targets">${this._targetMarkup()}</div>
            <button class="primary" data-action="preview" type="button" ${this._busy || !this._selectedTargets.size ? 'disabled' : ''}>${t(this._busy ? 'Please wait…' : 'Check')}</button>
          </section>
          <section class="panel" data-section-panel="review" ${activeTab && activeTab !== 'review' ? 'hidden' : ''}>
            <div class="section-title"><div><span class="eyebrow">${t('Step 2')}</span><h2>${t('What to fix')}</h2></div>${preview ? `<button class="link" data-action="clear-preview" type="button" ${this._busy ? 'disabled' : ''}>${t('Clear results')}</button>` : ''}</div>
            ${this._truncatedMarkup()}
            ${preview?.completeness === 'partial' ? `<div class="notice warning">${t('Not everything could be checked: a file is missing, cannot be read or is not saved as UTF-8.')}</div>` : ''}
            ${this._findingsMarkup()}
            ${confirmation}
            <button class="primary" data-action="apply" type="button" ${!preview || !selectedCount || !this._confirmed || this._busy ? 'disabled' : ''}>${_esc(this._applyLabel())}</button>
          </section>
          <div data-section-panel="recovery" ${activeTab && activeTab !== 'recovery' ? 'hidden' : ''}>${this._backupMarkup()}</div>
          ${this._isAdmin() && this._config.show_support !== false && !supportDismissed() ? ownDonateFooter((message) => this._t(message)) : ''}
        </ha-card>`;
      // Nothing changed since the last full render: keep the live DOM.
      if (html === this._renderedHtml) return;
      this._renderedHtml = html;
      this.shadowRoot.innerHTML = html;
      this._renderedPreviewId = preview?.preview_id || null;
      const findingsList = this.shadowRoot.querySelector('.findings');
      if (findingsList && findingsScroll && scrollPreview && scrollPreview === this._renderedPreviewId) findingsList.scrollTop = findingsScroll;
      this._returnFocus(focusAttribute, focusValue);
    }

    // Keep the keyboard where it was. A button that is disabled while the card
    // works gets the focus back afterwards; when it is gone, the result (or the
    // first action) gets it. A focus the user moved elsewhere stays there.
    _returnFocus(attribute, value) {
      const nowhere = () => !this.shadowRoot.activeElement && (!document.activeElement || document.activeElement === document.body);
      const wanted = attribute ? { attribute, value } : this._focusWanted;
      this._focusWanted = null;
      if (!wanted || !nowhere()) return;
      let next = [...this.shadowRoot.querySelectorAll(`[${wanted.attribute}]`)].find((control) => control.getAttribute(wanted.attribute) === wanted.value);
      if (!next || next.disabled) {
        if (this._busy) { this._focusWanted = wanted; return; }
        next = this.shadowRoot.querySelector('[data-notice]')
          || this.shadowRoot.querySelector('button[data-action="preview"]:not([disabled]),button[data-action="local-scan"]:not([disabled])');
      }
      if (!next) return;
      next.focus({ preventScroll: true });
      // Native checkbox activation can finish by blurring the removed input.
      // Restore only an otherwise lost focus after that activation completes.
      window.requestAnimationFrame?.(() => {
        if (next.isConnected && !next.disabled && nowhere()) next.focus({ preventScroll: true });
      });
    }

    _styles() { return `
      :host { display:block; color:var(--primary-text-color); font-family:var(--paper-font-body1_-_font-family, system-ui, sans-serif); font-size:15px; line-height:1.6; }
      * { box-sizing:border-box; }
      ha-card { overflow:hidden; background:var(--ha-card-background, var(--card-background-color)); border-radius:var(--ha-card-border-radius, 16px); }
      header { padding:26px; display:flex; justify-content:space-between; gap:22px; align-items:flex-start; background:linear-gradient(135deg, color-mix(in srgb, var(--primary-color) 14%, transparent), transparent 72%); border-bottom:1px solid var(--divider-color); }
      h1,h2,p { margin:0; } h1 { font-size:30px; line-height:1.2; margin-top:6px; letter-spacing:-.02em; } h2 { font-size:20px; line-height:1.4; margin-top:4px; } header p { margin-top:12px; color:var(--secondary-text-color); max-width:680px; line-height:1.65; }
      .eyebrow { text-transform:uppercase; letter-spacing:.09em; font-size:11.5px; line-height:1.4; font-weight:800; color:var(--primary-color); }
      .shield,.status-dot,.lock { white-space:nowrap; border-radius:999px; padding:6px 10px; font-size:12px; font-weight:750; background:color-mix(in srgb, var(--primary-color) 12%, transparent); color:var(--primary-color); }
      .panel { margin:18px; padding:22px; border:1px solid var(--divider-color); border-radius:14px; background:color-mix(in srgb, var(--card-background-color) 96%, var(--primary-color) 4%); }
      [hidden] { display:none !important; }
      .panel-toolbar { display:flex; align-items:center; gap:8px; min-height:56px; padding:4px 8px; color:var(--app-header-text-color, var(--text-primary-color, #fff)); background:var(--app-header-background-color, var(--primary-color, #03a9f4)); font-size:20px; font-weight:500; }
      .panel-toolbar .menu-button { width:48px; min-width:48px; height:48px; padding:0; display:inline-flex; align-items:center; justify-content:center; background:transparent; color:inherit; border-radius:50%; }
      .panel-toolbar svg { width:24px; height:24px; fill:currentColor; }
      .sections { display:flex; flex-wrap:wrap; gap:8px; margin:18px; }
      .sections button { background:var(--card-background-color); color:var(--primary-text-color); border:1px solid var(--divider-color); }
      .sections button[aria-pressed=true] { border:2px solid var(--primary-color); }
      .section-title { display:flex; align-items:flex-start; justify-content:space-between; gap:18px; margin-bottom:16px; }
      .targets { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr)); gap:12px; margin:18px 0 20px; }
      .unavailable-targets {grid-column:1 / -1;min-width:0;}
      .unavailable-targets summary {cursor:pointer;padding:10px 0;color:var(--primary-text-color);}
      .unavailable-targets summary:focus-visible {outline:2px solid var(--primary-color);outline-offset:2px;}
      .target,.finding,.confirm { display:flex; align-items:flex-start; gap:13px; border:1px solid var(--divider-color); border-radius:12px; padding:15px 16px; cursor:pointer; }
      .target span,.finding-main { display:flex; flex-direction:column; gap:5px; min-width:0; } small,.muted { color:var(--secondary-text-color); font-size:13.5px; line-height:1.65; } .target.disabled { opacity:.55; cursor:not-allowed; }
      input[type=checkbox] { width:18px; height:18px; accent-color:var(--primary-color); flex:0 0 auto; }
      button,select { font:inherit; } button { border:0; border-radius:10px; min-height:44px; padding:6px 18px; font-weight:750; cursor:pointer; line-height:1.25; }
      button:disabled,select:disabled { opacity:.48; cursor:not-allowed; }
      button:focus-visible,select:focus-visible,input:focus-visible,a:focus-visible { outline:3px solid color-mix(in srgb, var(--primary-color) 40%, transparent); outline-offset:2px; }
      .primary { width:100%; background:var(--primary-color); color:var(--text-primary-color, white); }
      .secondary { background:color-mix(in srgb, var(--primary-color) 12%, transparent); color:var(--primary-color); }
      .danger { width:100%; margin-top:12px; background:var(--error-color, #b3261e); color:white; }
      .link { min-height:auto; padding:4px; color:var(--primary-color); background:transparent; }
      .findings-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; font-size:14px; line-height:1.5; font-weight:700; }
      .findings { display:grid; gap:11px; max-height:440px; overflow:auto; padding:3px; }
      .finding { display:grid; grid-template-columns:20px minmax(0,1fr); align-items:center; column-gap:14px; cursor:pointer; min-height:76px; }
      .finding-main strong { line-height:1.45; overflow-wrap:normal; word-break:normal; }
      .finding-main small { display:flex; flex-wrap:wrap; gap:6px 14px; }
      .finding-main small span { overflow-wrap:break-word; min-width:0; }
      .finding-main small .file { overflow-wrap:anywhere; }
      .empty,.loading,.permission { padding:32px 28px; text-align:center; color:var(--secondary-text-color); line-height:1.65; }
      .success-empty { color:var(--primary-text-color); border:1px solid var(--success-color, #16855b); border-left-width:4px; border-radius:12px; margin-bottom:18px; }
      .confirm { margin:18px 0; cursor:pointer; color:var(--secondary-text-color); line-height:1.65; font-size:13.5px; }
      .confirm.important { border-color:color-mix(in srgb, var(--warning-color, #ed8b00) 45%, var(--divider-color)); background:color-mix(in srgb, var(--warning-color, #ed8b00) 8%, transparent); }
      .notice { margin:18px; padding:15px 17px; border-radius:10px; line-height:1.65; font-size:13.5px; border:1px solid transparent; overflow-wrap:break-word; }
      .notice:focus-visible { outline:3px solid color-mix(in srgb, var(--primary-color) 40%, transparent); outline-offset:2px; }
      .reload-bar { margin:0 18px 18px; display:flex; flex-wrap:wrap; gap:10px; }
      .effect { margin:18px 0 0; padding:12px 16px; border:1px solid var(--divider-color); border-radius:12px; font-size:13.5px; line-height:1.6; color:var(--primary-text-color); overflow-wrap:anywhere; }
      .effect p { margin:4px 0; }
      .locked-actions { display:flex; flex-direction:column; gap:10px; margin-top:18px; }
      .locked-actions button[disabled] { opacity:.5; cursor:not-allowed; }
      .locked-reason { margin:0; font-size:13.5px; color:var(--secondary-text-color); }
      .notice.error { color:var(--error-color, #b3261e); background:color-mix(in srgb, var(--error-color, #b3261e) 9%, transparent); border-color:color-mix(in srgb, var(--error-color, #b3261e) 25%, transparent); }
      .notice.success { color:var(--primary-text-color, #000); background:var(--card-background-color, #fff); border-color:var(--success-color, #16855b); }
      .notice.warning { margin:0 0 12px; color:var(--primary-text-color); background:color-mix(in srgb, var(--warning-color, #ed8b00) 9%, transparent); border-color:var(--warning-color, #ed8b00); border-left-width:4px; }
      .notice.not-loaded { margin:18px; }
      select { width:100%; min-height:44px; padding:0 12px; color:var(--primary-text-color); background:var(--card-background-color); border:1px solid var(--divider-color); border-radius:10px; margin:14px 0 2px; }
      .donate { display:flex; align-items:center; justify-content:center; gap:12px; padding:8px 16px; border-top:1px solid var(--divider-color); color:var(--secondary-text-color); font-size:12px; line-height:1.4; }
      .donate a { color:var(--primary-color); font-weight:750; text-decoration:none; }
      .donate button { width:auto; border:0; background:transparent; color:var(--secondary-text-color); cursor:pointer; padding:2px 6px; }
      .integration-info { position:relative; display:flex; flex-direction:column; gap:4px; margin:18px; padding:14px 48px 14px 16px; border:1px solid var(--divider-color); border-radius:12px; background:var(--secondary-background-color, transparent); color:var(--primary-text-color); font-size:13.5px; line-height:1.6; }
      .integration-info ul { margin:2px 0; padding-left:20px; }
      .integration-info a,.repair-note a { color:var(--primary-color); font-weight:700; }
      .integration-info .info-close { position:absolute; top:4px; right:4px; width:auto; padding:0; min-width:44px; min-height:44px; background:transparent; color:var(--secondary-text-color); font-size:20px; }
      .local-findings { list-style:none; margin:0 0 4px; }
      .local-finding { cursor:default; grid-template-columns:minmax(0,1fr) minmax(0,1.4fr); column-gap:16px; }
      .local-finding small { overflow-wrap:anywhere; }
      .change { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 8px; min-width:0; overflow-wrap:anywhere; }
      .change .before { color:var(--secondary-text-color); text-decoration:line-through; }
      .change .after { font-weight:700; }
      .change .ctl { display:inline-block; text-decoration:none; font-family:var(--code-font-family, ui-monospace, monospace); font-size:.85em; padding:0 2px; border-radius:4px; background:color-mix(in srgb, var(--secondary-text-color) 14%, transparent); }
      .repair-note { margin:14px 0; color:var(--secondary-text-color); font-size:13.5px; line-height:1.65; }
      .panel > .muted { margin-bottom:16px; }
      .permission { padding:40px 28px; } .permission h2 { color:var(--primary-text-color); margin:14px 0 8px; } .permission p { max-width:540px; margin:auto; }
      @media (max-width:600px) {
        header,.section-title,.donate { flex-direction:column; }
        header { padding:22px 20px; } h1 { font-size:26px; }
        .status-dot { align-self:flex-start; }
        .finding { grid-template-columns:20px minmax(0,1fr); }
        .local-finding { grid-template-columns:minmax(0,1fr); row-gap:6px; }
        .panel { margin:12px; padding:18px 16px; }
        .findings { max-height:60vh; }
        button { width:100%; }
        .link { width:auto; }
      }

      /* Family15: touch hitboxes without enlarging checkbox indicators. */
      :host button,:host select,:host input:not([type=checkbox]),:host textarea,:host summary,:host a[href] { min-height:44px !important;min-width:44px !important;max-width:100%; }
      :host button,:host summary,:host a[href] { white-space:normal;overflow-wrap:break-word; }
      :host label:has(input[type=checkbox]) { min-height:44px;min-width:44px; }
      .donate a { display:inline-flex;align-items:center; }
      :host { container-type:inline-size;container-name:family-encoding;min-width:0; }
      .section-title,.findings-head,.donate { flex-wrap:wrap;min-width:0; }
      @container family-encoding (width < 600px) {
        header,.section-title,.donate { flex-direction:column; }
        header { padding:22px 20px; } h1 { font-size:26px; }
        .status-dot { align-self:flex-start; }
        .finding { grid-template-columns:20px minmax(0,1fr); }
        .local-finding { grid-template-columns:minmax(0,1fr);row-gap:6px; }
        .panel { margin:12px;padding:18px 16px; }
        .findings { max-height:60vh; }
      }
      /* Narrow dashboard cards keep labels and actions visible. */
      @container family-encoding (width < 300px) {
        header { padding:14px 6px; } h1 { font-size:22px; } h2 { font-size:15px; }
        ha-card * { min-width:0; overflow-wrap:anywhere; }
        .shield,.status-dot,.lock { display:inline-block; white-space:normal; max-width:100%; }
        header p { line-height:1.5; }
        .panel { margin:4px; padding:6px 4px; }
        .sections { margin:8px 6px; gap:6px; }
        .section-title { gap:8px; }
        .empty,.loading { padding:8px 0; }
        .donate { padding:8px 4px; }
        .donate a { display:block; width:100%; overflow-wrap:anywhere; }
        :host button { padding:8px; overflow-wrap:anywhere; word-break:normal; }
        .target,.finding,.confirm { padding:6px 4px; gap:8px; }
        .finding { grid-template-columns:minmax(0,1fr); }
        .finding-main strong { font-size:13px; overflow-wrap:anywhere; }
        .effect { padding:8px; font-size:13px; overflow-wrap:break-word; }
        .target { flex-direction:column; align-items:flex-start; }
        .target span { max-width:100%; }
        .target strong,.target small { max-width:100%; overflow-wrap:anywhere; word-break:normal; }
        .target strong { font-size:14px; }
        .notice,.notice.not-loaded,.integration-info { margin:8px 6px; padding:10px; }
        select { padding:0 6px; text-overflow:ellipsis; }
        .permission { padding:20px 6px; } .permission h2 { font-size:15px; overflow-wrap:anywhere; word-break:normal; }
      }
      @container family-encoding (width < 120px) {
        header { padding:8px 4px; }
        .panel { margin:2px; padding:4px; }
        .sections { margin:4px 2px; }
        .target,.finding,.confirm { padding:4px; }
        .confirm { flex-direction:column; align-items:flex-start; }
        .empty,.loading,.permission { padding:8px 4px; }
        .notice,.notice.not-loaded,.integration-info { margin:4px 2px; padding:4px; }
        .integration-info .info-close { position:static; align-self:flex-end; }
        .donate { padding:4px; }
      }
    `; }
  }


  class HAEncodingFixerEditor extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({mode:'open'});
      this._config = {};
      this.shadowRoot.addEventListener('change', event => {
        if (event.target.matches('[data-show-support]')) this._config = {...this._config, show_support:event.target.checked};
        else if (event.target.matches('[data-default-tab]')) {
          this._config = {...this._config};
          if (event.target.value) this._config.default_tab = event.target.value;
          else delete this._config.default_tab;
        } else return;
        this.dispatchEvent(new CustomEvent('config-changed', {
          detail:{config:this._config}, bubbles:true, composed:true
        }));
      });
    }
    setConfig(config) { this._config = {...(config || {})}; this._render(); }
    // Home Assistant pushes hass on every state change. Re-apply the controls
    // only for the first hass or a language change, so values the user is
    // changing are not reset; the scheme follows a new themes object only.
    set hass(value) {
      const first = !this._hass;
      const languageChanged = this._isPl(this._hass) !== this._isPl(value);
      const themesChanged = this._hass?.themes !== value?.themes;
      this._hass = value;
      if (first || languageChanged) this._render();
      else if (themesChanged) this._applyScheme();
    }
    _isPl(hass) { return /^pl(?:[-_]|$)/i.test(hass?.language || ''); }
    _applyScheme() { this.style.colorScheme = this._hass?.themes?.darkMode ? 'dark' : 'light'; }
    _render() {
      const pl = this._isPl(this._hass);
      this._applyScheme();
      if (!this.shadowRoot.querySelector('input')) this.shadowRoot.innerHTML = `
        <style>
          :host {display:block;color:var(--primary-text-color);font:inherit;}
          label {display:flex;align-items:center;gap:12px;min-height:44px;cursor:pointer;}
          input {width:18px;height:18px;accent-color:var(--primary-color);}
          input:focus-visible {outline:2px solid var(--primary-color);outline-offset:3px;}
          p {color:var(--secondary-text-color);line-height:1.5;}
        </style>
        <label><input type="checkbox" data-show-support><span></span></label>
        <label><span data-section-label></span><select data-default-tab><option value=""></option><option value="targets"></option><option value="review"></option><option value="recovery"></option></select></label><p></p>`;
      this.shadowRoot.querySelector('input').checked = this._config.show_support !== false;
      const select = this.shadowRoot.querySelector('[data-default-tab]');
      select.value = ['targets','review','recovery'].includes(this._config.default_tab) ? this._config.default_tab : '';
      this.shadowRoot.querySelector('[data-section-label]').textContent = pl ? 'Co pokazać' : 'What to show';
      const names = pl ? ['Wszystko', 'Co sprawdzić', 'Co naprawić', 'Kopie zapasowe'] : ['Everything', 'What to check', 'What to fix', 'Backups'];
      [...select.options].forEach((option, index) => { option.textContent = names[index]; });
      this.shadowRoot.querySelector('label span').textContent = pl ? 'Pokaż link „Wesprzyj rozwój”' : 'Show the “Support development” link';
      this.shadowRoot.querySelector('p').textContent = pl
        ? 'Te ustawienia zmieniają tylko wygląd karty. Sprawdzać i naprawiać może wyłącznie administrator.'
        : 'These settings only change how the card looks. Only an administrator can check and fix.';
    }
  }
  if (!customElements.get('ha-encoding-fixer-editor')) customElements.define('ha-encoding-fixer-editor', HAEncodingFixerEditor);

  // The detector is shared with tests that compare it to the integration's scanner.
  HAEncodingFixer.mojibake = Mojibake;
  if (!customElements.get('ha-encoding-fixer')) customElements.define('ha-encoding-fixer', HAEncodingFixer);
  // The sidebar panel element comes from the same module as the card, so the
  // panel works from whichever copy the dashboards load.
  if (!customElements.get('ha-encoding-fixer-panel')) customElements.define('ha-encoding-fixer-panel', class extends HAEncodingFixer {
    _isPanel() { return true; }
  });
  console.info(`Encoding Fixer v${VERSION}`);
  window.customCards = window.customCards || [];
  if (!window.customCards.some((card) => card && card.type === TAG)) {
    window.customCards.push({ type: TAG, name: 'Encoding Fixer', description: 'Finds and fixes broken characters (Ã© → é) in names and configuration files.' });
  }
})();
