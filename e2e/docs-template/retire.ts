#!/usr/bin/env node
// #1208: command line for `retire-pages.ts`, run by journeys.yml.
//
// Usage: node retire.ts --site <dir> --list <retired-pages.json>
//   --walkthroughs <one slug per line> --built <journey:slug per line>
//   --report <path>
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { retirePages, formatReport } from './retire-pages.ts';

const names = ['site', 'list', 'walkthroughs', 'built', 'report'] as const;
const { values } = parseArgs({
  options: Object.fromEntries(names.map((n) => [n, { type: 'string' as const }])),
});
const missing = names.filter((n) => !values[n]);
if (missing.length > 0) throw new Error(`retire.ts: missing --${missing.join(', --')}`);
const arg = (name: (typeof names)[number]) => values[name] as string;

const lines = (file: string) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '');

const report = retirePages({
  siteDir: arg('site'),
  listPath: arg('list'),
  walkthroughSlugs: new Set(lines(arg('walkthroughs'))),
  builtSlugs: new Set(lines(arg('built')).map((l) => l.split(':')[1])),
});

const text = formatReport(report);
fs.writeFileSync(arg('report'), text);
console.log(`[retire-pages] retired: ${report.retired.length}, held: ${report.held.length}`);
if (text) console.log(text);
