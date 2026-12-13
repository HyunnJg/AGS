import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inMediaScope, isReferenceImage, mediaInputLimit, mediaFormats, mediaPrompt, type ReferenceImage,
  type MediaSettings, type MediaJob, type MediaRequest, type MediaKind, type ImageModel } from "../../../packages/contracts/src/media.ts";
import { closeSync, createReadStream, readSync } from "node:fs";
import type { ReviewEvidence, ReviewMedia } from "../../../packages/contracts/src/reviews.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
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
  reviews(id: string) {
    return this.db.prepare(`SELECT t.id,t.model,t.provider,t.message,t.reply,t.finishReason,m.sha256
      FROM media_reviews m JOIN turns t ON t.id=m.reviewId
      WHERE m.kind=? AND m.jobId=? AND t.status='completed' ORDER BY m.rowid DESC`)
      .all(this.kind,id) as unknown as ReviewEvidence[];
  }
  // Keep scope, byte verification and request reservation in the same synchronous turn.
  checkedInput(chat: Session, media: ReviewMedia, errorCode: "review_media_unavailable" | "media_image_unavailable") {
    const {id,sha256} = media;
    const origin = this.db.prepare("SELECT sessionId,sectionId FROM media_origins WHERE kind=? AND jobId=?")
      .get(this.kind,id) as unknown as Pick<MediaJob,"sessionId"|"sectionId"> | undefined;
    if (media.kind !== this.kind || !origin || !inMediaScope(origin,chat)) throw new WorkspaceError(409,errorCode);
    const image = this.kind === "image";
    let bytes: Buffer;
    try {
      if (image) bytes = this.result(id);
      else {
        const size = this.db.prepare("SELECT bytes FROM video_jobs WHERE id=? AND status='completed'").get(id)?.bytes;
        if (typeof size !== "number" || size > mediaInputLimit) throw new Error();
        const fd = openVideo(this.directory,id,size);
        try {
          bytes = Buffer.alloc(size);
          for (let offset=0; offset<size;) {
            const n = readSync(fd,bytes,offset,size-offset,offset);
            if (!n) throw new Error();
            offset += n;
          }
        } finally { closeSync(fd); }
      }
    } catch { throw new WorkspaceError(409,errorCode); }
    if (!bytes.length || bytes.length > mediaInputLimit || createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new WorkspaceError(409,errorCode);
    return {mimeType:image ? "image/png" as const : "video/mp4" as const, data:bytes.toString("base64")};
  }
  settings(id: string): MediaSettings {
    const raw = this.db.prepare(`SELECT d.settings FROM media_details d JOIN ${this.table} j ON j.id=d.jobId
      WHERE d.kind=? AND d.jobId=? AND j.status='completed'`).get(this.kind,id)?.settings;
    if (typeof raw !== "string") throw new WorkspaceError(404,"media_settings_unavailable");
    const {model,format,prompt,references,referenceImage} = JSON.parse(raw);
    if (referenceImage !== undefined && !isReferenceImage(referenceImage))
      throw new WorkspaceError(409,"media_image_unavailable");
    return {model,format,prompt,references,...(referenceImage && {referenceImage})};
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
  start(request: MediaRequest, refs: FileReference[], connections: Connections, timeout: number,
    resolveImage: (image:ReferenceImage) => string) {
    const { id, model, revision, prompt, session, references, preview, approvedImage } = request;
    // Preserve fingerprints for earlier text-only requests.
    const parts = [model, revision, prompt, session, references, preview];
    if (approvedImage) parts.push(approvedImage.id,approvedImage.sha256);
    const fingerprint = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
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
    const png = approvedImage && resolveImage(approvedImage);
    let run: (signal: AbortSignal) => Promise<number | string>;
    if (isVideo) {
      const generate = connections.videoGenerator(revision);
      run = async signal => saveVideo(this.directory, id, await generate(preview, signal, png), signal);
    } else {
      const generate = connections.imageGenerator(revision);
      run = signal => generate(model as ImageModel, preview, signal, png);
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
      if (!controller.signal.aborted) this.complete(id,result,{model,prompt,references,format:mediaFormats[this.kind],
        referenceImage:approvedImage});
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
