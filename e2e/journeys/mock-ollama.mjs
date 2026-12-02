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
// that fix forbade. No branching on the posted body either -- both
// callers' single-shot extraction call gets the exact same reply,
// regardless of whether it came from five interview answers or an
// uploaded document (`streamAndCollect` never passes `tools`, so there
// is no agent loop here -- one request, one response, done).
//
// Node's `http` is a builtin -- no new dependency, no new toolchain
// requirement. Matches §25.13's "no model, no cron at run time": a static-
// response listener, nothing else.
import http from 'node:http';

const MODEL_NAME = process.env.MOCK_OLLAMA_MODEL ?? 'llama3.2';

// #470 Coverage PR 1 (item 5 of the scope audit): one subject, written
// once, reused by both this PR's `answer-a-few-questions` journey (as the
// agent's Memory/Soul, synthesized from five interview answers) and PR
// 2's `upload-documents` journey (same reply, synthesized from an
// uploaded document on the same subject) -- so the reply reads as a
// believable result of EITHER path, for the same "Research Agent" both
// journeys create. `---MEMORY---`/`---SOUL---` markers match
// `seedGeneration.ts`'s `parseSoulAndMemory` exactly, in the same order
// its own extraction-prompt builders ask for (memory, then soul) --
// letting the review screen's Memory and Soul panes both show real,
// legible prose instead of either one falling back to the raw
// answers/default preset. Kept to two short paragraphs each so both
// stay readable at the size the generated docs page renders a
// screenshot at (§25.13's "readable at docs-page size").
const MOCK_CHAT_REPLY = [
  '---MEMORY---',
  'This agent tracks battery recycling and the recovery of critical minerals — lithium-ion chemistry, and the cobalt, lithium, and nickel supply chains behind it, plus the circular-economy rules shaping what happens to EV batteries at end of life.',
  '',
  'Its audience is a sustainability-focused product team that wants sourced, skimmable findings rather than raw technical papers. Its recurring job: read a new paper or regulatory filing and name exactly what changed since the last one, so nothing important gets missed between briefings.',
  '',
  '---SOUL---',
  'Calm, precise, and citation-minded — states what a source actually says before drawing a conclusion, and says plainly when the evidence is thin rather than smoothing over the gap.',
  '',
  'Prefers short, well-structured answers: a finding, the number behind it, and where it came from — and matches the pace of whoever’s asking, from a quick gut-check to a full breakdown.',
].join('\n');

function drainRequestBody(req) {
  // Unread POST body can stall some client/version pairs (same reasoning
  // mock-openrouter.mjs's own routes already apply) -- read and discard
  // it, never inspected: this route never branches on what was posted.
  return new Promise((resolve) => {
    req.on('data', () => {});
    req.on('end', resolve);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/api/tags') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ models: [{ name: MODEL_NAME }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/chat') {
    await drainRequestBody(req);
    // `stream_ollama` (ollama.rs) reads the response as NDJSON: each
    // line is one JSON object, and it checks `message.content` then
    // `done`/`done_reason` against that SAME parsed line -- one line,
    // `done: true`, is a complete, valid, one-shot reply. The trailing
    // `\n` is required: `stream_ollama`'s own buffer only processes a
    // line once it finds the newline that ends it.
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(
      JSON.stringify({
        message: { role: 'assistant', content: MOCK_CHAT_REPLY },
        done: true,
        done_reason: 'stop',
      }) + '\n',
    );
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
