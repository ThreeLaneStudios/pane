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

// #1411: the messages the memory and smart features walkthroughs send, and the
// two background requests they set off. Everything else keeps today's bytes.
export const SIMPLE_QUESTION = 'Is Tokyo in Japan?';
export const SIMPLE_ANSWER = 'Yes. Tokyo is the capital of Japan.';
export const MEMORY_SAY = 'We decided the newsletter goes out every Friday.';
export const MEMORY_REPLY = 'Noted. The newsletter goes out every Friday.';
export const MEMORY_FACT = 'The newsletter goes out every Friday.';

// #1411: the connections walkthrough's chat message and job brief. Each calls one
// tool on the stand-in service, and is answered only once that call's own result
// (the service's tasks, or Pane's refusal) is in the request.
export const CONNECTION_ASK = 'What is open in Team Tracker?';
export const CONNECTION_DONE = 'Two tasks are open in Team Tracker: Book the venue, and Send the invitations.';
export const CONNECTION_JOB_BRIEF = 'Add a comment to the venue task in Team Tracker that asks for an update.';
export const CONNECTION_JOB_DONE = 'I could not add the comment. Background jobs need your OK to act on Team Tracker.';
const CONNECTION_CALLS = [
  { asked: CONNECTION_ASK, tool: 'team-tracker__list_tasks', arguments: {}, result: 'Open tasks: Book the venue', reply: CONNECTION_DONE },
  {
    asked: CONNECTION_JOB_BRIEF,
    tool: 'team-tracker__add_comment',
    arguments: { task: 'Book the venue', comment: 'Is there an update on the venue?' },
    result: 'Needs your OK: background jobs are not allowed to act on Team Tracker yet.',
    reply: CONNECTION_JOB_DONE,
  },
];

// #1325: Getting Started sends lesson 2's own "Try it" sentence
// (`src-tauri/src/help/lessons.md`).
export const LESSON_ASK = 'Create a project called Test, with a note called First note.';
export const LESSON_DONE = 'I made the Test project with a note called First note.';

const CLASSIFIER_PROMPT = 'You are a message complexity classifier';
const EXTRACTION_PROMPT = 'You are a memory extraction system';
const say = (content) => ({ role: 'assistant', content });

/** The shape `ai/scheduler.rs` parses, for the one trigger sentence. */
const EXTRACTED = JSON.stringify([
  {
    fact: MEMORY_FACT,
    category: 'decision',
    confidence: 5,
    is_personal: false,
    attribution: 'user',
    source: 'user',
    scope: 'durable',
  },
]);

export function mockOllamaReply(body, now = new Date()) {
  const messages = body?.messages;
  if (!Array.isArray(messages)) return todaysMessage();
  const last = messages.map((m) => m?.role).lastIndexOf('user');
  if (last < 0) return todaysMessage();
  const asked = String(messages[last].content);

  // The two background requests are told apart first: each quotes the chat.
  if (asked.startsWith(EXTRACTION_PROMPT)) {
    return asked.includes(`\nUser: ${MEMORY_SAY}\nAssistant: `) ? say(EXTRACTED) : todaysMessage();
  }
  if (String(messages[0]?.content).startsWith(CLASSIFIER_PROMPT)) {
    return asked.includes(`User message:\n${SIMPLE_QUESTION}\n\nOutput ONLY`) ? say('YES') : todaysMessage();
  }
  if (asked.includes(SIMPLE_QUESTION)) return say(SIMPLE_ANSWER);
  if (asked.includes(MEMORY_SAY)) return say(MEMORY_REPLY);

  const call = CONNECTION_CALLS.find((c) => asked.includes(c.asked));
  if (call && body.tools?.some((t) => t?.function?.name === 'connection_tool_call')) {
    const results = messages.slice(last + 1).filter((m) => m?.role === 'tool');
    if (results.length) return results.some((m) => String(m.content).includes(call.result)) ? say(call.reply) : todaysMessage();
    return {
      role: 'assistant',
      content: '',
      tool_calls: [{ function: { name: 'connection_tool_call', arguments: { tool: call.tool, arguments: call.arguments } } }],
    };
  }

  if (body.tools?.length && asked.includes(LESSON_ASK)) {
    if (messages.slice(last + 1).some((m) => m?.role === 'tool')) return say(LESSON_DONE);
    return {
      role: 'assistant',
      content: '',
      tool_calls: [
        { function: { name: 'create_project', arguments: { name: 'Test' } } },
        { function: { name: 'create_note', arguments: { title: 'First note', project_id: 'Test' } } },
      ],
    };
  }

  if (!body.tools?.length || !asked.includes(HOME_CHAT_ASK)) return todaysMessage();
  if (messages.slice(last + 1).some((m) => m?.role === 'tool')) return say(HOME_CHAT_DONE);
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

// #1054: the two things real Ollama does that the stand-in must do too.

/** The NDJSON lines for one reply, as objects. Tool calls arrive on a
 * `done:false` line and the final line is empty; text is one final line. */
export function mockOllamaLines(message) {
  const end = { done: true, done_reason: 'stop' };
  if (!message.tool_calls?.length) return [{ message, ...end }];
  return [
    { message, done: false },
    { message: { role: 'assistant', content: '' }, ...end },
  ];
}

/** The HTTP 400 body for a request Ollama would refuse, else `null`. Ollama
 * takes `function.arguments` as an object only, never as a JSON string. */
export function mockOllamaRefusal(body) {
  const calls = (body?.messages ?? []).flatMap((m) => m?.tool_calls ?? []);
  if (!calls.some((c) => typeof c?.function?.arguments === 'string')) return null;
  return { error: 'json: cannot unmarshal string into tool call arguments, which must be an object' };
}

/** `/api/embed`: one vector per string, the same for the same text, never all
 * zero. `null` when the body carries no text. */
export function mockOllamaEmbed(body) {
  const input = body?.input;
  const texts = typeof input === 'string' ? [input] : Array.isArray(input) ? input : null;
  if (!texts) return null;
  const vector = (text) => {
    const sums = [1, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < text.length; i++) sums[i % sums.length] += text.charCodeAt(i) / 1000;
    return sums;
  };
  return { model: body.model, embeddings: texts.map((t) => vector(String(t))) };
}

/** `/api/tags`. A request addressed to `localhost` also lists a smaller chat
 * model and an embedding model. The other walkthroughs reach the stand-in at
 * `127.0.0.1`, so their model lists stay one model long. */
export function mockOllamaTags(host, model) {
  const names = String(host).startsWith('localhost') ? [model, `${model}:1b`, 'nomic-embed-text'] : [model];
  return { models: names.map((name) => ({ name })) };
}
