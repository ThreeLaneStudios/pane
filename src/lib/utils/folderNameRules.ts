/**
 * folderNameRules: #912 (part of #799), spec `docs/spec/home-views.md` §42.4.
 *
 * Stub: neutral bodies, so the red tests fail by assertion. The build commit
 * replaces them.
 */
import type { Project } from '$lib/types';

export function folderNameError(_name: string, _siblings: Project[], _excludeId?: string | null): string | null {
  return null;
}

export function parseFolderError(_raw: unknown): string | null {
  return null;
}
