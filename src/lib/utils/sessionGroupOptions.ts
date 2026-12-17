/**
 * sessionGroupOptions.ts: #906 (part of #799), spec `docs/spec/home-views.md`
 * §42.8 (ADR-0072).
 *
 * The New session window's project list, as plain data: Home first, then
 * projects grouped by category (named categories A to Z, projects A to Z in
 * each, uncategorized last under "Other"). Folders, system projects, and the
 * project named "Pane System" are not offered. A query narrows by name.
 *
 * Pure: no Svelte, no store, no `invoke`.
 */
import type { CategoryWithColor, Project } from '$lib/types';
import { HOME_PROJECT_ID } from '$lib/stores/sessionGroups';
import { matchesSearchQuery } from '$lib/utils/searchMatch';

/** Home is the backend's `'workspace'` surface id. */
export const HOME_OPTION_ID = HOME_PROJECT_ID;
export const HOME_OPTION_LABEL = 'Home';
export const OTHER_GROUP_LABEL = 'Other';
const SYSTEM_PROJECT_NAME = 'Pane System';

export interface ProjectOption {
  id: string;
  label: string;
  /** The dot colour: the project's own, else its category's, else null. */
  color: string | null;
}
export interface OptionGroup {
  name: string;
  color: string | null;
  projects: ProjectOption[];
}
export interface SessionGroupOptions {
  home: { id: string; label: string } | null;
  groups: OptionGroup[];
  /** Every offered option in display order, Home first. For the keyboard. */
  flat: ProjectOption[];
}

/**
 * The one test for "may this row be offered as a project": a root row (not a
 * folder), not a system project, and not the one named "Pane System". Shared by
 * the New session list and the board's "Move to..." list (#913, #914).
 */
export function isOfferedProject(p: Project): boolean {
  return !p.parent_id && !p.is_system && p.name !== SYSTEM_PROJECT_NAME;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

export function buildSessionGroupOptions(
  projects: Project[],
  categories: CategoryWithColor[],
  query = '',
): SessionGroupOptions {
  const q = query.trim();
  const categoryColor = new Map(categories.map((c) => [c.category, c.color]));

  const eligible = projects.filter((p) => isOfferedProject(p) && matchesSearchQuery(p.name, q));

  const named = new Map<string, Project[]>();
  const other: Project[] = [];
  for (const p of eligible) {
    const cat = (p.category ?? '').trim();
    if (!cat) other.push(p);
    else named.set(cat, [...(named.get(cat) ?? []), p]);
  }

  const toGroup = (name: string, members: Project[], color: string | null): OptionGroup => ({
    name,
    color,
    projects: [...members]
      .sort((a, b) => byName(a.name, b.name))
      .map((p) => ({ id: p.id, label: p.name, color: p.color ?? color })),
  });

  const groups: OptionGroup[] = [...named.keys()]
    .sort(byName)
    .map((name) => toGroup(name, named.get(name)!, categoryColor.get(name) ?? null));
  if (other.length > 0) groups.push(toGroup(OTHER_GROUP_LABEL, other, null));

  const homeMatches = matchesSearchQuery(HOME_OPTION_LABEL, q);
  const home = homeMatches ? { id: HOME_OPTION_ID, label: HOME_OPTION_LABEL } : null;
  const flat: ProjectOption[] = [
    ...(home ? [{ id: home.id, label: home.label, color: null }] : []),
    ...groups.flatMap((g) => g.projects),
  ];
  return { home, groups, flat };
}
