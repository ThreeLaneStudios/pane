// #470 PR 4 — "materially bigger than mock-ollama.mjs" (Matt's own framing,
// PR 4 scope doc § "PR 4 — generate-an-image"). `mock-ollama.mjs` serves a
// fixed model list; nothing in this repo so far has ever faked a real
// CONVERSATIONAL turn. This file does: a fake OpenRouter endpoint that
// drives the actual `generate_image` tool-call round trip §39 specs,
// through the exact same `#512`/`#515` resolver every real provider call
// already goes through (`PANE_TEST_OPENROUTER_BASE_URL` ->
// `ai::openrouter::openrouter_api_base()`) — no new override mechanism.
//
// The routes, each matching the real contract read directly off
// `src-tauri/src/ai/openrouter.rs` (the chat/stream shape) and
// `src-tauri/src/ai/image_gen.rs` (§39.1's OpenRouter image adapter),
// never invented:
//
//   POST /chat/completions — OpenAI-compatible SSE (`stream: true` is
//     always set by `stream_openrouter_inner`; this mock always replies
//     with one). Branches on the POSTED `messages`: no `role: "tool"`
//     message yet -> this is the FIRST call of the turn -> stream back one
//     `tool_calls` delta for `generate_image` (`finish_reason:
//     "tool_calls"`). A `role: "tool"` message present -> this is the
//     agent loop's SECOND call, continuing the turn after the tool
//     executed -> stream back plain text (`finish_reason: "stop"`)
//     acknowledging the image, so the turn ends cleanly and the journey's
//     final screenshot shows a real, finished chat state — not a stuck
//     spinner.
//   POST /images — §39.1's OpenRouter image adapter:
//     `{data:[{b64_json, media_type}], usage:{cost}}`. `b64_json` below is
//     the REAL, decodable 512x512 PNG at `fixtures/cat-astronaut.png` (see
//     `MOCK_IMAGE_PNG_B64` below) — not a placeholder string — so
//     `decode_image_dimensions` (`image_gen.rs`), the real `attachments`
//     row, and the real `<img class="attachment-image">` render in
//     `ChatPanel.svelte` all see genuine image bytes end to end. This is
//     what "do not fake the attachment" means in practice: nothing
//     downstream of this mock knows it isn't talking to the real
//     OpenRouter — the generate_image tool's result really is "a friendly
//     orange cat astronaut floating among the stars," not a stand-in.
//   GET /images/models — §39.2's Settings → AI → Image generation model
//     dropdown (`fetch_openrouter_image_models_at`).
//   GET /auth/key and GET /models — `_mock_openrouter_reply.mjs` (#1325).
//     For any key but the onboarding walkthrough's, /models is an empty list:
//     `lib.rs`'s eager, detached
//     `populate_model_registry_from_provider` startup spawn dials every
//     CONNECTED provider's chat-model list once at launch, openrouter
//     included now that the fixture connects it (`seed_journey_fixture.
//     rs`) — this keeps that spawn's log line clean instead of a logged
//     (harmless, already-caught) error. Nothing in this journey reads its
//     response.
//
// Ephemeral port (`:0`), unlike mock-ollama.mjs's deliberately-real-
// looking fixed 11434: OpenRouter's Settings/NewSessionSheet connection
// card never displays an endpoint/base-URL anywhere (`RuntimeConnectionInfo.
// endpoint` is `None` for openrouter/anthropic — confirmed,
// `connections.rs` — "they use a fixed API host, not a user-configured
// one") — so there is no screenshot this mock's own localhost port could
// leak into, unlike Ollama's "Choose a provider" screenshot.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockOpenRouterReply } from './_mock_openrouter_reply.mjs';

// PR 547 fix pass 6: the original fixture here was a hand-built 32x32
// placeholder PNG (warm-orange fill, darker border) — real, decodable
// pixels, but far smaller than anything `ChatPanel.svelte`'s
// `.attachment-image { max-width: 300px }` ceiling could ever downscale
// FROM; the app has no min-width/upscale logic at all (confirmed by
// direct read — that one rule is the entire styling block), so it
// rendered at native 32x32 size. Matt's own diagnosis (PR #547 comment
// 7292455448, accepted): the mock's fixture was the whole defect, not the
// app. Replaced with the real cat-astronaut image
// (`fixtures/cat-astronaut.png`, 512×512, the minimum width Matt named —
// "so it renders at the app's full chat width" — downscaled and
// pngquant-compressed from the original 1024×1024
// `openai/gpt-image-2` generation to ~111 KiB, well under what a 1024px
// PNG inlined raw would cost) — the exact same real attachment path as
// before, the real bytes still flow through `decode_image_dimensions`,
// the real `attachments` row, and the real `<img>` in `ChatPanel.svelte`.
//
// Carrier decision: the fixture is a checked-in BINARY FILE, not a
// giant base64 string literal in this source file. A 111 KiB PNG as an
// inline JS string literal would be ~150 KB of unreviewable, ungreppable
// single-line text sitting in version control forever, diffed as one
// opaque blob on every future touch of this file for an unrelated
// reason — the wrong carrier for the SOURCE file, even though base64 is
// still exactly the right (indeed, mandatory) carrier for the actual
// HTTP response body below, which must match OpenRouter's real
// `b64_json` response shape. Read once at module load (not per-request —
// this mock serves one journey, one process lifetime) and base64-encoded
// in memory; `fixtures/` sits next to this file, resolved from
// `import.meta.url` (not `process.cwd()`) for the same reason
// `_runner.ts`'s own `JOURNEYS_DIR` already is — correct regardless of
// where `node e2e/journeys/mock-openrouter.mjs` is invoked from (the CI
// workflows invoke it from the repo root; nothing else in this repo
// assumes that). A binary image fixture checked into this repo is not a
// new pattern — `src-tauri/icons/*.png`, `docs/design/*.png`, and
// `docs/images/onboarding/*.png` already do exactly this.
const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const MOCK_IMAGE_PNG_B64 = fs.readFileSync(path.join(FIXTURES_DIR, 'cat-astronaut.png')).toString('base64');

// §39.2's Settings dropdown — one model, matching
// `OpenRouterImageModelsResponseWire`/`OpenRouterImageModelWire`
// (image_gen.rs): `data[].{id, name, pricing[].{billable, cost_usd}}`.
// `id` deliberately has no slash (keeps the auto-generated
// `data-testid="model-option-<id>"` -- SearchableModelSelect.svelte's own
// `testIdForItem`, unconditional, pre-existing -- a plain CSS attribute
// value with nothing to escape in a journey's selector string).
const IMAGE_MODEL_ID = 'illustrated-scenes-v1';
const IMAGE_MODEL_NAME = 'Illustrated Scenes';
// Fix pass 1 (first real CI run, PR #547): 0.004 rounded to "$0.00/image"
// once it reached Settings.svelte's own `price_usd.toFixed(2)` fold into
// the picker row's display name (igSearchableModels) -- confirmed by the
// real CI failure, not guessed: the closed-state input's real value was
// "Illustrated Scenes ($0.00/image)", not the bare name this journey's
// own check originally asserted. 0.04 reads like a real per-image price
// (image_gen.rs's own test fixture uses 0.13 for the same reason) and
// never rounds to a confusing "$0.00".
const IMAGE_MODEL_PRICE_USD = 0.04;

function sendSse(res, lines) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const obj of lines) {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      const parsed = await readJsonBody(req);
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const hasToolResult = messages.some((m) => m && m.role === 'tool');

      if (!hasToolResult) {
        // First call of the turn: the model "decides" to call
        // generate_image. One SSE chunk carries the whole tool call --
        // `stream_openrouter_inner`'s `partial_tool_calls` accumulator
        // only reads id/name from an index's FIRST chunk and appends
        // `function.arguments` from every chunk at that index (including
        // the first), so a single, complete chunk round-trips correctly.
        sendSse(res, [
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_generate_image_1',
                      type: 'function',
                      function: {
                        name: 'generate_image',
                        arguments: JSON.stringify({
                          prompt:
                            "A friendly orange cat astronaut floating among the stars, colorful children's book illustration style",
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        ]);
        return;
      }

      // Second call: the tool result is in the posted messages already
      // (the agent loop's own continuation) -- reply with plain text and
      // end the turn. `finish_reason: "stop"` with a non-empty
      // `tool_calls` list from THIS call never happens (there are none
      // here), so the loop's `tool_calls.is_empty()` check breaks it as
      // Done.
      sendSse(res, [
        {
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                content: "Here's your cat astronaut! 🐱🚀",
              },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]);
      return;
    }

    if (req.method === 'POST' && req.url === '/images') {
      // Drain the body even though this mock doesn't need to branch on
      // it -- an unread POST body on some Node/reqwest version pairs can
      // stall the client's own write side.
      await readJsonBody(req);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [{ b64_json: MOCK_IMAGE_PNG_B64, media_type: 'image/png' }],
          usage: { cost: 0.004 },
        }),
      );
      return;
    }

    if (req.method === 'GET' && req.url === '/images/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              id: IMAGE_MODEL_ID,
              name: IMAGE_MODEL_NAME,
              pricing: [{ billable: 'output_image', cost_usd: IMAGE_MODEL_PRICE_USD }],
            },
          ],
        }),
      );
      return;
    }

    // #1325: the key check and the chat model list, see
    // `_mock_openrouter_reply.mjs`.
    const reply = mockOpenRouterReply({ method: req.method, url: req.url, authorization: req.headers.authorization });
    if (reply) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply));
      return;
    }

    res.writeHead(404);
    res.end();
  } catch (e) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: String(e) }));
  }
});

server.listen(0, '127.0.0.1', () => {
  console.log(`MOCK_OPENROUTER_PORT=${server.address().port}`);
});
