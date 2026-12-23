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
  const KINDS = Object.freeze({ mojibake: 'broken characters', bom: 'invisible mark at the start of the file' });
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
    scenes: 'Scenes', packages: 'Packages', entity_registry: 'Entity registry',
  });
  // Reload services the server may recommend instead of a full restart.
  const RELOAD_LABELS = Object.freeze({ automation: 'Automations', script: 'Scripts', scene: 'Scenes' });
  const ERROR_MESSAGES = Object.freeze({
    authorization_required: 'Administrator access is required.',
    not_loaded: 'The Encoding Fixer integration is not loaded. Add or reload it in Settings → Devices & services, then try again.',
    integration_unavailable: 'The Encoding Fixer integration is not available. Reload the integration and try again.',
    invalid_target_selection: 'Select at least one available target.',
    invalid_change_selection: 'The selected findings are no longer valid. Create a new preview.',
    preview_unavailable: 'This preview expired or belongs to another session. Create a new preview.',
    stale_preview: 'The source changed after preview. Nothing was applied; create a new preview.',
    invalid_utf8: 'A selected file is not valid UTF-8. Nothing was applied.',
    invalid_yaml: 'The proposed result is not valid Home Assistant YAML. Nothing was applied.',
    unsafe_or_unavailable_target: 'A target became unavailable or failed the safety check. Nothing was applied.',
    backup_failed: 'A complete backup could not be created. Nothing was applied.',
    rollback_failed: 'Automatic rollback could not be verified. Do not retry; inspect the local Home Assistant logs and backup.',
    operation_id_reused: 'This operation identifier was already used for a different request.',
    confirmation_required: 'Confirm the restore before continuing.',
    too_many_findings: 'The preview is too large to process safely in one operation.',
    apply_failed: 'The operation failed safely. Create a new preview before retrying.',
    restore_failed: 'The backup could not be restored safely.',
    restore_preview_failed: 'This copy cannot be restored safely: something in it or in its target folder is missing, linked or not allowed. Nothing was changed.',
    restore_preview_unavailable: 'The summary of this copy expired or was already used. Nothing was restored; check the new summary and confirm again.',
    stale_restore_preview: 'A file or the copy changed after the summary was made. Nothing was restored; check the new summary and confirm again.',
    request_failed: 'The request could not be completed safely.',
    read_only_target: 'A file is set to read-only on the Home Assistant host. Nothing was changed; allow writing to this file, then try again.',
    connection_lost: 'The connection to Home Assistant was lost. Try again when it is back.',
    result_unknown: 'The connection to Home Assistant was lost before the answer, so the change may have been written. Create a new preview to see the current state; the dated copy is under Recovery.',
    write_failed: 'A file could not be written, so everything was put back as it was. Check free disk space and file permissions, then create a new preview.',
    undo_unavailable: 'Undo is no longer available: 30 seconds passed, it was already used, or Home Assistant restarted. The dated copy is under Recovery, where you can restore the files.',
    undo_conflict: 'Nothing was undone: a fixed file or name was changed after the fix. Check it, then restore the dated copy under Recovery if you still want the previous files.',
    undo_failed: 'Undo failed and nothing was changed. Restore the dated copy under Recovery instead.',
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
    const JOINERS = new Set('\u2013\u2014\u2019\u00a0');
    const OPENERS = new Set('\u201e\u201c\u2018\u201a\u00ab\u2039\u00a0"\'([');
    const BROKEN_LEADS = '\u00c3\u00c2\u00c4\u00c5\u0139\u0102';
    const CUT_OFF = new RegExp(`[${BROKEN_LEADS}]|\u00e2[\u20ac\u201e\u2020\u2021\u2026\u2013\u201d]|\u00f0\u0178|\u0111\u017a`, 'g');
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
      else if (lead === 0xF0) { size = 4; codepoint = 0; low = 0x90; }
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
      if (lead === 0xE2 || lead === 0xF0) return true;
      const end = start + size;
      if (size === 3) return chars.slice(start + 1, end).some((char) => !isLetter(char) && !TYPOGRAPHIC.has(char));
      if (isLower(before)) return true;
      const tail = chars[start + 1];
      const first = chars[start];
      let after = end < chars.length ? chars[end] : '';
      const following = after && data[end] >= 0xC2 ? decodeAt(data, end) : null;
      if (following) after = String.fromCodePoint(following[0]);
      if (isLetter(tail)) return isLower(tail) || !'\u00c4\u0139'.includes(first) ? lead >= 0xC2 && lead <= 0xC5 : isLower(after);
      if (!TYPOGRAPHIC.has(tail) || (EXPONENTS.has(tail) && first !== '\u00c5')) return true;
      if (JOINERS.has(tail) && !'\u00c3\u0102'.includes(first)) {
        if (isLower(after) && !(tail === '\u2019' && after === 's')) return true;
      } else if (isLetter(after)) return true;
      if ('\u00c3\u0102'.includes(first)) return (tail === '\u2026' && following !== null && data[end] === 0xE2) || !isUpper(before) && !OPENERS.has(before);
      if (first === '\u00c2') return !OPENERS.has(before) && (tail === '\u00a0' || tail === '\u00b0' || !isUpper(before));
      return false;
    };

    // Undo one wrong decoding: [text, repaired characters, everything outside ASCII].
    const decodePass = (value, table) => {
      const chars = [...value];
      const data = chars.map((char) => char < '\x80' ? char.charCodeAt(0) : table.get(char) ?? -1);
      const parts = [];
      let repaired = 0; let complete = true; let certain = 0; let doubtful = false; let scripts = 0; let single = 0;
      for (let index = 0; index < chars.length;) {
        const char = chars[index];
        if (char < '\x80') { parts.push(char); index += 1; continue; }
        const lead = data[index];
        const decoded = lead >= 0xC2 ? decodeAt(data, index) : null;
        if (!decoded) {
          if (BROKEN_LEADS.includes(char)) return null;
          parts.push(char); complete = false; index += 1; continue;
        }
        const [codepoint, size] = decoded;
        if (codepoint === 0x2028 || codepoint === 0x2029 || (codepoint & 0xFFFE) === 0xFFFC || (codepoint & 0xFFFE) === 0xFFFE) return null;
        if (size === 2 && lead > 0xC5 && !table.has(String.fromCharCode(codepoint))) {
          if (codepoint < 0x370 || codepoint > 0x45F) return null;
          scripts += 1; single += 1;
        } else if (size === 3 && lead !== 0xE2 && lead !== 0xEF) scripts += 1;
        if (isCertain(chars, data, index, size, parts.length ? parts[parts.length - 1] : '')) certain += 1;
        else if (lead >= 0xC3 && lead <= 0xC5) doubtful = true;
        parts.push(String.fromCodePoint(codepoint));
        repaired += 1; index += size;
      }
      if (!certain || doubtful) return null;
      if (!complete && (scripts || certain < repaired)) return null;
      if (single === 1 && scripts === 1) return null;
      return [parts.join(''), repaired, complete];
    };

    // Whether a value still holds broken or lost characters.
    const isLeftover = (value, repaired = false) => {
      if (C1.test(value) || value.includes('\ufffd')) return true;
      for (const match of value.matchAll(CUT_OFF)) {
        if (match[0].length === 2 || (match.index && isLower(value[match.index - 1]))) return true;
      }
      if (!PAIR.test(value)) return false;
      const chars = [...value];
      return ENCODINGS.some(([, table]) => {
        const data = chars.map((char) => table.get(char) ?? 0);
        return data.some((byte, index) => {
          const decoded = byte >= 0xC2 ? decodeAt(data, index) : null;
          return decoded !== null && (repaired
            || isCertain(chars, data, index, decoded[1], index ? chars[index - 1] : ''));
        });
      });
    };

    // The exact original text and the method, or null: all or nothing.
    const repairEncoding = (value) => {
      if (value.includes('\ufffd') || !PAIR.test(value)) return null;
      let text = value;
      let method = 'pattern-replace';
      for (let step = 0; step < 4; step += 1) {
        let best = null;
        for (const [name, table] of ENCODINGS) {
          const result = decodePass(text, table);
          if (result && (!best || result[1] > best[1])) {
            best = result;
            if (step === 0) method = result[2] ? `${name}-roundtrip` : 'pattern-replace';
          }
        }
        if (!best) break;
        [text] = best;
      }
      return text === value || isLeftover(text, true) ? null : [text, method];
    };

    // Literal \uXXXX escapes: all of them or none.
    const decodeEscapes = (value) => {
      let safe = true;
      const fixed = value.replace(/\\+(?:U([0-9A-Fa-f]{8})|u([0-9A-Fa-f]{4}))/g, (match, long, short) => {
        const cp = parseInt(long || short, 16);
        if (match.length !== (long ? 10 : 6) || cp > 0x10FFFF || cp < 0x20 || cp === 0x5C || (cp >= 0x7F && cp < 0xA0)
          || (cp >= 0x2028 && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069) || (cp >= 0xD800 && cp <= 0xDFFF)
          || cp === 0xFEFF || cp === 0xFFFD || (cp & 0xFFFE) === 0xFFFE) { safe = false; return match; }
        return String.fromCodePoint(cp);
      });
      return safe ? fixed : value;
    };
    const repair = (value) => {
      const repaired = repairEncoding(value);
      if (!repaired && isLeftover(value)) return [value, 'pattern-replace'];
      const [text, method] = repaired || [value, 'pattern-replace'];
      return [decodeEscapes(text), method];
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
  "Retry loading targets": "Ponów odczyt celów",
  "The server allowlist could not be loaded.": "Nie udało się odczytać listy celów serwera.",
  "No allowlisted targets are available.": "Brak dostępnych celów na liście serwera.",
  "Applied and verified targets: {count}. Backup: {backup}. Restart Home Assistant after reviewing the result.": "Zastosowane i zweryfikowane cele: {count}. Kopia: {backup}. Uruchom ponownie Home Assistant po sprawdzeniu wyniku.",
  "Dismiss support link": "Ukryj link wsparcia",
  "Configuration": "Konfiguracja",
  "Automations": "Automatyzacje",
  "Scripts": "Skrypty",
  "Scenes": "Sceny",
  "Packages": "Pakiety",
  "Entity registry": "Rejestr encji",
  "Administrator access is required.": "Wymagane uprawnienia administratora.",
  "The Encoding Fixer integration is not available. Reload the integration and try again.": "Integracja Encoding Fixer jest niedostępna. Przeładuj integrację i spróbuj ponownie.",
  "Select at least one available target.": "Wybierz co najmniej jeden dostępny cel.",
  "The selected findings are no longer valid. Create a new preview.": "Wybrane wyniki są już nieaktualne. Utwórz nowy podgląd.",
  "This preview expired or belongs to another session. Create a new preview.": "Podgląd wygasł lub należy do innej sesji. Utwórz nowy podgląd.",
  "The source changed after preview. Nothing was applied; create a new preview.": "Źródło zmieniło się po utworzeniu podglądu. Niczego nie zastosowano; utwórz nowy podgląd.",
  "A selected file is not valid UTF-8. Nothing was applied.": "Wybrany plik nie ma poprawnego kodowania UTF-8. Niczego nie zastosowano.",
  "The proposed result is not valid Home Assistant YAML. Nothing was applied.": "Proponowany wynik nie jest poprawnym plikiem YAML Home Assistant. Niczego nie zastosowano.",
  "A target became unavailable or failed the safety check. Nothing was applied.": "Cel stał się niedostępny lub nie przeszedł kontroli bezpieczeństwa. Niczego nie zastosowano.",
  "A complete backup could not be created. Nothing was applied.": "Nie udało się utworzyć pełnej kopii zapasowej. Niczego nie zastosowano.",
  "Automatic rollback could not be verified. Do not retry; inspect the local Home Assistant logs and backup.": "Nie udało się potwierdzić automatycznego przywrócenia. Nie ponawiaj operacji; sprawdź lokalne logi Home Assistant i kopię zapasową.",
  "This operation identifier was already used for a different request.": "Ten identyfikator operacji został już użyty dla innego żądania.",
  "Confirm the restore before continuing.": "Potwierdź przywrócenie przed kontynuowaniem.",
  "The preview is too large to process safely in one operation.": "Podgląd jest zbyt duży, aby bezpiecznie przetworzyć go w jednej operacji.",
  "The operation failed safely. Create a new preview before retrying.": "Operacja została bezpiecznie przerwana. Utwórz nowy podgląd przed ponowieniem.",
  "The backup could not be restored safely.": "Nie udało się bezpiecznie przywrócić kopii zapasowej.",
  "The request could not be completed safely.": "Nie udało się bezpiecznie wykonać żądania.",
  "Preview ready. Findings: {count}.": "Podgląd gotowy. Liczba wyników: {count}.",
  "Preview complete: no safe fixes found.": "Podgląd zakończony: nie znaleziono bezpiecznych poprawek.",
  "Select findings and confirm the transactional write before applying.": "Wybierz wyniki i potwierdź zapis przed zastosowaniem poprawek.",
  "Applied and verified targets: {count}. Backup: {backup}.": "Zastosowane i zweryfikowane cele: {count}. Kopia zapasowa: {backup}.",
  "Choose a backup and confirm the restore first.": "Najpierw wybierz kopię zapasową i potwierdź przywrócenie.",
  "Restored and verified files: {count}. Restart Home Assistant after reviewing the result.": "Przywrócone i zweryfikowane pliki: {count}. Po sprawdzeniu wyniku uruchom ponownie Home Assistant.",
  "Loading the server allowlist…": "Wczytywanie listy dozwolonych celów…",
  "Available": "Dostępny",
  "Not configured": "Nieskonfigurowany",
  "Create a read-only preview to see exact, redacted findings.": "Utwórz podgląd bez zapisu, aby zobaczyć dokładne wyniki z ukrytą treścią.",
  "No encoding fixes were found in the selected targets.": "W wybranych celach nie znaleziono poprawek kodowania.",
  "Redacted findings: {count}": "Wyniki z ukrytą treścią: {count}",
  "Select all": "Zaznacz wszystkie",
  "Line {line}": "Wiersz {line}",
  "Registry name": "Nazwa w rejestrze",
  "Ref {ref}": "Identyfikator {ref}",
  "Contents are hidden from the browser": "Treść jest ukryta przed przeglądarką",
  "Redacted": "Treść ukryta",
  "Files: {count}": "Pliki: {count}",
  " · offline recovery only": " · tylko odzyskiwanie offline",
  "Recovery": "Odzyskiwanie",
  "Verified server backups": "Zweryfikowane kopie zapasowe",
  "Refresh": "Odśwież",
  "Only timestamp IDs and file counts are shown. Paths and file contents stay on the Home Assistant host.": "Widoczne są tylko identyfikatory czasowe i liczby plików. Ścieżki i treść plików pozostają na serwerze Home Assistant.",
  "From a copy that also holds entity names only the files are restored. A copy of entity names alone is for offline recovery, with Home Assistant stopped.": "Z kopii, która obejmuje także nazwy encji, przywracane są tylko pliki. Kopia samych nazw encji służy do odzyskiwania offline, przy zatrzymanym Home Assistant.",
  " · files only, without entity names": " · tylko pliki, bez nazw encji",
  "Reading the copy…": "Odczytywanie kopii…",
  "Restoring this copy puts back files: {count} ({parts}).": "Przywrócenie tej kopii odtworzy pliki: {count} ({parts}).",
  "Different from the current files: {different}. Missing now, so created again: {missing}.": "Różnią się od obecnych plików: {different}. Teraz ich nie ma, więc powstaną ponownie: {missing}.",
  "The current files are copied first, so you can return to them the same way.": "Najpierw powstaje kopia obecnych plików, więc możesz do nich wrócić w ten sam sposób.",
  "This copy also holds entity names. They are not restored here and stay as they are: rename entities by hand, or use the registry copy with Home Assistant stopped.": "Ta kopia obejmuje także nazwy encji. Nie są tu przywracane i zostają bez zmian: zmień je ręcznie albo użyj kopii rejestru przy zatrzymanym Home Assistant.",
  "I understand that only the files from this copy are restored, not the entity names. The files are verified, and a rollback backup is created first.": "Rozumiem, że z tej kopii przywracane są tylko pliki, bez nazw encji. Pliki są weryfikowane, a wcześniej powstaje kopia umożliwiająca wycofanie zmian.",
  "Entity names were not changed.": "Nazwy encji pozostały bez zmian.",
  "This copy cannot be restored safely: something in it or in its target folder is missing, linked or not allowed. Nothing was changed.": "Tej kopii nie można bezpiecznie przywrócić: czegoś w niej lub w katalogu docelowym brakuje, jest dowiązaniem albo nie jest dozwolone. Niczego nie zmieniono.",
  "The summary of this copy expired or was already used. Nothing was restored; check the new summary and confirm again.": "Podsumowanie tej kopii wygasło lub zostało już użyte. Niczego nie przywrócono; sprawdź nowe podsumowanie i potwierdź ponownie.",
  "A file or the copy changed after the summary was made. Nothing was restored; check the new summary and confirm again.": "Plik lub kopia zmieniły się po utworzeniu podsumowania. Niczego nie przywrócono; sprawdź nowe podsumowanie i potwierdź ponownie.",
  "The Encoding Fixer integration is not loaded. Add or reload it in Settings → Devices & services, then try again.": "Integracja Encoding Fixer nie jest załadowana. Dodaj ją lub załaduj ponownie w menu Ustawienia → Urządzenia oraz usługi, a potem spróbuj ponownie.",
  "Backup": "Kopia zapasowa",
  "Choose a backup…": "Wybierz kopię zapasową…",
  "I understand that restore writes allowlisted files, verifies them, and creates a rollback backup first.": "Rozumiem, że przywrócenie zapisuje dozwolone pliki i weryfikuje je, a wcześniej tworzy kopię umożliwiającą wycofanie zmian.",
  "Restore selected backup": "Przywróć wybraną kopię",
  "Connecting to Home Assistant…": "Łączenie z Home Assistant…",
  "Restricted": "Dostęp ograniczony",
  "Administrator access required": "Wymagane uprawnienia administratora",
  "Encoding previews can inspect configuration metadata and fixes can write configuration files. This card does not use a reduced-permission fallback.": "Podgląd kodowania odczytuje metadane konfiguracji, a poprawki mogą zapisywać pliki konfiguracyjne. Ta karta wymaga uprawnień administratora.",
  "Home Assistant · local only": "Home Assistant · tylko lokalnie",
  "Preview, validate, back up and repair mojibake without exposing configuration contents to the browser.": "Przeglądaj, sprawdzaj i naprawiaj błędy kodowania z kopiami zapasowymi, bez udostępniania treści konfiguracji przeglądarce.",
  "Admin": "Administrator",
  "Sections": "Sekcje",
  "Step 1": "Krok 1",
  "Choose allowlisted targets": "Wybierz dozwolone cele",
  "Unavailable targets: {count}": "Niedostępne cele: {count}",
  "Read-only preview": "Podgląd bez zapisu",
  "Working safely…": "Bezpieczne przetwarzanie…",
  "Create preview": "Utwórz podgląd",
  "Step 2": "Krok 2",
  "Review redacted findings": "Sprawdź wyniki",
  "Clear": "Wyczyść",
  "Preview is partial because one or more targets were unavailable or invalid UTF-8. Only visible findings can be selected.": "Podgląd jest częściowy, ponieważ co najmniej jeden cel był niedostępny lub miał niepoprawne kodowanie UTF-8. Można wybrać tylko widoczne wyniki.",
  "Apply selected fixes: {count}": "Zastosuj wybrane poprawki: {count}",
  "Select findings to continue": "Wybierz wyniki, aby kontynuować",
  "Applied and verified targets: {count}. Backup: {backup}. Reload {targets} to use the result.": "Zastosowane i zweryfikowane cele: {count}. Kopia zapasowa: {backup}. Przeładuj: {targets}, aby użyć wyniku.",
  "Restored and verified files: {count}. Reload {targets} to use the result.": "Przywrócone i zweryfikowane pliki: {count}. Przeładuj: {targets}, aby użyć wyniku.",
  "Reload {targets}": "Przeładuj: {targets}",
  "Open sidebar": "Otwórz pasek boczny",
  "Showing the first {count} of {total} findings. Apply them, then create a new preview for the rest.": "Widoczne są pierwsze wyniki: {count} z {total}. Zastosuj je, a następnie utwórz nowy podgląd dla pozostałych.",
  "Reloaded: {targets}.": "Przeładowano: {targets}.",
  "Previews, repairs and backups run in the Encoding Fixer integration. Add it in Settings → Devices & services to use this card.": "Podgląd, naprawy i kopie zapasowe działają w integracji Encoding Fixer. Dodaj ją w menu Ustawienia → Urządzenia oraz usługi, aby korzystać z tej karty.",
  "The reload could not be completed. Retry, or restart Home Assistant after reviewing the result.": "Nie udało się przeładować. Spróbuj ponownie albo uruchom ponownie Home Assistant po sprawdzeniu wyniku.",
  "On its own this card checks names read-only and shows what would change. Repairs with a backup and rollback run in the Encoding Fixer integration.": "Bez integracji karta sprawdza nazwy tylko do odczytu i pokazuje, co by się zmieniło. Naprawy z kopią zapasową i cofnięciem działają w integracji Encoding Fixer.",
  "Read-only check": "Sprawdzenie bez zapisu",
  "Check names for broken characters": "Sprawdź nazwy pod kątem błędnych znaków",
  "Reads entity, device and area names, dashboard resources and the titles in storage dashboards. Nothing is changed.": "Odczytuje nazwy encji, urządzeń i obszarów, zasoby pulpitów oraz tytuły w pulpitach zapisanych w Home Assistant. Niczego nie zmienia.",
  "Check names": "Sprawdź nazwy",
  "Check again": "Sprawdź ponownie",
  "Checking…": "Sprawdzanie…",
  "Findings: {count}": "Wyniki: {count}",
  "No broken characters were found in the names that were read.": "W odczytanych nazwach nie znaleziono błędnych znaków.",
  "Some sources could not be read: {sources}. The result covers the rest.": "Nie udało się odczytać części źródeł: {sources}. Wynik obejmuje pozostałe.",
  "Showing the first {count} of {total} findings.": "Widoczne są pierwsze wyniki: {count} z {total}.",
  "The check could not be completed.": "Nie udało się wykonać sprawdzenia.",
  "Repair with a backup and rollback needs the integration.": "Naprawa z kopią zapasową i cofnięciem wymaga integracji.",
  "Move to the integration": "Przejście na integrację",
  "Before": "Przed",
  "After": "Po",
  "Entity name": "Nazwa encji",
  "Entity name from its integration": "Nazwa encji nadana przez jej integrację",
  "Device name": "Nazwa urządzenia",
  "Device name from its integration": "Nazwa urządzenia nadana przez jej integrację",
  "Area name": "Nazwa obszaru",
  "Dashboard resource": "Zasób pulpitu",
  "Dashboard text": "Tekst na pulpicie",
  "entity names": "nazwy encji",
  "device names": "nazwy urządzeń",
  "area names": "nazwy obszarów",
  "dashboard resources": "zasoby pulpitów",
  "dashboards": "pulpity",
  "Encoding Fixer works best with its integration": "Encoding Fixer działa najlepiej z integracją",
  "Only the integration provides:": "Tylko integracja daje:",
  "repairs with a dated backup, verification and automatic rollback": "naprawę z kopią zapasową z datą, weryfikacją i automatycznym cofnięciem",
  "a check of YAML files: configuration, automations, scripts, scenes and packages": "sprawdzanie plików YAML: konfiguracji, automatyzacji, skryptów, scen i pakietów",
  "restoring a backup": "przywracanie kopii zapasowej",
  "the scan action for automations, diagnostic sensors and an event": "akcję skanu dla automatyzacji, czujniki diagnostyczne i zdarzenie",
  "the sidebar panel": "panel boczny",
  "Further development and support continue in the integration; the card on its own gets fixes only.": "Dalszy rozwój i wsparcie są w integracji; sama karta dostaje tylko poprawki.",
  "Close": "Zamknij",
  "A file could not be written, so everything was put back as it was. Check free disk space and file permissions, then create a new preview.": "Nie udało się zapisać pliku, więc wszystko wróciło do poprzedniego stanu. Sprawdź wolne miejsce na dysku i uprawnienia plików, potem utwórz nowy podgląd.",
  "Undo is no longer available: 30 seconds passed, it was already used, or Home Assistant restarted. The dated copy is under Recovery, where you can restore the files.": "Cofnięcie nie jest już dostępne: minęło 30 sekund, zostało już użyte albo Home Assistant uruchomił się ponownie. Kopia z datą jest w sekcji Odzyskiwanie, gdzie możesz przywrócić pliki.",
  "Nothing was undone: a fixed file or name was changed after the fix. Check it, then restore the dated copy under Recovery if you still want the previous files.": "Niczego nie cofnięto: poprawiony plik lub nazwa zmieniły się po naprawie. Sprawdź je, a jeśli nadal chcesz poprzednie pliki, przywróć kopię z datą w sekcji Odzyskiwanie.",
  "Undo failed and nothing was changed. Restore the dated copy under Recovery instead.": "Cofnięcie nie powiodło się i niczego nie zmieniono. Zamiast tego przywróć kopię z datą w sekcji Odzyskiwanie.",
  "I reviewed {count} selected findings and want to fix them.": "Wybrane wyniki ({count}) są sprawdzone i chcę je naprawić.",
  "This fix changes {count} items: {parts}.": "Ta naprawa zmieni elementy: {count} ({parts}).",
  "{target}: {count} lines": "{target}: wiersze {count}",
  "{target}: {count} names": "{target}: nazwy {count}",
  "For example: {examples}.": "Na przykład: {examples}.",
  "File lines are not shown here; they stay on the Home Assistant host.": "Wierszy plików tu nie widać; zostają na serwerze Home Assistant.",
  "Before anything is written, a dated copy of exactly what changes is kept. For 30 seconds after the fix you can tap Undo; later you can restore the files from that copy under Recovery (the newest copy of every file always stays, and the 10 newest of the others).": "Zanim cokolwiek zostanie zapisane, powstaje kopia z datą dokładnie tego, co się zmienia. Przez 30 sekund po naprawie możesz nacisnąć Cofnij; później możesz przywrócić pliki z tej kopii w sekcji Odzyskiwanie (najnowsza kopia każdego pliku zostaje zawsze, a z pozostałych 10 najnowszych).",
  "Entity names can be undone only within those 30 seconds; after that, rename them by hand.": "Nazwy encji można cofnąć tylko w ciągu tych 30 sekund; później zmień je ręcznie.",
  "Undo ({seconds} s)": "Cofnij ({seconds} s)",
  "Undoing…": "Cofanie…",
  "broken characters": "błędne znaki",
  "invisible mark at the start of the file": "niewidoczny znacznik na początku pliku",
  "A file is set to read-only on the Home Assistant host. Nothing was changed; allow writing to this file, then try again.": "Plik na serwerze Home Assistant jest tylko do odczytu. Niczego nie zmieniono; zezwól na zapis tego pliku i spróbuj ponownie.",
  "The connection to Home Assistant was lost. Try again when it is back.": "Utracono połączenie z Home Assistant. Spróbuj ponownie, gdy wróci.",
  "The connection to Home Assistant was lost before the answer, so the change may have been written. Create a new preview to see the current state; the dated copy is under Recovery.": "Utracono połączenie z Home Assistant przed otrzymaniem odpowiedzi, więc zmiana mogła zostać zapisana. Utwórz nowy podgląd, aby zobaczyć obecny stan; kopia z datą jest w sekcji Odzyskiwanie.",
  "Undone: {count} items are back exactly as before the fix.": "Cofnięto: elementy ({count}) są dokładnie takie jak przed naprawą.",
  "Undone: {count} items are back exactly as before the fix. Reload {targets} to use the result.": "Cofnięto: elementy ({count}) są dokładnie takie jak przed naprawą. Przeładuj: {targets}, aby użyć wyniku.",
  "Undone: {count} items are back exactly as before the fix. Restart Home Assistant to use the result.": "Cofnięto: elementy ({count}) są dokładnie takie jak przed naprawą. Uruchom ponownie Home Assistant, aby użyć wyniku.",
  "Only an administrator can check and fix encoding. Ask an administrator of this Home Assistant.": "Tylko administrator może sprawdzać i naprawiać kodowanie. Poproś administratora tego Home Assistant."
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
      return template.replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? _asText(values[key]) : match);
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
        if (writing) this._clearPreview(false);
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
        this._backups = response.backups.filter((item) => Number.isInteger(item?.file_count) && item.file_count > 0);
        if (this._notice?.scope === 'backups') this._notice = null;
        if (this._selectedBackup && !this._backups.some((item) => item.backup_id === this._selectedBackup && this._canRestore(item))) {
          this._selectedBackup = '';
          this._restoreConfirmed = false;
          this._restoreSummary = null;
        }
        this._render();
      } catch (error) {
        if (this._errorCode(error) !== 'request_cancelled') {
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
        this._notice = { kind: 'success', message: count ? 'Preview ready. Findings: {count}.' : 'Preview complete: no safe fixes found.', values: { count } };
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

    _shortRef(value) {
      const text = _asText(value);
      return text.length > 12 ? `${text.slice(0, 8)}…` : text;
    }

    async _apply() {
      if (this._busy || !this._isAdmin()) return;
      if (!this._previewState?.preview_id || !this._selectedChanges.size || !this._confirmed) {
        this._setNotice('error', 'Select findings and confirm the transactional write before applying.');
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
          ? 'Applied and verified targets: {count}. Backup: {backup}. Restart Home Assistant after reviewing the result.'
          : this._reloadDomains.length
            ? 'Applied and verified targets: {count}. Backup: {backup}. Reload {targets} to use the result.'
            : 'Applied and verified targets: {count}. Backup: {backup}.', values: { count: response.changed, backup: _asText(response.backup_id), targets: this._reloadTargets() } };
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
        this._setNotice('error', 'Choose a backup and confirm the restore first.');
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
          ? 'Restored and verified files: {count}. Reload {targets} to use the result.'
          : 'Restored and verified files: {count}. Restart Home Assistant after reviewing the result.', values: { count: response.restored, targets: this._reloadTargets() }, extra: summary.entity_names === true ? 'Entity names were not changed.' : '' };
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
          ? 'Undone: {count} items are back exactly as before the fix. Reload {targets} to use the result.'
          : response.restart_recommended
            ? 'Undone: {count} items are back exactly as before the fix. Restart Home Assistant to use the result.'
            : 'Undone: {count} items are back exactly as before the fix.', values: { count: response.undone, targets: this._reloadTargets() } };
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
        if (epoch === this._epoch) this._notice = { kind: 'error', message: 'The reload could not be completed. Retry, or restart Home Assistant after reviewing the result.' };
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
                ? `Integracja Encoding Fixer jest dostępna w HACS. Tylko ona naprawia nazwy i pliki YAML z kopią zapasową z datą i automatycznym cofnięciem, sprawdza pliki YAML, przywraca kopie oraz daje akcję skanu, czujniki i panel boczny; dalszy rozwój i wsparcie są w integracji. [Przejście na integrację](${moveUrl(true)})`
                : `The Encoding Fixer integration is available in HACS. Only the integration repairs names and YAML files with a dated backup and automatic rollback, checks YAML files, restores backups, and adds the scan action, sensors and the sidebar panel; further development and support continue there. [Move to the integration](${moveUrl(false)})`,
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
        'repairs with a dated backup, verification and automatic rollback',
        'a check of YAML files: configuration, automations, scripts, scenes and packages',
        'restoring a backup',
        'the scan action for automations, diagnostic sensors and an event',
        'the sidebar panel',
      ];
      return `<aside class="integration-info" data-integration-info role="note">
          <button type="button" class="info-close" data-action="close-integration-info" aria-label="${t('Close')}" title="${t('Close')}">×</button>
          <strong>${t('Encoding Fixer works best with its integration')}</strong>
          <span>${t('Only the integration provides:')}</span>
          <ul>${features.map((item) => `<li>${t(item)}</li>`).join('')}</ul>
          <span>${t('Further development and support continue in the integration; the card on its own gets fixes only.')} <a href="${_esc(moveUrl(this._language === 'pl'))}" target="_blank" rel="noopener noreferrer">${t('Move to the integration')}</a></span>
        </aside>`;
    }

    _localMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      const local = this._local;
      const scanning = local?.status === 'scanning';
      const button = `<button class="primary" data-action="local-scan" type="button" ${this._busy ? 'disabled' : ''}>${t(scanning ? 'Checking…' : local ? 'Check again' : 'Check names')}</button>`;
      let result = '';
      if (local?.status === 'error') result = `<div class="empty">${t('The check could not be completed.')}</div>`;
      else if (local?.status === 'done') {
        const findings = local.findings;
        const partial = local.failed.length ? `<div class="notice warning" data-local-partial>${t('Some sources could not be read: {sources}. The result covers the rest.', { sources: local.failed.map((id) => this._t(LOCAL_SOURCES[id])).join(', ') })}</div>` : '';
        const shown = findings.slice(0, LOCAL_MAX_SHOWN);
        const more = findings.length > shown.length ? `<div class="notice warning">${t('Showing the first {count} of {total} findings.', { count: shown.length, total: findings.length })}</div>` : '';
        const repair = `<p class="repair-note" data-repair-needs-integration>${t('Repair with a backup and rollback needs the integration.')}${INTEGRATION_AVAILABLE ? ` <a href="${_esc(moveUrl(this._language === 'pl'))}" target="_blank" rel="noopener noreferrer">${t('Move to the integration')}</a>` : ''}</p>`;
        result = partial + (findings.length ? `
          <div class="findings-head"><span data-local-count>${t('Findings: {count}', { count: findings.length })}</span></div>
          ${more}
          <ul class="findings local-findings">${shown.map((item) => `
            <li class="finding local-finding" data-local-finding>
              <span class="finding-main"><strong>${t(LOCAL_FIELDS[`${item.source}/${item.field}`] || 'Dashboard text')}</strong>${item.ref ? `<small>${_esc(item.ref)}</small>` : ''}</span>
              <span class="change"><span class="before" aria-label="${t('Before')}">${_escVisible(item.before)}</span><span class="arrow" aria-hidden="true">→</span><span class="after" aria-label="${t('After')}">${_esc(item.after)}</span></span>
            </li>`).join('')}</ul>
          ${repair}` : `<div class="empty success-empty" data-local-count>${t('No broken characters were found in the names that were read.')}</div>`);
      }
      return `
          <section class="panel" data-local-check>
            <div class="section-title"><div><span class="eyebrow">${t('Read-only check')}</span><h2>${t('Check names for broken characters')}</h2></div><span class="status-dot">${t('Read-only preview')}</span></div>
            <p class="muted">${t('Reads entity, device and area names, dashboard resources and the titles in storage dashboards. Nothing is changed.')}</p>
            ${result}
            ${button}
          </section>`;
    }

    _targetMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      if (this._targetsError) return `<p class="muted">${t('The server allowlist could not be loaded.')}</p><button class="secondary" data-action="retry-targets" type="button" ${this._targetsLoading ? 'disabled' : ''}>${t('Retry loading targets')}</button>`;
      if (!this._targets.length) return `<p class="muted">${t(this._targetsLoaded ? 'No allowlisted targets are available.' : 'Loading the server allowlist…')}</p>`;
      const renderTarget = item => `
        <label class="target ${item.available ? '' : 'disabled'}">
          <input type="checkbox" data-target="${_esc(item.target_id)}" ${this._selectedTargets.has(item.target_id) ? 'checked' : ''} ${!item.available || this._busy ? 'disabled' : ''}>
          <span><strong title="${t(LABELS[item.target_id])}">${t(LABELS[item.target_id])}</strong><small title="${t(item.available ? 'Available' : 'Not configured')}">${t(item.available ? 'Available' : 'Not configured')}</small></span>
        </label>`;
      const available = this._targets.filter(item => item.available);
      const unavailable = this._targets.filter(item => !item.available);
      return available.map(renderTarget).join('') + (unavailable.length ? `
        <details class="unavailable-targets" data-unavailable-targets ${this._unavailableOpen ? 'open' : ''}>
          <summary data-unavailable-toggle>${t('Unavailable targets: {count}', {count:unavailable.length})}</summary>
          <div class="targets">${unavailable.map(renderTarget).join('')}</div>
        </details>` : '');
    }

    _truncatedMarkup() {
      const preview = this._previewState;
      const count = (preview?.findings || []).length;
      const total = preview?.total_findings;
      if (preview?.truncated !== true || !Number.isInteger(total) || total <= count) return '';
      return `<div class="notice warning" data-truncated>${_esc(this._t('Showing the first {count} of {total} findings. Apply them, then create a new preview for the rest.', { count, total }))}</div>`;
    }

    _findingsMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      const findings = this._previewState?.findings || [];
      if (!this._previewState) return `<div class="empty">${t('Create a read-only preview to see exact, redacted findings.')}</div>`;
      const current = findings.find((item) => item.change_id === this._currentChange) || findings[0];
      if (!findings.length) return `<div class="empty success-empty">${t('No encoding fixes were found in the selected targets.')}</div>`;
      return `
        <div class="findings-head"><span>${t('Redacted findings: {count}', { count: findings.length })}</span><button class="link" data-action="select-all" type="button" ${this._busy ? 'disabled' : ''}>${t('Select all')}</button></div>
        <div class="findings" role="group" aria-label="${t('Review redacted findings')}">${findings.map((item) => `
          <label class="finding">
            <input type="checkbox" data-change="${_esc(item.change_id)}" tabindex="${item === current ? 0 : -1}" ${this._selectedChanges.has(item.change_id) ? 'checked' : ''} ${this._busy ? 'disabled' : ''}>
            <span class="finding-main"><strong>${t(LABELS[item.target_id] || item.target_id)}</strong><small><span>${item.line ? t('Line {line}', { line: item.line }) : t('Registry name')}</span><span>${KINDS[item.kind] ? t(KINDS[item.kind]) : _esc(item.kind || t(KINDS.mojibake))}</span><span>${t('Ref {ref}', { ref: this._shortRef(item.file_ref || item.entity_ref || 'server') })}</span></small></span>
            <span class="verified" aria-label="${t('Contents are hidden from the browser')}">${t('Redacted')}</span>
          </label>`).join('')}</div>`;
    }

    _backupMarkup() {
      const t = (message, values) => _esc(this._t(message, values));
      const options = this._backups.map((item) => `<option value="${_esc(item.backup_id)}" ${this._selectedBackup === item.backup_id ? 'selected' : ''} ${this._canRestore(item) ? '' : 'disabled'}>${_esc(item.backup_id)} · ${t('Files: {count}', { count: Number((item.files_only === true ? item.restorable_files : item.file_count) || 0) })}${item.files_only === true ? t(' · files only, without entity names') : item.restorable === false ? t(' · offline recovery only') : ''}</option>`).join('');
      const ready = this._restoreReady();
      const filesOnly = this._restoreSummary?.entity_names === true;
      return `
        <section class="panel restore-panel">
          <div class="section-title"><div><span class="eyebrow">${t('Recovery')}</span><h2>${t('Verified server backups')}</h2></div><button class="secondary" data-action="list-backups" type="button" ${this._busy ? 'disabled' : ''}>${t('Refresh')}</button></div>
          <p class="muted">${t('Only timestamp IDs and file counts are shown. Paths and file contents stay on the Home Assistant host.')}</p>
          <p class="muted">${t('From a copy that also holds entity names only the files are restored. A copy of entity names alone is for offline recovery, with Home Assistant stopped.')}</p>
          <select data-backup-select aria-label="${t('Backup')}" ${this._busy ? 'disabled' : ''}><option value="">${t('Choose a backup…')}</option>${options}</select>
          ${this._restoreSummaryMarkup()}
          <label class="confirm"><input type="checkbox" data-restore-confirm ${this._restoreConfirmed ? 'checked' : ''} ${ready && !this._busy ? '' : 'disabled'}><span>${t(filesOnly ? 'I understand that only the files from this copy are restored, not the entity names. The files are verified, and a rollback backup is created first.' : 'I understand that restore writes allowlisted files, verifies them, and creates a rollback backup first.')}</span></label>
          <button class="danger" data-action="restore" type="button" ${!ready || !this._restoreConfirmed || this._busy ? 'disabled' : ''}>${t('Restore selected backup')}</button>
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
        t('Restoring this copy puts back files: {count} ({parts}).', { count: summary.files, parts }),
        t('Different from the current files: {different}. Missing now, so created again: {missing}.', { different: Number(summary.different || 0), missing: Number(summary.missing || 0) }),
        t('The current files are copied first, so you can return to them the same way.'),
      ];
      const names = summary.entity_names === true ? `<p data-names-not-restored><strong>${t('This copy also holds entity names. They are not restored here and stay as they are: rename entities by hand, or use the registry copy with Home Assistant stopped.')}</strong></p>` : '';
      return `<div class="effect" data-restore-summary>${lines.map((line) => `<p>${line}</p>`).join('')}${names}</div>`;
    }

    _confirmText() {
      return this._t('I reviewed {count} selected findings and want to fix them.', { count: this._selectedChanges.size });
    }

    // The effect of the selected fix in words: how many items of which kind,
    // examples "before → after" (entity names only; file lines stay on the
    // server), and that a copy is kept and Undo is offered.
    _effectLines() {
      const selected = (this._previewState?.findings || []).filter((item) => this._selectedChanges.has(item.change_id));
      if (!selected.length) return [];
      const counts = new Map();
      selected.forEach((item) => counts.set(item.target_id, (counts.get(item.target_id) || 0) + 1));
      const parts = [...counts].map(([id, count]) => this._t(id === 'entity_registry' ? '{target}: {count} names' : '{target}: {count} lines', { target: this._t(LABELS[id] || id), count })).join(', ');
      const lines = [this._t('This fix changes {count} items: {parts}.', { count: selected.length, parts })];
      const examples = selected.filter((item) => typeof item.before === 'string' && typeof item.after === 'string').slice(0, 3)
        .map((item) => `"${_visibleText(item.before)}" → "${_visibleText(item.after)}"`);
      if (examples.length) lines.push(this._t('For example: {examples}.', { examples: examples.join('; ') }));
      if (selected.some((item) => item.target_id !== 'entity_registry')) lines.push(this._t('File lines are not shown here; they stay on the Home Assistant host.'));
      lines.push(this._t('Before anything is written, a dated copy of exactly what changes is kept. For 30 seconds after the fix you can tap Undo; later you can restore the files from that copy under Recovery (the newest copy of every file always stays, and the 10 newest of the others).'));
      if (counts.has('entity_registry')) lines.push(this._t('Entity names can be undone only within those 30 seconds; after that, rename them by hand.'));
      return lines;
    }

    _effectMarkup() {
      return this._effectLines().map((line) => `<p>${_esc(line)}</p>`).join('');
    }

    _applyLabel() {
      const count = this._selectedChanges.size;
      return count ? this._t('Apply selected fixes: {count}', { count }) : this._t('Select findings to continue');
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
        this.shadowRoot.innerHTML = `<style>${this._styles()}</style>${this._toolbar()}<ha-card><div class="permission"><span class="lock">${t('Restricted')}</span><h2>${t('Administrator access required')}</h2><p>${t('Encoding previews can inspect configuration metadata and fixes can write configuration files. This card does not use a reduced-permission fallback.')}</p><div class="locked-actions" data-locked-actions><button class="primary" type="button" disabled aria-describedby="locked-reason">${t('Create preview')}</button><button class="primary" type="button" disabled aria-describedby="locked-reason">${t('Apply selected fixes: {count}', { count: 0 })}</button><p id="locked-reason" class="locked-reason">${t('Only an administrator can check and fix encoding. Ask an administrator of this Home Assistant.')}</p></div></div></ha-card>`;
        return;
      }
      if (!this._integration || this._serverAbsent) {
        this._renderedPreviewId = null;
        const html = `<style>${this._styles()}</style>${this._toolbar()}<ha-card><header><div><span class="eyebrow">${t('Home Assistant · local only')}</span><h1>Encoding Fixer</h1><p data-card-only>${t('On its own this card checks names read-only and shows what would change. Repairs with a backup and rollback run in the Encoding Fixer integration.')}</p></div><span class="shield">${t('Admin')}</span></header>${this._integration && this._notLoaded ? `<div class="notice warning not-loaded" data-not-loaded role="status">${t(ERROR_MESSAGES.not_loaded)}</div>` : ''}${this._integrationInfoVisible() ? this._integrationInfoHtml() : ''}${this._localMarkup()}${this._config.show_support !== false && !supportDismissed() ? ownDonateFooter((message) => this._t(message)) : ''}</ha-card>`;
        if (html === this._renderedHtml) return;
        this._renderedHtml = html;
        this.shadowRoot.innerHTML = html;
        this._returnFocus(focusAttribute, focusValue);
        return;
      }
      const tabs = ['targets', 'review', 'recovery'];
      const configuredTab = tabs.includes(this._config.default_tab) ? this._config.default_tab : null;
      const activeTab = configuredTab ? (this._activeSection || configuredTab) : null;
      const nav = activeTab ? `<nav class="sections" aria-label="${t('Sections')}">${tabs.map((id, i) => `<button type="button" data-action="section" data-section="${id}" aria-pressed="${activeTab === id}">${t(['Choose allowlisted targets', 'Review redacted findings', 'Recovery'][i])}</button>`).join('')}</nav>` : '';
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
          <header><div><span class="eyebrow">${t('Home Assistant · local only')}</span><h1>Encoding Fixer</h1><p>${t('Preview, validate, back up and repair mojibake without exposing configuration contents to the browser.')}</p></div><span class="shield">${t('Admin')}</span></header>
          ${notice}
          ${undo || reload ? `<div class="reload-bar">${undo}${reload}</div>` : ''}
          ${nav}
          <section class="panel" data-section-panel="targets" ${activeTab && activeTab !== 'targets' ? 'hidden' : ''}>
            <div class="section-title"><div><span class="eyebrow">${t('Step 1')}</span><h2>${t('Choose allowlisted targets')}</h2></div><span class="status-dot">${t('Read-only preview')}</span></div>
            <div class="targets">${this._targetMarkup()}</div>
            <button class="primary" data-action="preview" type="button" ${this._busy || !this._selectedTargets.size ? 'disabled' : ''}>${t(this._busy ? 'Working safely…' : 'Create preview')}</button>
          </section>
          <section class="panel" data-section-panel="review" ${activeTab && activeTab !== 'review' ? 'hidden' : ''}>
            <div class="section-title"><div><span class="eyebrow">${t('Step 2')}</span><h2>${t('Review redacted findings')}</h2></div>${preview ? `<button class="link" data-action="clear-preview" type="button" ${this._busy ? 'disabled' : ''}>${t('Clear')}</button>` : ''}</div>
            ${this._truncatedMarkup()}
            ${preview?.completeness === 'partial' ? `<div class="notice warning">${t('Preview is partial because one or more targets were unavailable or invalid UTF-8. Only visible findings can be selected.')}</div>` : ''}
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
      .shield,.status-dot,.verified,.lock { white-space:nowrap; border-radius:999px; padding:6px 10px; font-size:12px; font-weight:750; background:color-mix(in srgb, var(--primary-color) 12%, transparent); color:var(--primary-color); }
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
      .finding { display:grid; grid-template-columns:20px minmax(0,1fr) auto; align-items:center; column-gap:14px; cursor:pointer; min-height:76px; }
      .finding-main strong { line-height:1.45; overflow-wrap:normal; word-break:normal; }
      .finding-main small { display:flex; flex-wrap:wrap; gap:6px 14px; }
      .finding-main small span { overflow-wrap:break-word; min-width:0; }
      .verified { font-size:11.5px; line-height:1.35; padding:5px 9px; }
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
        .verified { display:none; }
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
        .verified { grid-column:2;justify-self:start; }
        .panel { margin:12px;padding:18px 16px; }
        .findings { max-height:60vh; }
      }
      /* Half-width dashboard card (grid columns 6 on a phone): whole words only, ellipsis + title as fallback. */
      @container family-encoding (width < 300px) {
        header { padding:14px 10px; } h1 { font-size:22px; } h2 { font-size:16px; }
        header p { line-height:1.5; }
        .panel { margin:6px; padding:10px; }
        .sections { margin:8px 6px; gap:6px; }
        .section-title { gap:8px; }
        button { padding:8px; font-size:13px; overflow-wrap:normal; word-break:normal; hyphens:manual; }
        .target,.finding,.confirm { padding:8px 10px; gap:8px; }
        .target { flex-direction:column; align-items:flex-start; }
        .target span { max-width:100%; }
        .target strong,.target small { max-width:100%; overflow-wrap:normal; word-break:normal; text-overflow:ellipsis; }
        .target strong { font-size:14px; }
        .notice,.notice.not-loaded,.integration-info { margin:8px 6px; padding:10px; }
        select { padding:0 6px; text-overflow:ellipsis; }
        .permission { padding:20px 6px; } .permission h2 { font-size:15px; overflow-wrap:normal; word-break:normal; }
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
      this.shadowRoot.querySelector('[data-section-label]').textContent = pl ? 'Sekcja początkowa' : 'Initial section';
      const names = pl ? ['Wszystkie (dotychczasowy widok)', 'Cele', 'Podgląd', 'Odzyskiwanie'] : ['All (existing view)', 'Targets', 'Review', 'Recovery'];
      [...select.options].forEach((option, index) => { option.textContent = names[index]; });
      this.shadowRoot.querySelector('label span').textContent = pl ? 'Pokaż stopkę wsparcia administratorowi' : 'Show the support footer to administrators';
      this.shadowRoot.querySelector('p').textContent = pl
        ? 'Opcja zmienia widok karty. Nie przyznaje dostępu do podglądu ani naprawy.'
        : 'This option changes the card display. It does not grant preview or repair access.';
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
    window.customCards.push({ type: TAG, name: 'Encoding Fixer', description: 'Secure, local-only mojibake repair with verified backups.' });
  }
})();
