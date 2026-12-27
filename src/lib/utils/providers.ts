/**
 * The providers a user can connect, and where each one's key comes from.
 * Shared by the New Provider modal and the Connect screen (#1305).
 */

export type ProviderOption = 'anthropic' | 'openrouter' | 'ollama' | 'openclaw' | 'venice';
export type ApiProviderOption = 'anthropic' | 'openrouter' | 'ollama' | 'venice';

export type ProviderRow = {
  id: ProviderOption;
  logo: string;
  name: string;
  desc: string;
};

// Order + copy VERBATIM from pc-c.jsx PcNewProvider1 `rows`.
export const PROVIDER_ROWS: ProviderRow[] = [
  { id: 'anthropic', logo: 'AN', name: 'Anthropic', desc: 'API key. Claude models direct from Anthropic.' },
  { id: 'openrouter', logo: 'OR', name: 'OpenRouter', desc: 'API key. One key, many model vendors.' },
  { id: 'ollama', logo: 'OL', name: 'Ollama', desc: 'Local server. No key, models run on this machine.' },
  { id: 'openclaw', logo: 'OC', name: 'OpenClaw', desc: 'Gateway pairing. One pairing per install.' },
  { id: 'venice', logo: 'VE', name: 'Venice', desc: 'API key. Your Venice API models. Get a key at venice.ai/settings/api' },
];

// Per-provider Step 2 config — copy VERBATIM from pc-c.jsx PcNewProvider2's
// hint text and this stage's task spec (Anthropic/OpenRouter API key hints,
// all three Base URL defaults).
export const API_PROVIDER_META: Record<ApiProviderOption, {
  hasApiKey: boolean;
  apiKeyHint: string;
  /** Where `apiKeyHint` points. */
  apiKeyUrl?: string;
  baseUrlDefault?: string;
  hasBaseUrl: boolean;
}> = {
  anthropic: {
    hasApiKey: true,
    apiKeyHint: 'Get your API key at console.anthropic.com',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys',
    baseUrlDefault: 'https://api.anthropic.com/v1',
    hasBaseUrl: true,
  },
  openrouter: {
    hasApiKey: true,
    apiKeyHint: 'Get your API key at openrouter.ai/keys',
    apiKeyUrl: 'https://openrouter.ai/keys',
    baseUrlDefault: 'https://openrouter.ai/api/v1',
    hasBaseUrl: true,
  },
  ollama: {
    hasApiKey: false,
    apiKeyHint: '',
    baseUrlDefault: 'http://localhost:11434',
    hasBaseUrl: true,
  },
  venice: {
    hasApiKey: true,
    apiKeyHint: 'Get a key at venice.ai/settings/api',
    apiKeyUrl: 'https://venice.ai/settings/api',
    // Spec §28.5: Venice has no Base URL field — no default to prefill/discard.
    hasBaseUrl: false,
  },
};
