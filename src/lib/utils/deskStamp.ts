/**
 * deskStamp.ts — #901 (part of #799), spec §42.10.
 *
 * One definition of "the project on the Desk" for stamping a message, and
 * the Save to Memory project rule. Kept in `utils`, not `services`.
 */
import { DESK_PROJECT_VIEWS, type CanvasState } from '$lib/stores/canvas';

/**
 * Views that carry a project are an allow-list, `DESK_PROJECT_VIEWS` (declared
 * once in `deskViews.json`, #922). A view not named there (a spanning view
 * such as All Tasks, Trash, All Projects, Home, due today, or any view added
 * later) stamps no project, so its facts go to the agent's memory.
 */

/** The project to stamp on a message sent now, or null. Read at SEND time only. */
export function deskProjectForStamp(state: CanvasState | null | undefined): string | null {
  const projectId = state?.context?.projectId;
  if (!state || !DESK_PROJECT_VIEWS.includes(state.view)) return null;
  if (!projectId || projectId === 'workspace') return null;
  return projectId;
}

/**
 * The project Save to Memory files under. A project session keeps its own
 * project. A Home session (`'__global__'`) uses the message's stored stamp,
 * else null (the agent's memory). Never reads the current Desk.
 */
export function resolveSaveMemoryProject(
  sessionProjectId: string,
  message: { desk_project_id?: string | null },
): string | null {
  if (sessionProjectId !== '__global__') return sessionProjectId;
  const stamp = message.desk_project_id;
  if (!stamp || stamp === 'workspace') return null;
  return stamp;
}
