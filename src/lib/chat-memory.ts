import { invoke } from '@tauri-apps/api/core';

export async function getMemoryContext(projectId: string | undefined): Promise<string | null> {
  const memory = await invoke('get_chat_memory', { projectId: projectId || null }) as string | null;
  return memory || null;
}
