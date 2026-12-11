---
type: Reference
description: How oz-ai 4.1.0 runtimes share the oriz.in settings record, and the changes the oriz.in settings page needs for the bridge.
tags: [settings, oriz-in, userscript, extension, privacy, bridge]
generated: { by: claude-code, at: 2026-12-11 }
stale_after: 2027-03-11
sources:
  - id: store
    resource: src/runtime/store.ts
    title: Shared settings, importFromOriz and watchOrizSettings
  - id: bridge
    resource: src/runtime/bridge.ts
    title: mergeOrizSettings and startOrizBridge
  - id: aisettings
    resource: https://github.com/chirag127/oriz-kit/blob/main/packages/ai-settings/src/store.ts
    title: "@chirag127/ai-settings store (schema 2)"
---

# oriz.in settings bridge

## How it works in oz-ai

- `importFromOriz()` reads `localStorage['oz-ai:settings']` only on `https://oriz.in`, only schema 2[^store].
- `watchOrizSettings()` reads again on the window `storage` event and on the custom event
  `oz-ai:settings-changed` (same tab).
- `startOrizBridge()` merges the record into the runtime store: GM storage (userscript with
  `@match https://oriz.in/settings/*`) or `chrome.storage.local` (content script on the same URL)[^bridge].
- Keys are copied only when the record has `shareKeys: true` (or `includeKeys: true`). Without it, keys an
  earlier sync copied are removed (`orizKeyIds`), and keys typed into the runtime stay. Cookies never move.

## Changes the oriz.in settings page needs

The current `@chirag127/ai-settings` record has no opt-in field, and `parseSettings` drops unknown fields[^aisettings].
So today the bridge copies order, switches, models, URLs, timeouts, retries, privacy and English, but never keys.

1. Add `shareKeys: boolean` (default `false`) to `AiSettings` and `defaultSettings()`. Keep it in `parseSettings`.
2. Bind it to the existing "Include my keys" checkbox, and save it in the record (not only on export).
   Label: "Share my API keys with my oz-ai userscripts and browser extensions".
3. When the user turns it off, save at once, so the bridge removes the keys it copied.
4. After each save in the same tab, call `window.dispatchEvent(new Event('oz-ai:settings-changed'))`.
   The `storage` event fires only in other tabs.
5. Bump `updatedAt` on every save. The bridge skips a record older than its local copy unless `shareKeys` changed.
6. Add a short note on the page: keys copied to a userscript or extension sit in plain text in GM storage or
   `chrome.storage.local`, the same as in `localStorage` on oriz.in.
7. Optional: a "Get the oz-ai userscript" link to `examples/userscript/oz-ai-demo.user.js` on jsDelivr.

Do not rename `oz-ai:settings` or the schema number: every runtime reads them.

[^store]: `src/runtime/store.ts`, written 2026-12-11.
[^bridge]: `src/runtime/bridge.ts`, written 2026-12-11.
[^aisettings]: `packages/ai-settings/src/store.ts` in oriz-kit, read 2026-12-11.
