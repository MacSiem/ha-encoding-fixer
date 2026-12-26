# Encoding Fixer

![Encoding Fixer — repair broken characters in names](banner.png)


<!-- marketing-gallery -->
<p align="center">
  <a href="docs/screenshots/marketing/showcase-01.jpg"><img src="docs/screenshots/marketing/showcase-01-800.jpg" alt="Find broken names" width="400"></a>
  <a href="docs/screenshots/marketing/showcase-02.jpg"><img src="docs/screenshots/marketing/showcase-02-800.jpg" alt="Review before you fix" width="400"></a><br>
  <a href="docs/screenshots/marketing/showcase-03.jpg"><img src="docs/screenshots/marketing/showcase-03-800.jpg" alt="Fixed, with a way back" width="400"></a>
  <a href="docs/screenshots/marketing/showcase-04.jpg"><img src="docs/screenshots/marketing/showcase-04-800.jpg" alt="You choose what is checked" width="400"></a>
</p>
<!-- /marketing-gallery -->

Finds and fixes broken characters, such as `Ã©` instead of `é` or `Å‚` instead
of `ł`, in Home Assistant YAML files and entity names. It works only on your own
Home Assistant and only for administrators. You check, look at what would change
and confirm; a backup is made before every fix.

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
accepted. `secrets.yaml` is never opened, not even to check a file that uses
`!secret`. `.storage` is touched in one place only: when entity names are fixed,
`core.entity_registry` is read and copied to the backup; the names themselves
are changed through Home Assistant. Reading files and checking names runs
outside Home Assistant's event loop.

Every write follows the same contract:

1. Generate a short-lived preview tied to the current administrator.
2. Return to the administrator only opaque change IDs, logical target IDs, line
   numbers and, for a file under `packages/`, its name inside the configuration
   folder (otherwise you could not tell which file is meant). YAML lines and
   entity IDs are not returned. Entity names (which Home Assistant shows to
   every user anyway) are returned as "before → after".
3. Re-check the exact source hash and selected change IDs.
4. Validate the complete proposed write set before creating file backups.
5. Back up every target before the first mutation.
6. Check the YAML syntax of the proposed file with PyYAML, the parser Home
   Assistant uses. Tags such as `!secret` and `!include` are accepted but not
   followed, so another broken file does not block the repair. The file is
   read before and after: the structure, the keys and the type of every value
   must stay the same, or the line is left alone. If the original file cannot
   be parsed and compared, no automatic fix is offered for that file.
7. Atomically replace files, fsync them and verify readback.
8. Roll back the complete changed set if any write or verification fails.

A replaced file keeps its current permissions, owner and group; if they cannot be kept,
nothing is changed. Restoring a missing file uses the permissions of its copy.
A file set to read-only is not changed at all; an identical file is not replaced. Everything
outside the repaired characters stays byte for byte: line ends, a missing last
line end, comments and blank lines. If Home Assistant or the host stops in the
middle of a write, every file is either completely old or completely new, and
the copy made before is complete; a leftover `.encoding-fixer-….tmp` file can
be deleted. A fix, undo or restore of several files that is cut off this way is not
finished or undone by itself. A small note next to the backups
(`ha_encoding_fixer_backups/.operation.json`) is checked at the next start, and
Settings → System → Repairs then lists which files were written, which were not,
and what to do. Each unresolved warning and its copy stay through unrelated
operations and restarts. Check the files, names and the backup contents yourself;
restoring a copy does not close a warning. Once everything is safe, choose Ignore
in Repairs. The issue stays recorded as ignored, but its backup is no longer
protected from normal retention; unignoring it protects any remaining copy again.
A hard link
to a repaired file (for example in a snapshot folder) keeps the old content.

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
- Backup listings and the summary before a restore expose only timestamp IDs and
  counts per target, never file names, paths or contents.
- Notifications, sensor attributes and events can be seen by every household
  member, so they never hold file names, entity names or text from your files.
- One Repairs entry holds file names: the one about an interrupted fix, undo or
  restore, because you need to know which files were written. It has names inside
  the configuration folder only, never contents or entity names. Home Assistant
  shows the Repairs page to administrators only, but a signed-in household
  member with technical knowledge could read the entry through Home Assistant's
  own interface for programs.
- Client errors are generic; detailed diagnostics remain in local Home
  Assistant logs without configuration contents.
- Non-administrators see an explanation and the card makes no privileged
  requests. There is no reduced-permission or legacy fallback.
- Without the integration, the card's read-only check uses only Home
  Assistant's own read commands for administrators (`config/entity_registry/list`,
  `config/device_registry/list`, `config/area_registry/list`,
  `lovelace/resources`, `lovelace/dashboards/list`, `lovelace/config`) and only
  after an administrator starts it. The names stay in the browser and nothing
  is written. The one-time note about the integration uses
  `persistent_notification/get` and `persistent_notification.create`; whether
  the note was closed or sent is remembered in this browser.
- Three diagnostic entities are disabled by default. They are grouped under an
  Encoding Fixer service device. To enable them, open
  Settings → Devices & services → Encoding Fixer → entities, select each
  diagnostic entity and enable it. Their states are available through Home
  Assistant to users with access to entity states and may be recorded according
  to your Recorder settings.
- `Fixes found` contains only the finding count and a `completeness`
  attribute (`complete`, `partial`, or `unknown`); before a preview its count
  is unknown. A `partial` count covers only the successfully scanned portion:
  it is not a clean bill of health, even when the count is zero. The aggregate
  count and completeness are stored locally and can survive a restart.
- `Last backup that can be restored` shows the timestamp of the latest eligible restorable
  backup, based on file modification time; it is unknown if none is available
  or the inventory cannot be read.
- The `Broken characters found` binary sensor is on when the last completed scan found
  something to repair (see [Automations](#automations-scan-action-binary-sensor-and-event)).
- None of these entities exposes paths, file contents,
  finding details or approval tokens. Creating or restoring a backup and applying
  fixes remain separate administrator-only operations requiring review.

**Dane diagnostyczne:** trzy encje są domyślnie wyłączone. Włącz je w
Ustawienia → Urządzenia oraz usługi → Encoding Fixer → encje. „Znalezione poprawki”
pokazują liczbę wyników i kompletność; `partial` oznacza tylko przebadaną część,
więc również zero nie potwierdza poprawności całości. „Ostatnia kopia do przywrócenia”
pokazuje czas najnowszej takiej kopii; brak danych pozostaje nieznany.
Czujnik binarny „Znaleziono krzaczki w tekstach” jest włączony, gdy ostatnie
skanowanie znalazło coś do naprawy.
Agregat jest zapisywany lokalnie, a stany mogą trafić do Recorder. Encje nie
zawierają ścieżek ani treści plików i nie uruchamiają naprawy.

## What it detects

- Common UTF-8 text decoded as Latin-1, Windows-1252 or Windows-1250.
- An invisible mark (UTF-8 BOM) at the beginning of a checked YAML file.
- Text broken this way twice.
- Python-style Unicode escapes such as `\U0001F512` in otherwise plain text,
  except where they are already correct: in double-quoted YAML text, in
  templates and in patterns such as `[\u0104-\u017c]`.

**When in doubt, the line stays as it is.** Leaving broken text is better than
changing correct text. A fix is offered only when every broken character in the
line or name can be read back with certainty and nothing broken is left over.
These stay unchanged and have to be corrected by hand:

- a line that mixes broken and correct accented letters, or where a character
  was lost (for example text cut off in the middle);
- a letter that could just as well be correct: `LUMINĂ BAIE` or `MANHÃ CEDO`
  with a no-break space, a single `Ä…`, `„Ä“`, and many words in capitals such
  as a broken `KÖLN`;
- a single broken letter or sign standing alone, and broken text quoted as an example
  inside a correct sentence;
- alphabets that cannot be told apart reliably, such as Hebrew and Arabic.

How much that is: in a test with short texts in 24 European languages, 89% of
the texts broken once and 74% of those broken twice were restored exactly. None
of the 720,000 correct texts in the same test was changed. In real files the
share can differ.

**Co wykrywa:** poprawka pojawia się tylko wtedy, gdy każdy zepsuty znak w
wierszu lub nazwie da się odczytać na pewno i nie zostaje żaden krzaczek. Przy
każdej wątpliwości cały wiersz zostaje bez zmian: gdy obok krzaczków są
poprawne polskie litery, gdy znak przepadł, gdy tekst może być poprawny
(np. `LUMINĂ BAIE` z twardą spacją, wiele słów pisanych wielkimi literami) albo
gdy krzaczek jest pojedynczy lub zacytowany. Takie miejsca popraw ręcznie. W
teście na krótkich tekstach w 24 językach europejskich wróciło dokładnie 89%
tekstów zepsutych raz i 74% zepsutych dwa razy, a żaden z 720 tysięcy poprawnych
tekstów się nie zmienił.

## Screenshots

With the integration, the card and the sidebar panel show what can be fixed, with
backup, repair and restore. The images in this section show version 6.4.0; the
wording has become simpler since, and the images at the top show 6.4.2.

![Encoding Fixer 6.4.0 with the integration: results of a check, light theme](docs/screenshots/card-integration-640-en-light.png)

The card on its own (a Dashboard download without the integration) checks names
read-only and shows each fix as "before → after", with the note about the
integration that administrators see:

| Light, desktop | Dark, phone (390 px) |
|---|---|
| ![Encoding Fixer 6.4.0 on its own: read-only check, light theme](docs/screenshots/card-only-640-en-light.png) | ![Encoding Fixer 6.4.0 on its own: read-only check, dark theme on a phone](docs/screenshots/card-only-640-en-dark-mobile.png) |

Invisible control characters in the broken text are shown as `\u0081` marks.
All names are synthetic. See [capture provenance](docs/screenshots/README.md).

## Usage

1. **Add the card or open the panel.** Open **Encoding Fixer** in the sidebar as
   an administrator, or add the card to a dashboard (Edit dashboard → Add card →
   **Encoding Fixer**; YAML: `type: custom:ha-encoding-fixer`). Household
   (non-admin) users see only a notice.
2. **Check.** Choose what to check (configuration, automations, scripts, scenes,
   packages, entity names) and press **Check**. This changes nothing.
3. **Look at the results.** Use **Select all** or tick single places. A file
   shows its kind and line, under `packages/` also its name; an entity name shows
   before → after.
4. **Fix.** Tick "I want to fix N places." and press **Fix N places**. A dated
   copy of exactly what changes is kept first, the result is checked and then
   written.
5. **Undo.** Right after the fix the card shows **Undo (30 s)**. One tap puts
   back the previous file bytes exactly and the exact previous entity names,
   all or nothing. Later (after 30 seconds, or after a restart) open
   **Backups**, pick the dated copy, read what it would change, tick the
   confirmation and press **Restore this backup**. From a copy that also
   holds entity names only the files come back; correct the names by hand.

## Installation

Requires Home Assistant 2025.2 or newer.

**New installation.** In HACS, download **Encoding Fixer**. When HACS lists it
as an **Integration**, restart Home Assistant and add **Encoding Fixer** in
Settings → Devices & services. (Where HACS lists it as a **Dashboard**, the card
is ready after a browser reload; checking files, repairs and backups need the
integration, see [Move to the integration](#move-to-the-integration).) If HACS does not list it, add
`https://github.com/MacSiem/ha-encoding-fixer` under HACS → menu → Custom
repositories as an **Integration** first. Open **Encoding Fixer** in the sidebar
as an administrator, or add the dashboard card below.

Without HACS, download the source archive of the latest
[GitHub release](https://github.com/MacSiem/ha-encoding-fixer/releases/latest),
copy the folder `custom_components/ha_encoding_fixer` to
`/config/custom_components/`, restart Home Assistant and add the integration.

### Nothing to do when you update

- **Installed earlier from HACS as a Dashboard (card only, up to 4.1)?** That
  entry keeps working and keeps getting updates in HACS as before. Since 5.0
  the card does its checks, repairs and backups through the integration. On
  its own (since 6.4) an administrator can check entity, device and area names,
  dashboard resources and the titles in storage dashboards read-only and see
  each fix as "before → after"; the card changes nothing. Administrators also
  see a short note that can be closed, and once per minor version one Home
  Assistant notification, about [moving to the integration](#move-to-the-integration).
  Household members see neither and the card sends nothing for them.
- **Adding the integration next to that entry** needs no further steps (how: see
  the last paragraph of this section). When both are installed, the card loads
  from exactly one of them – the newer copy, and the integration's copy when
  both have the same version – and switches by itself when either is updated
  or removed. The sidebar panel uses the same copy. You do not edit resources,
  there is no repair to confirm, and your cards and their settings stay as they are.
- **YAML-managed resources** are never edited. The integration adds the card as
  a frontend module only when your resources do not list a copy that can load.
  To list the integration's copy yourself, use
  `/ha_encoding_fixer/ha-encoding-fixer-card.js?v=6.4.2` with `type: module`.
- Removing or disabling the integration hands the card back to the Dashboard
  entry, if it is still installed.

How to add the integration to a Dashboard entry: see
[Move to the integration](#move-to-the-integration).

### Move to the integration

Further development and support continue in the integration; the card on its
own gets fixes only. On its own the card can only check names read-only. Only
the integration provides:

- repairs with a dated backup, verification of the result and automatic
  rollback, for entity-registry names and YAML files;
- a check of YAML files: `configuration.yaml`, automations, scripts, scenes and
  packages;
- restoring a backup;
- the `ha_encoding_fixer.scan` action for automations, the diagnostic sensors
  and the `ha_encoding_fixer_scan_completed` event;
- the Encoding Fixer sidebar panel.

HACS keeps an installed entry in its category, so the Dashboard entry cannot
download the integration itself:

1. In HACS, open Encoding Fixer and remove the **Dashboard** entry.
2. Restart Home Assistant. HACS (or Marketplace) now lists Encoding Fixer as an
   **Integration**; download it there.
3. Restart Home Assistant again and add **Encoding Fixer** in Settings →
   Devices & services → Add integration.
4. Reload the browser.

You do not copy files or edit resources: the integration adds the card to your
dashboards by itself, and your cards keep their configuration. Between steps 1
and 3 the cards show an error ("Custom element doesn't exist"). Without HACS,
copy `custom_components/ha_encoding_fixer` from the source archive as described
under *Installation* instead of steps 1–2; the Dashboard entry can then stay.

### Przy aktualizacji nic nie trzeba robić

**Nowa instalacja.** W HACS pobierz **Encoding Fixer**. Gdy HACS pokazuje go
jako **Integration**, uruchom Home Assistant ponownie i dodaj **Encoding Fixer**
w Ustawienia → Urządzenia oraz usługi. (Tam, gdzie HACS pokazuje go jako
**Dashboard**, karta jest gotowa po odświeżeniu przeglądarki; sprawdzanie plików, naprawy i
kopie zapasowe wymagają integracji, patrz
[Przejście na integrację](#przejście-na-integrację).)

- **Instalacja z HACS jako Dashboard (sama karta, do 4.1)?** Ten wpis działa
  dalej i jak dotąd dostaje aktualizacje w HACS. Od 5.0 karta wykonuje sprawdzanie,
  naprawy i kopie zapasowe przez integrację. Bez niej (od 6.4) administrator
  może sprawdzić tylko do odczytu nazwy encji, urządzeń i obszarów, zasoby
  pulpitów i tytuły w pulpitach zapisanych w Home Assistant i zobaczyć
  każdą poprawkę jako „przed → po”; karta niczego nie zmienia. Administrator
  widzi też krótką, zamykaną informację i raz na wersję minor jedno
  powiadomienie Home Assistant o [przejściu na integrację](#przejście-na-integrację).
  Domownik nie widzi żadnej z nich, a karta nic dla niego nie wysyła.
- **Dodanie integracji obok tego wpisu** nie wymaga dalszych kroków (jak: ostatni
  akapit tej sekcji). Gdy zainstalowane są obie, karta ładuje się z dokładnie
  jednej – nowszej kopii, a przy tej samej wersji z kopii integracji – i
  przełącza się sama, gdy którąś zaktualizujesz albo usuniesz. Panel boczny
  używa tej samej kopii. Nie edytujesz zasobów, nie ma naprawy do zatwierdzenia,
  a karty i ich ustawienia zostają bez zmian.
- **Zasoby zarządzane w YAML** nie są edytowane. Integracja dodaje kartę jako
  moduł frontendu tylko wtedy, gdy zasoby nie wskazują działającej kopii.
  Kopię integracji możesz wpisać sam:
  `/ha_encoding_fixer/ha-encoding-fixer-card.js?v=6.4.2` z `type: module`.
- Usunięcie lub wyłączenie integracji oddaje kartę wpisowi Dashboard, jeśli jest
  zainstalowany.

Jak dodać integrację do wpisu Dashboard: patrz
[Przejście na integrację](#przejście-na-integrację).

### Przejście na integrację

Dalszy rozwój i wsparcie są w integracji; sama karta dostaje tylko poprawki.
Bez integracji karta tylko sprawdza nazwy, bez zapisu. Tylko integracja daje:

- naprawę z kopią zapasową z datą, weryfikacją wyniku i automatycznym
  cofnięciem, dla nazw w rejestrze encji i plików YAML;
- sprawdzanie plików YAML: `configuration.yaml`, automatyzacji, skryptów, scen
  i pakietów;
- przywracanie kopii zapasowej;
- akcję `ha_encoding_fixer.scan` dla automatyzacji, czujniki diagnostyczne i
  zdarzenie `ha_encoding_fixer_scan_completed`;
- panel boczny Encoding Fixer.

HACS zostawia zainstalowany wpis w jego kategorii, więc wpis Dashboard nie
pobierze integracji:

1. W HACS otwórz Encoding Fixer i usuń wpis **Dashboard**.
2. Uruchom Home Assistant ponownie. HACS (lub Marketplace) pokazuje teraz
   Encoding Fixer jako **Integration**; pobierz go tam.
3. Uruchom Home Assistant ponownie i dodaj **Encoding Fixer** w Ustawienia →
   Urządzenia oraz usługi → Dodaj integrację.
4. Odśwież przeglądarkę.

Nie kopiujesz plików i nie edytujesz zasobów: integracja sama dodaje kartę do
pulpitów, a karty zachowują konfigurację. Między krokami 1 i 3 karty
pokazują błąd („Custom element doesn't exist”). Bez HACS skopiuj
`custom_components/ha_encoding_fixer` z archiwum źródeł jak w *Installation*
zamiast kroków 1–2; wpis Dashboard może wtedy zostać.

### Dashboard card

The integration serves its bundled card and adds it to your dashboards by
itself. Add:

```yaml
type: custom:ha-encoding-fixer
```

In storage-mode dashboards exactly one Lovelace resource loads the card, as
described in [Nothing to do when you update](#nothing-to-do-when-you-update).
Only resources at the integration's own path and at the two exact paths of the
Dashboard download (`/hacsfiles/ha-encoding-fixer/ha-encoding-fixer.js`,
`/local/community/ha-encoding-fixer/ha-encoding-fixer.js`) are changed, in place
with the same resource ID. A copy at any other path is yours and is left as it
is. Reload the browser after an upgrade. No manual resource entry is required.
The browser may cache the current versioned card URL; any other URL of the
bundled card is revalidated on each load.

The optional one-line support link appears only for administrators. Set
`show_support: false` in the card configuration to hide it; dismissing it is
remembered in this browser. The visual editor also offers an initial section:
`targets` (What to check), `review` (What to fix) or `recovery` (Backups). With no `default_tab`, the existing view
shows all sections. Choosing a section adds navigation; it does not start a
check, fix or restore.

Edytor wizualny pozwala wybrać sekcję początkową: „Co sprawdzić”, „Co naprawić”
lub „Kopie zapasowe”. Bez `default_tab` wszystkie sekcje pozostają widoczne jak
wcześniej. Wybór sekcji dodaje nawigację i nie uruchamia sprawdzania, naprawy
ani przywracania.

## Automations: scan action, binary sensor and event

Automations can check for broken characters without opening the card. Repairs are
never automated: fixes are applied only in the card, after review and
confirmation.

**Action `ha_encoding_fixer.scan`** runs the same check as the
card. It changes nothing, creates no backup and stores no preview
that could later be applied. The optional `targets` field limits the scan
(`configuration`, `automations`, `scripts`, `scenes`, `packages`,
`entity_registry`); without it everything is scanned. When a user calls it,
that user must be an administrator; automations and scripts may call it.
While the integration is not loaded, the action stays listed and answers that
Encoding Fixer is not loaded.
A call without a user (an automation or script) gets the same answer with file and line or entity ID but never file contents, Visibility depends on how the response is used and who can access automation traces or destinations; do not assume only the author can see it.

With `response_variable` it returns:

- `found`, `total_findings`, `counts` (findings per target) and `kinds`
  (`mojibake` for broken characters, `bom` for the invisible mark);
- `locations`: up to 100 entries with `file` (relative to the configuration
  folder) and `line`, or `entity_id` for an entity-registry name, and
  `locations_truncated` when there are more;
- `scanned_files`, `completeness` (`complete` or `partial`),
  `skipped_targets` and `errors`.

It never returns file contents, YAML lines or entity names. Unlike the card,
the response contains the names of all files with findings and entity IDs, and automation
traces store response variables, so keep that in mind before sending the
locations to a notification service.

**Binary sensor `Broken characters found`** (diagnostic, disabled by default) is on when
the last completed scan found something to repair, off when it found nothing,
and unknown before the first scan. Both the action and a check in the card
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
bez zapisu co przycisk Sprawdź w karcie i zwraca liczby oraz do 100 miejsc (plik i
wiersz albo identyfikator encji), nigdy treść plików. Wywołanie przez
użytkownika wymaga administratora. Czujnik binarny „Znaleziono krzaczki
w tekstach” (domyślnie wyłączony) i zdarzenie `ha_encoding_fixer_scan_completed`
(tylko liczby) aktualizują się po każdym skanowaniu, także po sprawdzeniu w
karcie. Naprawa odbywa się wyłącznie w karcie.

## Backups and restore

Before writing, the integration creates a timestamped backup below its own
directory in the Home Assistant configuration folder. The browser receives
only the backup ID, not its filesystem path or contents.

Restore accepts only a server-issued timestamp ID. It rejects backup contents
outside the same fixed allowlist, creates a rollback backup of the current
files first, restores all selected backup contents as one operation and
verifies the bytes. A folder under `packages/` that was deleted since is created
again. If restore fails, it attempts to restore the complete
pre-restore state.

When you pick a copy, the card first shows what restoring it would do: how many
files of which kind come back, how many differ from the current files and how
many are missing now. The restore is tied to exactly that summary. If one of the
files or the copy changes after it, nothing is written and the card shows a new
summary to confirm. A summary can be used once and expires after 15 minutes.

After a successful apply or restore that changed only `automations.yaml`,
`scripts.yaml` or `scenes.yaml`, the card offers a **Reload** button for those
domains instead of recommending a restart. Changes to `configuration.yaml` or
packages still recommend restarting Home Assistant after reviewing the result.

Entity-registry fixes are made and rolled back through Home Assistant's
entity-registry API. Their backing-store backup is deliberately **not**
restored by the card while Home Assistant is running, because the in-memory
registry could overwrite it. A copy that holds files and entity names is marked
"without entity names": the card restores its files with the same
checks as any other copy and leaves entity names as they are. A copy of entity
names alone is marked "cannot be restored here" and should be used only with Home
Assistant stopped.

### How many copies are kept

After each successful fix or restore, Encoding Fixer removes old copies by these
rules:

- The newest copy of every file always stays, however old it is. So does the
  newest copy of every entity name that a fix may have replaced, also by an
  earlier version. A
  copy of several files stays as long as it is the newest one of any of them.
- Of all other copies, the 10 newest stay and older ones are removed.
- Copies are ordered by the date in their name. If the clock of the host went
  back, a new copy gets a date just after the newest existing one, so the newest
  copy is never taken for an old one.
- The copies used by the operation that just finished are always kept.
- A copy that cannot be read, is empty or is not UTF-8 text (for the entity
  registry: not a readable registry) does not count as a newer copy of anything, so it never causes another copy to be removed. A directory
  containing anything other than regular backup files from the allowlist (for
  example a symlink or a file you added) is never removed automatically.

The number of copies therefore stops growing at 10 plus one for every different
file ever copied and every different entity name a fix may have replaced;
repairing the same file again and again does not add more. Damaged copies and directories with
other content come on top of that. There is no fixed limit in megabytes: the
only copy of a file is never removed to save space. To free space, delete old
dated folders in `ha_encoding_fixer_backups` in the configuration folder
yourself.

**Ile kopii zostaje:** najnowsza kopia każdego pliku zostaje zawsze, bez względu
na wiek, tak samo najnowsza kopia każdej nazwy encji, którą naprawa mogła zmienić (także
we wcześniejszej wersji). Kopia kilku plików zostaje, dopóki jest najnowszą kopią choć
jednego z nich. Z pozostałych kopii zostaje 10 najnowszych. Kopia nieczytelna,
pusta lub uszkodzona nigdy nie powoduje usunięcia innej. Liczba kopii przestaje
więc rosnąć na 10 plus po jednej na każdy różny skopiowany plik i każdą nazwę
encji, którą naprawa mogła zmienić (ponad to zostają kopie uszkodzone i katalogi z
inną zawartością). Limitu w megabajtach nie ma; stare katalogi z datą w
`ha_encoding_fixer_backups` możesz usunąć ręcznie.
**Przywracanie:** po wybraniu kopii karta pokazuje, co się zmieni, i przywraca
dokładnie to. Jeśli plik lub kopia zmienią się później, niczego nie zapisuje. Z
kopii, która obejmuje także nazwy encji, wracają tylko pliki.

Backups can contain configuration and should be protected with the same file
permissions and retention policy as the Home Assistant configuration itself.
Encoding Fixer creates its backup root and operation directories with
owner-only permissions (`0700`), but cannot replace correct host ownership,
storage encryption or retention policy.

## Confirmation, Undo and Repairs

Before a fix, the card says in words what will change: how many items of which
kind (for example "Automations: 2 lines, Entity names: 2 names"), up to three
examples "before → after" for entity names (file lines stay on the Home
Assistant host), and that a dated copy of exactly what changes is kept before
anything is written.

For 30 seconds after a fix the card shows **Undo**. One tap sends one request;
further taps are ignored. The integration puts back exactly the previous file
bytes (the same bytes as in the dated copy, with the same permissions and owner)
and the previous entity names, all or nothing. If a fixed file or name was
changed in the meantime, nothing is undone and the card says so. Only the
administrator who made the fix can undo it, and only the latest fix. A restart
or reload of the integration ends the Undo window.

After those 30 seconds, files come back with **Restore this backup** under **Backups** from the
same dated copy (see [How many copies are kept](#how-many-copies-are-kept)). Entity names have no later
live restore: rename them by hand, or use the registry copy with Home Assistant
stopped.

Encoding Fixer adds a Repairs entry only when you have to act:

- when putting everything back after a failed fix, undo or restore could not be
  verified. The entry says what happened and what to do (restore the named copy,
  which was made right before the change, then restart). It disappears after the
  next successful restore.
- when Home Assistant was stopped while several files or names were being
  written. The entry lists the files that were written and those that were not,
  says how many entity names were part of it and what to do. It disappears after
  the next successful fix or restore.

**Cofnij i potwierdzenie:** przed naprawą karta opisuje słowami, co się zmieni
(ile elementów i jakiego rodzaju, do trzech przykładów „przed → po” dla nazw
encji; wiersze plików zostają na serwerze) i że przed zapisem powstaje kopia z
datą dokładnie tego, co się zmienia. Przez 30 sekund po naprawie karta pokazuje
**Cofnij**: jedno naciśnięcie to jedno żądanie, a integracja przywraca
dokładnie poprzednie bajty plików i nazwy encji – wszystko albo nic. Jeśli plik
lub nazwa zmieniły się po naprawie, nic nie jest cofane. Później pliki
przywrócisz w sekcji Kopie zapasowe z tej samej kopii; nazwy encji zmień ręcznie.
Wpis w Ustawienia → System → Problemy pojawia się tylko wtedy, gdy nie udało się potwierdzić
automatycznego cofnięcia albo gdy Home Assistant zatrzymał się w trakcie zapisu
kilku plików lub nazw. Mówi, co się stało (w drugim przypadku: które pliki
zapisano, a których nie) i co zrobić.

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
- A check that could not read everything says so clearly. Unavailable, unsafe, oversized,
  binary or invalid UTF-8 targets are not modified.
- One fix covers at most 2000 places. A larger result offers the
  first 2000 and says how many were found; fix them, then check again for the
  rest.
- If automatic rollback cannot be verified, stop and inspect the local Home
  Assistant logs and the timestamped backup before retrying.
- With a Dashboard entry and the integration installed side by side, the newer
  copy serves both the cards and the sidebar panel; the other copy is not
  loaded. Resources you added at other paths are never changed.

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
