# Changelog

## 6.4.2 (2026-12-22)

- The newest copy of every file is now always kept, and so is the newest copy of every repaired entity name. Until now only the 10 newest copies stayed, so the only copy of a file you rarely repair could disappear when other files were repaired often. The limit of 10 now applies to the remaining copies. The README explains how many copies can add up.
- Copies that hold both files and entity names can now be restored from the card. Only the files come back; the card says clearly that entity names from such a copy are not restored.
- When you pick a copy, the card shows what restoring it would change before you confirm. If a file or the copy changes after that, nothing is written and you see a new summary.
- A copy that cannot be read, is empty or is not text never causes another copy to be removed.
- When the integration is installed but not loaded, the card, the scan action and Home Assistant say so in English or Polish instead of reporting an unknown command.
- If the integration fails to start, it cleans up what that attempt created. Your copies and existing dashboard resources stay.
- If cleaning up after an interrupted fix cannot be verified, Settings → System → Repairs now shows it too.
- Correct text is no longer changed by mistake. Until now names such as `DĹŽKA`, `LUMINĂ BAIE` with a no-break space, `Taste „Ä“` or `1,5 Å…`, correct `\u00e9` escapes and text that had lost characters could be offered as "fixes", and some repairs gave back wrong characters. A fix is now offered only when every broken character in the line can be read back with certainty and nothing broken is left over. When in doubt the whole line stays as it is, also when it mixes broken and correct letters or quotes a broken character as an example. Fewer broken texts are therefore fixed than before; the README says which ones stay and how many.
- A fix can no longer change the structure of a YAML file or the type of a value: the file is read before and after. If the original cannot be parsed and compared, no automatic fix is offered for that file.
- The card, the options, the action and the Repairs entries are written in plain language, for example **Check**, **Fix 3 places** and **Backups**. The sensors are now called "Broken characters found", "Fixes found" and "Last backup that can be restored"; entity IDs and names you gave them stay.
- If Home Assistant is stopped while several files or names are being fixed or restored, Settings → System → Repairs lists after the next start which files were written, which were not, and what to do. Each warning and its copy remain through operations and restarts. Check the files, names and backup yourself, then choose Ignore in Repairs; the issue remains recorded, and its copy becomes eligible for normal retention.
- For files in `packages/` an administrator sees the file name instead of an internal identifier. Household members do not get it.
- The number of places is the same in the results, on the button and in the message after a fix or undo.
- A successful fix stays shown as successful when only the list of backups cannot be refreshed. After a lost connection the list is read again.
- A Repairs entry about a failed fix, undo or restore names the backup that was made right before that change.
- Backups: a clock that goes back no longer makes the newest copy look old, copies of entity names made by earlier versions keep counting, and a file can be restored even when its folder was deleted.
- Files that use `!secret`, `!include` or `!env_var` can now be repaired and restored. Before, such a file was rejected as invalid YAML. `secrets.yaml` and included files are not opened for this check.
- A repaired or restored existing file keeps its current permissions, owner and group. A missing file gets its copy’s permissions; an identical file is not replaced. A file set to read-only is no longer replaced; the card says why.
- One file with an unusual name in `packages/` no longer stops the whole check.
- Checking entity names no longer runs in Home Assistant's event loop.
- In the card a held Enter key or a second tap runs one action only, and never presses the button that has just moved under your finger. The keyboard focus moves to the result, and the list of findings is one Tab stop with arrow keys inside. The result and **Undo** stay when Home Assistant rebuilds the card.
- If the connection is lost during a fix, the card says that the change may have been written instead of only reporting an error.
- Layout fixes on narrow cards, without words cut in the middle.
- Nothing to do when you update. The update itself removes no copies.

## 6.4.1 (2026-12-20)

- Before a fix, the card says in words what will change: how many items of which kind, up to three examples "before → after" for entity names, and that a dated copy of exactly what changes is kept before anything is written. File lines are still not shown in the browser.
- For 30 seconds after a fix the card shows **Undo**. It puts back exactly the previous files and entity names, all or nothing; one tap sends one request. If a fixed file or name was changed in the meantime, nothing is undone and the card tells you why. After 30 seconds, restore the files from the same dated copy under Recovery; entity names can then only be renamed by hand.
- If an automatic rollback after a failed fix, undo or restore cannot be verified, Settings → System → Repairs shows what happened and what to do. It disappears after the next successful restore.
- Household members who open the card see the check and fix buttons greyed out with the reason: only an administrator can check and fix encoding.
- Clearer error messages when a file cannot be written and when Undo is no longer possible, each with what to do next.
- Undo checks the fixed files in the background, so Home Assistant stays responsive while large files are undone.
- Nothing to do when you update.

## 6.4.0 (2026-12-07)

- The card on its own (a HACS Dashboard download without the integration) works again as far as it can safely: an administrator can check entity, device and area names, dashboard resources and the titles in storage dashboards for broken characters. The check uses only Home Assistant's read commands, uses the same detection rules as the integration and shows each fix as "before → after" with the count. It writes nothing: a repair with a backup and rollback needs the integration, and the card says so where the repair button would be.
- The integration is available in the HACS catalog. Without it, administrators see a short note in the card listing what only the integration provides (repairs with a dated backup, verification and automatic rollback; the check of YAML files; restoring backups; the scan action, sensors and event; the sidebar panel) and a link to the new README section "Move to the integration". The note can be closed and comes back with the next minor version. Once per minor version the card also creates one Home Assistant notification with the same link, unless it is already there.
- Invisible control characters in the broken text are shown as `\u0081` marks in the "before" column; the check itself compares the raw text.
- With the integration installed nothing of this appears. Household members see neither the note nor the check, and the card sends nothing for them.
- Nothing to do when you update; 6.3.1 behaviour with both the Dashboard download and the integration is unchanged.

## 6.3.1 (2026-12-07)

- Nothing to do when you update. A HACS Dashboard install of the card keeps working and keeps getting updates; there is no migration.
- When the Dashboard download and the integration are both installed, the card loads from exactly one of them: the newer copy, and the integration's copy when both have the same version. This is settled at start-up and again whenever dashboard resources change, for example when the Dashboard entry is updated, downloaded again or removed, without a restart. Resources are switched in place and only at the integration's own path and the two exact paths of the Dashboard download; a copy at any other path is left as it is. The sidebar panel uses the same copy as the dashboards.
- YAML-managed resources are never edited. The integration adds its card as a frontend module only when the listed resources have no copy that can load, and checks this again while Home Assistant runs.
- Removing or disabling the integration hands the card back to the Dashboard download if it is still installed.
- The Repairs entry about another card copy (6.2.0–6.3.0) is gone; an open entry is removed after the update.
- Without the integration the card shows one neutral line instead of an error, and sends no requests. Right after the integration is removed (before a restart) it shows the same line.
- The card file names its version in its first line and in the browser console.

## 6.3.0 (2026-12-05)

- Selecting or clearing findings no longer jumps the findings list back to the top, and other changes in the card keep its scroll position.
- The card editor no longer resets the option you are changing whenever Home Assistant updates.
- New `ha_encoding_fixer.scan` action for automations: it runs the same read-only scan as the card's preview and returns counts and locations (file and line, or entity ID), never file contents. Fixes are still applied only in the card. A user calling it must be an administrator.
- New diagnostic binary sensor "Mojibake found" (disabled by default) and a `ha_encoding_fixer_scan_completed` event with counts only, both updated after every scan.
- Encoding Fixer entities are grouped under an Encoding Fixer device.
- Messages and button labels wrap between words on narrow screens instead of breaking mid-word.

## 6.2.0 (2026-12-04)

- Keep only the 10 newest repair backups. Older backups are removed after a successful repair or restore; the backups that operation used are always kept, and a backup folder with unexpected content is never removed.
- After repairing or restoring only automations, scripts or scenes, the card offers a Reload button for them instead of asking you to restart Home Assistant. Changes to `configuration.yaml` or packages still ask for a restart.
- If an older copy of the card (for example a HACS dashboard download) is loaded on your dashboards instead of the card that comes with the integration, Settings → Repairs now tells you which resource to remove.
- On a phone, the Encoding Fixer sidebar page has a menu button to open the Home Assistant sidebar.
- The browser can now keep the current card version in its cache, so the page loads faster. Older or unversioned card addresses are always checked again.
- More than 2000 findings no longer block the preview: the first 2000 are offered with the total count. Apply them, then create a new preview for the rest.
- Warning and success messages are easier to read, and on a phone the findings list has its own scroll area.

## 6.1.0 (2026-11-27)

- Refresh the cache version of legacy stock dashboard resources on upgrade so the current card loads after a browser reload. For release rollback, restore a full pre-upgrade configuration and component snapshot with Home Assistant stopped.

- Add a visual card editor and optional initial section, grouped unavailable targets, and theme-aware native controls. Existing cards keep their full view when no initial section is configured.
- Add two opt-in diagnostic sensors for the last preview's finding count and completeness, and the latest eligible backup time. No repair action is exposed as an entity.
- Report incomplete scans as partial, protect against incomplete restore inventories, and avoid overwriting external changes during rollback. Preserve administrator-only review and repair.

## 6.0.3 (2026-10-16)

- Keep repair, selection and recovery actions at least 44 pixels tall, with full-size checkbox labels and controls that wrap to the card width.
- Keep the existing preview, confirmation, backup, validation and restore workflow.

## 6.0.2 (2026-10-07)

- Preserve keyboard focus after native checkbox activation and clear recovered backup-read errors without replacing operation results. Reject malformed backup-list replies.

- Detect administrator changes even when Home Assistant updates the existing user object. Clear reviewed findings and restore consent immediately, reject late preview replies from the previous role, and fetch fresh targets after permissions return. Ordinary language changes preserve the authorized review.

- Keep restore's writer lock until its filesystem work finishes after cancellation, and complete mixed file/entity rollback even after repeated cancellation.
- Use a dedicated bundled sidebar element so an older dashboard module cannot take over the new panel; preserve user-managed dashboard resources.
- Remove the owned YAML frontend URL on unload, preserving other integrations' URLs.
- Reject incomplete Apply/Restore success responses and show the server's restart recommendation after file changes.
- Preserve keyboard focus across language and selection updates while clearing unavailable privileged controls after role changes.
- Offer an explicit retry after a failed first-run target read, distinguish errors from an empty catalog, and reject incomplete preview replies.

- Omit empty failed-attempt directories from the recovery selector; keep real offline-only snapshots and clear restore consent if its selected backup disappears.

- Translate the complete repair and recovery workflow into Polish; switch with the Home Assistant language while preserving the current review, selections and confirmations. Other languages fall back to English.

- Preserve the rendered card across unrelated Home Assistant state broadcasts; refresh only for identity, permission or workflow changes.
- Show the one-line support link only to administrators, with `show_support: false` and a remembered dismiss action.
- First run: register the bundled card as one Lovelace resource in storage mode and an administrator-only sidebar panel. Keep an existing HACS card resource, update the owned resource on upgrade, and remove owned UI entries on unload.
- Compatibility: require Home Assistant 2025.2 for the Lovelace resource and panel APIs; YAML-mode dashboards keep the frontend fallback.

## 6.0.0 (2026-09-01)

- Security: replaced arbitrary recursive configuration scans with a fixed logical target allowlist and symlink/traversal-resistant file access.
- Privacy: previews and backup lists no longer expose YAML lines, raw file paths, entity IDs, entity names or backup paths to the browser.
- Reliability: added source-bound previews, exact change IDs, Home Assistant YAML validation, backup-before-write, atomic fsync/readback verification, complete rollback and cancellation-safe mixed file/entity transactions.
- Authorization: removed token, REST, shell-command, direct entity-registry and reduced-permission browser fallbacks; every backend command is administrator-only.
- Lifecycle: unloading the final config entry now blocks new work, drains in-flight operations and removes the privileged workflow authority before a new workflow can be created.
- Policy parity: restore now applies the same package-directory and `secrets.yaml` exclusions as scanning.
- Backup privacy: backup directories are created with owner-only permissions (`0700`); their contents still require configuration-equivalent host protection.
- UX: rebuilt the card around explicit target selection, redacted review, write confirmation, truthful partial/error states and confirmed restore; increased typography, line height, spacing and mobile affordances for legibility.
- Supply chain: pinned CI actions, disabled persisted checkout credentials and added locked security/parity checks.

## 5.0.13 (2026-08-28)

- Isolation: Bento CSS is component-local in both frontend copies and cannot be captured from `window.HAToolsBentoCSS` by load order.
- Isolation: persistence is now card-local, removing `window._haToolsPersistence` load-order coupling while retaining existing localStorage keys.
- Isolation: removed the document-wide sibling-card injector and all shared global escape-helper references.
- Security: retained local String-before-escape helpers in byte-identical root and packaged cards.
- Tests: prevent future cross-card DOM mutation and global helper coupling.
- UX: restored the donate footer within the Encoding Fixer card's own shadow root.

## 5.0.12 (2026-08-27)

- Security: restricted server-backup metadata and restore controls to Home Assistant administrators; backup responses include identifiers and relative configuration-file paths.
- UX: non-admin users keep the limited entity-state workflow and now see a focused administrator-only explanation instead of a misleading integration fallback.
- Tests: added backend authorization and admin/non-admin runtime rendering regressions while preserving byte-identical root and packaged cards.

## 5.0.11 (2026-08-21)

- Compatibility: raised the Home Assistant floor to 2024.7 for the static-path API used by the integration.
- Permissions/docs: documented that integration-backed scans expose YAML and require an administrator; unauthorized scans now fall back to the limited legacy entity-state mode.
- Consistency: refreshed the legacy root card from the packaged build and moved its startup filesystem stat off the event loop.

## 5.0.10 (2026-08-20)

- Security: the scan WebSocket command now requires a Home Assistant administrator because its results can include before/after lines from YAML configuration files.
- Chore: aligned the version in `const.py`, `manifest.json`, and the bundled card header.

## 5.0.9 (2026-07-31)

- Docs-only: clarified in-code that the SPLIT_TAGS list and cross-family help entries in the bundled card are shared HA Tools family metadata (donate-footer targets / help gallery), not custom-element registrations; this card registers only `ha-encoding-fixer` and `ha-encoding-fixer-editor`. No functional changes.

## 5.0.8 (2026-07-18)

- Fix (UI): the small accent dot before section titles no longer detaches from the title text (it was pushed to the opposite edge by the header's flex space-between); it is now pinned next to the title.

## 5.0.7 (2026-07-17)

- Fix (UI): responsive tab bar — tabs stretch to fill the card width and wrap on narrow layouts instead of being pinned to content width and clipped (shared HA Tools tab styling).

## 5.0.7 (2026-07-17)

- Fix (UI): responsive tab bar — tabs stretch to fill the card width and wrap on narrow layouts instead of being pinned to content width and clipped (shared HA Tools tab styling).

## [5.0.5] - 2026-07-12

- Fix: fix/restore failures caused by missing admin permissions are now detected
  and reported with a clear toast ("Admin permissions required to apply fixes",
  EN/PL) instead of a generic integration/restore error message.
- Chore: aligned card JS version header with `manifest.json`/`const.py` (5.0.5).

## [5.0.4] - 2026-07-12

- Fix: the card now renders for non-admin Home Assistant users — the read-only `list_backups` websocket command no longer requires admin (`scan` was already open). `fix` and `restore` stay admin-only — they write files on disk.

## [5.0.3] - 2026-06-15

- Theme: dark/light now follows the active Home Assistant theme (luminance of --card-background-color) instead of OS prefers-color-scheme.


## [5.0.2] - 2026-06-15

- Theme: dark/light now follows the active Home Assistant theme (luminance of --card-background-color) instead of OS prefers-color-scheme.

## [5.0.1] - 2026-06-13

### Added
- getGridOptions() for correct sizing in HA sections (grid) layout.

# Changelog — Encoding Fixer

## [5.0.0] - 2026-06-12

### Changed
- Migrated from Lovelace-card-only HACS plugin layout to a Home Assistant integration under `custom_components/ha_encoding_fixer/`.
- Bundled the card through integration frontend registration.
- Added WebSocket scan/fix/backup/restore API.
- Added timestamped backup-before-write behavior for file fixes, entity registry fixes, and restores.
- Added pure Python tests for backup path generation, mojibake detection, and dry-run diff building.

## [4.1.3] - 2026-05-12

### Fixed
- Removed Google Fonts CDN @import (1 occurrence(s)); now uses system font stack with Inter as the preferred locally-installed face.
- Normalized bare `font-family: "Inter", sans-serif` declarations to a complete cross-platform system stack.
- Privacy section in README: claim now matches behaviour (no CDN dependencies).

All notable changes to **Encoding Fixer** are documented here.

## [4.0.0] - 2026-05-10

### Major
- **Split from `MacSiem/ha-tools` monorepo** into a dedicated standalone HACS plugin.
- Bundled Bento Design System CSS inline — no shared dependency required.
- Inlined `_haToolsEsc` XSS sanitizer.
- Persistence keys migrated to per-tool namespace `ha-encoding-fixer-…` (clean break — old data under `ha-tools-…` is **not** migrated automatically).
- Donation/support footer added to the panel.
- Cross-tool discovery banner removed; each tool stands on its own.

### Compatibility

- Home Assistant ≥ 2024.1.0
