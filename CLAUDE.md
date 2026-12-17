# CLAUDE.md

Guidance for AI agents working in this repo. This is a public open-source
project — keep it in mind when writing code and comments here.

This file should evolve. When you discover a non-obvious constraint, land a
pattern worth repeating, or get corrected on an approach, add a short note
here so the next agent doesn't have to rediscover it. Keep entries terse and
prefer deleting stale ones over letting them accumulate.

For setup, commands, and the PR checklist, see [CONTRIBUTING.md](CONTRIBUTING.md).
This file is about *how* to work in the codebase, not how to run it.

## Comment style

Comments should explain **why**, not what. Well-named code already says what
it does; a comment repeating that is noise a reviewer has to read past. Only
write one when the reasoning wouldn't survive without it — a constraint, a
past bug, a non-obvious trade-off. If removing the comment wouldn't confuse a
future reader, don't write it. This applies doubly here since the code is
public: comments referencing "the fix", an issue number, or "what we just
changed" rot the moment the PR merges.

## TypeScript config

`tsconfig.json` extends wxt's generated `.wxt/tsconfig.json`, which enables
`verbatimModuleSyntax`: type-only imports must use `import type` / inline
`type`, or the wxt build fails with `MISSING_EXPORT`. That base also enables
`noUncheckedIndexedAccess`; it is turned off locally because the codebase
(mostly tests) predates it - enabling it is ~185 index-access fixes.

## Architecture orientation

- `src/background/background.ts` — the MV3 service worker. It can be
  suspended by the browser at any time, so don't assume module-level state
  survives between calls; anything that must persist goes through
  `browser.storage`, not a variable.
- `src/utils/settings.ts` — `useFlexHeaderSettings`, the single React hook
  owning all page/header/filter state and its persistence. Exposed via
  `src/context/settingsContext.tsx` to the popup/options UI.
- `src/background/rules.ts` — turns pages/headers/filters into
  `declarativeNetRequest` rules (`buildRulesFromPages`). A filter only
  contributes to rule generation when `filter.valid === true`
  (`buildHeaderRules`); the UI normally sets this via
  `src/utils/domain/filterValidation.ts`'s `filterIsValid` (which calls
  `browser.declarativeNetRequest.isRegexSupported` for regex mode). Any code
  that constructs `HeaderFilter`s outside that flow - e.g. an importer
  converting a third-party format - must run them through `filterIsValid`
  too, or the filter silently no-ops instead of erroring.
- `src/utils/io/modHeaderImport.ts` — converts a ModHeader JSON export
  (plain array of profile objects, no wrapper) into FlexHeader pages;
  `src/utils/io/importSettings.ts` tries the native FlexHeader schema first
  and falls back to this. The conversion is lossy (no append-mode headers,
  no HTTP-method filters, no field-level exclude precedence) so converted
  pages import with `enabled: false` pending review; `alwaysOn` maps to
  `keepEnabled` since both mean "stay active regardless of page selection".
- `src/utils/pageStorage.ts` — `readPageStorage(area)`, the one place that
  knows how to read the v3 distributed page format (`settings_v3_meta` +
  `page_N` keys + tombstones) out of a storage area. Used by both
  `background.ts` (push/pull) and `settings.ts` (`toggleSync`'s enable-sync
  merge) — add any new read path here rather than re-writing the `page_N`
  fetch loop, which used to exist three times across the two files.
- `src/utils/pageMerge.ts` — the sync/local merge logic, shared by both the
  background worker's continuous pull and the UI's one-time "enable sync"
  migration. Keep merge logic here, not duplicated in both callers.
- `src/utils/usePageHistory.ts` — the undo/redo stack for `pagesData`
  (recording, replaying, persisting, and reconciling it against a sync
  merge). Extracted out of `settings.ts` so that hook stays focused on
  settings persistence. Takes an `enabled` flag (backed by the
  `historyEnabled` setting, toggled from the settings page) that no-ops
  recording/undo/redo without touching whatever stack is already persisted -
  so re-enabling later doesn't lose history collected before the toggle.

## Storage model

Settings are split across many small keys rather than one blob:
`SETTINGS_V3_META_KEY` (`{version, selectedPage, pageCount}`) plus one
`page_N` key per page. This exists because `chrome.storage.sync` caps each
*item* at 8KB — a single large settings blob would blow that limit as soon as
a user has a few pages. `chrome.storage.local` has no such constraint, but
uses the same layout for consistency between the two.

Sync is not "on load" — the background worker pulls continuously via
`storage.sync.onChanged`, a periodic interval (`SYNC_INTERVAL`), and on
startup. A pull never drops a page just because it's absent from one side —
see "Deletion needs tombstones" below for why absence alone is never trusted.

## Backward compatibility: normalize, not zod

`normalizePage` / `normalizeHeader` / `normalizeFilter`
(`src/utils/headers.ts`) are the real runtime compatibility layer, applied on
every storage read in both `background.ts` and `settings.ts`. Zod schemas
(`pageSchema`, etc.) are only actually `.parse()`d at the import/export file
boundary — everyday storage reads bypass zod and just cast. If you add a new
field with a default, it needs a fallback in the relevant `normalize*`
function, not just a zod `.default()`, or old stored data won't pick it up.

Corollary: don't make new `Page`/`HeaderSetting`/`HeaderFilter` fields
required (or zod-`.default()`, which makes the inferred TS type required
too) unless every existing literal construction site in the codebase already
provides one. Use `.optional()` and handle the missing case at read time
instead — this is why `pageId` and `lastModified` are both optional.

## Sync merge identity (`pageMerge.ts`)

Pages are matched across browsers by a stable `pageId` (`crypto.randomUUID()`,
assigned once and never regenerated), not by content. This matters because an
earlier content-based dedup key meant editing a header's value looked like a
"new" page to the other browser, forking a duplicate instead of updating in
place. Content-based `getPageKey` matching is now only a one-time fallback
for pre-migration pages that don't have a `pageId` yet — never used once both
sides have real ids, so two pages that coincidentally have identical content
are never wrongly collapsed into one.

Conflicts (same `pageId` edited on both sides) resolve last-write-wins via
`lastModified`. There is no field-level merge — this is a deliberate,
accepted trade-off, not an oversight.

`mergePages` returns the *same array reference* it was given when nothing
changed. Callers rely on this (`mergedPages !== localPages`) to cheaply
detect "did anything change" — including in-place edits, which a length
comparison would miss. Preserve this contract if you touch the function.

The built-in default page has a hardcoded `pageId: "default"` (not random) so
two fresh installs' untouched default pages recognize each other on first
sync instead of forking a duplicate immediately.

## Deletion needs tombstones

An additive merge can't represent "this page was deleted" - a page's absence
looks identical to "haven't synced it yet," so an early version of this merge
would resurrect a page deleted on one browser as soon as it pulled a
not-yet-updated remote snapshot (this reproduced even on a single browser,
from the background worker's pull-before-push ordering within one tick).

Fix: deletion gets the same kind of signal an edit already has via
`lastModified` - a tombstone (`{pageId, deletedAt}`, `PAGE_TOMBSTONES_KEY`).
`mergeSyncState` (not `mergePages` directly) is the one entry point every
"combine a local view with a remote view" call site must use, so tombstone
handling can't be bypassed: it unions tombstones (newest `deletedAt` per
`pageId` wins), excludes any page whose tombstone is newer than its own
`lastModified` from *both* sides, then hands the survivors to `mergePages`.
An edit newer than a delete un-deletes the page - deliberate, symmetric with
the existing edit-vs-edit last-write-wins rule, not a bug.

Old tombstones are pruned (`TOMBSTONE_RETENTION_MS`, 90 days) whenever
they're written, to bound growth - accepted trade-off: a device offline
longer than that could see a very old delete resurrected.

Two non-obvious consequences worth knowing before touching this code:
- The "if no pages left, recreate a default page" fallback (`removePage`,
  and `mergeSyncState` itself for the no-UI background path) must mint a
  *fresh* `pageId`/`lastModified` (`synthesizeFallbackPage`), never reuse the
  deleted page's own identity - otherwise the tombstone that was just
  created would immediately re-exclude the page it recreated.
- `mergeSyncState` must never return an empty page array. A merge (not just
  `removePage`) can legitimately tombstone every page a device has (two
  untouched installs share the pristine default page's fixed `"default"`
  id; one of them deletes it), and `background.ts` has no popup open to run
  the UI's own empty-pages safety net.

### Concurrent writers can still race - two defenses, not one

`background.ts`'s pull/push has three independent, unsynchronized triggers
(the interval, `storage.sync.onChanged`, and the initial startup call) - a
real signed-in-elsewhere account can fire `onChanged` while another trigger
is still mid-flight awaiting its own storage round-trips. `runSyncSerially`
(a simple promise-chain queue) makes sure these three can never run a
pull/push cycle concurrently with *each other*.

That alone doesn't cover every writer: the foreground popup (`settings.ts`)
writes local storage directly, independent of and unsynchronized with
background's queue. A slow background merge computed *before* a foreground
delete can still finish *after* it. `writePagesToLocalStorage` defends
against this specifically: right before committing, it re-reads local
storage's current tombstones and unions them in (never just overwrites),
then re-applies the unioned set to the pages it's about to write. This is
what stops a stale in-flight merge from silently erasing a tombstone the
foreground just created and resurrecting the page it protected - see
`writePagesToLocalStorage race protection` in `backgroundSync.test.ts`.

### Push must merge too, not just pull

`syncLocalToRemoteStorage` used to push local's raw page/tombstone view to
sync storage unconditionally every cycle. That's a blind "last full write
wins" - if another browser pushed a page in the gap since this browser's own
last pull, this push would overwrite sync storage's copy with a smaller
snapshot that doesn't know that page exists, and the stale-key cleanup would
then delete its `page_N` key outright. This was the most likely cause of "a
new page sometimes doesn't sync to the other browser at all" - not a
`chrome.storage.sync` quota issue (`MAX_WRITE_OPERATIONS_PER_HOUR` is 1800;
our interval-driven push cadence is nowhere near that).

Fix: push now re-reads sync storage's current state and runs it through the
same `mergeSyncState` the pull path uses *before* writing, pushing the merged
result instead of local's raw view - see `does not clobber a page another
browser already pushed...` in `backgroundSync.test.ts`. If that merge turns
up something local didn't have, it's written back to local too
(`writePagesToLocalStorage`), so push doubles as a catch-up pull rather than
requiring a separate round trip.

`darkMode` and `selectedPage` are deliberately **not** synced at all -
they're per-device preferences (a user may want dark mode on one browser and
not another), not shared truth. Syncing them with no last-write-wins
protection is what caused an earlier bug where toggling dark mode on one
browser would get silently flipped back by the other browser's next push.

## Testing conventions

- Vitest + jsdom. Background/storage tests mock `webextension-polyfill` with:
  ```ts
  const browserMock = vi.hoisted(() => ({ storage: { local: {...}, sync: {...} }, ... }));
  vi.mock('webextension-polyfill', () => ({ default: browserMock, ...browserMock }));
  ```
  Follow this exact pattern (see `settings.test.ts` / `backgroundSync.test.ts`)
  rather than inventing a new mock shape — `vi.hoisted` is required because
  `vi.mock` calls are hoisted above imports.
- Derive mock area types from the mock factory (`type MockArea =
  ReturnType<typeof createMockArea>`) rather than hand-declaring a matching
  interface — hand-written mock types drift from the real mock and produce
  confusing "not assignable" errors instead of catching real bugs.
- `declarativeNetRequest` rule-generation tests compare against committed
  JSON fixtures (`src/background/__fixtures__/rules/`). Regenerate with
  `bun run test:update-fixtures` when a change is intentional.
- Testing `@hello-pangea/dnd` (header drag-and-drop, `headersList/index.tsx`)
  with Playwright: a single instant `mouse.move` jump from source to target
  (or Playwright's default `dragTo()`) reads as a click, not a drag - the
  mouse sensor only starts once the pointer clears a small threshold via real
  intermediate `mousemove` events. Use `HeaderSection.dragHeaderTo`, which
  moves in many small steps. `onDragEnd` (and the resulting save) also
  settle asynchronously after the drop - assert with `expect.poll(...)`, not
  a fixed wait or an immediate check, or the test is flaky in either
  direction (too fast: races the commit; a guessed fixed sleep: occasionally
  still too short). See `header-drag.spec.ts`.

## Header drag-and-drop (`headersList/index.tsx`)

Uses `@hello-pangea/dnd` (a maintained react-beautiful-dnd fork; the
original is unmaintained and has known React 18+ strict-mode breakage).
Two non-obvious requirements when touching this:
- The drag handle element must be a real `HTMLElement`, not an `<svg>` -
  `@hello-pangea/dnd` explicitly rejects `SVGElement` handles at runtime
  (`drag handle needs to be a HTMLElement`). The handle is a wrapping `<div>`
  (`.draggable-icon-handle`) that receives `dragHandleProps`; the SVG icon
  inside it is decorative (`aria-hidden`) only.
- `saveHeaders` (`useHeaderOperations.ts`) must NOT re-index header ids on a
  reorder. `@hello-pangea/dnd` tracks each row by its `draggableId` (the
  header's own id) across a drag gesture to compute the slide animation -
  reassigning ids on the very reorder it's animating looks like "every row
  removed, new ones added" instead of "these rows moved," breaking the
  animation. Reordering never changes the id set or count, so leaving ids
  alone is safe; `_reIndexHeaders` is still needed (and still used) by
  add/removeHeader, which do change the count.
- `@hello-pangea/dnd`'s `source`/`destination` indices in `handleDragEnd`
  are positions within whatever list is actually rendered - once the header
  search filter (`searchContext.tsx`) is active, that's `visibleHeaders`,
  not `headers`. Splicing those indices straight into `headers` (the
  no-filter fast path) would drop or duplicate rows once a search query
  hides some of them. The filtered branch instead moves the dragged header
  next to its new neighbor's id and re-finds that neighbor's position in
  the full `headers` array, so hidden headers keep their relative order
  untouched by a filtered drag.
- The Chrome extension popup can dispatch a genuine `window resize` event
  with no actual change in size (confirmed by comparing inner/outerWidth,
  scrollHeight, and `.app`'s `getBoundingClientRect()` immediately before
  and after - identical every time). `@hello-pangea/dnd`'s mouse sensor
  cancels any in-progress drag unconditionally on resize, with no check for
  whether anything changed, so this silently broke drag-and-drop with no
  error - inconsistently, since it depends on whether the spurious event
  happens to land mid-gesture on a given machine. `suppressSpuriousPopupResize.ts`
  intercepts it (registered before React mounts, so it always runs before
  the library's own per-drag listener) and suppresses only the no-op case.
  This behavior has been latent since drag-and-drop first shipped in 2024
  on `react-beautiful-dnd` (same mouse-sensor code); it was briefly absent
  during the 2026 redesign's native-HTML5 DnD implementation (PR #42) and
  came back when PR #60 migrated to `@hello-pangea/dnd` (v1.9.3) to restore
  the lift/reorder-preview animation - so any regression here should assume
  it can resurface with any future dnd-library change, not just this one.
