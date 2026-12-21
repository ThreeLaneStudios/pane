export const NOTE_NOT_FOUND = '';
export type ChipRule = 'none' | { icon: string };
export const CHIP_RULES: Record<string, ChipRule> = {};
export function missingChipRules(_views: string[]): string[] { return []; }
export function readOpened(_toolCalls: string | null | undefined): any { return null; }
export function chipLabel(..._a: any[]): string { return ''; }
export function chipIcon(..._a: any[]): string { return ''; }
export function isShowing(..._a: any[]): boolean { return false; }
export function chipNavigation(..._a: any[]): any { return {}; }
export async function lookupNote(..._a: any[]): Promise<any> { return { state: 'unknown' }; }
export function _resetHistoryChipCachesForTest(): void {}
