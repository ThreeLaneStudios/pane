// #1325: what the stand-in OpenRouter answers so first-run setup can check a
// key and list models. Every request it answered before is unchanged.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
// @ts-expect-error -- plain JS module, run by node in mock-openrouter.mjs
import { mockOpenRouterReply, ONBOARDING_KEY } from './_mock_openrouter_reply.mjs';

const AUTH = 'Bearer sk-or-v1-example';
const CHAT_MODELS = [
  { id: 'example/assistant-large', name: 'Assistant Large' },
  { id: 'example/assistant-mini', name: 'Assistant Mini' },
];

describe('mock OpenRouter reply', () => {
  it('says the key has no limit left to run out', () => {
    expect(mockOpenRouterReply({ method: 'GET', url: '/auth/key', authorization: AUTH })).toEqual({
      data: { limit_remaining: null },
    });
  });

  it('lists two chat models for the example key', () => {
    expect(ONBOARDING_KEY).toBe('sk-or-v1-example');
    expect(mockOpenRouterReply({ method: 'GET', url: '/models', authorization: AUTH })).toEqual({ data: CHAT_MODELS });
  });

  it.each([
    ['the seeded key', 'Bearer sk-or-test-fixture-0000000000000000'],
    ['no key', undefined],
    ['the bare key with no scheme', 'sk-or-v1-example'],
    ['a longer key that starts the same', `${AUTH}-2`],
  ])('lists no chat model for %s, as before', (_name, authorization) => {
    expect(JSON.stringify(mockOpenRouterReply({ method: 'GET', url: '/models', authorization }))).toBe('{"data":[]}');
  });

  it.each([
    ['POST', '/chat/completions'],
    ['POST', '/images'],
    ['GET', '/images/models'],
    ['GET', '/models?output_modalities=embeddings'],
    ['POST', '/auth/key'],
    ['GET', '/somewhere-else'],
  ])('leaves %s %s to the server’s own routes', (method, url) => {
    expect(mockOpenRouterReply({ method, url, authorization: AUTH })).toBeNull();
  });
});

describe('the stand-in OpenRouter server', () => {
  let server: ChildProcess;
  let base = '';

  beforeAll(async () => {
    server = spawn('node', ['e2e/journeys/mock-openrouter.mjs']);
    base = await new Promise<string>((resolve, reject) => {
      server.once('exit', (code) => reject(new Error(`the server exited with ${code}`)));
      server.stdout!.on('data', (chunk) => {
        const port = /MOCK_OPENROUTER_PORT=(\d+)/.exec(String(chunk))?.[1];
        if (port) resolve(`http://127.0.0.1:${port}`);
      });
    });
  });
  afterAll(() => {
    server.kill();
  });

  const get = async (url: string, authorization?: string) => {
    const res = await fetch(`${base}${url}`, { headers: authorization ? { authorization } : {} });
    return { status: res.status, body: await res.text() };
  };

  it('serves the key check and the keyed model list', async () => {
    expect(await get('/auth/key', AUTH)).toEqual({ status: 200, body: '{"data":{"limit_remaining":null}}' });
    expect(await get('/models', AUTH)).toEqual({ status: 200, body: JSON.stringify({ data: CHAT_MODELS }) });
  });

  it('keeps its other answers', async () => {
    expect(await get('/models', 'Bearer another')).toEqual({ status: 200, body: '{"data":[]}' });
    expect((await get('/images/models')).body).toContain('Illustrated Scenes');
    expect((await get('/somewhere-else')).status).toBe(404);
  });
});
