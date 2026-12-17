/**
 * folderNameRules: #912 (part of #799), spec `docs/spec/home-views.md` §42.4.
 *
 * The pure checks the folder name dialog runs before it calls the backend.
 * They mirror `create_folder` and `update_folder` in projects.rs: the name
 * passes `PaneFs::validate_name` (not empty, no `/`, `\`, or NUL, one normal
 * path component) and is unique among the project's direct children,
 * case-insensitively, system folders included. The backend stays the judge:
 * `parseFolderError` turns its two name errors into user text.
 */
import type { Project } from '$lib/types';

const DUPLICATE_PREFIX = 'DUPLICATE_FOLDER:';
const INVALID_PREFIX = 'Invalid folder name:';

/**
 * The reason a name cannot be used, or null when it can. `siblings` are the
 * project's direct children (system folders included); `excludeId` is the
 * folder being renamed, so its own name is not a duplicate.
 */
export function folderNameError(name: string, siblings: Project[], excludeId?: string | null): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'Name cannot be empty.';
  if (/[/\\\u0000]/.test(trimmed)) return 'A folder name cannot contain / or \\.';
  if (trimmed === '.' || trimmed === '..') return 'That name cannot be used.';
  const lower = trimmed.toLowerCase();
  if (siblings.some(s => s.id !== excludeId && s.name.toLowerCase() === lower)) {
    return `A folder named '${trimmed}' already exists in this project.`;
  }
  return null;
}

/**
 * User text for the backend's two name errors (`DUPLICATE_FOLDER:<id>:<text>`
 * and "Invalid folder name: ..."). Anything else is null: the caller shows its
 * own generic line and logs the raw error.
 */
export function parseFolderError(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : '';
  if (text.startsWith(DUPLICATE_PREFIX)) {
    const afterId = text.indexOf(':', DUPLICATE_PREFIX.length);
    const message = afterId === -1 ? '' : text.slice(afterId + 1).trim();
    return message || 'That name cannot be used.';
  }
  if (text.startsWith(INVALID_PREFIX)) return 'That name cannot be used.';
  return null;
}
