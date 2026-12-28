# Spec: Default Project ("My Notes") — One-Shot Creation

**Status:** BUILT  
**Issue:** #2142  
**Branch:** fix/2142-my-notes-reappears

---

## Summary

> **Superseded 2026-07-28 (#2030):** No default project is created on any onboarding path. Fresh install creates zero user projects (ratifies Matt 2026-07-24). `resolveWorkshopProjectId()` no longer creates a project; the `initial_project_created` guard and retroactive-flag path are moot. Workshop docs attach to a sentinel scope, not a project (agents.md §24.10.1e). Preserved for the two contracts that still hold: deletion-permanence and zero-project viability (#2142).

"My Notes" is **no longer created** during onboarding.

---

## Behaviour

No project is created by first-run setup or at launch. A fresh install has zero user projects.

---

## Contract

- The app functions normally with zero user projects.
- Deleting a project is permanent. Nothing recreates it.

⚠ The `initial_project_created` `ai_settings` key is inert. Leave it in place: removing it is a schema change for no gain, and an unread key is harmless.

---

## Implementation

- **Trash crate:** Project/folder directory deletion uses the [`trash`](https://crates.io/crates/trash) crate (cross-platform) instead of macOS `osascript`. A trash failure stops the delete — no `remove_dir_all()` fallback exists (#3028). Aligns with §2A.2/§2A.6a spec.

---

## Tests

- `test_delete_project_removes_from_db` — verifies hard DELETE from DB (`src-tauri/src/projects.rs`)
