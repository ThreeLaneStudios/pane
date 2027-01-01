// #1410: the stand-in AI's reply to a Home chat request (§25.13 rule 41).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
// @ts-expect-error -- plain JS module, run by node in mock-ollama.mjs
import {
  mockOllamaReply,
  mockOllamaLines,
  mockOllamaRefusal,
  mockOllamaEmbed,
  mockOllamaTags,
  todaysMessage,
  HOME_CHAT_ASK,
  HOME_CHAT_DONE,
  MEMORY_SAY,
  MEMORY_REPLY,
  MEMORY_FACT,
  SIMPLE_QUESTION,
  SIMPLE_ANSWER,
  CONNECTION_ASK,
  CONNECTION_DONE,
  CONNECTION_JOB_BRIEF,
  CONNECTION_JOB_DONE,
  LESSON_ASK,
  LESSON_DONE,
} from './_mock_ollama_reply.mjs';

const ASK = 'Create a project called Garden Plan, and add a task due today to order seeds.';
const TOOLS = [{ type: 'function', function: { name: 'create_project' } }];
const NOW = new Date(2026, 0, 5, 23, 30);
const request = (messages: unknown[], tools: unknown[] | null = TOOLS) => ({
  model: 'llama3.2',
  messages: [{ role: 'system', content: 'You are Scout.' }, ...messages],
  ...(tools ? { tools } : {}),
});
const user = (content: string) => ({ role: 'user', content });

describe('mock Ollama reply', () => {
  it('asks for a project and a task due today, local time, when the sentence is offered tools', () => {
    expect(ASK).toBe(HOME_CHAT_ASK);
    expect(mockOllamaReply(request([user(ASK)]), NOW)).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [
        { function: { name: 'create_project', arguments: { name: 'Garden Plan' } } },
        {
          function: {
            name: 'create_note',
            arguments: { title: 'Order seeds', project_id: 'Garden Plan', status: 'todo', due_date: '2026-01-05' },
          },
        },
      ],
    });
  });

  it('finds the sentence inside a longer last user message', () => {
    const reply = mockOllamaReply(request([user(`Date: today.\n\n${ASK}`)]), NOW);
    expect(reply.tool_calls).toHaveLength(2);
  });

  it('answers with one sentence once a tool result is in the request', () => {
    const reply = mockOllamaReply(
      request([
        user(ASK),
        { role: 'assistant', content: '', tool_calls: [] },
        { role: 'tool', content: 'Created project' },
      ]),
      NOW,
    );
    expect(reply).toEqual({ role: 'assistant', content: HOME_CHAT_DONE });
  });

  it.each([
    ['another message with tools', request([user('What is due today?')])],
    ['the sentence with no tools', request([user(ASK)], null)],
    ['the sentence with an empty tool list', request([user(ASK)], [])],
    ['the sentence only in an earlier user message', request([user(ASK), user('Thanks.')])],
    ['the sentence only in the system prompt', request([{ role: 'system', content: ASK }, user('Hello')])],
    ['no body', undefined],
    ['no messages', { tools: TOOLS }],
  ])('keeps today’s reply byte for byte for %s', (_name, body) => {
    expect(JSON.stringify(mockOllamaReply(body, NOW))).toBe(JSON.stringify(todaysMessage()));
  });
});

// #1411: what the memory and smart features walkthroughs need. Every request
// that is not one of theirs keeps today's bytes.
const SAY = 'We decided the newsletter goes out every Friday.';
const QUESTION = 'Is Tokyo in Japan?';
const extraction = (said: string) => ({
  messages: [user(`You are a memory extraction system for a notes app.\n\nUser: ${said}\nAssistant: Noted.\n`)],
});
const classifier = (asked: string) => ({
  messages: [
    { role: 'system', content: 'You are a message complexity classifier. Your ONLY job is this.' },
    user(`User message:\n${asked}\n\nOutput ONLY: YES or NO`),
  ],
});
const same = (a: unknown) => JSON.stringify(a);

describe('mock Ollama reply for the memory and smart features walkthroughs', () => {
  it('answers YES to the classifier for the one simple question, also after earlier messages', () => {
    expect(SIMPLE_QUESTION).toBe(QUESTION);
    expect(mockOllamaReply(classifier(QUESTION))).toEqual({ role: 'assistant', content: 'YES' });
    const withContext = classifier(QUESTION);
    withContext.messages[1].content = `Context from previous messages:\nassistant: Hi\n\nUser message:\n${QUESTION}\n\nOutput ONLY: YES or NO`;
    expect(mockOllamaReply(withContext).content).toBe('YES');
  });

  it('answers the extraction request for the one trigger sentence with one durable decision', () => {
    expect(SAY).toBe(MEMORY_SAY);
    const reply = mockOllamaReply(extraction(SAY));
    expect(JSON.parse(reply.content)).toEqual([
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
  });

  it('answers the two chat messages with a sentence each, with or without tools', () => {
    for (const tools of [TOOLS, null]) {
      expect(mockOllamaReply(request([user(QUESTION)], tools))).toEqual({ role: 'assistant', content: SIMPLE_ANSWER });
      expect(mockOllamaReply(request([user(SAY)], tools))).toEqual({ role: 'assistant', content: MEMORY_REPLY });
    }
  });

  it.each([
    ['the classifier for another question', classifier('Is Paris in France?')],
    ['the classifier for a message that only quotes the question', classifier(`Why ask "${QUESTION}"`)],
    ['extraction of another sentence', extraction('Please remember that we ship on Friday.')],
    ['extraction where only the reply holds the sentence', { messages: [user(`You are a memory extraction system.\n\nUser: Hi\nAssistant: ${SAY}`)] }],
    ['the question only in an earlier message', request([user(QUESTION), user('Thanks.')], null)],
    ['the sentence only in the system prompt', request([{ role: 'system', content: SAY }, user('Hello')], null)],
  ])('keeps today’s reply byte for byte for %s', (_name, body) => {
    expect(same(mockOllamaReply(body, NOW))).toBe(same(todaysMessage()));
  });
});

describe('mock Ollama embeddings', () => {
  it('gives one vector for one string, the same every time', () => {
    const reply = mockOllamaEmbed({ model: 'nomic-embed-text', input: 'Launch strategy' });
    expect(reply.embeddings).toHaveLength(1);
    expect(reply.embeddings[0].length).toBeGreaterThan(1);
    expect(reply).toEqual(mockOllamaEmbed({ model: 'nomic-embed-text', input: 'Launch strategy' }));
  });

  it('gives one vector per string, all of one length, none all zero', () => {
    const { embeddings } = mockOllamaEmbed({ input: ['a', 'b c', ''] });
    expect(embeddings).toHaveLength(3);
    expect(new Set(embeddings.map((v: number[]) => v.length)).size).toBe(1);
    expect(embeddings.every((v: number[]) => v.some((n) => n !== 0))).toBe(true);
    expect(embeddings[0]).not.toEqual(embeddings[1]);
  });

  it.each([[undefined], [{}], [{ input: 7 }]])('returns null for a body with no text (%o)', (body) => {
    expect(mockOllamaEmbed(body)).toBeNull();
  });
});

describe('mock Ollama model list', () => {
  it('keeps the one model on the address every other walkthrough uses', () => {
    for (const host of ['127.0.0.1:11434', undefined]) {
      expect(same(mockOllamaTags(host, 'llama3.2'))).toBe('{"models":[{"name":"llama3.2"}]}');
    }
  });

  it('adds a smaller chat model and an embedding model on the localhost address', () => {
    expect(mockOllamaTags('localhost:11434', 'llama3.2').models.map((m: { name: string }) => m.name)).toEqual([
      'llama3.2',
      'llama3.2:1b',
      'nomic-embed-text',
    ]);
  });
});

// #1411: what the connections walkthrough needs: one chat message that calls a
// tool labelled Reads, and one job brief that calls a tool labelled Acts.
describe('mock Ollama reply for the connections walkthrough', () => {
  const CONNECTION_TOOLS = [
    { type: 'function', function: { name: 'create_note' } },
    { type: 'function', function: { name: 'connection_tool_call' } },
  ];
  const JOB = 'Add a comment to the venue task in Team Tracker that asks for an update.';
  const CHAT = 'What is open in Team Tracker?';
  const listed = { role: 'tool', content: 'Open tasks: Book the venue, Send the invitations.' };
  const refused = { role: 'tool', content: 'Needs your OK: background jobs are not allowed to act on Team Tracker yet.' };
  const asked = { role: 'assistant', content: '', tool_calls: [] };

  it.each([
    ['the chat message', CHAT, 'team-tracker__list_tasks', {}],
    ['the job brief', JOB, 'team-tracker__add_comment', { task: 'Book the venue', comment: 'Is there an update on the venue?' }],
  ])('calls one tool on the connection for %s', (_name, message, tool, args) => {
    expect([CONNECTION_ASK, CONNECTION_JOB_BRIEF]).toContain(message);
    expect(mockOllamaReply(request([user(message)], CONNECTION_TOOLS), NOW)).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [{ function: { name: 'connection_tool_call', arguments: { tool, arguments: args } } }],
    });
  });

  it('says what the service answered, only once its answer is in the request', () => {
    expect(mockOllamaReply(request([user(CHAT), asked, listed], CONNECTION_TOOLS))).toEqual({ role: 'assistant', content: CONNECTION_DONE });
    expect(CONNECTION_DONE).toContain('Book the venue');
  });

  it('says the job needs an OK, only once the refusal is in the request', () => {
    expect(mockOllamaReply(request([user(JOB), asked, refused], CONNECTION_TOOLS))).toEqual({ role: 'assistant', content: CONNECTION_JOB_DONE });
  });

  it.each([
    ['the chat message with no connection tool offered', request([user(CHAT)])],
    ['the job brief with no connection tool offered', request([user(JOB)])],
    ['the chat message with no tools', request([user(CHAT)], null)],
    ['the chat message after a tool result that is not the service’s', request([user(CHAT), asked, refused], CONNECTION_TOOLS)],
    ['the job brief after the service answered', request([user(JOB), asked, listed], CONNECTION_TOOLS)],
    ['the chat message only in an earlier message', request([user(CHAT), user('Thanks.')], CONNECTION_TOOLS)],
    ['another message with the connection tool offered', request([user('Hello')], CONNECTION_TOOLS)],
  ])('keeps today’s reply byte for byte for %s', (_name, body) => {
    expect(same(mockOllamaReply(body, NOW))).toBe(same(todaysMessage()));
  });
});

// #1325: Getting Started sends lesson 2's own "Try it" sentence.
describe('mock Ollama reply for the Getting Started walkthrough', () => {
  const LESSON = 'Create a project called Test, with a note called First note.';

  it('uses the sentence lesson 2 still asks the reader to try', () => {
    expect(LESSON_ASK).toBe(LESSON);
    expect(fs.readFileSync('src-tauri/src/help/lessons.md', 'utf8')).toContain(`**Try it:** ask “${LESSON}”`);
  });

  it('makes a project and a note when the sentence is offered tools', () => {
    expect(mockOllamaReply(request([user(LESSON)]), NOW)).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [
        { function: { name: 'create_project', arguments: { name: 'Test' } } },
        { function: { name: 'create_note', arguments: { title: 'First note', project_id: 'Test' } } },
      ],
    });
  });

  it('answers with one sentence once a tool result is in the request', () => {
    const body = request([user(LESSON), { role: 'assistant', content: '', tool_calls: [] }, { role: 'tool', content: 'Created project' }]);
    expect(mockOllamaReply(body, NOW)).toEqual({ role: 'assistant', content: LESSON_DONE });
    expect(LESSON_DONE).toContain('First note');
  });

  it.each([
    ['the sentence with no tools', request([user(LESSON)], null)],
    ['the sentence with an empty tool list', request([user(LESSON)], [])],
    ['the sentence only in an earlier user message', request([user(LESSON), user('Thanks.')])],
    ['the sentence only in Guide’s lesson', request([{ role: 'assistant', content: LESSON }, user('Hello')])],
    ['another request for a project', request([user('Create a project called Test.')])],
  ])('keeps today’s reply byte for byte for %s', (_name, body) => {
    expect(same(mockOllamaReply(body, NOW))).toBe(same(todaysMessage()));
  });
});

// #1054: the two things real Ollama does that the stand-in must do too. Tool
// calls arrive on a `done:false` line before an empty final line, and a request
// whose `function.arguments` is a string is refused.
describe('mock Ollama wire shape', () => {
  const call = { function: { name: 'create_project', arguments: { name: 'Garden Plan' } } };
  const sent = (args: unknown) => ({
    messages: [user('Hi'), { role: 'assistant', content: '', tool_calls: [call, { function: { name: 'create_note', arguments: args } }] }],
  });

  it('sends tool calls on an unfinished line, then an empty final line', () => {
    const message = { role: 'assistant', content: '', tool_calls: [call] };
    expect(mockOllamaLines(message)).toEqual([
      { message, done: false },
      { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' },
    ]);
  });

  it('sends a reply with no tool calls as one final line', () => {
    const message = { role: 'assistant', content: 'Hello' };
    expect(mockOllamaLines(message)).toEqual([{ message, done: true, done_reason: 'stop' }]);
  });

  it('refuses a request whose tool call arguments are a string', () => {
    expect(mockOllamaRefusal(sent('{"title":"Order seeds"}'))).toEqual({ error: expect.stringContaining('cannot unmarshal string') });
  });

  it.each([
    ['object arguments', sent({ title: 'Order seeds' })],
    ['no tool calls', { messages: [user('Hi')] }],
    ['no messages', {}],
    ['no body', undefined],
  ])('accepts a request with %s', (_name, body) => {
    expect(mockOllamaRefusal(body)).toBeNull();
  });
});
