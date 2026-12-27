export type AgentTemplate = { name: string; description: string; soul: string };

export function parseAgentTemplate(_raw: string): AgentTemplate | null {
  return null;
}

export function loadAgentTemplates(_files: Record<string, string>): AgentTemplate[] {
  return [];
}

export const agentTemplates: AgentTemplate[] = [];
