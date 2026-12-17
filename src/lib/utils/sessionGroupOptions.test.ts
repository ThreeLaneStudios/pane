/**
 * sessionGroupOptions.test.ts: #906 (part of #799), spec
 * `docs/spec/home-views.md` §42.8. The New session window's project list:
 * Home first, then projects grouped by category.
 */
import { describe, it, expect } from 'vitest';
import type { Project, CategoryWithColor } from '$lib/types';
import { buildSessionGroupOptions, HOME_OPTION_ID } from './sessionGroupOptions';

function proj(id: string, name: string, o: Partial<Project> = {}): Project {
  return { id, name, sort_order: 0, created_at: '', updated_at: '', category: null, ...o };
}
const cats: CategoryWithColor[] = [
  { category: 'Work', color: '#111111' },
  { category: 'Personal', color: '#222222' },
];

describe('buildSessionGroupOptions', () => {
  it('puts Home first, then named categories A to Z, then Other last', () => {
    const out = buildSessionGroupOptions(
      [proj('1', 'Zed', { category: 'Work' }), proj('2', 'Loose'), proj('3', 'Aaa', { category: 'Personal' })],
      cats,
    );
    expect(out.home).toEqual({ id: HOME_OPTION_ID, label: 'Home' });
    expect(HOME_OPTION_ID).toBe('workspace');
    expect(out.groups.map((g) => g.name)).toEqual(['Personal', 'Work', 'Other']);
    expect(out.flat.map((o) => o.id)).toEqual(['workspace', '3', '1', '2']);
  });

  it('sorts projects A to Z inside a category, ignoring case', () => {
    const out = buildSessionGroupOptions(
      [proj('1', 'beta', { category: 'Work' }), proj('2', 'Alpha', { category: 'Work' }), proj('3', 'Gamma', { category: 'Work' })],
      cats,
    );
    expect(out.groups[0].projects.map((p) => p.label)).toEqual(['Alpha', 'beta', 'Gamma']);
  });

  it('leaves out folders, system projects, and the project named "Pane System"', () => {
    const out = buildSessionGroupOptions(
      [
        proj('f', 'A folder', { parent_id: 'p', category: 'Work' }),
        proj('s', 'Hidden sys', { is_system: true, category: 'Work' }),
        proj('ps', 'Pane System', { category: 'Work' }),
        proj('ok', 'Real', { category: 'Work' }),
      ],
      cats,
    );
    expect(out.flat.map((o) => o.id)).toEqual(['workspace', 'ok']);
  });

  it('gives the Other group a null colour and a category with no colour entry still appears', () => {
    const out = buildSessionGroupOptions([proj('1', 'A', { category: 'Mystery' }), proj('2', 'B')], cats);
    const mystery = out.groups.find((g) => g.name === 'Mystery');
    expect(mystery?.projects.map((p) => p.id)).toEqual(['1']);
    expect(mystery?.color).toBeNull();
    expect(out.groups[out.groups.length - 1]).toMatchObject({ name: 'Other', color: null });
  });

  it('treats a blank or whitespace category as Other', () => {
    const out = buildSessionGroupOptions([proj('1', 'A', { category: '   ' }), proj('2', 'B', { category: '' })], cats);
    expect(out.groups.map((g) => g.name)).toEqual(['Other']);
  });

  it('a project dot uses its own colour, then its category colour, then null', () => {
    const out = buildSessionGroupOptions(
      [proj('1', 'A', { category: 'Work', color: '#abcdef' }), proj('2', 'B', { category: 'Work' }), proj('3', 'C')],
      cats,
    );
    const byId = Object.fromEntries(out.flat.map((o) => [o.id, o.color]));
    expect(byId['1']).toBe('#abcdef');
    expect(byId['2']).toBe('#111111');
    expect(byId['3']).toBeNull();
  });

  it('a query narrows by name, hides empty categories, and hides Home when it does not match', () => {
    const projects = [proj('1', 'Website', { category: 'Work' }), proj('2', 'Journal', { category: 'Personal' })];
    const out = buildSessionGroupOptions(projects, cats, 'web');
    expect(out.home).toBeNull();
    expect(out.groups.map((g) => g.name)).toEqual(['Work']);
    expect(out.flat.map((o) => o.id)).toEqual(['1']);
    expect(buildSessionGroupOptions(projects, cats, 'hom').home).toEqual({ id: 'workspace', label: 'Home' });
  });

  it('a query that matches nothing returns no Home, no groups, and an empty flat list', () => {
    const out = buildSessionGroupOptions([proj('1', 'Website')], cats, 'zzz');
    expect(out).toEqual({ home: null, groups: [], flat: [] });
  });

  it('a blank query is the same as no query', () => {
    const p = [proj('1', 'Website', { category: 'Work' })];
    expect(buildSessionGroupOptions(p, cats, '   ')).toEqual(buildSessionGroupOptions(p, cats));
  });

  it('with no projects it is Home alone', () => {
    const out = buildSessionGroupOptions([], []);
    expect(out.groups).toEqual([]);
    expect(out.flat.map((o) => o.id)).toEqual(['workspace']);
  });
});
