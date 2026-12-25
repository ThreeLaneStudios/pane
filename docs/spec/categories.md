# Categories Spec
**Added:** v0.68.43 (#2141)  
**Status:** BUILT, v0.68.43

---

## Overview

Categories are named groups with an associated color, used to visually organize favorited projects in the sidebar. Each project can belong to at most one category. Category definitions sync across devices via CRR.

---

## 1. Data Model

### 1.1 `projects.category` — TEXT, nullable

```sql
category TEXT,  -- assigned category name; NULL = uncategorized
```

- Stored on the project row. CRR-synced (projects table is a CRR table).
- Multiple projects may share the same category value.
- Clearing a category sets this column to NULL.

### 1.2 `category_colors` — CRR table (schema v75)

```sql
CREATE TABLE IF NOT EXISTS category_colors (
    category TEXT PRIMARY KEY,
    color TEXT NOT NULL
);
```

- Stores the display color for each defined category.
- Schema v75: `category_colors` joins `CRR_TABLES` (fresh-install path in `migrations.rs`) and `upgrade_tables_to_crr_inner` (upgrade path in `database.rs`), so category definitions sync across devices on both paths.
- Prior to v75: `category_colors` was local-only.

### 1.3 `projects.color` — reserved, unused

```sql
color TEXT,  -- RESERVED: not used for any current UI display.
             -- Category color comes from category_colors.color, not this column.
             -- Do not read this column for visual rendering.
```

---

## 2. Category CRUD (Settings → Categories)

### 2.1 Create

- User enters a name and picks a color in Settings → Categories.
- Calls `set_category_color(category, color)` → `INSERT OR REPLACE INTO category_colors`.

### 2.2 Update color only

- Same surface. Calls `set_category_color(same_name, new_color)`.

### 2.3 Rename

- User edits an existing category name in Settings → Categories.
- Calls `rename_category(old_name, new_name, color)`.
- Atomic transaction:
  1. `UPDATE category_colors SET category = new_name, color = new_color WHERE category = old_name`
  2. `UPDATE projects SET category = new_name WHERE category = old_name`
  3. COMMIT
- If either step fails, ROLLBACK is issued.

### 2.4 Delete

- Calls `delete_category(name)`.
- `UPDATE projects SET category = NULL WHERE category = name`
- `DELETE FROM category_colors WHERE category = name`

---

## 3. Category Assignment to Projects

### 3.1 ProjectSettings dropdown

- Calls `update_project_settings` with `category` field.
- `Some("")` = clear (set to NULL); `Some("Work")` = assign; `None` = don't touch.
- Frontend sends the raw string value — no `|| null` coercion (#2141 fix).

### 3.2 Context menu

- Calls `set_project_category(project_id, Option<String>)`.
- `None` = clear to NULL, `Some(name)` = assign.

---

## 4. Sidebar Grouping (C1)

Grouping activates when at least one favorited project has a category assigned.

### 4.1 Group structure

- Favorited root projects are grouped by `projects.category`.
- Named groups (non-null category): sorted alphabetically by category name.
- UNCATEGORIZED group (null/empty category): always last, rendered when at least one uncategorized favorite exists.
- Projects within each group: sorted alphabetically by name.
- Empty categories (no favorited projects with that category): no header rendered.

### 4.2 Category header anatomy

- Whole header row = collapse/expand click target.
- Dot (8×8px, border-radius 50%): category color.
- Label: 12px, font-weight 600, letter-spacing 0.06em, uppercase, `color: var(--fg-3)`.
- Hover: label transitions to `var(--fg-2)`.
- Uncategorized: label `color: var(--fg-4)`, `margin-top: 12px`.
- Named group: `padding: 6px 8px 5px`, `margin-top: 6px`, `gap: 9px`.

### 4.3 Collapse persistence

- Per-category collapse state stored in localStorage: key = `sidebar-cat-collapsed:{category}`.
- Uncategorized group key: `sidebar-cat-collapsed:` (empty string).
- Collapsed groups show header only; projects hidden.
- **The category that lists the open project is always shown open (#1244).** A stored fold is kept, not rewritten: opening or leaving a project writes no key, and the group folds again once the project is left. While it is held open a press on its header does nothing and writes nothing (`aria-expanded="true"`, `aria-disabled="true"`, default cursor).

### 4.4 Project rows in grouped mode

- `margin-left: 6px` indent relative to flat-list rows (`ps-cat__projects`).
- **Only the open project's row is marked (#1244):** a small caret in `--menu-caret-color` on the dots' axis, left of the name, and `aria-current="page"` on its name. There is no bar at the edge, and no name moves. The open project is the one the Desk's band names (`namedProjectId`, `src/lib/stores/deskProject.ts`): a board's, a note's own, or the settings page's. Home and the other pages have none, and a project that is not a favourite is not listed, so nothing is marked. The flat list (§4.5) draws the same caret.

### 4.5 Flat fallback

- When no favorited project has any category assigned: flat alphabetical list, no headers.

---

## 5. Collapsed Rail (C2)

When the menu is closed (`.sidebar` without `.expanded`) and grouping is active, at every window width (#1225):

- One dot per category group rendered in the `.ps-rail` container.
- Dot order: named groups (alpha), then uncategorized.
- Dot: 9×9px circle; color = category color (uncategorized → grey/`var(--fg-4)`).
- Container button: 38×30px, border-radius 8px.
- Dots only (#1244): no project has a button or a mark in the closed menu, so the buttons sit one after another.
- The dot of the category that lists the open project (§4.4), Uncategorized included, has a ring: a gap in the menu's ground, then an accent ring (`--menu-ring-*` in `src/app.css`), and its button has `aria-current="true"`. With no open project, an open project that is not a favourite, or no favourites, there is no ring.
- Pressing any dot opens the menu (`openMenuFromKeyboard()`, which sets `$sidebarMenuOpen`) and puts the focus on its first project. It does not open that project, and it does not write `$sidebarCollapsed`.
- When the menu is open, the project list shows in place of the rail. The two never show together.
- A rail longer than the window scrolls.

---

## 6. Backend Commands

| Command | Signature | Notes |
|---|---|---|
| `list_categories` | `() → Vec<CategoryInfo>` | UNION of projects.category + category_colors, alphabetical |
| `set_category_color` | `(category, color) → ()` | Create or update color |
| `rename_category` | `(old_category, new_category, color) → ()` | Atomic rename, propagates to projects |
| `delete_category` | `(category) → ()` | Clears projects.category, removes color |
| `set_project_category` | `(project_id, Option<String>) → ()` | Set or clear category on a single project |
| `update_project_settings` | `(..., category: Option<String>, ...) → ()` | `Some("")` = clear, `Some(v)` = set, `None` = skip |

### 6.1 The agent's writer (BUILT, #1226)

The agent's `set_category` tool (`ai-integration.md` §4.1) goes through `assign_category`, and `create_project` through the same `ensure_category`, both in `projects.rs`:

- A name that differs only by case is the same category, under its stored name.
- No category is left without a colour. With none asked for, it gets the palette colour the fewest categories use, the first on a tie, so an unused one always goes first.
- Colours are the names in `src/lib/constants/categoryPalette.json`: teal, red, green, yellow, blue, gray, orange, and purple. Settings' picker reads the same file. A typed colour is refused with the list.
- Only a project can be in a category: a folder and a system project are refused.
- Everything is checked first and written in one transaction. Each success announces the category, and the project when its category changed.
- There is no rename or delete tool. Those stay in Settings.

---

## 7. Sync Behavior

- `projects` table: CRR. Category assignments (`projects.category`) sync across devices.
- `category_colors` table: CRR (since v75). Category definitions sync across devices.
- Prior to v75: category definitions were local-only. Projects on other devices showed `#00E4E4` fallback dots.
