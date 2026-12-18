/**
 * folderNameRules.test.ts: #912 (part of #799). The pure rules the folder name
 * dialog uses before it calls the backend. They mirror `create_folder` and
 * `update_folder` in projects.rs: `PaneFs::validate_name`, and a name that is
 * unique among the project's direct children, case-insensitively.
 */
import { describe, it, expect } from 'vitest';
import type { Project } from '$lib/types';
import { folderNameError, parseFolderError } from './folderNameRules';

function child(id: string, name: string, extra: Partial<Project> = {}): Project {
  return {
    id, name, parent_id: 'p1', sort_order: 0, created_at: '', updated_at: '', is_system: false, ...extra,
  } as Project;
}
const SIBLINGS = [
  child('f-general', 'General'),
  child('f-alpha', 'Alpha'),
  child('f-att', 'Attachments', { is_system: true }),
];

describe('folderNameError', () => {
  it('empty and blank names are refused', () => {
    expect(folderNameError('', SIBLINGS)).toBe('Name cannot be empty.');
    expect(folderNameError('   ', SIBLINGS)).toBe('Name cannot be empty.');
    expect(folderNameError('\t\n', SIBLINGS)).toBe('Name cannot be empty.');
  });

  it('a name with / or \\ or NUL, or "." or "..", is refused', () => {
    expect(folderNameError('a/b', SIBLINGS)).toBe('A folder name cannot contain / or \\.');
    expect(folderNameError('a\\b', SIBLINGS)).toBe('A folder name cannot contain / or \\.');
    expect(folderNameError('a\u0000b', SIBLINGS)).toBe('A folder name cannot contain / or \\.');
    expect(folderNameError('.', SIBLINGS)).toBe('That name cannot be used.');
    expect(folderNameError('..', SIBLINGS)).toBe('That name cannot be used.');
    expect(folderNameError(' .. ', SIBLINGS)).toBe('That name cannot be used.');
  });

  it('a good name passes, and the name is trimmed before it is checked', () => {
    expect(folderNameError('Beta', SIBLINGS)).toBeNull();
    expect(folderNameError('  Beta  ', SIBLINGS)).toBeNull();
    expect(folderNameError('Notes.2026', SIBLINGS)).toBeNull();
    expect(folderNameError('Beta', [])).toBeNull();
  });

  it('a duplicate is refused case-insensitively across every direct child, including a system folder', () => {
    expect(folderNameError('alpha', SIBLINGS)).toBe("A folder named 'alpha' already exists in this project.");
    expect(folderNameError(' GENERAL ', SIBLINGS)).toBe("A folder named 'GENERAL' already exists in this project.");
    expect(folderNameError('attachments', SIBLINGS)).toBe("A folder named 'attachments' already exists in this project.");
  });

  it('a rename to its own name in a different case is allowed, and to a sibling name is not', () => {
    expect(folderNameError('ALPHA', SIBLINGS, 'f-alpha')).toBeNull();
    expect(folderNameError('Alpha', SIBLINGS, 'f-alpha')).toBeNull();
    expect(folderNameError('general', SIBLINGS, 'f-alpha')).toBe("A folder named 'general' already exists in this project.");
  });
});

describe('parseFolderError', () => {
  it('the backend DUPLICATE_FOLDER and Invalid folder name strings become user text, anything else becomes null', () => {
    expect(
      parseFolderError("DUPLICATE_FOLDER:f-1:A folder named 'Beta' already exists in this project."),
    ).toBe("A folder named 'Beta' already exists in this project.");
    // The text itself may hold colons.
    expect(
      parseFolderError("DUPLICATE_FOLDER:f-1:A folder named 'a:b' already exists in this project."),
    ).toBe("A folder named 'a:b' already exists in this project.");
    expect(parseFolderError('Invalid folder name: filesystem name must not be empty')).toBe('That name cannot be used.');
    expect(parseFolderError(new Error("DUPLICATE_FOLDER:f-1:A folder named 'X' already exists in this project."))).toBe(
      "A folder named 'X' already exists in this project.",
    );
    expect(parseFolderError('database is locked')).toBeNull();
    expect(parseFolderError('')).toBeNull();
    expect(parseFolderError(undefined)).toBeNull();
    expect(parseFolderError(42)).toBeNull();
  });
});
