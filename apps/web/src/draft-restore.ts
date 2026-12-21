import { isWorkspaceId, maxSessionPresenceIds, type Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { desktop, restored } from "./desktop.ts";
import { draftKeys, mediaDraftKey } from "./media-draft.ts";

export type ChatDraft = { text: string; unsaved: boolean };

async function confirmAbsent(token: string, missing: string[], signal: AbortSignal) {
  for (let i = 0; i < missing.length; i += maxSessionPresenceIds) {
    const ids = missing.slice(i, i + maxSessionPresenceIds);
    const response = await api(token, "/api/sessions/presence", "POST", {ids}, signal);
    const {sessions} = await response.json();
    if (!Array.isArray(sessions) || sessions.length !== ids.length ||
      sessions.some((row, index) => row?.id !== ids[index] || row.exists !== false)) throw new Error();
  }
}

export async function restoreDrafts(token: string, sessions: Session[], signal: AbortSignal) {
  const last = restored?.session ?? sessionStorage.getItem("ags-session");
  const drafts: Record<string, ChatDraft> = {};
  const ids = new Set(sessions.flatMap(s => draftKeys(s.id)));
  // Both media tabs can have drafts before the first chat exists.
  ids.add(mediaDraftKey("image", ""));
  ids.add(mediaDraftKey("video", ""));

  const missing = new Set<string>();
  if (isWorkspaceId(last) && !ids.has(last)) missing.add(last);
  const stale: string[] = [];
  function collect(key: string, text: string | null) {
    if (ids.has(key)) {
      if (text) drafts[key] = {text, unsaved:false};
      return;
    }
    const session = key.replace(/^media:(image|video):/, "");
    if (isWorkspaceId(session)) missing.add(session);
    stale.push(key);
  }
  if (desktop) {
    for (const [key, text] of restored?.drafts ?? []) collect(key, text);
  } else {
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith("ags-draft:")) collect(key.slice("ags-draft:".length), sessionStorage.getItem(key));
      }
    } catch { /* Keep the workspace usable if the browser refuses a draft read. */ }
  }

  // Do not discard even one draft until every missing session is confirmed absent.
  if (missing.size) await confirmAbsent(token, [...missing], signal);
  signal.throwIfAborted();
  if (!desktop) {
    try {
      for (const key of stale) sessionStorage.removeItem(`ags-draft:${key}`);
    } catch { /* Storage may be unavailable. */ }
  }
  return {last, drafts};
}
