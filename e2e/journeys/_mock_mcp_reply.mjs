// #1411: what the stand-in MCP service answers, as a pure function of the
// request (`mock-mcp.mjs` serves it). `Team Tracker` is an invented service: a
// key is asked for, no sign-in is offered, and results are plain text.

/** The key the walkthrough types. Any other key, or none, is refused. */
export const MCP_KEY = 'demo-key-not-a-real-key';

const text = (description) => ({ type: 'string', description });
const tool = (name, description, annotations, properties = {}) => ({
  name,
  description,
  inputSchema: { type: 'object', properties },
  annotations,
});

/** The hints are what Pane turns into Reads, Acts, and Deletes. */
export const MCP_TOOLS = [
  tool('list_tasks', 'List the tasks that are open.', { readOnlyHint: true }),
  tool('get_task', 'Read one task.', { readOnlyHint: true }, { task: text('The task\u2019s title.') }),
  tool('search_comments', 'Find comments by their words.', { readOnlyHint: true }, { words: text('What to look for.') }),
  tool('add_comment', 'Add a comment to a task.', { readOnlyHint: false, destructiveHint: false }, {
    task: text('The task\u2019s title.'),
    comment: text('The comment.'),
  }),
  tool('create_task', 'Create a task.', { readOnlyHint: false, destructiveHint: false }, { title: text('The task\u2019s title.') }),
  tool('delete_task', 'Delete a task for everyone.', { readOnlyHint: false, destructiveHint: true }, { task: text('The task\u2019s title.') }),
];

const RESULTS = {
  list_tasks: 'Open tasks: Book the venue, Send the invitations.',
  get_task: 'Book the venue. Open. Owner: Sam.',
  search_comments: 'No comments match.',
  add_comment: 'Comment added.',
  create_task: 'Task created.',
  delete_task: 'Task deleted.',
};

/** `{ status, body? }` for one request: `body` is the JSON to send, if any. */
export function mockMcpReply({ method, authorization, body }) {
  if (method !== 'POST') return { status: 405 };
  // No `resource_metadata` signal, so Pane asks for a key instead of a sign-in.
  if (authorization !== `Bearer ${MCP_KEY}`) return { status: 401 };
  if (typeof body?.method !== 'string') return { status: 400 };
  if (body.id === undefined) return { status: 202 };

  const answer = (fields) => ({ status: 200, body: { jsonrpc: '2.0', id: body.id, ...fields } });
  if (body.method === 'initialize') {
    return answer({
      result: {
        protocolVersion: body.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'team-tracker', version: '1.0.0' },
      },
    });
  }
  if (body.method === 'tools/list') return answer({ result: { tools: MCP_TOOLS } });
  if (body.method === 'tools/call') {
    const name = body.params?.name;
    if (!Object.hasOwn(RESULTS, name)) return answer({ error: { code: -32602, message: 'Unknown tool.' } });
    return answer({ result: { content: [{ type: 'text', text: RESULTS[name] }] } });
  }
  return answer({ error: { code: -32601, message: 'Method not found.' } });
}
