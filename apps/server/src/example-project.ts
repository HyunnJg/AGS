import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionStore } from "./sessions.ts";
import { readSnapshot, registerFolder, WorkspaceError } from "./workspace-files.ts";

const bundled = new URL(import.meta.url.endsWith(".ts") ? "../../../examples/P2-workspace/" : "../../../../examples/P2-workspace/", import.meta.url);
const documents = ["INDEX.md", "STATUS.md", "knowledge/INDEX.md", "knowledge/timeline-review.md", "notes/intro.md", "notes/register.md"];

export async function createExampleProject(store: SessionStore, privateDir: string) {
  if (store.hasProjects()) throw new WorkspaceError(409, "workspace_not_empty");
  if (!privateDir) throw new WorkspaceError(503, "example_unavailable");
  let copy: string | undefined;
  try {
    const source = await registerFolder(fileURLToPath(bundled), privateDir);
    const parent = dirname(await realpath(privateDir));
    copy = await mkdtemp(join(parent, "ags-example-"));
    const root = await registerFolder(copy, privateDir);
    for (const document of documents) {
      const { bytes } = await readSnapshot(source, document);
      const target = join(root.path, document);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
    }
    return store.addProject("전시 준비 예제", root);
  } catch (error) {
    if (copy) await rm(copy, { recursive: true, force: true });
    if (error instanceof WorkspaceError && error.message === "workspace_not_empty") throw error;
    throw new WorkspaceError(503, "example_unavailable");
  }
}
