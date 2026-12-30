// #1410: the stand-in AI's reply to a Home chat request (§25.13 rule 41).
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- plain JS module, run by node in mock-ollama.mjs
import { mockOllamaReply, todaysMessage, HOME_CHAT_ASK, HOME_CHAT_DONE } from './_mock_ollama_reply.mjs';

const ASK = 'Create a project called Garden Plan, and add a task due today to order seeds.';
const TOOLS = [{ type: 'function', function: { name: 'create_project' } }];
const NOW = new Date(2026, 0, 5, 23, 30);
const request = (messages: unknown[], tools: unknown[] | undefined = TOOLS) => ({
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
    ['the sentence with no tools', request([user(ASK)], undefined)],
    ['the sentence with an empty tool list', request([user(ASK)], [])],
    ['the sentence only in an earlier user message', request([user(ASK), user('Thanks.')])],
    ['the sentence only in the system prompt', request([{ role: 'system', content: ASK }, user('Hello')])],
    ['no body', undefined],
    ['no messages', { tools: TOOLS }],
  ])('keeps today’s reply byte for byte for %s', (_name, body) => {
    expect(JSON.stringify(mockOllamaReply(body, NOW))).toBe(JSON.stringify(todaysMessage()));
  });
});
