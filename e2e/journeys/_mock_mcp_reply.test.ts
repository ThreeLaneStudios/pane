// #1411: the stand-in MCP server the `connections` walkthrough adds as a
// connection (§25.13 rule 43): its replies, its server, and that the runner
// starts it for a run and stops it after.
import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error -- plain JS module, run by node in mock-mcp.mjs
import { mockMcpReply, MCP_KEY, MCP_TOOLS } from './_mock_mcp_reply.mjs';

const AUTH = `Bearer ${MCP_KEY}`;
const call = (method: string, params?: unknown, id: number | undefined = 7) => ({ jsonrpc: '2.0', id, method, params });
const post = (body: unknown, authorization: string | undefined = AUTH) => mockMcpReply({ method: 'POST', authorization, body });

describe('mock MCP reply', () => {
  it.each([
    ['no key', undefined],
    ['another key', 'Bearer something-else'],
    ['the bare key with no scheme', MCP_KEY],
    ['an empty key', 'Bearer '],
  ])('answers 401 with no sign-in signal for %s', (_name, authorization) => {
    for (const body of [call('initialize'), call('tools/list'), call('tools/call', { name: 'list_tasks' })]) {
      const reply = mockMcpReply({ method: 'POST', authorization, body });
      expect(reply.status).toBe(401);
      expect(JSON.stringify(reply)).not.toContain('resource_metadata');
      expect(reply.body).toBeUndefined();
    }
  });

  it('uses a key that cannot be mistaken for a real one', () => {
    expect(MCP_KEY).toMatch(/^[a-z-]+$/);
    expect(MCP_KEY).toContain('not-a-real-key');
  });

  it('answers initialize with the version it was asked for', () => {
    const reply = post(call('initialize', { protocolVersion: '2025-06-18' }));
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      jsonrpc: '2.0',
      id: 7,
      result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'team-tracker' } },
    });
  });

  it('accepts a notification with 202 and no body', () => {
    expect(post({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({ status: 202 });
  });

  it('lists six tools whose hints give three Reads, two Acts, and one Deletes', () => {
    const { tools } = post(call('tools/list')).body.result;
    expect(tools).toEqual(MCP_TOOLS);
    // The rule in `mcp_transport.rs`'s `hint_to_label`.
    const label = (t: { annotations: { readOnlyHint?: boolean; destructiveHint?: boolean } }) =>
      t.annotations.readOnlyHint ? 'reads' : t.annotations.destructiveHint ? 'deletes' : 'acts';
    expect(tools.map((t: never) => [(t as { name: string }).name, label(t)])).toEqual([
      ['list_tasks', 'reads'],
      ['get_task', 'reads'],
      ['search_comments', 'reads'],
      ['add_comment', 'acts'],
      ['create_task', 'acts'],
      ['delete_task', 'deletes'],
    ]);
    for (const tool of tools) expect(tool.inputSchema.type).toBe('object');
  });

  it('answers a tool call with plain text and no ids', () => {
    const { result } = post(call('tools/call', { name: 'list_tasks', arguments: {} })).body;
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('Book the venue') }]);
    expect(result.content[0].text).not.toMatch(/\d{3,}|[0-9a-f]{8}/);
  });

  it('answers an unknown tool, an unknown method, and a body that is not a request with an error', () => {
    expect(post(call('tools/call', { name: 'nope' })).body.error.code).toBe(-32602);
    expect(post(call('server/discover')).body.error.code).toBe(-32601);
    for (const body of [undefined, null, 'text', {}]) expect(post(body).status).toBe(400);
  });

  it('refuses any other HTTP method', () => {
    expect(mockMcpReply({ method: 'GET', authorization: AUTH }).status).toBe(405);
  });
});

describe('mock MCP server', () => {
  it('binds loopback, prints its address, and serves the replies', async () => {
    const child = spawn(process.execPath, ['e2e/journeys/mock-mcp.mjs']);
    try {
      const line = await new Promise<string>((done, fail) => {
        child.stdout.once('data', (d) => done(String(d).trim()));
        child.once('exit', (code) => fail(new Error(`the server exited with ${code}`)));
      });
      const base = line.match(/^MOCK_MCP_BASE_URL=(http:\/\/127\.0\.0\.1:[1-9]\d*)$/)?.[1];
      expect(base, line).toBeTruthy();
      const send = (headers: Record<string, string>) =>
        fetch(`${base}/mcp`, { method: 'POST', headers, body: JSON.stringify(call('tools/list')) });
      expect((await send({})).status).toBe(401);
      const listed = await send({ authorization: AUTH });
      expect(listed.headers.get('content-type')).toBe('application/json');
      expect((await listed.json()).result.tools).toHaveLength(6);
    } finally {
      child.kill();
    }
  });
});

describe('the walkthrough runner', () => {
  /** The real runner in a folder of its own, with one walkthrough whose seed
   * step is replaced by `seed` and fails, so no app is ever started. */
  function run(seed: string, withServer: boolean) {
    const box = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-mock-mcp-'));
    for (const dir of ['bin', 'e2e/journeys', 'scripts/ci', 'src-tauri']) fs.mkdirSync(path.join(box, dir), { recursive: true });
    for (const file of ['scripts/ci/run-journeys-isolated.sh', 'scripts/ci/journeys-evidence.sh']) fs.copyFileSync(file, path.join(box, file));
    if (withServer) {
      for (const file of ['e2e/journeys/mock-mcp.mjs', 'e2e/journeys/_mock_mcp_reply.mjs']) fs.copyFileSync(file, path.join(box, file));
    }
    fs.writeFileSync(path.join(box, 'e2e/journeys/zz.journey.ts'), '');
    fs.writeFileSync(path.join(box, 'e2e/journeys/validate-seed-requirements.ts'), '');
    fs.writeFileSync(path.join(box, 'e2e/journeys/seed-requirements.json'), '{}');
    fs.writeFileSync(path.join(box, 'bin/cargo'), `#!/usr/bin/env bash\n${seed}\nexit 1\n`, { mode: 0o755 });
    const out = spawnSync('bash', ['scripts/ci/run-journeys-isolated.sh'], {
      cwd: box,
      encoding: 'utf8',
      timeout: 20000,
      env: {
        ...process.env,
        PATH: `${path.join(box, 'bin')}:${process.env.PATH}`,
        BOX: box,
        PANE_TEST_MODE: '1',
        PANE_TEST_ROOT: path.join(box, 'root'),
        PANE_TEST_DB: path.join(box, 'root/test.db'),
        PANE_TEST_MCP_BASE_URL: 'http://stale',
        JOURNEY_MAX_ATTEMPTS: '1',
        SOCKET_PATH: path.join(box, 'sock'),
      },
    });
    const seen = fs.existsSync(path.join(box, 'seen')) ? fs.readFileSync(path.join(box, 'seen'), 'utf8').trim() : null;
    fs.rmSync(box, { recursive: true });
    return { out, seen };
  }

  it('starts the server, hands its address to every walkthrough, and stops it at the end', async () => {
    const { out, seen } = run(
      'node -e \'fetch(process.env.PANE_TEST_MCP_BASE_URL + "/mcp", { method: "POST" }).then((r) => console.log(process.env.PANE_TEST_MCP_BASE_URL + " " + r.status))\' > "$BOX/seen"',
      true,
    );
    expect(out.error, out.stdout + out.stderr).toBeUndefined();
    expect(seen).toMatch(/^http:\/\/127\.0\.0\.1:\d+ 401$/);
    await expect(fetch(seen!.split(' ')[0])).rejects.toThrow();
  });

  it('still stops it when the run is cancelled', async () => {
    // The outermost process of this seed step's own parents that is the runner.
    const cancel =
      'p=$PPID; while ps -o args= -p $p | grep -q run-journeys-isolated.sh; do runner=$p; p=$(ps -o ppid= -p $p | tr -d " "); done; kill -TERM $runner';
    const { out, seen } = run(`echo "$PANE_TEST_MCP_BASE_URL" > "$BOX/seen"; ${cancel}`, true);
    expect(out.signal).toBe('SIGTERM');
    expect(seen).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await expect(fetch(seen!)).rejects.toThrow();
  });

  it('says so, sets no address, and runs the other walkthroughs when the server cannot start', () => {
    const { out, seen } = run('echo "address=[${PANE_TEST_MCP_BASE_URL:-}]" > "$BOX/seen"', false);
    expect(seen).toBe('address=[]');
    expect(out.stdout).toContain('the stand-in MCP server did not start');
  });
});
