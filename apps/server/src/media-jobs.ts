import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { mediaFormats, mediaPrompt, type MediaSettings, type MediaJob, type MediaRequest, type MediaKind, type ImageModel } from "../../../packages/contracts/src/media.ts";
import { createReadStream } from "node:fs";
import { discardVideo, openVideo, saveVideo } from "./video-files.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import type { Connections } from "./connections.ts";
import { WorkspaceError } from "./workspace-files.ts";

export class MediaJobs {
  private active: { id: string; controller: AbortController } | undefined;
  private readonly db: DatabaseSync;
  private readonly kind: MediaKind;
  private readonly table: "image_jobs" | "video_jobs";
  private readonly directory: string;
  constructor(db: DatabaseSync, kind: MediaKind, directory: string) {
    this.db = db;
    this.kind = kind;
    this.table = kind === "image" ? "image_jobs" : "video_jobs";
    this.directory = directory;
  }

  list(): MediaJob[] {
    // If a terminal write failed (for example, disk full), do not keep reporting a live request.
    return (this.db.prepare(`SELECT j.id,j.model,j.title,j.created,j.status,o.sessionId,o.sectionId,o.projectId,
      d.favorite,d.adopted,d.settings IS NOT NULL AS hasSettings
      FROM ${this.table} j LEFT JOIN media_origins o ON o.kind=? AND o.jobId=j.id
      LEFT JOIN media_details d ON d.kind=? AND d.jobId=j.id
      ORDER BY j.rowid DESC`).all(this.kind,this.kind) as unknown as MediaJob[])
      .map(job => ({ ...job, favorite:!!job.favorite, adopted:!!job.adopted, hasSettings:!!job.hasSettings,
        status:job.status === "running" && job.id !== this.active?.id ? "interrupted" : job.status }));
  }
  settings(id: string): MediaSettings {
    const raw = this.db.prepare(`SELECT d.settings FROM media_details d JOIN ${this.table} j ON j.id=d.jobId
      WHERE d.kind=? AND d.jobId=? AND j.status='completed'`).get(this.kind,id)?.settings;
    if (typeof raw !== "string") throw new WorkspaceError(404,"media_settings_unavailable");
    const {model,format,prompt,references} = JSON.parse(raw);
    return {model,format,prompt,references};
  }
  select(id: string, input: unknown) {
    if (!input || typeof input !== "object" || Object.keys(input).length !== 1)
      throw new WorkspaceError(400,"invalid_media_selection");
    const [key,value] = Object.entries(input)[0] ?? [];
    if ((key !== "favorite" && key !== "adopted") || typeof value !== "boolean")
      throw new WorkspaceError(400,"invalid_media_selection");
    // A single field per edit keeps independent changes made in another window.
    const row = this.db.prepare(`INSERT INTO media_details(kind,jobId,${key})
      SELECT ?,id,? FROM ${this.table} WHERE id=? AND status='completed'
      ON CONFLICT(kind,jobId) DO UPDATE SET ${key}=excluded.${key}
      RETURNING favorite,adopted`).get(this.kind,Number(value),id);
    if (!row) throw new WorkspaceError(404,"media_unavailable");
    return {favorite:!!row.favorite,adopted:!!row.adopted};
  }
  private complete(id: string, result: number | string, settings: MediaSettings) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`UPDATE ${this.table} SET status='completed',${this.kind === "video" ? "bytes" : "png"}=? WHERE id=?`).run(result,id);
      this.db.prepare("INSERT INTO media_details(kind,jobId,settings) VALUES(?,?,?)").run(this.kind,id,JSON.stringify(settings));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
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
    // Snapshot membership at acceptance. Later moves and duplicate requests must not relabel this job.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`INSERT INTO ${this.table}(id,fingerprint,model,title,created,status) VALUES(?,?,?,?,?,'running')`)
        .run(id, fingerprint, model, prompt.trim().slice(0, 120), Date.now());
      if (session) {
        const added = this.db.prepare(`INSERT INTO media_origins(kind,jobId,sessionId,sectionId,projectId)
          SELECT ?,?,s.id,s.sectionId,c.projectId FROM sessions s
          LEFT JOIN sections c ON c.id=s.sectionId WHERE s.id=?`).run(this.kind,id,session);
        if (!added.changes) throw new WorkspaceError(404,"unknown_session");
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.active = { id, controller };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
    void run(signal).then(result => {
      // Retain the typed prompt only for completed results, never the assembled preview or credentials.
      if (!controller.signal.aborted) this.complete(id,result,{model,prompt,references,format:mediaFormats[this.kind]});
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
