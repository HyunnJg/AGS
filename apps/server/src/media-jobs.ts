import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { imageModels, inMediaScope, isReferenceImage, isRetiredMediaModel, mediaInputLimit, mediaOutput, mediaOutputs, mediaPrompt, type ReferenceImage,
  type MediaSettings, type MediaJob, type MediaTask, type MediaRequest, type MediaKind, type ImageModel } from "../../../packages/contracts/src/media.ts";
import { closeSync, createReadStream, readSync } from "node:fs";
import type { ReviewEvidence, ReviewMedia } from "../../../packages/contracts/src/reviews.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { discardVideo, maxVideoBytes, openVideo, saveVideo } from "./video-files.ts";
import type { AdoptionRequest, MediaAdoption } from "../../../packages/contracts/src/media.ts";
import type { SkillPreview } from "../../../packages/contracts/src/document-skills.ts";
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
    const rows = this.db.prepare(`SELECT j.id,j.model,j.title,j.created,j.status,o.sessionId,o.sectionId,o.projectId,
      o.jobId IS NOT NULL AND (s.id IS NULL OR s.sectionId IS NOT o.sectionId OR c.projectId IS NOT o.projectId) AS detached,
      d.favorite,d.adopted,d.settings IS NOT NULL AND j.status!='running' AS hasSettings,
      CASE WHEN json_valid(d.settings) THEN json_extract(d.settings,'$.format','$.aspectRatio','$.options','$.retryOf') END AS spec
      FROM ${this.table} j LEFT JOIN media_origins o ON o.kind=? AND o.jobId=j.id
      LEFT JOIN sessions s ON s.id=o.sessionId LEFT JOIN sections c ON c.id=s.sectionId
      LEFT JOIN media_details d ON d.kind=? AND d.jobId=j.id
      ORDER BY j.rowid`).all(this.kind,this.kind) as unknown as (MediaJob & {spec:string|null;detached:number})[];
    // Acceptance order is stable even when timestamps coincide. Only earlier jobs can be parents.
    const earlier = new Map<string,MediaJob>();
    for (const {spec,detached,...row} of rows) {
      const [format,ratio,options,retryOf] = spec ? JSON.parse(spec) : [];
      const output = mediaOutput(this.kind,{model:row.model,aspectRatio:ratio ?? undefined,options:options ?? undefined});
      const job:MediaJob = { ...row, ...(output && output.format === format && {aspectRatio:output.aspectRatio,options:output.options}),
        ...(detached && {originUnavailable:true}), favorite:!!row.favorite, adopted:!!row.adopted, hasSettings:!!row.hasSettings,
        status:row.status === "running" && row.id !== this.active?.id ? "interrupted" : row.status };
      const parent = earlier.get(retryOf);
      if (parent?.hasSettings && (parent.status === "failed" || parent.status === "interrupted") &&
          !detached && !parent.originUnavailable && parent.sessionId === job.sessionId &&
          parent.sectionId === job.sectionId && parent.projectId === job.projectId) {
        parent.attempt ??= {taskId:parent.id,parent:null};
        job.attempt = {taskId:parent.attempt.taskId,parent:parent.id};
      }
      earlier.set(job.id,job);
    }
    return [...earlier.values()].reverse();
  }
  tasks(): MediaTask[] {
    // One active job per kind. Keep polling independent of the size of the result files.
    const jobs = this.db.prepare(`SELECT j.id,j.title,j.created,j.status,o.sessionId FROM ${this.table} j
      LEFT JOIN media_origins o ON o.kind=? AND o.jobId=j.id ORDER BY j.rowid DESC LIMIT 5`)
      .all(this.kind) as unknown as Omit<MediaTask,"kind">[];
    return jobs.map(job=>({...job,kind:this.kind,
      status:job.status === "running" && job.id !== this.active?.id ? "interrupted" : job.status}));
  }
  reviews(id: string) {
    return this.db.prepare(`SELECT t.id,t.model,t.provider,t.message,t.reply,t.finishReason,m.sha256
      FROM media_reviews m JOIN turns t ON t.id=m.reviewId
      WHERE m.kind=? AND m.jobId=? AND t.status='completed' ORDER BY m.rowid DESC`)
      .all(this.kind,id) as unknown as ReviewEvidence[];
  }
  adoptions(id:string) {
    return this.db.prepare(`SELECT id,skill,digest,step,sha256,reviewId,reason,remaining,created
      FROM media_adoptions WHERE kind=? AND jobId=? ORDER BY rowid DESC`)
      .all(this.kind,id) as unknown as MediaAdoption[];
  }
  recordAdoption(id:string, request:AdoptionRequest, chat:Session, skill:SkillPreview) {
    const {digest,step,sha256,reviewId}=request;
    if (skill.digest!==digest || skill.steps[step]?.destination!=="record") throw new WorkspaceError(409,"skill_changed");
    const marked=this.db.prepare("SELECT adopted FROM media_details WHERE kind=? AND jobId=?").get(this.kind,id);
    if (marked?.adopted!==1) throw new WorkspaceError(409,"adoption_changed");
    if (reviewId && !this.db.prepare(`SELECT 1 FROM media_reviews r JOIN turns t ON t.id=r.reviewId
      WHERE r.kind=? AND r.jobId=? AND r.reviewId=? AND r.sha256=? AND t.status='completed'`)
      .get(this.kind,id,reviewId,sha256)) throw new WorkspaceError(409,"adoption_changed");
    // Local verification may cover a full video. No base64 payload or model call is needed.
    this.checkedBytes(chat,{kind:this.kind,id,sha256},"adoption_changed",maxVideoBytes);
    const values=[this.kind,id,sha256,skill.name,digest,step,reviewId,request.reason.trim(),request.remaining.trim()];
    const key=createHash("sha256").update(JSON.stringify(values)).digest("hex");
    this.db.prepare(`INSERT INTO media_adoptions(id,kind,jobId,sha256,skill,digest,step,reviewId,reason,remaining,created)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(key,...values,Date.now());
    return this.adoptions(id);
  }
  // Keep scope, byte verification and request reservation in the same synchronous turn.
  checkedInput(chat: Session, media: ReviewMedia, errorCode: "review_media_unavailable" | "media_image_unavailable") {
    const bytes=this.checkedBytes(chat,media,errorCode,mediaInputLimit);
    return {mimeType:this.kind==="image" ? "image/png" as const : "video/mp4" as const, data:bytes.toString("base64")};
  }
  private checkedBytes(chat:Session,media:ReviewMedia,errorCode:string,limit:number) {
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
        if (typeof size !== "number" || size > limit) throw new Error();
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
    if (!bytes.length || bytes.length > limit || createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new WorkspaceError(409,errorCode);
    return bytes;
  }
  settings(id: string): MediaSettings {
    const raw = this.db.prepare(`SELECT d.settings FROM media_details d JOIN ${this.table} j ON j.id=d.jobId
      WHERE d.kind=? AND d.jobId=? AND j.status IN ('completed','failed','interrupted')`).get(this.kind,id)?.settings;
    if (typeof raw !== "string") throw new WorkspaceError(404,"media_settings_unavailable");
    const {model,format,aspectRatio,options,prompt,references,referenceImage} = JSON.parse(raw);
    const output = mediaOutput(this.kind,{model,aspectRatio,options});
    if (!output || ((aspectRatio !== undefined || options !== undefined) && output.format !== format))
      throw new WorkspaceError(409,"media_settings_unavailable");
    if (referenceImage !== undefined && !isReferenceImage(referenceImage))
      throw new WorkspaceError(409,"media_image_unavailable");
    return {model,format,prompt,references,...(aspectRatio && {aspectRatio}),...(options && {options:output.options}),
      ...(referenceImage && {referenceImage})};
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
  private checkRetry(id:string, request:MediaRequest) {
    // A deleted conversation leaves an origin row with a null session. It cannot become a standalone retry.
    const eligible = this.db.prepare(`SELECT j.model FROM ${this.table} j
      LEFT JOIN media_origins o ON o.kind=? AND o.jobId=j.id
      LEFT JOIN sessions s ON s.id=o.sessionId
      LEFT JOIN sections c ON c.id=s.sectionId
      WHERE j.id=? AND j.status IN ('failed','interrupted')
      AND ((o.jobId IS NULL AND ?='') OR (s.id=? AND s.sectionId IS o.sectionId AND c.projectId IS o.projectId))`)
      .get(this.kind,id,request.session,request.session);
    if (!eligible) throw new WorkspaceError(409,"media_retry_changed");
    const saved = this.settings(id);
    const output = mediaOutput(this.kind,request);
    const previous = mediaOutput(this.kind,saved);
    const modelMatches = isRetiredMediaModel(this.kind,saved.model)
      ? request.replacesModel === saved.model && imageModels.some(model=>model === request.model)
      : request.replacesModel === undefined && request.model === saved.model;
    if (!output || !previous || output.aspectRatio !== previous.aspectRatio || output.key !== previous.key || saved.format !== output.format ||
        eligible.model !== saved.model || !modelMatches || request.prompt !== saved.prompt ||
        JSON.stringify(request.references) !== JSON.stringify(saved.references) ||
        request.approvedImage?.id !== saved.referenceImage?.id || request.approvedImage?.sha256 !== saved.referenceImage?.sha256)
      throw new WorkspaceError(409,"media_retry_changed");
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
    const output = mediaOutput(this.kind,request);
    if (!output) throw new WorkspaceError(400,`invalid_${this.kind}_request`);
    // Omitted and explicit defaults must still match requests accepted before ratio selection.
    const parts = [model, revision, prompt, session, references, preview];
    if (approvedImage) parts.push(approvedImage.id,approvedImage.sha256);
    if (request.approvedRetryOf) parts.push(request.approvedRetryOf);
    if (request.replacesModel) parts.push(`replacesModel=${request.replacesModel}`);
    if (output.aspectRatio !== mediaOutputs[this.kind][0].aspectRatio) parts.push(`aspectRatio=${output.aspectRatio}`);
    if (output.key) parts.push(output.key);
    const fingerprint = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const isVideo = this.table === "video_jobs";
    const existing = this.db.prepare(`SELECT fingerprint FROM ${this.table} WHERE id=?`).get(id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new WorkspaceError(409, isVideo ? "video_request_changed" : "image_request_changed");
      return;
    }
    if (this.active) throw new WorkspaceError(409, isVideo ? "video_busy" : "image_busy");
    if (request.approvedRetryOf) this.checkRetry(request.approvedRetryOf,request);
    const excerpts = references.map(refId => {
      const ref = refs.find(item => item.id === refId && !item.paused);
      if (!ref) throw new WorkspaceError(409, isVideo ? "video_reference_changed" : "image_reference_changed");
      return ref.text;
    });
    if (mediaPrompt(prompt, excerpts) !== preview) throw new WorkspaceError(409, isVideo ? "video_reference_changed" : "image_reference_changed");
    const png = approvedImage && resolveImage(approvedImage);
    let run: (signal: AbortSignal) => Promise<number | string>;
    if ("size" in output) {
      const generate = connections.imageGenerator(revision,output.size,output.options.quality);
      run = signal => generate(model as ImageModel, preview, signal, png);
    } else {
      const generate = connections.videoGenerator(revision,output.aspectRatio,output.options);
      run = async signal => saveVideo(this.directory, id, await generate(preview, signal, png), signal);
    }
    const controller = new AbortController();
    // Snapshot membership at acceptance. Later moves and duplicate requests must not relabel this job.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`INSERT INTO ${this.table}(id,fingerprint,model,title,created,status) VALUES(?,?,?,?,?,'running')`)
        .run(id, fingerprint, model, prompt.trim().slice(0, 120), Date.now());
      // Capture retry inputs atomically. Never store the assembled preview, file bytes or approval.
      const settings:MediaSettings & {retryOf?:string} = {model,prompt,references,format:output.format,aspectRatio:request.aspectRatio,
        options:request.options && output.options,referenceImage:approvedImage,
        ...(request.approvedRetryOf && {retryOf:request.approvedRetryOf})};
      this.db.prepare("INSERT INTO media_details(kind,jobId,settings) VALUES(?,?,?)").run(this.kind,id,JSON.stringify(settings));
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
      if (!controller.signal.aborted) this.db.prepare(`UPDATE ${this.table} SET status='completed',${isVideo ? "bytes" : "png"}=?
        WHERE id=? AND status='running'`).run(result,id);
    }).catch(() => {
      if (isVideo) discardVideo(this.directory,id);
      if (!controller.signal.aborted) this.db.prepare(`UPDATE ${this.table} SET status='failed' WHERE id=?`).run(id);
    }).finally(() => { if (this.active?.id === id) this.active = undefined; })
      .catch(() => console.error("미디어 작업 상태를 저장하지 못했습니다."));
  }
  stop(id?: string) {
    if (id && this.active?.id !== id) throw new WorkspaceError(409, `${this.kind}_not_running`);
    if (!this.active) return;
    this.active.controller.abort();
    this.db.prepare(`UPDATE ${this.table} SET status='interrupted' WHERE id=? AND status='running'`).run(this.active.id);
    this.active = undefined;
  }
}
