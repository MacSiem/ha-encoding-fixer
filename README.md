# Encoding Fixer

![Encoding Fixer — repair broken characters in names](banner.png)

Find and safely repair UTF-8/mojibake text in selected Home Assistant YAML
files and entity-registry names. Encoding Fixer is local-only, administrator
only, and uses a preview → confirm → backup → validate → apply → verify
workflow.

[![Home Assistant](https://img.shields.io/badge/Home%20Assistant-2025.2+-blue.svg?logo=homeassistant)](https://www.home-assistant.io/) [![Version](https://img.shields.io/github/v/release/MacSiem/ha-encoding-fixer)](https://github.com/MacSiem/ha-encoding-fixer/releases) [![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

Part of the [HA Tools](https://github.com/MacSiem) ecosystem.

## Safety model

Encoding Fixer does not accept filesystem paths from the browser. The backend
exposes a fixed logical allowlist:

- `configuration` → `configuration.yaml`
- `automations` → `automations.yaml`
- `scripts` → `scripts.yaml`
- `scenes` → `scenes.yaml`
- `packages` → regular `.yaml`/`.yml` files below `packages/`
- `entity_registry` → persistent entity-registry names through Home
  Assistant's entity-registry API

`secrets.yaml`, arbitrary files, encoded traversal, absolute/drive paths,
NUL-containing paths, symlinks, non-regular files and files over 2 MB are not
accepted. Filesystem work runs outside Home Assistant's event loop.

Every write follows the same contract:

1. Generate a short-lived preview tied to the current administrator.
2. Return only opaque change IDs, logical target IDs and line numbers.
   Raw YAML lines, file paths, entity IDs and entity names are not returned.
3. Re-check the exact source hash and selected change IDs.
4. Validate the complete proposed write set before creating file backups.
5. Back up every target before the first mutation.
6. Validate proposed YAML with Home Assistant's YAML parser.
7. Atomically replace files, fsync them and verify readback.
8. Roll back the complete changed set if any write or verification fails.

If a mixed file/entity apply is cancelled while a filesystem write is still
running, the integration waits for that bounded write to finish and restores
both halves before cancellation propagates. Unloading the final config entry
blocks new work, drains already-running operations and then removes the
in-memory workflow authority. Repeated cancellation cannot interrupt that
rollback. Restore also retains its writer lock until filesystem work finishes.

Apply and restore requests carry operation IDs. A retry of the same operation
returns its existing result; reusing that ID for a different request is
rejected. Results are remembered for up to 256 operations while this integration
workflow remains loaded; a restart or unload clears that retry history.

## Privacy / Data

- No telemetry, analytics, CDN assets or remote processing.
- No access token, REST fallback, shell command or direct browser-side entity
  registry mutation.
- No browser storage is used as an authority for previews, confirmations,
  backup IDs or operations.
- Backup listings expose only timestamp IDs and file counts.
- Client errors are generic; detailed diagnostics remain in local Home
  Assistant logs without configuration contents.
- Non-administrators see an explanation and the card makes no privileged
  requests. There is no reduced-permission or legacy fallback.
- Three diagnostic entities are disabled by default. They are grouped under an
  Encoding Fixer service device. To enable them, open
  Settings → Devices & services → Encoding Fixer → entities, select each
  diagnostic entity and enable it. Their states are available through Home
  Assistant to users with access to entity states and may be recorded according
  to your Recorder settings.
- The last preview entity contains only the finding count and a `completeness`
  attribute (`complete`, `partial`, or `unknown`); before a preview its count
  is unknown. A `partial` count covers only the successfully scanned portion:
  it is not a clean bill of health, even when the count is zero. The aggregate
  count and completeness are stored locally and can survive a restart.
- The last backup entity shows the timestamp of the latest eligible restorable
  backup, based on file modification time; it is unknown if none is available
  or the inventory cannot be read.
- The `Mojibake found` binary sensor is on when the last completed scan found
  something to repair (see [Automations](#automations-scan-action-binary-sensor-and-event)).
- None of these entities exposes paths, file contents,
  finding details or approval tokens. Creating or restoring a backup and applying
  fixes remain separate administrator-only operations requiring review.

**Dane diagnostyczne:** trzy encje są domyślnie wyłączone. Włącz je w
Ustawienia → Urządzenia i usługi → Encoding Fixer → encje. Ostatni podgląd
pokazuje liczbę wyników i kompletność; `partial` oznacza tylko przebadaną część,
więc również zero nie potwierdza poprawności całości. Ostatnia kopia pokazuje
czas najnowszej kopii możliwej do przywrócenia; brak danych pozostaje nieznany.
Czujnik binarny „Znaleziono błędy kodowania” jest włączony, gdy ostatnie
skanowanie znalazło coś do naprawy.
Agregat jest zapisywany lokalnie, a stany mogą trafić do Recorder. Encje nie
zawierają ścieżek ani treści plików i nie uruchamiają naprawy.

## What it detects

- Common UTF-8 text decoded as Latin-1, Windows-1252 or Windows-1250.
- A UTF-8 BOM at the beginning of an allowlisted YAML file.
- Python-style Unicode escape literals such as `\U0001F512`.

Detection is deliberately conservative. Suspicious strings that cannot be
repaired confidently are not offered as changes.

## Screenshots

![Encoding Fixer 6.1.0 in Polish, dark theme](docs/screenshots/card-610-pl-dark-desktop.png)

The 6.1.0 screenshot shows a synthetic, redacted preview in a native Home
Assistant panel. A [narrow viewport capture](docs/screenshots/card-610-pl-dark-mobile.png)
shows the top of the same panel. The English light and dark screenshots below
are from 6.0.3.

| Light | Dark |
|---|---|
| ![Encoding Fixer light theme](docs/screenshots/card-review-en-light.jpg) | ![Encoding Fixer dark theme](docs/screenshots/card-review-en-dark.jpg) |

The screenshots were captured from the installed 6.0.3 HACS candidate on a
synthetic Home Assistant staging instance. They show a redacted review and
recovery controls in light and dark themes; no configuration contents or
household data are shown. Apply and Restore were not invoked for these captures.
[Polish light](docs/screenshots/card-review-pl-light.jpg) and
[Polish dark](docs/screenshots/card-review-pl-dark.jpg) captures are also available.
See [capture provenance](docs/screenshots/README.md) for source and version details.

## Installation

### HACS custom repository

1. Open HACS → Integrations → menu → Custom repositories.
2. Add `https://github.com/MacSiem/ha-encoding-fixer` as an **Integration**.
3. Install **Encoding Fixer** and restart Home Assistant.
4. Open Settings → Devices & services → Add integration → **Encoding Fixer**.
5. Open **Encoding Fixer** in the sidebar as an administrator, or add the dashboard card below.

### Dashboard card

The integration serves and registers its bundled card. Add:

```yaml
type: custom:ha-encoding-fixer
```

In storage-mode dashboards, the integration registers one Lovelace resource and
updates resources it can identify as its own. For an older stock module URL on
the integration's own route, it updates only the `v` cache parameter while
preserving the resource ID and type; it does not claim or remove that entry.
Custom URLs and existing HACS card resources are left unchanged. When a HACS
copy is present, it takes precedence and the old stock URL is not updated.
While such a copy replaces the bundled card, Settings → Repairs shows an entry
with the resource URL to remove; it disappears after the resource is removed and
the integration is reloaded or Home Assistant restarts.
YAML resources are not changed; YAML-mode dashboards use Home Assistant's
frontend registration. Reload the browser after an upgrade. No manual resource
entry is required. The browser may cache the current versioned card URL; any
other URL of the bundled card is revalidated on each load.

The optional one-line support link appears only for administrators. Set
`show_support: false` in the card configuration to hide it; dismissing it is
remembered in this browser. The visual editor also offers an initial section:
`targets`, `review`, or `recovery`. With no `default_tab`, the existing view
shows all sections. Choosing a section adds navigation; it does not start a
preview, repair, or restore.

Edytor wizualny pozwala wybrać sekcję początkową: cele, podgląd lub
odzyskiwanie. Bez `default_tab` wszystkie sekcje pozostają widoczne jak
wcześniej. Wybór sekcji dodaje nawigację i nie uruchamia podglądu, naprawy
ani przywracania.

## Automations: scan action, binary sensor and event

Automations can check for mojibake without opening the card. Repairs are
never automated: fixes are applied only in the card, after review and
confirmation.

**Action `ha_encoding_fixer.scan`** runs the same read-only scan as the
card's preview. It changes nothing, creates no backup and stores no preview
that could later be applied. The optional `targets` field limits the scan
(`configuration`, `automations`, `scripts`, `scenes`, `packages`,
`entity_registry`); without it everything is scanned. When a user calls it,
that user must be an administrator; automations and scripts may call it.

With `response_variable` it returns:

- `found`, `total_findings`, `counts` (findings per target) and `kinds`
  (`mojibake`, `bom`);
- `locations`: up to 100 entries with `file` (relative to the configuration
  folder) and `line`, or `entity_id` for an entity-registry name, and
  `locations_truncated` when there are more;
- `scanned_files`, `completeness` (`complete` or `partial`),
  `skipped_targets` and `errors`.

It never returns file contents, YAML lines or entity names. Unlike the card's
preview, the response does contain file names and entity IDs, and automation
traces store response variables, so keep that in mind before sending the
locations to a notification service.

**Binary sensor `Mojibake found`** (diagnostic, disabled by default) is on when
the last completed scan found something to repair, off when it found nothing,
and unknown before the first scan. Both the action and a preview in the card
count as a scan, and the state covers only the targets that scan included.
After you apply fixes in the card it stays on until the next scan.

**Event `ha_encoding_fixer_scan_completed`** fires after every completed scan
with counts only: `source` (`service` or `card`), `target_ids`, `found`,
`total_findings`, `counts` and `completeness`.

Example: scan every Sunday night and notify when something is found.

```yaml
- alias: Weekly encoding check
  triggers:
    - trigger: time
      at: "03:30:00"
  conditions:
    - condition: time
      weekday: sun
  actions:
    - action: ha_encoding_fixer.scan
      response_variable: scan
    - if:
        - condition: template
          value_template: "{{ scan.found }}"
      then:
        - action: persistent_notification.create
          data:
            title: Encoding Fixer
            message: >-
              Found {{ scan.total_findings }} encoding problems
              ({% for target, count in scan.counts.items() if count %}{{ target }}: {{ count }}{% if not loop.last %}, {% endif %}{% endfor %}).
              Open Encoding Fixer to review and repair them.
```

**Automatyzacje:** akcja `ha_encoding_fixer.scan` uruchamia to samo skanowanie
bez zapisu co podgląd w karcie i zwraca liczby oraz do 100 miejsc (plik i
wiersz albo identyfikator encji), nigdy treść plików. Wywołanie przez
użytkownika wymaga administratora. Czujnik binarny „Znaleziono błędy
kodowania” (domyślnie wyłączony) i zdarzenie `ha_encoding_fixer_scan_completed`
(tylko liczby) aktualizują się po każdym skanowaniu, także po podglądzie w
karcie. Naprawa odbywa się wyłącznie w karcie.

## Backups and restore

Before writing, the integration creates a timestamped backup below its own
directory in the Home Assistant configuration folder. The browser receives
only the backup ID, not its filesystem path or contents.

Restore accepts only a server-issued timestamp ID. It rejects backup contents
outside the same fixed allowlist, creates a rollback backup of the current
files first, restores all selected backup contents as one operation and
verifies the bytes. If restore fails, it attempts to restore the complete
pre-restore state.

After a successful apply or restore that changed only `automations.yaml`,
`scripts.yaml` or `scenes.yaml`, the card offers a **Reload** button for those
domains instead of recommending a restart. Changes to `configuration.yaml` or
packages still recommend restarting Home Assistant after reviewing the result.

Entity-registry fixes are made and rolled back through Home Assistant's
entity-registry API. Their backing-store backup is deliberately **not**
restored by the card while Home Assistant is running, because the in-memory
registry could overwrite it. Such a backup is marked as offline-recovery-only
and should be used only with Home Assistant stopped.

After each successful apply or restore, Encoding Fixer keeps the 10 newest
backup directories and removes older ones. The backups used by that operation
are always kept. A directory containing anything other than regular backup
files from the allowlist (for example a symlink or a file you added) is never
removed automatically.

Backups can contain configuration and should be protected with the same file
permissions and retention policy as the Home Assistant configuration itself.
Encoding Fixer creates its backup root and operation directories with
owner-only permissions (`0700`), but cannot replace correct host ownership,
storage encryption or retention policy.

## Rolling back an integration update

Before upgrading, make a restorable snapshot of the full Home Assistant
configuration, including its storage data and `custom_components/ha_encoding_fixer`
from the same point in time. Confirm that your backup includes the component
files. The repair backups described above cover repair targets, not the full
configuration and integration version needed for this rollback.

To restore that snapshot, stop Home Assistant, restore the configuration and
component files together using your backup system, then start Home Assistant.
Check that the integration loads, the dashboard resource and sidebar are present,
and the expected version of the card runs after a browser refresh. Restoring a
full snapshot also rolls back unrelated changes made since it was taken. A HACS
file-only downgrade does not restore dashboard resources or other stored state
and is not equivalent to this recovery procedure.

## Important limitations

- The integration repairs encoding artifacts; it does not decide whether a
  configuration value is semantically correct.
- A partial preview is labelled clearly. Unavailable, unsafe, oversized,
  binary or invalid UTF-8 targets are not modified.
- One operation applies at most 2000 findings. A larger preview offers the
  first 2000 and says how many were found; apply them, then create a new
  preview for the rest.
- If automatic rollback cannot be verified, stop and inspect the local Home
  Assistant logs and the timestamped backup before retrying.
- The card and integration must come from the same release. If you keep an older
  HACS dashboard resource, update that copy too and reload the browser. The
  bundled sidebar has a separate element so the older dashboard module cannot
  replace its interface. User-managed resources are preserved on unload.

## Development checks

```bash
python -m tests
npm ci
npm run test:security
npm run test:smoke
npm audit --audit-level=high
```

The test suite covers traversal and symlink rejection, response redaction,
stale previews, complete pre-write validation, atomic and cancellation-safe
rollback, unload fail-closed behavior, admin-only commands, integration-only
UI behavior, readable responsive layout and root/bundled card parity.

## Support

- [Buy Me a Coffee](https://buymeacoffee.com/macsiem)
- [PayPal](https://www.paypal.com/donate/?hosted_button_id=Y967H4PLRBN8W)

## License

MIT — see [LICENSE](LICENSE).
