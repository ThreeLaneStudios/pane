/**
 * Test helper (#927): "New job" is the Jobs page's action in the Desk's header band, so a test that
 * renders the page alone opens the window through the action the page registered.
 */
import { get } from 'svelte/store';
import { tick } from 'svelte';
import { waitFor } from '@testing-library/svelte/svelte5';
import { deskActions } from '$lib/stores/deskActions';

export async function openNewJob(): Promise<void> {
  const action = await waitFor(() => {
    const a = get(deskActions)?.handlers.pageAction;
    if (!a) throw new Error('the Jobs page registered no "New job" action');
    return a;
  });
  await action.run();
  await tick();
}
