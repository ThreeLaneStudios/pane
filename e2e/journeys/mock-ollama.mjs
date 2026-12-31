// #470 PR 4: the smallest thing that serves a fixed response for the one
// call this journey forces -- fetch_available_models -> fetch_ollama_models
// -> GET /api/tags (src-tauri/src/ai/connections.rs). No chat endpoint: this
// journey never sends a message (traced in the PR 4 scope doc, §3a).
//
// #470 Coverage PR 1: that's no longer true for every journey using this
// mock -- `answer-a-few-questions` (and PR 2's `upload-documents`, which
// reuses this same route) both drive `AgentCreateOverlay.svelte`'s
// generate-never-transcribe seeding pipeline
// (`src/lib/onboarding/seedGeneration.ts`'s `streamAndCollect`), which
// dispatches ONE `ai_chat_stream` call through `stream_ollama`
// (`src-tauri/src/ai/ollama.rs`) -- already routed to this mock via
// #515's resolver/#561's rename (`PANE_TEST_OLLAMA_BASE_URL` ->
// `resolve_test_base_url`), no new override mechanism. One new route,
// `POST /api/chat`: a single, immediate NDJSON line carrying the whole
// reply -- `stream_ollama` parses the response as NDJSON (not SSE),
// extracting `message.content` and `done`/`done_reason` off the SAME
// terminal line (confirmed against that file directly). Matt's standing
// constraint, enforced here exactly as it already is for `/api/tags`
// above: no artificial delay -- responds synchronously once the request
// body has been drained, same as every other route in this file and in
// `mock-openrouter.mjs`. #547's own fix pass (merging that journey's
// steps 7/8) is the reason this constraint is "tested twice, not once":
// slowing a mock to paper over a step's own wrong wait condition is
// explicitly the wrong fix, so this route does not introduce the thing
// that fix forbade. #1410: what is answered lives in
// `_mock_ollama_reply.mjs`. Both callers' single-shot extraction call still
// gets the exact same text (`streamAndCollect` never passes `tools`), and
// only the Home chat walkthrough's own request gets tool calls.
//
// Node's `http` is a builtin -- no new dependency, no new toolchain
// requirement. Matches §25.13's "no model, no cron at run time": a static-
// response listener, nothing else.
import http from 'node:http';
import { mockOllamaEmbed, mockOllamaReply, mockOllamaTags } from './_mock_ollama_reply.mjs';

const MODEL_NAME = process.env.MOCK_OLLAMA_MODEL ?? 'llama3.2';

/** The posted body as JSON, or `undefined` when it is not JSON. An unread
 * POST body can stall some client/version pairs, so it is always drained. */
function readRequestBody(req) {
  return new Promise((resolve) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve(undefined);
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/api/tags') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(mockOllamaTags(req.headers.host, MODEL_NAME)));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/chat') {
    const body = await readRequestBody(req);
    // `stream_ollama` (ollama.rs) reads the response as NDJSON: each
    // line is one JSON object, and it checks `message.content` then
    // `done`/`done_reason` against that SAME parsed line -- one line,
    // `done: true`, is a complete, valid, one-shot reply. The trailing
    // `\n` is required: `stream_ollama`'s own buffer only processes a
    // line once it finds the newline that ends it.
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(
      JSON.stringify({
        message: mockOllamaReply(body),
        done: true,
        done_reason: 'stop',
      }) + '\n',
    );
    return;
  }
  // #1411: semantic search indexing.
  if (req.method === 'POST' && req.url === '/api/embed') {
    const vectors = mockOllamaEmbed(await readRequestBody(req));
    res.writeHead(vectors ? 200 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(vectors ?? { error: 'no input' }));
    return;
  }
  res.writeHead(404);
  res.end();
});

// #470 PR 474 round 2: Ollama's own real default (11434), not an
// ephemeral port -- these screenshots become docs pages, and an
// unusual-looking "http://127.0.0.1:<random port>" string in the
// "Choose a provider" screenshot reads as test scaffolding, not a
// real connected provider. The CI runner is a throwaway GitHub-hosted
// box with nothing else listening on 11434, so the collision risk an
// ephemeral port existed to avoid doesn't apply here. The workflow
// step still reads the bound port off this one stdout line, unchanged.
const MOCK_OLLAMA_PORT = 11434;

server.listen(MOCK_OLLAMA_PORT, '127.0.0.1', () => {
  console.log(`MOCK_OLLAMA_PORT=${server.address().port}`);
});
