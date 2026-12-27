/**
 * The agent templates New agent offers (#1288, agents.md §24.10.1), read from
 * the recipe files bundled with the app. A recipe is listed only when its
 * frontmatter says `app_template: true`; its Soul is the fenced block under
 * "## The prompt".
 */
export type AgentTemplate = { name: string; description: string; soul: string };

/** The value of a top-level frontmatter key, without its quotes. */
function field(front: string, key: string): string {
  const value = front.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1].trim() ?? '';
  return value.replace(/^(["'])(.*)\1$/, '$2');
}

/** `null` for a recipe that is not an app template. Throws for one that is incomplete. */
export function parseAgentTemplate(raw: string): AgentTemplate | null {
  const text = raw.replace(/\r\n/g, '\n');
  const front = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
  if (field(front, 'app_template') !== 'true') return null;

  const template = {
    name: field(front, 'name'),
    description: field(front, 'description'),
    soul: text.match(/^## The prompt\n+```[^\n]*\n([\s\S]*?)\n```$/m)?.[1] ?? '',
  };
  for (const [key, value] of Object.entries(template)) {
    if (!value.trim()) throw new Error(`app template has no ${key === 'soul' ? 'prompt' : key}`);
  }
  return template;
}

/** Templates by name. A broken recipe is logged and left out. */
export function loadAgentTemplates(files: Record<string, string>): AgentTemplate[] {
  const templates: AgentTemplate[] = [];
  for (const [path, raw] of Object.entries(files)) {
    try {
      const template = parseAgentTemplate(raw);
      if (template) templates.push(template);
    } catch (e) {
      console.error(`[AGENT-CREATE] Skipped recipe ${path}:`, e);
    }
  }
  return templates.sort((a, b) => a.name.localeCompare(b.name));
}

export const agentTemplates = loadAgentTemplates(
  import.meta.glob<string>('/recipes/agents/*.md', { query: '?raw', import: 'default', eager: true })
);
