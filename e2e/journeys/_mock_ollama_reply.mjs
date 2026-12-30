// #1410: what the stand-in Ollama answers, as a pure function of the request
// body (`mock-ollama.mjs` calls it). Every request gets the same fixed text,
// with one exception for the Home chat walkthrough: a request that offers
// tools and whose last user message holds `HOME_CHAT_ASK` gets two tool calls
// (a project and a task due today), so the app's own tools make both, and once
// a tool result follows that message it gets `HOME_CHAT_DONE` (§25.13 rule 41).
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

export const HOME_CHAT_ASK = 'Create a project called Garden Plan, and add a task due today to order seeds.';
export const HOME_CHAT_DONE = 'I made the Garden Plan project and added the task Order seeds, due today.';

/** Today's reply: the `message` of the one NDJSON line. */
export function todaysMessage() {
  return { role: 'assistant', content: MOCK_CHAT_REPLY };
}

/** The local date as the app writes it, `YYYY-MM-DD`. */
function localDate(now) {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function mockOllamaReply(body, now = new Date()) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || !body.tools?.length) return todaysMessage();
  const last = messages.map((m) => m?.role).lastIndexOf('user');
  if (last < 0 || !String(messages[last].content).includes(HOME_CHAT_ASK)) return todaysMessage();
  if (messages.slice(last + 1).some((m) => m?.role === 'tool')) {
    return { role: 'assistant', content: HOME_CHAT_DONE };
  }
  return {
    role: 'assistant',
    content: '',
    tool_calls: [
      { function: { name: 'create_project', arguments: { name: 'Garden Plan' } } },
      {
        function: {
          name: 'create_note',
          arguments: { title: 'Order seeds', project_id: 'Garden Plan', status: 'todo', due_date: localDate(now) },
        },
      },
    ],
  };
}
