// #1325: what the stand-in OpenRouter answers to first-run setup, as a pure
// function of the request (`mock-openrouter.mjs` calls it). `null` means the
// request is not one of these, and the server's own routes answer it.

/** The made-up key the onboarding walkthrough types. Only this key sees chat
 * models, so the other walkthroughs' seeded key still gets an empty list. */
export const ONBOARDING_KEY = 'sk-or-v1-example';

const CHAT_MODELS = [
  { id: 'example/assistant-large', name: 'Assistant Large' },
  { id: 'example/assistant-mini', name: 'Assistant Mini' },
];

export function mockOpenRouterReply({ method, url, authorization }) {
  if (method !== 'GET') return null;
  // The key check (`validate_openrouter_key`): `null` means no spending limit.
  if (url === '/auth/key') return { data: { limit_remaining: null } };
  if (url === '/models') return { data: authorization === `Bearer ${ONBOARDING_KEY}` ? CHAT_MODELS : [] };
  return null;
}
