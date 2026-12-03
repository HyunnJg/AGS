import { memoryRecency, type MemoryCandidate, type MemoryCandidates, type MemoryComparison } from "../../../packages/contracts/src/embeddings.ts";
import { checkpointFooter, summaryHeading } from "./checkpoints.ts";
import type { Connections } from "./connections.ts";
import { comparisonRequest, semanticScores } from "./search-comparison.ts";
import { verifiedCheckpoint } from "./section-state.ts";
import type { SessionStore } from "./sessions.ts";
import { WorkspaceError } from "./workspace-files.ts";

export function memoryScope(store: SessionStore, sessionId: string) {
  const session = store.requireSession(sessionId);
  const section = session.sectionId;
  const projectId = section && store.sectionProject(section);
  const project = projectId && store.project(projectId);
  if (!store.memoryEnabled() || !section || !projectId || !project || !project.root || !project.identity)
    throw new WorkspaceError(409, "memory_comparison_unavailable");
  const scope = [section, session.sectionRevision, store.rootRegistration(projectId)].join(":");
  return { section, scope, root: { path: project.root, identity: project.identity } };
}

export async function memoryCandidates(store: SessionStore, session: string, selection?: { scope: string; ids: string[] }): Promise<MemoryCandidates> {
  const { scope, section, root } = memoryScope(store, session);
  if (selection && selection.scope !== scope) throw new WorkspaceError(409, "memory_candidates_changed");
  const rows = store.comparisonCheckpoints(section);
  const candidates: MemoryCandidate[] = [];
  for (const row of rows) {
    const id = `${row.first}:${row.version}`;
    if (selection && !selection.ids.includes(id)) continue;
    const file = await verifiedCheckpoint(root, row);
    const footer = checkpointFooter(row.session, row.first, row.last);
    if (!file?.startsWith(summaryHeading) || !file.endsWith(footer)) continue;
    candidates.push({ id, version: row.version, summary: file.slice(summaryHeading.length, -footer.length), savedAt: row.savedAt });
  }
  if (memoryScope(store, session).scope !== scope || (selection && candidates.length !== selection.ids.length))
    throw new WorkspaceError(409, "memory_candidates_changed");
  const current = store.comparisonCheckpoints(section);
  if (candidates.some(c => !current.some(row => `${row.first}:${row.version}` === c.id)))
    throw new WorkspaceError(409, "memory_candidates_changed");
  return { scope, candidates };
}

export async function compareMemory(store: SessionStore, connections: Connections, session: string, body: unknown,
  signal: AbortSignal): Promise<MemoryComparison> {
  const request = comparisonRequest(body);
  if (!body || typeof body !== "object" || !("scope" in body) || typeof body.scope !== "string")
    throw new WorkspaceError(400, "invalid_comparison");
  const selection = { scope: body.scope, ids: request.ids };
  const { candidates } = await memoryCandidates(store, session, selection);
  const semantic = await semanticScores(store, connections, session, request,
    candidates.map(c => ({ id: c.id, text: c.summary })), signal,
    async () => { await memoryCandidates(store, session, selection); });
  const now = Date.now();
  const recent = semantic.map(hit => {
    const savedAt = candidates.find(c => c.id === hit.id)?.savedAt;
    const days = savedAt == null ? Infinity : Math.max(0, now - savedAt) / 86_400_000;
    const bonus = memoryRecency.maxBonus * 2 ** (-days / memoryRecency.halfLifeDays);
    return { id: hit.id, score: hit.score + bonus, bonus };
  }).sort((a, b) => b.score - a.score);
  return { semantic, recent };
}
