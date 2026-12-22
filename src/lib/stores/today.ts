/**
 * The current local calendar day, for labels that say "today" (the history chip,
 * spec home-views §42.14). It changes at local midnight, and again when the
 * window wakes: a timer does not run on time while the machine sleeps. While no
 * one is subscribed it holds no timer and no listener.
 */
import { readable } from 'svelte/store';

export const today = readable(new Date(), (set) => {
  let day = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    const now = new Date();
    if (now.toDateString() !== day) {
      day = now.toDateString();
      set(now);
    }
    clearTimeout(timer);
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    timer = setTimeout(refresh, midnight.getTime() - now.getTime());
  };
  refresh();
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
});
