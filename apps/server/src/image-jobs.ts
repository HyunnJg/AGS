import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { imagePrompt, type ImageJob, type ImageRequest } from "../../../packages/contracts/src/images.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import type { Connections } from "./connections.ts";
import { WorkspaceError } from "./workspace-files.ts";

export class ImageJobs {
  private active: { id: string; controller: AbortController } | undefined;
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  list(): ImageJob[] {
    // If a terminal write failed (for example, disk full), do not keep reporting a live request.
    return (this.db.prepare("SELECT id,model,title,created,status FROM image_jobs ORDER BY rowid DESC").all() as unknown as ImageJob[])
      .map(job => job.status === "running" && job.id !== this.active?.id ? { ...job, status: "interrupted" } : job);
  }
  result(id: string) {
    const png = this.db.prepare("SELECT png FROM image_jobs WHERE id=? AND status='completed'").get(id)?.png;
    if (typeof png !== "string") throw new WorkspaceError(404, "image_unavailable");
    return Buffer.from(png, "base64");
  }
  start(request: ImageRequest, refs: FileReference[], connections: Connections, timeout: number) {
    const { id, model, revision, prompt, session, references, preview } = request;
    const fingerprint = createHash("sha256").update(JSON.stringify([model, revision, prompt, session, references, preview])).digest("hex");
    const existing = this.db.prepare("SELECT fingerprint FROM image_jobs WHERE id=?").get(id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new WorkspaceError(409, "image_request_changed");
      return;
    }
    if (this.active) throw new WorkspaceError(409, "image_busy");
    const excerpts = references.map(refId => {
      const ref = refs.find(item => item.id === refId && !item.paused);
      if (!ref) throw new WorkspaceError(409, "image_reference_changed");
      return ref.text;
    });
    if (imagePrompt(prompt, excerpts) !== preview) throw new WorkspaceError(409, "image_reference_changed");
    const generate = connections.imageGenerator(revision);
    const controller = new AbortController();
    this.db.prepare("INSERT INTO image_jobs(id,fingerprint,model,title,created,status) VALUES(?,?,?,?,?,'running')")
      .run(id, fingerprint, model, prompt.trim().slice(0, 120), Date.now());
    this.active = { id, controller };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
    void generate(model, preview, signal).then(png => {
      if (!controller.signal.aborted) this.db.prepare("UPDATE image_jobs SET status='completed',png=? WHERE id=?").run(png,id);
    }).catch(() => {
      if (!controller.signal.aborted) this.db.prepare("UPDATE image_jobs SET status='failed' WHERE id=?").run(id);
    }).finally(() => { if (this.active?.id === id) this.active = undefined; })
      .catch(() => console.error("이미지 작업 상태를 저장하지 못했습니다."));
  }
  stop() {
    if (!this.active) return;
    this.active.controller.abort();
    this.db.prepare("UPDATE image_jobs SET status='interrupted' WHERE id=? AND status='running'").run(this.active.id);
    this.active = undefined;
  }
}
