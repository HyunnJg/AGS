import { createHash } from "node:crypto";
import { maxReferenceChars } from "../../../packages/contracts/src/workspace.ts";
import { readSnapshot, readLines, WorkspaceError, type RegisteredRoot } from "./workspace-files.ts";
import type { SessionStore } from "./sessions.ts";
import type { CheckpointSource } from "../../../packages/contracts/src/checkpoints.ts";
import { checkpointFooter, summaryHeading } from "./checkpoints.ts";

export async function stateText(root: RegisteredRoot, path: string, version: string) {
  const page = await readLines(root, path, 1, version);
  if (!page.text.trim() || page.clipped || page.total !== page.end || page.text.length > maxReferenceChars)
    throw new WorkspaceError(400, "invalid_state_file");
  return page.text;
}

// Check the binding again at admission so a disconnect or toggle during IO takes effect.
export async function loadSectionState(store: SessionStore, sectionId?: string | null) {
  const source = sectionId ? store.activeState(sectionId) : undefined;
  if (!source) return;
  try {
    const text = await stateText(
      { path: source.root, identity: source.identity },
      source.path,
      source.version,
    );
    return { key: source.key, text: `섹션 현재 상태 (참고 자료) · ${source.path}\n${text}`, stale: false };
  } catch (error) {
    if (!(error instanceof WorkspaceError) && !(error instanceof Error && "code" in error)) throw error;
    return { key: source.key, text: "", stale: true };
  }
}

export async function verifiedCheckpoint(root: RegisteredRoot, ref: { path: string; version: string }) {
  try {
    const file = await readSnapshot(root, ref.path);
    if (createHash("sha256").update(file.text).digest("hex") === ref.version) return file.text;
  } catch (error) {
    if (!(error instanceof WorkspaceError) && !(error instanceof Error && "code" in error)) throw error;
  }
}

export async function checkpointSummary(root: RegisteredRoot, row: {
  session: string; first: string; last: string; path: string; version: string;
}) {
  const file = await verifiedCheckpoint(root, row);
  const footer = checkpointFooter(row.session, row.first, row.last);
  return file?.startsWith(summaryHeading) && file.endsWith(footer)
    ? file.slice(summaryHeading.length, -footer.length) : null;
}

export async function checkpointSource(store: SessionStore, sessionId: string, version: string): Promise<CheckpointSource> {
  const session = store.requireSession(sessionId);
  const section = session.sectionId;
  const saved = section && store.memoryEnabled() && store.savedCheckpoint(section, version);
  const projectId = section && store.sectionProject(section);
  const project = projectId && store.project(projectId);
  if (!saved || !project || !project.root || !project.identity)
    throw new WorkspaceError(404, "checkpoint_source_unavailable");
  const summary = await checkpointSummary({ path: project.root, identity: project.identity }, saved);
  const current = store.get(sessionId);
  if (summary === null || current?.sectionId !== section || current.sectionRevision !== session.sectionRevision ||
      !store.memoryEnabled() || !store.savedCheckpoint(section, version))
    throw new WorkspaceError(409, "checkpoint_source_unavailable");
  return { summary, turns: store.savedCheckpointTurns(saved) };
}

export async function loadCheckpoints(store: SessionStore, section?: string | null) {
  if (!section || !store.memoryEnabled()) return [];
  const projectId = store.sectionProject(section);
  const project = projectId && store.project(projectId);
  if (!project || !project.root || !project.identity) return [];
  const root = { path: project.root, identity: project.identity };
  return Promise.all(
    store.recentCheckpoints(section).map(async (ref) => {
      const text = await verifiedCheckpoint(root, ref);
      return { ...ref, text: text ? `섹션 구간 요약 (참고 자료) · ${ref.path}\n${text}` : "" };
    }),
  );
}
