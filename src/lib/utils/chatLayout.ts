// #925 red-first stub: the old behaviour (no clamp on load or resize, the chat
// folds only when closed). Replaced by the rule in the next commit.
export type ChatSideValue = 'left' | 'right';
export interface ChatLayoutInput {
  available: number;
  desired: unknown;
  open: boolean;
  chatMin: number;
  deskMin: number;
  divider: number;
  max: number;
  defaultWidth: number;
}
export interface ChatLayout { width: number; folded: boolean; noRoom: boolean; room: number }
export function resolveChatLayout(i: ChatLayoutInput): ChatLayout {
  return { width: Number(i.desired), folded: !i.open, noRoom: false, room: i.max };
}
export function dragChatWidth(d: { startWidth: number; startX: number; x: number; side: ChatSideValue }): number {
  return d.startWidth + (d.startX - d.x);
}
export function dragIntent(raw: number, _chatMin: number, _saved: number): { desired: number; open: boolean } {
  return { desired: raw, open: true };
}
export function keyIntent(_k: {
  key: string; side: ChatSideValue; width: number; folded: boolean; step: number; chatMin: number; saved: number;
}): { desired: number; open: boolean } | null {
  return null;
}
export function readChatTokens(_el: Element): Record<string, number> {
  return {};
}
