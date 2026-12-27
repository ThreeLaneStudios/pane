/** Stub for the red-first commit (#1303). */
import { writable } from 'svelte/store';

export const helpTour = writable<{ tour: any; loaded: boolean; error: string | null }>({ tour: null, loaded: false, error: null });

export async function refreshHelpTour(): Promise<void> {}
