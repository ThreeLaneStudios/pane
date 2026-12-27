/**
 * Test-only (#1301, onboarding.md §6.8): where the app shows each label that a
 * Pane Help lesson names. `file` is under `src/`, and `snippet` is copied
 * exactly from it. A label can need more than one anchor, for example one the
 * app builds at run time.
 */
export type Anchor = { file: string; snippet: string };

const c = (name: string) => `lib/components/${name}.svelte`;
const sidebar = (label: string): Anchor => ({ file: c('Sidebar'), snippet: `<span class="nav-label">${label}</span>` });
const tab = (id: string, label: string): Anchor => ({ file: c('Settings'), snippet: `onclick={() => activeTab = '${id}'}>${label}</button>` });
const column = (status: string, label: string): Anchor[] => [
  { file: c('KanbanBoard'), snippet: `{ status: '${status}', title: '${label}',` },
  { file: c('KanbanBoard'), snippet: '<span class="column-title">{column.title}</span>' },
];
const sessionField = (snippet: string): Anchor => ({ file: c('NewSessionSheet'), snippet: `<span class="ns-eyb">${snippet}</span>` });
const toolLabel = (value: string, label: string): Anchor => ({ file: c('ConnectionDetail'), snippet: `<option value="${value}">${label}</option>` });

/** The note's status pill: its values, and the function that writes them as words. */
const statusPill: Anchor[] = [
  { file: c('Editor'), snippet: "{#each ['cabinet', 'todo', 'in_progress', 'review', 'done'] as s}" },
  { file: c('Editor'), snippet: "return s.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');" },
  { file: c('Editor'), snippet: '{formatEditorStatus(s)}' },
];

/** Labels that belong to a screen that does not exist yet, by the issue that builds it. */
export const PENDING: Record<string, string> = {
  Next: '#1304',
};

/** Labels checked against a value in the lesson file's header, not against a screen. */
export const FROM_HEADER: Record<string, string> = {
  'Pane Help': 'Session name',
};

export const ANCHORS: Record<string, Anchor[]> = {
  Home: [sidebar('Home'), { file: 'lib/utils/sessionGroupOptions.ts', snippet: "HOME_OPTION_LABEL = 'Home'" }],
  'All Projects': [sidebar('All Projects')],
  'New Note': [{ file: c('DeskHeader'), snippet: '<span>New Note</span>' }],
  'New Sheet': [{ file: c('DeskHeader'), snippet: '<span>New Sheet</span>' }],
  Cabinet: [...column('cabinet', 'Cabinet'), ...statusPill],
  'To Do': column('todo', 'To Do'),
  'In Progress': column('in_progress', 'In Progress'),
  Review: column('review', 'Review'),
  Done: column('done', 'Done'),
  Todo: statusPill,
  Medium: [
    { file: c('Editor'), snippet: "{#each ['low', 'medium', 'high', 'urgent'] as p}" },
    { file: c('Editor'), snippet: '{p.charAt(0).toUpperCase() + p.slice(1)}' },
  ],
  'No due date': [{ file: c('Editor'), snippet: ": 'No due date'}" }],
  Board: [
    { file: c('DeskHeader'), snippet: "actions?.boardLabel ?? 'Board'" },
    { file: c('DeskHeader'), snippet: '<span>{boardLabel}</span>' },
  ],
  'All Tasks': [sidebar('All Tasks')],
  'Save as template': [{ file: c('Editor'), snippet: 'Save as template…\n            </button>' }],
  'Apply template': [{ file: c('Editor'), snippet: 'Apply template…\n              <span class="tpl-mi__key">' }],
  'Note templates': [tab('templates', 'Note templates')],
  Agents: [tab('agents', 'Agents')],
  'New agent': [{ file: c('Settings'), snippet: '+ New agent\n              </button>' }],
  'Make this my default agent': [
    { file: c('AgentCreateOverlay'), snippet: 'bind:checked={makeDefault} />\n          Make this my default agent' },
  ],
  AI: [tab('ai', 'AI')],
  Name: [sessionField('Name')],
  Project: [sessionField('Project')],
  Captain: [sessionField('Captain')],
  // The New session window's field, and the Crew button at the top of the chat.
  Crew: [
    sessionField('Crew <em>(optional)</em>'),
    { file: c('SessionSwitcher'), snippet: '{@render crewGlyph()}<span class="ss-word">Crew</span>' },
  ],
  // The New session button at the top of the chat: a plus icon, titled "New session".
  '+': [
    { file: c('SessionSwitcher'), snippet: 'title="New session" data-testid="ss-new-line"' },
    { file: c('SessionSwitcher'), snippet: '<path d="M7 2V12M2 7H12"/></svg><span class="ss-word">New session</span>' },
  ],
  Trash: [sidebar('Trash')],
  'Save to Memory': [{ file: c('ChatPanel'), snippet: 'title="Save to Memory"' }],
  'Smart Features': [{ file: c('Settings'), snippet: 'align-items:center;gap:8px">\n            SMART FEATURES' }],
  'Semantic Search': [{ file: c('Settings'), snippet: '<div class="section-title">SEMANTIC SEARCH</div>' }],
  'Save & Test': [{ file: c('Settings'), snippet: "'Save \\u0026 Test'}" }],
  Memories: [tab('memories', 'Memories')],
  'Daily Logs': [tab('logs', 'Daily Logs')],
  Jobs: [sidebar('Jobs')],
  'New job': [{ file: c('ScheduledPanel'), snippet: "pageAction: { label: 'New job'," }],
  Connections: [tab('connections', 'Connections')],
  'Add connection': [{ file: c('ConnectionsPanel'), snippet: 'data-testid="add-connection-btn">Add connection</button>' }],
  Reads: [toolLabel('reads', 'Reads')],
  Acts: [toolLabel('acts', 'Acts')],
  Deletes: [toolLabel('deletes', 'Deletes')],
  Secrets: [{ file: c('SecretsPanel'), snippet: '<div class="eyebrow">Secrets</div>' }],
  'Brave Search API key': [{ file: c('Settings'), snippet: '<div class="form-row-label">Brave Search API key</div>' }],
  'Project settings': [
    { file: c('DeskHeader'), snippet: 'title="Project settings"' },
    { file: c('DeskHeader'), snippet: "{layout.settings === 'short' ? 'Settings' : 'Project settings'}" },
  ],
  Columns: [{ file: c('BoardColumnsControl'), snippet: ": 'Columns'}" }],
};
