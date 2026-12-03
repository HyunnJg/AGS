import {
  handoffKinds,
  handoffText,
  maxHandoffItems,
  maxHandoffText,
  type HandoffItem,
} from "../../../packages/contracts/src/handoff.ts";
import { memoryScope } from "./memory-comparison.ts";
import { verifiedCheckpoint } from "./section-state.ts";
import type { LocalExtensions } from "./local-extensions.ts";
import type { SessionStore } from "./sessions.ts";
import { sourceRootKey, WorkspaceError } from "./workspace-files.ts";

const invalid = () => new WorkspaceError(400, "invalid_handoff");
function itemsFrom(value: unknown): HandoffItem[] {
  if (!Array.isArray(value) || value.length > maxHandoffItems) throw invalid();
  const ids = new Set<string>();
  return value.map((row) => {
    if (
      !row ||
      typeof row.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(row.id) ||
      ids.has(row.id) ||
      !handoffKinds.includes(row.kind) ||
      typeof row.text !== "string" ||
      !row.text.trim() ||
      row.text.length > maxHandoffText ||
      !row.text.isWellFormed() ||
      row.text.includes("\0")
    )
      throw invalid();
    ids.add(row.id);
    const source = row.source;
    if (typeof source?.id !== "string" || source.id.length > 128) throw invalid();
    const item = { id: row.id, kind: row.kind, text: row.text.trim() };
    if (source.type === "reply") return { ...item, source: { type: "reply", id: source.id } };
    if (source.type !== "summary" || typeof source.scope !== "string" || source.scope.length > 512)
      throw invalid();
    return { ...item, source: { type: "summary", id: source.id, scope: source.scope } };
  });
}

export async function updateHandoff(
  store: SessionStore,
  extensions: LocalExtensions,
  session: string,
  body: unknown,
  transfer: boolean,
) {
  extensions.requireHandoff();
  const note = store.handoffNote(session);
  if (!body || typeof body !== "object" || !("revision" in body) || body.revision !== note.revision)
    throw new WorkspaceError(409, "handoff_changed");
  let items: HandoffItem[];
  if (transfer) {
    if (!("ids" in body) || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > maxHandoffItems)
      throw invalid();
    const ids = new Set(body.ids);
    items = note.items.filter((item) => ids.has(item.id));
    if (items.length !== body.ids.length) throw invalid();
  } else {
    items = itemsFrom("items" in body ? body.items : undefined);
  }
  // A stale item can stay in a saved note while the user edits or forwards another item.
  const toVerify = transfer
    ? items
    : items.filter((item) => {
        const previous = note.items.find((row) => row.id === item.id);
        return !previous || JSON.stringify(previous) !== JSON.stringify(item);
      });
  const summaries = toVerify.flatMap((item) => (item.source.type === "summary" ? [item.source] : []));
  if (summaries.length) {
    const current = memoryScope(store, session);
    const changed = () => new WorkspaceError(409, "memory_candidates_changed");
    // Picker grants expire on restart. A saved reference binds the section revision, folder identity and version.
    const binding = [
      current.section,
      store.requireSession(session).sectionRevision,
      sourceRootKey(current.root),
    ].join(":");
    const retained = new Set(
      note.items.flatMap(({ source }) =>
        source.type === "summary" && source.scope === binding ? [source.id] : [],
      ),
    );
    if (summaries.some((s) => s.scope !== current.scope && !(s.scope === binding && retained.has(s.id))))
      throw changed();
    // The search picker shows recent summaries. Older saved notes still refer to their exact checkpoint.
    const sources = [...new Set(summaries.map((s) => s.id))].map((id) => {
      const version = id.split(":")[1] ?? "";
      const row = store.savedCheckpoint(current.section, version);
      if (!row || id !== `${row.first}:${row.version}`) throw changed();
      return row;
    });
    for (const row of sources) if (!(await verifiedCheckpoint(current.root, row))) throw changed();
    if (
      memoryScope(store, session).scope !== current.scope ||
      sources.some((row) => !store.savedCheckpoint(current.section, row.version))
    )
      throw changed();
    for (const source of summaries) source.scope = binding;
  }
  if (toVerify.some(({ source }) => source.type === "reply" && !store.hasCompletedReply(session, source.id)))
    throw new WorkspaceError(409, "handoff_source");
  extensions.requireHandoff();
  if (!transfer) return store.saveHandoff(session, note.revision, items);
  if (store.handoffNote(session).revision !== note.revision) throw new WorkspaceError(409, "handoff_changed");
  return { text: handoffText(items) };
}
