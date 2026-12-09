import type { SectionResume, SectionStateWelcome } from "../../../packages/contracts/src/checkpoints.ts";
import { maxReferenceChars } from "../../../packages/contracts/src/workspace.ts";
import { checkpointSummary, stateText } from "./section-state.ts";
import type { SessionStore } from "./sessions.ts";
import { readLines, sourceRootKey, WorkspaceError } from "./workspace-files.ts";

function resumeScope(store: SessionStore, id: string) {
  const session = store.requireSession(id);
  const section = session.sectionId;
  if (!section || !store.memoryEnabled()) return;
  const projectId = store.sectionProject(section);
  const project = projectId && store.project(projectId);
  const checkpoint = store.latestApprovedCheckpoint(section);
  if (!projectId || !project || !project.root || !project.identity) return;
  const root = { path: project.root, identity: project.identity };
  return { section, revision: session.sectionRevision, checkpoint, root,
    source: { project: projectId, rootKey: sourceRootKey(root) } };
}

function stillCurrent(store: SessionStore, id: string, previous: NonNullable<ReturnType<typeof resumeScope>>) {
  const now = resumeScope(store, id);
  return now && now.section === previous.section && now.revision === previous.revision &&
    now.checkpoint?.version === previous.checkpoint?.version && now.source.rootKey === previous.source.rootKey;
}

export async function sectionResume(store: SessionStore, id: string, includeState = false): Promise<SectionResume | SectionStateWelcome | null> {
  const scope = resumeScope(store, id);
  if (!scope) return null;
  if (!scope.checkpoint) {
    const state = includeState && store.activeState(scope.section);
    if (!state) return null;
    let text: string | null = null;
    try {
      text = await stateText(scope.root, state.path, state.version);
    } catch (e) {
      if (!(e instanceof WorkspaceError) && !(e instanceof Error && "code" in e)) throw e;
    }
    if (!stillCurrent(store, id, scope) || store.activeState(scope.section)?.key !== state.key)
      throw new WorkspaceError(409, "resume_changed");
    return { stateFile: { path: state.path, version: state.version, text } };
  }
  const summary = await checkpointSummary(scope.root, scope.checkpoint);
  if (!stillCurrent(store, id, scope)) throw new WorkspaceError(409, "resume_changed");
  const state = store.activeState(scope.section);
  return { checkpoint: { version: scope.checkpoint.version, summary }, source: scope.source,
    state: state ? { path: state.path, version: state.version } : null,
    completed: store.completions(scope.checkpoint.path) };
}

export async function recordCompletion(store: SessionStore, id: string, body: unknown) {
  const scope = resumeScope(store, id);
  if (!scope?.checkpoint || !body || typeof body !== "object" || !("checkpoint" in body) || !("rootKey" in body) ||
      !("revision" in body) || !("root" in body) || body.root !== scope.root.path || scope.checkpoint.version !== body.checkpoint ||
      scope.source.rootKey !== body.rootKey || scope.revision !== body.revision)
    throw new WorkspaceError(409, "resume_changed");
  if (!("text" in body) || typeof body.text !== "string" || !body.text.trim() || body.text.length > 240 ||
      !("path" in body) || typeof body.path !== "string" || !body.path || body.path.length > 4096 ||
      !("version" in body) || typeof body.version !== "string" || !/^[a-f0-9]{64}$/.test(body.version) ||
      !("start" in body) || typeof body.start !== "number" || !Number.isSafeInteger(body.start) || body.start < 1 ||
      !("end" in body) || typeof body.end !== "number" || !Number.isSafeInteger(body.end) ||
      body.end < body.start || body.end - body.start >= 80)
    throw new WorkspaceError(400, "invalid_completion");
  const { path, version, start, end } = body;
  const [page, summary] = await Promise.all([
    readLines(scope.root, path, start, version, end - start + 1), checkpointSummary(scope.root, scope.checkpoint),
  ]);
  if (summary === null || !stillCurrent(store, id, scope)) throw new WorkspaceError(409, "resume_changed");
  if (page.end !== end || !page.text.trim() || page.clipped || page.text.length > maxReferenceChars)
    throw new WorkspaceError(400, "invalid_completion");
  const text = page.text.trim();
  store.recordCompletion(scope.checkpoint.path, { text: body.text.trim(), path, version, start, end,
    excerpt: text.length <= 240 ? text : `${text.slice(0, 239)}…` });
  return { saved: true };
}

export async function resumeSource(store: SessionStore, id: string, body: unknown) {
  const scope = resumeScope(store, id);
  if (!scope?.checkpoint || !body || typeof body !== "object" || !("checkpoint" in body) || scope.checkpoint.version !== body.checkpoint ||
      !("rootKey" in body) || body.rootKey !== scope.source.rootKey || !("path" in body) || typeof body.path !== "string" ||
      !("version" in body) || typeof body.version !== "string" || !("start" in body))
    throw new WorkspaceError(409, "resume_changed");
  const { path, version, start } = body;
  const state = store.activeState(scope.section);
  const isState = !("end" in body) && start === 1 && state?.path === path && state.version === version;
  const item = "end" in body && store.completions(scope.checkpoint.path)
    .find(row => row.path === path && row.version === version && row.start === start && row.end === body.end);
  if (!isState && !item) throw new WorkspaceError(409, "resume_changed");
  const context = "context" in body ? body.context : false;
  if (typeof context !== "boolean" || (context && !item)) throw new WorkspaceError(400, "invalid_range");
  const page = await readLines(scope.root, path, item ? item.start : 1, version, item ? item.end - item.start + 1 : 80, context);
  if (!stillCurrent(store, id, scope) || (isState && store.activeState(scope.section)?.key !== state?.key))
    throw new WorkspaceError(409, "resume_changed");
  return page;
}
