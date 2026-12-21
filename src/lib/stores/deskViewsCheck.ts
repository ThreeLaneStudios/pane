/**
 * deskViewsCheck.ts — #922 (Part of #799), spec §42.3.
 *
 * A pure check of `deskViews.json`. Used by `canvas.deskViews.test.ts` only.
 * Returns a list of named errors; an empty list means the data is sound.
 */
export interface DeskViewEntry {
  view: string;
  tool: string;
  project: boolean;
  agentOnly: boolean;
}

export interface DeskViewsData {
  views: DeskViewEntry[];
  showViewPages: string[];
  pageTools: string[];
}

/** How many Desk views the list declares (a parse that finds nothing must not pass). */
export const EXPECTED_DESK_VIEW_COUNT = 4;

export function checkDeskViews(data: DeskViewsData, showViewScreens: readonly string[]): string[] {
  const errors: string[] = [];
  const names = data.views.map((v) => v.view);
  if (names.length !== EXPECTED_DESK_VIEW_COUNT) {
    errors.push(`expected ${EXPECTED_DESK_VIEW_COUNT} views, found ${names.length}: ${names.join(', ')}`);
  }
  for (const name of names) {
    if (names.indexOf(name) !== names.lastIndexOf(name)) errors.push(`view repeated: ${name}`);
  }
  for (const v of data.views) {
    if (!v.tool) errors.push(`view ${v.view} names no tool`);
  }
  const declared = new Set([
    ...data.views.filter((v) => v.tool === 'show_view').map((v) => v.view),
    ...data.showViewPages,
  ]);
  const offered = new Set(showViewScreens);
  for (const n of declared) if (!offered.has(n)) errors.push(`${n} is declared for show_view but SHOW_VIEW_SCREENS does not offer it`);
  for (const n of offered) if (!declared.has(n)) errors.push(`${n} is offered by SHOW_VIEW_SCREENS but not declared in deskViews.json`);
  return errors;
}
