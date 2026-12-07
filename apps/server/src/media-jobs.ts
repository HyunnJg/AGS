import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { mediaPrompt, type MediaJob, type MediaRequest, type MediaKind, type ImageModel } from "../../../packages/contracts/src/media.ts";
import { createReadStream } from "node:fs";
import { discardVideo, openVideo, saveVideo } from "./video-files.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import type { Connections } from "./connections.ts";
import { WorkspaceError } from "./workspace-files.ts";

export class MediaJobs {
  private active: { id: string; controller: AbortController } | undefined;
  private readonly db: DatabaseSync;
  private readonly table: "image_jobs" | "video_jobs";
  private readonly directory: string;
  constructor(db: DatabaseSync, kind: MediaKind, directory: string) {
    this.db = db;
    this.table = kind === "image" ? "image_jobs" : "video_jobs";
    this.directory = directory;
  }

  list(): MediaJob[] {
    // If a terminal write failed (for example, disk full), do not keep reporting a live request.
    return (this.db.prepare(`SELECT id,model,title,created,status FROM ${this.table} ORDER BY rowid DESC`).all() as unknown as MediaJob[])
      .map(job => job.status === "running" && job.id !== this.active?.id ? { ...job, status: "interrupted" } : job);
  }
  result(id: string) {
    const png = this.db.prepare("SELECT png FROM image_jobs WHERE id=? AND status='completed'").get(id)?.png;
    if (typeof png !== "string") throw new WorkspaceError(404, "image_unavailable");
    return Buffer.from(png, "base64");
  }
  videoResult(id: string) {
    const size = this.db.prepare("SELECT bytes FROM video_jobs WHERE id=? AND status='completed'").get(id)?.bytes;
    try {
      if (typeof size !== "number") throw new Error("missing_video");
      return { size, stream: createReadStream("", { fd: openVideo(this.directory,id,size) }) };
    } catch { throw new WorkspaceError(404, "video_unavailable"); }
  }
  start(request: MediaRequest, refs: FileReference[], connections: Connections, timeout: number) {
    const { id, model, revision, prompt, session, references, preview } = request;
    const fingerprint = createHash("sha256").update(JSON.stringify([model, revision, prompt, session, references, preview])).digest("hex");
    const isVideo = this.table === "video_jobs";
    const existing = this.db.prepare(`SELECT fingerprint FROM ${this.table} WHERE id=?`).get(id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new WorkspaceError(409, isVideo ? "video_request_changed" : "image_request_changed");
      return;
    }
    if (this.active) throw new WorkspaceError(409, isVideo ? "video_busy" : "image_busy");
    const excerpts = references.map(refId => {
      const ref = refs.find(item => item.id === refId && !item.paused);
      if (!ref) throw new WorkspaceError(409, isVideo ? "video_reference_changed" : "image_reference_changed");
      return ref.text;
    });
    if (mediaPrompt(prompt, excerpts) !== preview) throw new WorkspaceError(409, isVideo ? "video_reference_changed" : "image_reference_changed");
    let run: (signal: AbortSignal) => Promise<number | string>;
    if (isVideo) {
      const generate = connections.videoGenerator(revision);
      run = async signal => saveVideo(this.directory, id, await generate(preview, signal), signal);
    } else {
      const generate = connections.imageGenerator(revision);
      run = signal => generate(model as ImageModel, preview, signal);
    }
    const controller = new AbortController();
    this.db.prepare(`INSERT INTO ${this.table}(id,fingerprint,model,title,created,status) VALUES(?,?,?,?,?,'running')`)
      .run(id, fingerprint, model, prompt.trim().slice(0, 120), Date.now());
    this.active = { id, controller };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
    void run(signal).then(result => {
      if (!controller.signal.aborted) this.db.prepare(`UPDATE ${this.table} SET status='completed',${isVideo ? "bytes" : "png"}=? WHERE id=?`).run(result,id);
    }).catch(() => {
      if (isVideo) discardVideo(this.directory,id);
      if (!controller.signal.aborted) this.db.prepare(`UPDATE ${this.table} SET status='failed' WHERE id=?`).run(id);
    }).finally(() => { if (this.active?.id === id) this.active = undefined; })
      .catch(() => console.error("미디어 작업 상태를 저장하지 못했습니다."));
  }
  stop(id?: string) {
    if (id && this.active?.id !== id) throw new WorkspaceError(409, "video_not_running");
    if (!this.active) return;
    this.active.controller.abort();
    this.db.prepare(`UPDATE ${this.table} SET status='interrupted' WHERE id=? AND status='running'`).run(this.active.id);
    this.active = undefined;
  }
}
