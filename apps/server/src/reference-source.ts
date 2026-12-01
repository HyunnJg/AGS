import type { ReferenceSourceCheck } from "../../../packages/contracts/src/workspace.ts";
import type { SessionStore } from "./sessions.ts";
import { readLines, WorkspaceError } from "./workspace-files.ts";

export async function checkReferenceSource(
  store: SessionStore,
  session: string,
  id: string,
): Promise<ReferenceSourceCheck> {
  const ref = store.referenceSource(session, id);
  if (!ref) throw new WorkspaceError(404, "unknown_knowledge_reference");
  const project = store.project(ref.project);
  let comparison: Omit<ReferenceSourceCheck, "checkedAt"> = { status: "unavailable" };
  if (project?.root && project.identity) {
    const root = { path: project.root, identity: project.identity };
    try {
      const page = await readLines(root, ref.path, ref.start, undefined, ref.end - ref.start + 1);
      comparison = page.version === ref.version ? { status: "current" } : {
        status: "changed",
        linesMatch: page.end === ref.end && !page.clipped && page.text === ref.text,
      };
    } catch (e) {
      // The original start line is past the end of the current file.
      if (e instanceof WorkspaceError && e.message === "invalid_range") comparison = { status: "changed", linesMatch: false };
      else if (!(e instanceof WorkspaceError) && !(e instanceof Error && "code" in e)) throw e;
    }
    const current = store.project(ref.project);
    if (current?.root !== root.path || current.identity !== root.identity) comparison = { status: "unavailable" };
    if (!store.referenceSource(session, id)) throw new WorkspaceError(404, "unknown_knowledge_reference");
    store.recordFileActivity(
      ref.project,
      "verify",
      ref.path,
      comparison.status === "unavailable" ? "source_unavailable" : null,
    );
  }
  return { ...comparison, checkedAt: Date.now() };
}
