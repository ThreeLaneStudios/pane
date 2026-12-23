/**
 * Test helper (#1215 PR 2): one small backend for the tests that move the chat between places. It
 * answers the commands `navigateTo`, `openSessionInChat`, `openPlace`, and `ChatSidebar` send through
 * the mocked `invoke`, so those run for real. `hold(cmd)` keeps a command's answers back until its
 * release is called, which is how a slow answer is made without a timer.
 */
import type { Project, Session } from '$lib/types';

export const HOME = 'workspace';

export const mkProject = (id: string, name: string) =>
  ({ id, name, parent_id: null, category: null, created_at: '', updated_at: '' }) as unknown as Project;

export const mkSession = (id: string, project_id: string, over: Partial<Session> = {}) =>
  ({
    id, project_id, title: id, origin: 'user', agent_id: 'ag1', crew_agent_ids: null,
    created_at: '2026-12-01 10:00:00', last_active_at: '2026-12-01 10:00:00', hidden_at: null, is_active: true, ...over,
  }) as Session;

type Row = { id: string; thread_id: string; role: string; content: string; created_at: string };

/** Never reused: the stream manager drops the events of an id it has seen end. */
let streamCount = 0;

export function makePlaceBackend() {
  const calls: Array<{ cmd: string; args: any }> = [];
  const holds: Array<{ cmd: string; match: (args: any) => boolean; gate: Promise<void> }> = [];
  const be = {
    projects: [] as Project[],
    sessions: [] as Session[],
    /** Place id to the id of its last session. */
    active: {} as Record<string, string>,
    /** Note id to its project id. */
    notes: {} as Record<string, string>,
    messages: {} as Record<string, Row[]>,
    failing: new Set<string>(),
    streamIds: [] as string[],
    calls,
    count: (cmd: string, match: (args: any) => boolean = () => true) => calls.filter((c) => c.cmd === cmd && match(c.args)).length,
    /** Holds the answers of `cmd` until the returned function is called. */
    hold(cmd: string, match: (args: any) => boolean = () => true): () => void {
      let open!: () => void;
      const entry = { cmd, match, gate: new Promise<void>((r) => { open = r; }) };
      holds.push(entry);
      return () => { holds.splice(holds.indexOf(entry), 1); open(); };
    },
    async invoke(cmd: string, args: any = {}): Promise<any> {
      calls.push({ cmd, args });
      const held = holds.find((h) => h.cmd === cmd && h.match(args));
      if (held) await held.gate;
      if (be.failing.has(cmd)) throw new Error(`${cmd} failed`);
      const session = (id: string) => {
        const s = be.sessions.find((x) => x.id === id);
        if (!s) throw new Error(`no session ${id}`);
        return { ...s };
      };
      switch (cmd) {
        case 'get_projects': return be.projects.map((p) => ({ ...p }));
        case 'get_active_session': {
          // As the backend does: a place with no session gets one, whatever the id is.
          if (!be.active[args.projectId]) {
            const made = mkSession(`made-${args.projectId}`, args.projectId);
            be.sessions.push(made);
            be.active[args.projectId] = made.id;
          }
          return session(be.active[args.projectId]);
        }
        case 'switch_session': return session(args.sessionId);
        case 'list_sessions': return be.sessions.filter((s) => s.project_id === args.projectId && s.hidden_at === null && s.origin === 'user');
        case 'list_all_sessions': return be.sessions.map((s) => ({ ...s, has_messages: true }));
        case 'load_chat_messages': return args.offset ? [] : [...(be.messages[args.sessionId] ?? [])].reverse();
        case 'save_chat_message': {
          const id = args.id ?? `row-${calls.length}`;
          (be.messages[args.threadId] ??= []).push({ id, thread_id: args.threadId, role: args.role, content: args.content, created_at: '' });
          return id;
        }
        case 'get_note':
          return { meta: { id: args.noteId, title: args.noteId, slug: args.noteId, project_id: be.notes[args.noteId] ?? null, notebook: '' }, content: '' };
        case 'ai_chat_stream': be.streamIds.push(`stream-${++streamCount}`); return be.streamIds.at(-1);
        case 'get_agents': return [{ id: 'ag1', name: 'Zed', is_default: true, is_active: true, runtime_type: 'openrouter', role: 'main' }];
        case 'list_scheduled_jobs':
        case 'list_categories':
        case 'ai_list_runtime_connections':
        case 'get_job_receipts':
        case 'get_wake_brief_rows': return [];
        default: return null;
      }
    },
  };
  return be;
}

export type PlaceBackend = ReturnType<typeof makePlaceBackend>;

/** `vitest-setup.ts` stubs `window`'s events. Forward them, so what the app dispatches reaches its listeners. */
export function forwardWindowEvents(): void {
  const win = globalThis.window as any;
  win.addEventListener = globalThis.addEventListener.bind(globalThis);
  win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
  win.dispatchEvent = (event: Event) => globalThis.dispatchEvent(event);
  if (!win.document) win.document = globalThis.document;
}

/** Lets every pending promise (and the setTimeout(0)-free chains between them) settle. */
export async function settle(turns = 40): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}
