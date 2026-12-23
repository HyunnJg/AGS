import { CallCapture } from "../../../packages/providers/src/capture.ts";
import { recordMonthlyUsage, readMonthlyUsage } from "./monthly-usage.ts";
import { CallLogRedactor } from "../../../packages/providers/src/call-log-redactor.ts";
import type { CallKind, CallLog, CallSummary } from "../../../packages/contracts/src/calls.ts";
import type { ArrivedReview, Review, ReviewHistoryItem } from "../../../packages/contracts/src/reviews.ts";
import { maxReferences, type FileReference } from "../../../packages/contracts/src/workspace.ts";
import type { FileActivity, FileAction, WorkspaceRead } from "../../../packages/contracts/src/workspace.ts";
import { canBookmark, maxProjectShortcuts, type ProjectLocation, type ProjectShortcuts, type RecentRoot,
  type FolderTarget, type Section, type WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { webLinkInput, type WebLink, type WebLinkInput } from "../../../packages/contracts/src/web-links.ts";
import { WorkspaceError, sourceRootKey, type RegisteredRoot } from "./workspace-files.ts";
import type { DisplaySettings, DisplayRule } from "../../../packages/contracts/src/display.ts";
import {
  defaultOrder,
  emptySources,
  type Block,
  type ContextBudget,
  type HistoryPlan,
  type SessionSources,
  type PromptSettings,
  type ResponseLanguage,
  isResponseLanguage,
} from "../../../packages/contracts/src/context.ts";
import { defaultLimits, type ContextLimits } from "../../../packages/contracts/src/context.ts";
import { messageCost } from "./context.ts";
import { createHash, randomUUID } from "node:crypto";
import { setImmediate as yieldToServer } from "node:timers/promises";
import { discardVideo } from "./video-files.ts";
import { MediaJobs } from "./media-jobs.ts";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DeveloperKeys } from "./developer-keys.ts";
import type { ModelSelection } from "../../../packages/contracts/src/providers.ts";
import type { CompletionRecord } from "../../../packages/contracts/src/checkpoints.ts";
import { maxTurnSearchResults, type ProjectChatPreset, type TurnSearchHit, type TurnSearchResponse } from "../../../packages/contracts/src/sessions.ts";
import { defaultSessionTitle, isBuiltinPreset, normalizePresetText, type CustomPresetSummary, type CustomPreset, type CustomPresetId, type Preset, type Session, type Turn } from "../../../packages/contracts/src/sessions.ts";

import type { HandoffItem, HandoffNote } from "../../../packages/contracts/src/handoff.ts";
import { WorkflowHistory } from "./workflow-history.ts";
import { GitHubAccess } from "./github-access.ts";
import { activePrStates, PrReviews } from "./pr-reviews.ts";
export const sessionSchemaVersion = 34;

export function recoverCheckpointTimes(db: DatabaseSync) {
  db.exec(`UPDATE checkpoints SET savedAt=(SELECT MIN(a.time) FROM file_activity a
    JOIN sections s ON s.projectId=a.project WHERE s.id=checkpoints.sectionId
    AND a.path=checkpoints.path AND a.action='create' AND a.error IS NULL)
    WHERE saved=1 AND savedAt IS NULL`);
}

// Before v9, an untouched session stored its placeholder as a real title.
export function migrateUntitledSessions(db: DatabaseSync) {
  db.prepare("UPDATE sessions SET title='' WHERE title=? AND NOT EXISTS (SELECT 1 FROM turns WHERE session_id=sessions.id)")
    .run(defaultSessionTitle);
}

export function migrateCheckpointSections(db: DatabaseSync) {
  db.exec("UPDATE checkpoints SET sectionId=(SELECT sectionId FROM sessions WHERE id=checkpoints.session)");
}

// A local tool preview may contain arbitrary document text. Keep it local when a later
// chat or checkpoint uses an external provider; the user can explicitly attach the source.
const hasWorkspaceRead = "EXISTS(SELECT 1 FROM turn_workspace_reads r WHERE r.turn=turns.id)";
const historyReply = `CASE WHEN ${hasWorkspaceRead}
  THEN '로컬 작업 폴더 조회 결과는 대화 화면에 보관했습니다.' ELSE reply END`;
const pendingCheckpointTurns = `FROM turns WHERE session_id=? AND status='completed'
  AND rowid > COALESCE((SELECT MAX(t.rowid) FROM turns t
  JOIN checkpoints c ON c.last=t.id WHERE c.session=? AND c.saved=1),0)`;
const displayedTitle = `COALESCE(NULLIF(sessions.title,''),'${defaultSessionTitle}')`;
// SQLite counts text positions in Unicode code points and returns only the selected excerpts.
function checkpointExcerpt(column: "message" | "reply") {
  const limit = 3000;
  const gap = "\n[중간 생략]\n";
  const head = Math.floor((limit - gap.length) / 2);
  const tail = limit - gap.length - head;
  return `CASE WHEN length(${column}) > ${limit}
    THEN substr(${column},1,${head}) || '${gap}' || substr(${column},-${tail})
    ELSE substr(${column},1,${limit}) END`;
}
const sessionQuery = `SELECT sessions.id,${displayedTitle} AS title,preset,provider,model,sectionId,sectionRevision, projects.name || ' / ' || sections.name AS sectionLabel,
  projects.id AS projectId, projects.name AS projectName, sections.name AS sectionName,
  EXISTS(SELECT 1 FROM archived_sessions WHERE session_id=sessions.id) AS archived
  FROM sessions LEFT JOIN sections ON sessions.sectionId=sections.id
  LEFT JOIN projects ON sections.projectId=projects.id`;

function sessionFromRow(row: Record<string, unknown>): Session {
  return { ...row, archived: Boolean(row.archived) } as unknown as Session;
}

export class SessionStore {
  readonly workflowHistory:WorkflowHistory;
  readonly images: MediaJobs;
  readonly videos: MediaJobs;
  private db: DatabaseSync;
  private readonly rootRegistrations = new Map<string, string>();
  private deleteConfirmations = new Map<string, { token: string; snapshot: string }>();
  protectCall?: (target: Pick<CallLogRedactor, "protect">) => void;

  readonly developerKeys: DeveloperKeys;
  readonly github: GitHubAccess;
  readonly prReviews: PrReviews;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.workflowHistory = new WorkflowHistory(this.db);
    this.images = new MediaJobs(this.db,"image",dirname(path));
    this.videos = new MediaJobs(this.db,"video",dirname(path));
    this.developerKeys = new DeveloperKeys(this.db);
    this.github = new GitHubAccess(this.db);
    this.prReviews = new PrReviews(this.db);
    try {
      // A second server must not mark the first server's live turns as interrupted.
      this.db.exec(`
        PRAGMA locking_mode=EXCLUSIVE;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL;
        PRAGMA foreign_keys=ON;
        BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY, title TEXT NOT NULL, preset TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,root TEXT,identity TEXT);
        CREATE TABLE IF NOT EXISTS file_references(
          id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), project TEXT NOT NULL REFERENCES projects(id),
          path TEXT NOT NULL, version TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, text TEXT NOT NULL,
          UNIQUE(session,project,path,version,start,end)
        );
        CREATE TABLE IF NOT EXISTS file_activity(
          id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), time INTEGER NOT NULL,
          action TEXT NOT NULL, path TEXT, start INTEGER, end INTEGER, error TEXT
        );
        CREATE INDEX IF NOT EXISTS activity_by_project ON file_activity(project,id);
        CREATE TRIGGER IF NOT EXISTS trim_file_activity AFTER INSERT ON file_activity BEGIN
          DELETE FROM file_activity WHERE project=NEW.project AND id <= (
            SELECT id FROM file_activity WHERE project=NEW.project ORDER BY id DESC LIMIT 1 OFFSET 100
          );
        END;
        CREATE TABLE IF NOT EXISTS sections(id TEXT PRIMARY KEY,projectId TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS section_state_source(section TEXT PRIMARY KEY REFERENCES sections(id),
          key TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS memory_settings(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
        INSERT OR IGNORE INTO memory_settings VALUES(1,1);
        CREATE TRIGGER IF NOT EXISTS clear_state_sources AFTER UPDATE OF root,identity ON projects
        WHEN OLD.root IS NOT NEW.root OR OLD.identity IS NOT NEW.identity BEGIN
          DELETE FROM section_state_source WHERE section IN (SELECT id FROM sections WHERE projectId=NEW.id);
        END;
        CREATE TABLE IF NOT EXISTS knowledge_setting(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
        INSERT OR IGNORE INTO knowledge_setting VALUES(1,1);
        CREATE TABLE IF NOT EXISTS checkpoint_setting(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL);
        INSERT OR IGNORE INTO checkpoint_setting VALUES(1,1);
        CREATE TABLE IF NOT EXISTS checkpoints(
          session TEXT NOT NULL REFERENCES sessions(id), first TEXT NOT NULL REFERENCES turns(id),
          last TEXT NOT NULL REFERENCES turns(id), path TEXT NOT NULL UNIQUE, version TEXT NOT NULL,
          saved INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(session,first)
        );
        CREATE TABLE IF NOT EXISTS turns (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
          message TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
          preset TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS call_log(id TEXT PRIMARY KEY, summary TEXT NOT NULL, detail TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS trim_call_log AFTER INSERT ON call_log BEGIN
          DELETE FROM call_log WHERE rowid <= (SELECT rowid FROM call_log ORDER BY rowid DESC LIMIT 1 OFFSET 100);
        END;
        CREATE TABLE IF NOT EXISTS call_log_setting(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL);
        INSERT OR IGNORE INTO call_log_setting VALUES(1,1);
        CREATE TABLE IF NOT EXISTS collaboration_setting(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
        INSERT OR IGNORE INTO collaboration_setting VALUES(1,0);
        CREATE TABLE IF NOT EXISTS reviews(
          id TEXT PRIMARY KEY REFERENCES turns(id), requester TEXT NOT NULL REFERENCES sessions(id)
        );
        CREATE INDEX IF NOT EXISTS reviews_by_requester ON reviews(requester);
        CREATE TABLE IF NOT EXISTS context_limits (session_id TEXT PRIMARY KEY REFERENCES sessions(id), turns INTEGER NOT NULL, inputBudget INTEGER, outputBudget INTEGER);
        CREATE TABLE IF NOT EXISTS shared_prompt (id INTEGER PRIMARY KEY CHECK(id=1), prompt TEXT NOT NULL);
        INSERT OR IGNORE INTO shared_prompt(id,prompt) VALUES(1,'');
        CREATE TABLE IF NOT EXISTS prompt_layout(id INTEGER PRIMARY KEY CHECK(id=1),block_order TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS display_settings (id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,rules TEXT NOT NULL);
        INSERT OR IGNORE INTO display_settings VALUES(1,0,'[]');
        CREATE TABLE IF NOT EXISTS session_sources(session_id TEXT PRIMARY KEY REFERENCES sessions(id),memory TEXT NOT NULL,retrieval TEXT NOT NULL,revision INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS favorite_models (provider TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(provider,model));
        CREATE INDEX IF NOT EXISTS turns_by_session ON turns(session_id);
        CREATE UNIQUE INDEX IF NOT EXISTS one_active_turn ON turns(session_id) WHERE status='streaming';
        UPDATE turns SET status='interrupted' WHERE status='streaming';
      `);
      // The first release stored only mock turns. Upgrade both tables in the same transaction.
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 0) {
        for (const table of ["sessions", "turns"]) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN provider TEXT NOT NULL DEFAULT 'mock';
            ALTER TABLE ${table} ADD COLUMN model TEXT NOT NULL DEFAULT '';`);
        }
        this.db.exec("PRAGMA user_version=1");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 1) {
        this.db.exec(
          "ALTER TABLE sessions ADD COLUMN sectionId TEXT REFERENCES sections(id); PRAGMA user_version=2",
        );
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 2) {
        this.db.exec(
          "ALTER TABLE projects ADD COLUMN writeGrant TEXT; ALTER TABLE file_activity ADD COLUMN backup TEXT; PRAGMA user_version=3",
        );
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 3) {
        this.db.exec("ALTER TABLE file_references ADD COLUMN kind TEXT NOT NULL DEFAULT 'file'; PRAGMA user_version=4");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 4) {
        this.db.exec("ALTER TABLE reviews ADD COLUMN selectionKey TEXT; PRAGMA user_version=5");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 5) {
        this.db.exec("ALTER TABLE shared_prompt ADD COLUMN responseLanguage TEXT NOT NULL DEFAULT 'auto'; PRAGMA user_version=6");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 6) {
        this.db.exec("CREATE TABLE custom_presets (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, instructions TEXT NOT NULL); PRAGMA user_version=7");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 7) {
        this.db.exec("ALTER TABLE custom_presets ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)); PRAGMA user_version=8");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 8) {
        migrateUntitledSessions(this.db);
        this.db.exec("PRAGMA user_version=9");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 9) {
        this.db.exec("CREATE TABLE IF NOT EXISTS archived_sessions(session_id TEXT PRIMARY KEY REFERENCES sessions(id)); PRAGMA user_version=10");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 10) {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN sectionRevision INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE checkpoints ADD COLUMN sectionId TEXT REFERENCES sections(id);
          DROP TRIGGER IF EXISTS clear_checkpoints;
          CREATE TRIGGER clear_checkpoints AFTER UPDATE OF root,identity ON projects
          WHEN OLD.root IS NOT NEW.root OR OLD.identity IS NOT NEW.identity BEGIN
            DELETE FROM checkpoints WHERE sectionId IN (SELECT id FROM sections WHERE projectId=NEW.id);
          END;`);
        migrateCheckpointSections(this.db);
        this.db.exec("PRAGMA user_version=11");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 11) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS turn_workspace_reads(
          turn TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, sequence INTEGER NOT NULL, detail TEXT NOT NULL,
          PRIMARY KEY(turn,sequence)); PRAGMA user_version=12`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 12) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS monthly_usage(
          month TEXT NOT NULL, project TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, kind TEXT NOT NULL,
          calls INTEGER NOT NULL, tokens TEXT NOT NULL, PRIMARY KEY(month,project,provider,model,kind));
          PRAGMA user_version=13`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 13) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS project_chat_presets(id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
          name TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, preset TEXT NOT NULL, UNIQUE(project,name));
          PRAGMA user_version=14`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 14) {
        this.db.exec("ALTER TABLE turns ADD COLUMN finishReason TEXT CHECK (finishReason='output_limit'); PRAGMA user_version=15");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 15) {
        this.db.exec("ALTER TABLE checkpoints ADD COLUMN savedAt INTEGER");
        recoverCheckpointTimes(this.db);
        this.db.exec("PRAGMA user_version=16");
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 16) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS developer_keys(id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL, session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, createdAt INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS developer_key_refs(keyId TEXT NOT NULL REFERENCES developer_keys(id) ON DELETE CASCADE,
          ref TEXT NOT NULL REFERENCES file_references(id) ON DELETE CASCADE, PRIMARY KEY(keyId,ref));
          PRAGMA user_version=17`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 17) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS handoff_notes(session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
          revision INTEGER NOT NULL, items TEXT NOT NULL); PRAGMA user_version=18`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 18) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS image_jobs(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, model TEXT NOT NULL,
          title TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, png TEXT); PRAGMA user_version=19`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 19) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS video_jobs(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, model TEXT NOT NULL,
          title TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, bytes INTEGER); PRAGMA user_version=20`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 20) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS workflow_history(id TEXT PRIMARY KEY,plugin TEXT NOT NULL,digest TEXT NOT NULL,
          parent TEXT UNIQUE,started INTEGER NOT NULL,updated INTEGER NOT NULL,status TEXT NOT NULL,stepIndex INTEGER NOT NULL,
          snapshot TEXT NOT NULL,revision INTEGER NOT NULL,blocked INTEGER NOT NULL DEFAULT 0);
          CREATE INDEX IF NOT EXISTS workflow_by_plugin ON workflow_history(plugin,digest);
          CREATE TRIGGER IF NOT EXISTS trim_workflow_history AFTER INSERT ON workflow_history BEGIN
            DELETE FROM workflow_history WHERE plugin=NEW.plugin AND rowid <=
              (SELECT rowid FROM workflow_history WHERE plugin=NEW.plugin ORDER BY rowid DESC LIMIT 1 OFFSET 100);
          END;
          PRAGMA user_version=21`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 21) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS section_completions(
          checkpoint TEXT NOT NULL REFERENCES checkpoints(path) ON DELETE CASCADE,
          text TEXT NOT NULL,path TEXT NOT NULL,version TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,excerpt TEXT NOT NULL,
          UNIQUE(checkpoint,text,path,version,start,end)); PRAGMA user_version=22`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 22) {
        this.db.exec(`ALTER TABLE reviews ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 1 CHECK(acknowledged IN (0,1));
          CREATE INDEX unacknowledged_reviews ON reviews(id) WHERE acknowledged=0; PRAGMA user_version=23`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 23) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS section_web_links(
          id TEXT PRIMARY KEY, section TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
          name TEXT NOT NULL, url TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
          CREATE INDEX IF NOT EXISTS web_links_by_section ON section_web_links(section);
          PRAGMA user_version=24`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 24) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS github_link_access(
          link TEXT PRIMARY KEY REFERENCES section_web_links(id) ON DELETE CASCADE,
          encrypted TEXT, rejected INTEGER NOT NULL DEFAULT 0);
          CREATE TRIGGER IF NOT EXISTS detach_github_access AFTER UPDATE OF url ON section_web_links
          WHEN NEW.url <> OLD.url BEGIN
            UPDATE github_link_access SET encrypted=NULL,rejected=0 WHERE link=OLD.id;
          END;
          PRAGMA user_version=25`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 25) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS github_cli_accounts(
          link TEXT PRIMARY KEY REFERENCES github_link_access(link) ON DELETE CASCADE,
          account INTEGER NOT NULL, login TEXT NOT NULL);
          CREATE TRIGGER IF NOT EXISTS detach_github_cli AFTER UPDATE OF url ON section_web_links
          WHEN NEW.url <> OLD.url BEGIN
            DELETE FROM github_cli_accounts WHERE link=OLD.id;
          END;
          PRAGMA user_version=26`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 26) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS project_locations(
          project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK(kind IN ('file','folder','recent')),
          path TEXT NOT NULL, PRIMARY KEY(project,kind,path));
          CREATE TRIGGER IF NOT EXISTS clear_project_locations AFTER UPDATE OF root,identity ON projects
          WHEN NEW.root IS NOT OLD.root OR NEW.identity IS NOT OLD.identity BEGIN
            DELETE FROM project_locations WHERE project=NEW.id;
          END;
          PRAGMA user_version=27`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 27) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS media_origins(
          kind TEXT NOT NULL CHECK(kind IN ('image','video')), jobId TEXT NOT NULL,
          sessionId TEXT REFERENCES sessions(id) ON DELETE SET NULL,
          sectionId TEXT REFERENCES sections(id) ON DELETE SET NULL,
          projectId TEXT REFERENCES projects(id) ON DELETE SET NULL,
          PRIMARY KEY(kind,jobId));
          PRAGMA user_version=28`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 28) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS media_details(
          kind TEXT NOT NULL CHECK(kind IN ('image','video')), jobId TEXT NOT NULL, settings TEXT,
          favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
          adopted INTEGER NOT NULL DEFAULT 0 CHECK(adopted IN (0,1)),
          PRIMARY KEY(kind,jobId));
          PRAGMA user_version=29`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 29) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS media_reviews(
          reviewId TEXT PRIMARY KEY REFERENCES reviews(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK(kind IN ('image','video')),jobId TEXT NOT NULL,sha256 TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS media_review_job ON media_reviews(kind,jobId);
          PRAGMA user_version=30`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 30) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS pr_reviews(
          id TEXT PRIMARY KEY, link TEXT NOT NULL REFERENCES section_web_links(id) ON DELETE CASCADE,
          session TEXT REFERENCES sessions(id) ON DELETE SET NULL, base TEXT NOT NULL, head TEXT NOT NULL,
          digest TEXT NOT NULL, version TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL,result TEXT);
          CREATE INDEX IF NOT EXISTS pr_reviews_by_link ON pr_reviews(link);
          CREATE TRIGGER IF NOT EXISTS detach_pr_reviews AFTER UPDATE OF url ON section_web_links
          WHEN NEW.url<>OLD.url BEGIN DELETE FROM pr_reviews WHERE link=OLD.id; END;
          PRAGMA user_version=31`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 31) {
        // Decisions belong to the result even when the installation or a review is removed.
        this.db.exec(`CREATE TABLE IF NOT EXISTS media_adoptions(
          id TEXT PRIMARY KEY, kind TEXT NOT NULL, jobId TEXT NOT NULL, sha256 TEXT NOT NULL,
          skill TEXT NOT NULL, digest TEXT NOT NULL, step INTEGER NOT NULL, reviewId TEXT,
          reason TEXT NOT NULL, remaining TEXT NOT NULL, created INTEGER NOT NULL,
          FOREIGN KEY(kind,jobId) REFERENCES media_details(kind,jobId));
          CREATE INDEX IF NOT EXISTS media_adoption_job ON media_adoptions(kind,jobId);
          PRAGMA user_version=32`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 32) {
        this.db.exec(`ALTER TABLE context_limits ADD COLUMN logKeepTurns INTEGER CHECK(logKeepTurns IN (1,2,4));
          PRAGMA user_version=33`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version === 33) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS checkpoint_attempts(
          session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
          id TEXT NOT NULL, binding TEXT NOT NULL, first TEXT NOT NULL, last TEXT NOT NULL,
          provider TEXT NOT NULL, model TEXT NOT NULL, summary TEXT);
          CREATE TRIGGER IF NOT EXISTS consume_checkpoint_attempt AFTER UPDATE OF saved ON checkpoints
          WHEN NEW.saved=1 BEGIN DELETE FROM checkpoint_attempts WHERE session=NEW.session; END;
          PRAGMA user_version=34`);
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version !== sessionSchemaVersion)
        throw new Error("unsupported_session_schema");
      this.db.exec(`UPDATE pr_reviews SET status='unknown' WHERE status IN ${activePrStates}`);
      this.db.exec("UPDATE workflow_history SET status=CASE status WHEN 'awaiting' THEN 'paused' ELSE 'interrupted' END WHERE status IN ('awaiting','running')");
      for (const row of this.db.prepare("SELECT id FROM video_jobs WHERE status IN ('running','interrupted','failed')").iterate()) {
        if (typeof row.id === "string") discardVideo(dirname(path), row.id);
      }
      this.db.exec("UPDATE image_jobs SET status='interrupted' WHERE status='running'; UPDATE video_jobs SET status='interrupted' WHERE status='running'; COMMIT");
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  references(session: string): FileReference[] {
    const rows = this.db
      .prepare(`SELECT r.id,p.name AS project,r.path,r.start,r.end,r.text,r.kind,r.version FROM file_references r
      JOIN projects p ON p.id=r.project WHERE r.session=? ORDER BY r.rowid`)
      .all(session) as unknown as Omit<FileReference, "paused">[];
    const enabled = this.knowledgeEnabled();
    return rows.map(row => ({ ...row, paused: row.kind === "knowledge" && !enabled }));
  }
  referenceSource(session: string, id: string) {
    return this.db.prepare(
      "SELECT project,path,version,start,end,text FROM file_references WHERE session=? AND id=?",
    ).get(session, id) as Pick<FileReference, "project" | "path" | "version" | "start" | "end" | "text"> | undefined;
  }
  addReference(
    session: string,
    project: string,
    path: string,
    version: string,
    start: number,
    end: number,
    text: string,
    kind: FileReference["kind"] = "file",
  ) {
    this.requireSession(session);
    if (kind === "knowledge" && !this.knowledgeEnabled()) throw new WorkspaceError(409, "knowledge_disabled");
    const prior = this.db
      .prepare(
        "SELECT id,kind FROM file_references WHERE session=? AND project=? AND path=? AND version=? AND start=? AND end=?",
      )
      .get(session, project, path, version, start, end);
    if (prior && prior.kind !== kind) throw new WorkspaceError(409, "reference_kind_conflict");
    if (prior) return String(prior.id);
    const size = this.db.prepare("SELECT count(*) AS n FROM file_references WHERE session=?").get(session);
    if (Number(size?.n) >= maxReferences) return null;
    const id = randomUUID();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          "INSERT INTO file_references(id,session,project,path,version,start,end,text,kind) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .run(id, session, project, path, version, start, end, text, kind);
      this.recordFileActivity(project, "attach", path, null, start, end);
      this.db.exec("COMMIT");
      return id;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  removeReference(session: string, id: string) {
    this.db.prepare("DELETE FROM file_references WHERE session=? AND id=?").run(session, id);
  }

  beginApprovedWrite(project: string, action: "write" | "create", path: string) {
    return this.db
      .prepare("INSERT INTO file_activity(project,time,action,path,error) VALUES(?,?,?,?,?)")
      .run(project, Date.now(), action, path, "write_pending").lastInsertRowid;
  }
  finishApprovedWrite(id: number | bigint, error: string | null, backup: string | null) {
    this.db.prepare("UPDATE file_activity SET error=?,backup=? WHERE id=?").run(error, backup, id);
  }
  recordFileActivity(
    project: string,
    action: FileAction,
    path: string | null,
    error: string | null,
    start: number | null = null,
    end: number | null = null,
  ) {
    this.db
      .prepare("INSERT INTO file_activity(project,time,action,path,start,end,error) VALUES(?,?,?,?,?,?,?)")
      .run(project, Date.now(), action, path, start, end, error);
    if (action === "entries" && !error && path !== null && (!path || canBookmark({kind:"folder",path}))) {
      // Keep a bounded visit order separate from the audit log, which also includes model calls.
      this.db.prepare("INSERT OR REPLACE INTO project_locations VALUES(?,'recent',?)").run(project,path);
      this.db.prepare(`DELETE FROM project_locations WHERE rowid IN (
        SELECT rowid FROM project_locations WHERE project=? AND kind='recent' ORDER BY rowid DESC LIMIT -1 OFFSET ?
      )`).run(project,maxProjectShortcuts + 6);
    }
  }
  recentRoots(): RecentRoot[] {
    return this.db.prepare(`SELECT p.name,p.root FROM project_locations l JOIN projects p ON p.id=l.project
      WHERE l.kind='recent' AND p.root IS NOT NULL GROUP BY p.root ORDER BY MAX(l.rowid) DESC LIMIT 5`)
      .all().map(row => ({name:String(row.name),root:String(row.root)}));
  }
  shortcuts(project: string): ProjectShortcuts {
    const rows = this.db.prepare(`SELECT kind,path FROM project_locations WHERE project=? ORDER BY rowid DESC`).all(project);
    const favorites: ProjectLocation[] = [];
    const recent: string[] = [];
    for (const {kind,path} of rows) {
      if (typeof path !== "string" || !path) continue;
      if (kind === "recent") recent.push(path);
      if (kind === "file" || kind === "folder") favorites.push({kind,path});
    }
    const pinned = new Set(favorites.filter(item => item.kind === "folder").map(item => item.path));
    return {favorites, recentFolders:recent.filter(path => !pinned.has(path)).slice(0,5)};
  }
  pinLocation(project: string, kind: ProjectLocation["kind"], path: string, pinned: boolean) {
    if (!pinned) {
      this.db.prepare("DELETE FROM project_locations WHERE project=? AND kind=? AND path=?").run(project,kind,path);
      return;
    }
    const { favorites } = this.shortcuts(project);
    if (favorites.some(item => item.kind === kind && item.path === path)) return;
    if (favorites.length >= maxProjectShortcuts) throw new WorkspaceError(409,"shortcut_limit");
    this.db.prepare("INSERT INTO project_locations VALUES(?,?,?)").run(project,kind,path);
  }
  fileActivity(project: string): FileActivity[] {
    return this.db
      .prepare(
        "SELECT project AS projectId,id,time,action,path,start,end,error,backup FROM file_activity WHERE project=? ORDER BY id DESC LIMIT 100",
      )
      .all(project) as unknown as FileActivity[];
  }

  catalog(): WorkspaceCatalog {
    return {
      projects: this.db
        .prepare("SELECT id,name,root,identity, writeGrant IS NOT NULL AS writable FROM projects ORDER BY rowid")
        .all()
        .map((row) => ({
          id: String(row.id),
          name: String(row.name),
          root: row.root as string | null,
          ...(row.root && row.identity ? {rootKey:sourceRootKey({path:String(row.root),identity:String(row.identity)})} : {}),
          writable: !!row.writable,
        })),
      sections: this.db
        .prepare(
          `SELECT s.id,s.projectId,s.name,f.key AS stateKey,f.path AS statePath,f.version AS stateVersion
          FROM sections s LEFT JOIN section_state_source f ON f.section=s.id ORDER BY s.rowid`,
        )
        .all() as unknown as Section[],
    };
  }
  hasProjects() {
    return !!this.db.prepare("SELECT 1 FROM projects LIMIT 1").get();
  }
  private insertProject(name: string, root?: RegisteredRoot, writable = false) {
    const id = randomUUID();
    this.db.prepare("INSERT INTO projects(id,name,root,identity,writeGrant) VALUES(?,?,?,?,?)")
      .run(id, name, root?.path ?? null, root?.identity ?? null, root && writable ? randomUUID() : null);
    return { id, sectionId: this.addSection(id, "일반") };
  }
  addProject(name: string, firstExampleRoot?: RegisteredRoot) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (firstExampleRoot && this.hasProjects()) throw new WorkspaceError(409, "workspace_not_empty");
      const { id } = this.insertProject(name, firstExampleRoot);
      this.db.exec("COMMIT");
      return id;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  folderMatches(root: RegisteredRoot) {
    const rows = this.db.prepare(`SELECT s.id, p.name || ' / ' || s.name AS label, p.root, p.identity,
      p.writeGrant IS NOT NULL AS writable FROM projects p JOIN sections s ON s.projectId=p.id
      WHERE p.root=? OR p.identity=? ORDER BY p.rowid,s.rowid`).all(root.path, root.identity);
    if (rows.some(row => row.root !== root.path || row.identity !== root.identity))
      throw new WorkspaceError(409, "folder_changed");
    return rows.map(row => ({ sectionId: String(row.id), label: String(row.label), writable: !!row.writable }));
  }
  startFolder(session: string, revision: number, root: RegisteredRoot, target: FolderTarget) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.requireSession(session);
      const matches = this.folderMatches(root);
      let section: string;
      if ("sectionId" in target) {
        if (!matches.some(m => m.sectionId === target.sectionId && m.writable === target.writable))
          throw new WorkspaceError(409, "folder_changed");
        section = target.sectionId;
      } else {
        if (matches.length) throw new WorkspaceError(409, "folder_changed");
        section = this.insertProject(target.name, root, target.writable).sectionId;
      }
      const linked = this.changeSessionSection(session, section, null, revision);
      if (!linked) throw new WorkspaceError(404, "unknown_session");
      this.db.exec("COMMIT");
      return linked;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  addSection(projectId: string, name: string) {
    const id = randomUUID();
    this.db.prepare("INSERT INTO sections VALUES(?,?,?)").run(id, projectId, name);
    return id;
  }
  renameSection(projectId: string, id: string, previous: string, name: string) {
    const result = this.db.prepare("UPDATE sections SET name=? WHERE projectId=? AND id=? AND name=?")
      .run(name, projectId, id, previous);
    if (result.changes) return { changed: true, name };
    const current = this.db.prepare("SELECT name FROM sections WHERE projectId=? AND id=?").get(projectId, id);
    if (!current) throw new WorkspaceError(404, "unknown_section");
    return { changed: false, name: String(current.name) };
  }
  project(id: string) {
    return this.db.prepare("SELECT root,identity,writeGrant FROM projects WHERE id=?").get(id) as
      | { root: string | null; identity: string | null; writeGrant: string | null }
      | undefined;
  }
  memoryEnabled() {
    return this.db.prepare("SELECT enabled FROM memory_settings WHERE id=1").get()?.enabled === 1;
  }
  setMemoryEnabled(enabled: boolean) {
    this.db.prepare("UPDATE memory_settings SET enabled=? WHERE id=1").run(Number(enabled));
  }
  knowledgeEnabled() {
    return this.db.prepare("SELECT enabled FROM knowledge_setting WHERE id=1").get()?.enabled === 1;
  }
  setKnowledgeEnabled(enabled: boolean) {
    this.db.prepare("UPDATE knowledge_setting SET enabled=? WHERE id=1").run(Number(enabled));
  }
  logsEnabled() {
    return this.db.prepare("SELECT enabled FROM call_log_setting WHERE id=1").get()?.enabled === 1;
  }
  setLogsEnabled(enabled: boolean) {
    this.db.prepare("UPDATE call_log_setting SET enabled=? WHERE id=1").run(Number(enabled));
  }
  private callLogTag(rows: CallSummary[]) {
    // A session deletion removes its details but leaves the monthly totals behind.
    const hash = createHash("sha256").update(JSON.stringify(rows));
    for (const row of this.db.prepare("SELECT * FROM monthly_usage ORDER BY rowid").iterate()) {
      hash.update(JSON.stringify(row));
    }
    return `"${hash.digest("hex")}"`;
  }
  callLogSnapshot() {
    this.db.exec("BEGIN");
    try {
      const rows = this.callList(true);
      const tag = this.callLogTag(rows);
      this.db.exec("COMMIT");
      return { rows, tag };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  clearCallLogs(expectedTag?: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (expectedTag !== undefined && expectedTag !== this.callLogTag(this.callList(true))) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const deleted = Number(this.db.prepare("DELETE FROM call_log").run().changes);
      this.db.exec("DELETE FROM monthly_usage; COMMIT");
      return deleted;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  monthlyUsage(month: string) {
    const redactor = new CallLogRedactor();
    this.protectCall?.(redactor);
    return readMonthlyUsage(this.db, month).map(row => ({
      ...row, model: redactor.clean(row.model), projectName: row.projectName && redactor.clean(row.projectName),
    }));
  }
  startCall(kind: CallKind, selection: ModelSelection, session: string | null, budget?: ContextBudget) {
    let projectId = "";
    try {
      if (!this.logsEnabled()) return;
      if (session && selection.provider !== "mock" && kind !== "catalog") {
        const section = this.db.prepare(
          "SELECT s.projectId FROM sections s JOIN sessions c ON c.sectionId=s.id WHERE c.id=?",
        ).get(session);
        if (section) projectId = String(section.projectId);
      }
    } catch {
      return;
    }
    // Project only numeric accounting and block IDs. The assembled context also contains input text.
    const contextBudget = budget && {
      estimatedInput: budget.estimatedInput,
      inputCeiling: budget.inputCeiling,
      blockUsage: budget.blockUsage,
    };
    const capture = new CallCapture(kind, selection, session, (log) => {
      const { workspaceReads, request, usage, headers, body, bodyLimited, answer, answerLimited, ...summary } = log;
      this.db.exec("BEGIN");
      try {
        this.db.prepare("INSERT INTO call_log VALUES(?,?,?)").run(
          log.id,
          JSON.stringify(summary),
          JSON.stringify({ workspaceReads, request, usage, contextBudget, headers, body, bodyLimited, answer, answerLimited }),
        );
        recordMonthlyUsage(this.db, projectId, log);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    });
    this.protectCall?.(capture);
    return capture;
  }
  callList(includeUsage = false): CallSummary[] {
    const columns = includeUsage ? "summary, json_extract(detail, '$.usage') AS usage" : "summary";
    return this.db.prepare(`SELECT ${columns} FROM call_log ORDER BY rowid DESC`).all().map((row) => {
      const summary: CallSummary = JSON.parse(String(row.summary));
      if (typeof row.usage === "string") summary.usage = JSON.parse(row.usage);
      return summary;
    });
  }
  callDetails(selection?: string | readonly string[]): CallLog[] {
    const ids = typeof selection === "string" ? [selection] : selection;
    const rows = ids
      ? this.db.prepare(`SELECT summary,detail FROM call_log
          WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC`).all(JSON.stringify(ids))
      : this.db.prepare("SELECT summary,detail FROM call_log ORDER BY rowid DESC").all();
    const redactor = new CallLogRedactor();
    this.protectCall?.(redactor);
    return rows.map(row => {
      const log: CallLog = { ...JSON.parse(String(row.summary)), ...JSON.parse(String(row.detail)) };
      if (log.workspaceReads) log.workspaceReads = log.workspaceReads.map(read => redactor.workspaceRead(read));
      return log;
    });
  }
  collaborationEnabled() {
    return this.db.prepare("SELECT enabled FROM collaboration_setting WHERE id=1").get()?.enabled === 1;
  }
  setCollaborationEnabled(enabled: boolean) {
    this.db.prepare("UPDATE collaboration_setting SET enabled=? WHERE id=1").run(Number(enabled));
  }
  review(requester: string, id?: string) {
    const row = this.db.prepare(`SELECT t.id,t.session_id AS reviewer,t.message,t.reply,t.status,t.finishReason,t.provider,t.model,r.acknowledged
      FROM reviews r JOIN turns t ON r.id=t.id WHERE r.requester=? AND (? IS NULL OR r.id=?)
      ORDER BY r.rowid DESC LIMIT 1`).get(requester,id ?? null,id ?? null) as unknown as (Omit<Review,"acknowledged"> & {acknowledged:number}) | undefined;
    if (!row) return;
    const media = this.db.prepare("SELECT kind,jobId AS id,sha256 FROM media_reviews WHERE reviewId=?")
      .get(row.id) as unknown as Review["media"];
    return {...row, acknowledged: !!row.acknowledged, ...(media && {media:{...media}})};
  }
  arrivedReviews() {
    return this.db.prepare(`SELECT r.id,r.requester,s.title AS sessionTitle,
      substr(t.message,1,min(48,instr(t.message||char(10),char(10))-1)) AS title
      FROM reviews r JOIN turns t ON t.id=r.id JOIN sessions s ON s.id=r.requester
      WHERE r.acknowledged=0 AND t.status='completed' ORDER BY r.rowid DESC`).all() as unknown as ArrivedReview[];
  }
  acknowledgeReview(requester: string, id: string) {
    const result = this.db.prepare(`UPDATE reviews SET acknowledged=1 WHERE requester=? AND id=?
      AND EXISTS(SELECT 1 FROM turns WHERE id=reviews.id AND status='completed')`).run(requester,id);
    if (!result.changes) throw new WorkspaceError(404,"unknown_review");
  }
  reviewHistory(requester: string) {
    return this.db.prepare(`SELECT t.id,t.session_id AS reviewer,substr(t.message,1,48) AS title,t.status,t.finishReason,t.provider,t.model
      FROM reviews r JOIN turns t ON r.id=t.id WHERE r.requester=? ORDER BY r.rowid DESC`)
      .all(requester) as unknown as ReviewHistoryItem[];
  }
  reviewSelectionKey(id: string) {
    return this.db.prepare("SELECT selectionKey FROM reviews WHERE id=?").get(id)?.selectionKey ?? null;
  }
  startReview(requester: string, id: string, target: ModelSelection, message: string, selectionKey: string | null = null, media?: Review["media"]) {
    if (this.db.prepare("SELECT 1 FROM turns WHERE id=?").get(id)) throw new WorkspaceError(409, "review_id_conflict");
    if (this.review(requester)?.status === "streaming") throw new WorkspaceError(409, "review_busy");
    this.db.exec("BEGIN");
    try {
      const reviewer = this.create(target);
      this.db.prepare("UPDATE sessions SET title=? WHERE id=?").run(`검토 · ${Array.from(message).slice(0,24).join("")}`, reviewer.id);
      this.db.prepare(`INSERT INTO turns(id,session_id,message,status,preset,provider,model)
        VALUES(?,?,?,'streaming','general',?,?)`).run(id,reviewer.id,message,target.provider,target.model);
      this.db.prepare("INSERT INTO reviews(id,requester,selectionKey,acknowledged) VALUES(?,?,?,0)").run(id,requester,selectionKey);
      if (media) this.db.prepare("INSERT INTO media_reviews(reviewId,kind,jobId,sha256) VALUES(?,?,?,?)")
        .run(id,media.kind,media.id,media.sha256);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  finishReview(id: string, reply: string, finishReason: Review["finishReason"] = null) {
    this.db.prepare("UPDATE turns SET reply=?,status='completed',finishReason=? WHERE id=? AND status='streaming'").run(reply,finishReason,id);
  }
  updateMemoryEnabled() {
    return this.db.prepare("SELECT enabled FROM checkpoint_setting WHERE id=1").get()?.enabled === 1;
  }
  setUpdateMemoryEnabled(enabled: boolean) {
    this.db.prepare("UPDATE checkpoint_setting SET enabled=? WHERE id=1").run(Number(enabled));
  }
  webLinks(section: string): WebLink[] {
    const rows = this.db.prepare(`SELECT id,name,url,revision,rejected,encrypted IS NOT NULL AS persisted,account,login
      FROM section_web_links l LEFT JOIN github_link_access a ON a.link=l.id
      LEFT JOIN github_cli_accounts c ON c.link=a.link WHERE section=? ORDER BY l.rowid`).all(section);
    return rows.map(row => {
      const input = webLinkInput(row);
      if (!input) throw new WorkspaceError(400, "invalid_web_link");
      const id = String(row.id);
      const link: WebLink = { id, revision: Number(row.revision), ...input };
      if (row.account !== null) {
        link.github = "cli";
        link.githubAccount = { id:Number(row.account),login:String(row.login) };
      } else if (row.rejected !== null) link.github=this.github.status(id, Boolean(row.rejected), Boolean(row.persisted));
      return link;
    });
  }
  addWebLink(section: string, input: WebLinkInput): WebLink {
    const id = randomUUID();
    this.db.prepare("INSERT INTO section_web_links(id,section,name,url) VALUES(?,?,?,?)")
      .run(id, section, input.name, input.url);
    return { id, ...input, revision: 1 };
  }
  changeWebLink(section: string, id: string, revision: number, input?: WebLinkInput) {
    const previous = this.db.prepare("SELECT url FROM section_web_links WHERE section=? AND id=?").get(section,id);
    const result = input
      ? this.db.prepare("UPDATE section_web_links SET name=?,url=?,revision=revision+1 WHERE section=? AND id=? AND revision=?")
        .run(input.name, input.url, section, id, revision)
      : this.db.prepare("DELETE FROM section_web_links WHERE section=? AND id=? AND revision=?").run(section, id, revision);
    if (!result.changes) throw new WorkspaceError(409, "web_link_changed");
    if (!input || previous?.url !== input.url) this.github.forget(id);
    return input ? this.webLinks(section).find(item => item.id === id) : { removed: true };
  }
  sectionProject(id: string) {
    return this.db.prepare("SELECT projectId FROM sections WHERE id=?").get(id)?.projectId as
      | string
      | undefined;
  }
  pendingCheckpointCount(session: string) {
    const row = this.db.prepare(`SELECT COUNT(*) AS pending ${pendingCheckpointTurns}`).get(session, session);
    return Number(row?.pending);
  }
  pendingCheckpointIds(session: string, limit: number) {
    return this.db.prepare(`SELECT id ${pendingCheckpointTurns} ORDER BY rowid LIMIT ?`)
      .all(session, session, limit).map(row => String(row.id));
  }
  checkpointAttempt(session: string) {
    return this.db.prepare(`SELECT id,binding,first,last,provider,model,summary IS NOT NULL AS ready
      FROM checkpoint_attempts WHERE session=?`).get(session) as
      (ModelSelection & { id: string; binding: string; first: string; last: string; ready: number }) | undefined;
  }
  beginCheckpointAttempt(session: Session, binding: string, first: string, last: string, previous?: string) {
    const id = randomUUID();
    const result = this.db.prepare(`INSERT INTO checkpoint_attempts(session,id,binding,first,last,provider,model)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(session) DO UPDATE SET id=excluded.id,binding=excluded.binding,
      first=excluded.first,last=excluded.last,provider=excluded.provider,model=excluded.model,summary=NULL
      WHERE checkpoint_attempts.id=?`)
      .run(session.id,id,binding,first,last,session.provider,session.model,previous ?? null);
    if (!result.changes) throw new WorkspaceError(409,"checkpoint_changed");
    return id;
  }
  completeCheckpointAttempt(session: string, id: string, summary: string) {
    const result = this.db.prepare("UPDATE checkpoint_attempts SET summary=? WHERE session=? AND id=? AND summary IS NULL")
      .run(summary,session,id);
    if (!result.changes) throw new WorkspaceError(409,"checkpoint_changed");
  }
  recoveredSummary(session: string, id: string) {
    const text = this.db.prepare("SELECT summary FROM checkpoint_attempts WHERE session=? AND id=?").get(session,id)?.summary;
    if (typeof text !== "string") throw new WorkspaceError(409,"checkpoint_changed");
    return text;
  }
  checkpointTurns(session: string, limit: number) {
    return this.db
      .prepare(`SELECT id,folderReply,${checkpointExcerpt("message")} AS message,${checkpointExcerpt("reply")} AS reply
      FROM (SELECT rowid AS turnOrder,id,message,${historyReply} AS reply,${hasWorkspaceRead} AS folderReply
      ${pendingCheckpointTurns} ORDER BY rowid LIMIT ?)
      ORDER BY turnOrder`)
      .all(session, session, limit) as unknown as (Pick<Turn, "id" | "message" | "reply"> & {folderReply: 0 | 1})[];
  }
  checkpoint(session: string, first?: string) {
    return (
      first
        ? this.db.prepare("SELECT * FROM checkpoints WHERE session=? AND first=?").get(session, first)
        : this.db.prepare("SELECT * FROM checkpoints WHERE session=? AND saved=0").get(session)
    ) as { sectionId: string; path: string; first: string; last: string; version: string; saved: number } | undefined;
  }
  reserveCheckpoint(session: string, first: string, last: string, path: string, version: string) {
    const result = this.db.prepare(`INSERT INTO checkpoints(session,first,last,path,version,sectionId)
      SELECT id,?,?,?,?,sectionId FROM sessions WHERE id=? AND sectionId IS NOT NULL`)
      .run(first, last, path, version, session);
    if (!result.changes) throw new WorkspaceError(409, "session_section_changed");
  }
  finishCheckpoint(path: string, saved: boolean) {
    if (saved) this.db.prepare("UPDATE checkpoints SET saved=1,savedAt=COALESCE(savedAt,?) WHERE path=? AND saved=0").run(Date.now(), path);
    else this.db.prepare("DELETE FROM checkpoints WHERE path=? AND saved=0").run(path);
  }
  recentCheckpoints(section: string) {
    return this.db
      .prepare(`SELECT path,version FROM checkpoints
      WHERE sectionId=? AND saved=1 ORDER BY rowid DESC LIMIT 3`)
      .all(section) as unknown as { path: string; version: string }[];
  }
  comparisonCheckpoints(section: string) {
    return this.db.prepare(`SELECT session,first,last,path,version,savedAt FROM checkpoints
      WHERE sectionId=? AND saved=1 ORDER BY rowid DESC LIMIT ?`).all(section, maxReferences) as unknown as
      { session: string; first: string; last: string; path: string; version: string; savedAt: number | null }[];
  }
  latestApprovedCheckpoint(section: string) {
    return this.db.prepare(`SELECT session,first,last,path,version FROM checkpoints
      WHERE sectionId=? AND saved=1 ORDER BY savedAt DESC,rowid DESC LIMIT 1`).get(section) as
      { session: string; first: string; last: string; path: string; version: string } | undefined;
  }
  completions(checkpoint: string) {
    return this.db.prepare(`SELECT text,path,version,start,end,excerpt FROM section_completions
      WHERE checkpoint=? ORDER BY rowid DESC`).all(checkpoint) as unknown as CompletionRecord[];
  }
  recordCompletion(checkpoint: string, record: CompletionRecord) {
    this.db.prepare(`INSERT INTO section_completions(checkpoint,text,path,version,start,end,excerpt)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
      .run(checkpoint,record.text,record.path,record.version,record.start,record.end,record.excerpt);
  }
  savedCheckpoint(section: string, version: string) {
    return this.db.prepare(`SELECT session,first,last,path,version FROM checkpoints
      WHERE sectionId=? AND version=? AND saved=1`).get(section, version) as
      { session: string; first: string; last: string; path: string; version: string } | undefined;
  }
  savedCheckpointTurns(range: { session: string; first: string; last: string }) {
    return this.db.prepare(`SELECT id,message,reply FROM turns WHERE session_id=? AND status='completed'
      AND rowid BETWEEN (SELECT rowid FROM turns WHERE id=?) AND (SELECT rowid FROM turns WHERE id=?)
      ORDER BY rowid`).all(range.session, range.first, range.last) as unknown as Pick<Turn, "id" | "message" | "reply">[];
  }
  activeState(section: string) {
    return this.db
      .prepare(`SELECT f.key,f.path,f.version,p.root,p.identity FROM section_state_source f
      JOIN sections s ON f.section=s.id JOIN projects p ON s.projectId=p.id
      WHERE f.section=? AND p.root IS NOT NULL AND (SELECT enabled FROM memory_settings WHERE id=1)=1`)
      .get(section) as
      | { key: string; path: string; version: string; root: string; identity: string }
      | undefined;
  }
  setStateSource(
    project: string,
    section: string,
    previous: string | null,
    path: string,
    version: string | null,
  ) {
    const row = this.db
      .prepare(`SELECT f.key FROM sections s LEFT JOIN section_state_source f ON s.id=f.section
      WHERE s.id=? AND s.projectId=?`)
      .get(section, project);
    if (!row || row.key !== previous) return false;
    if (version === null) this.db.prepare("DELETE FROM section_state_source WHERE section=?").run(section);
    else
      this.db
        .prepare(`INSERT INTO section_state_source(section,key,path,version) VALUES(?,?,?,?)
      ON CONFLICT(section) DO UPDATE SET key=excluded.key,path=excluded.path,version=excluded.version`)
        .run(section, randomUUID(), path, version);
    return true;
  }
  sectionExists(id: string) {
    return !!this.db.prepare("SELECT 1 FROM sections WHERE id=?").get(id);
  }
  linkRoot(id: string, previous: string | null, root: RegisteredRoot | null, writable = false) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const before = this.project(id);
      const update = this.db
        .prepare("UPDATE projects SET root=?,identity=?,writeGrant=? WHERE id=? AND root IS ?")
        .run(root?.path ?? null, root?.identity ?? null, root && writable ? randomUUID() : null, id, previous);
      // Keep old activity for audit, but never reuse its relative paths across roots.
      if (update.changes === 1 && before?.root && (before.root !== root?.path || before.identity !== root?.identity))
        this.recordFileActivity(id, "root_changed", null, null);
      this.db.exec("COMMIT");
      if (update.changes !== 1) return false;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.rootRegistrations.delete(id);
    return true;
  }
  rootRegistration(id: string) {
    let registration = this.rootRegistrations.get(id);
    if (!registration) {
      registration = randomUUID();
      this.rootRegistrations.set(id, registration);
    }
    return registration;
  }
  displaySettings(): DisplaySettings {
    const row = this.db.prepare("SELECT revision,rules FROM display_settings WHERE id=1").get();
    return { revision: Number(row?.revision), rules: JSON.parse(String(row?.rules)) };
  }
  setDisplayRules(revision: number, rules: DisplayRule[]) {
    return (
      this.db
        .prepare("UPDATE display_settings SET revision=revision+1,rules=? WHERE id=1 AND revision=?")
        .run(JSON.stringify(rules), revision).changes === 1
    );
  }
  favorites() {
    return this.db
      .prepare("SELECT provider,model FROM favorite_models ORDER BY provider,model")
      .all() as unknown as ModelSelection[];
  }
  setFavorite({ provider, model }: ModelSelection, pinned: boolean) {
    const sql = pinned
      ? "INSERT OR IGNORE INTO favorite_models(provider,model) VALUES (?,?)"
      : "DELETE FROM favorite_models WHERE provider=? AND model=?";
    this.db.prepare(sql).run(provider, model);
  }
  list() {
    return this.db.prepare(`${sessionQuery} ORDER BY sessions.rowid DESC`).all().map(sessionFromRow);
  }
  sessionPresence(ids: string[]) {
    const exists = this.db.prepare("SELECT 1 FROM sessions WHERE id=?");
    return ids.map(id => ({id, exists:!!exists.get(id)}));
  }
  projectChatPresets(project: string) {
    return this.db.prepare("SELECT id,name,provider,model,preset FROM project_chat_presets WHERE project=? ORDER BY name")
      .all(project) as unknown as ProjectChatPreset[];
  }
  requireActivePreset(preset: Preset) {
    if (!isBuiltinPreset(preset) && !this.db.prepare("SELECT 1 FROM custom_presets WHERE id=? AND archived=0").get(preset))
      throw new WorkspaceError(409, "preset_unavailable");
  }
  addProjectChatPreset(project: string, name: string, selection: ModelSelection, preset: Preset) {
    this.requireActivePreset(preset);
    const id = randomUUID();
    const result = this.db.prepare(`INSERT INTO project_chat_presets(id,project,name,provider,model,preset)
      VALUES(?,?,?,?,?,?) ON CONFLICT(project,name) DO NOTHING`).run(id, project, name, selection.provider, selection.model, preset);
    if (!result.changes) throw new WorkspaceError(409, "project_preset_name_taken");
    return { id, name, provider: selection.provider, model: selection.model, preset };
  }
  removeProjectChatPreset(project: string, id: string) {
    this.db.prepare("DELETE FROM project_chat_presets WHERE project=? AND id=?").run(project, id);
  }
  chatPresetForSection(section: string, id: string) {
    const row = this.db.prepare(`SELECT p.provider,p.model,p.preset FROM project_chat_presets p
      JOIN sections s ON s.projectId=p.project WHERE s.id=? AND p.id=?`).get(section, id);
    if (!row) throw new WorkspaceError(404, "unknown_project_preset");
    const choice = row as unknown as ModelSelection & { preset: Preset };
    this.requireActivePreset(choice.preset);
    return choice;
  }
  create(selection: ModelSelection = { provider: "mock", model: "" }, sectionId: string | null = null, preset: Preset = "general") {
    const session: Session = {
      id: randomUUID(),
      title: defaultSessionTitle,
      preset,
      provider: selection.provider,
      model: selection.model,
      sectionId,
    };
    this.db
      .prepare("INSERT INTO sessions(id,title,preset,provider,model,sectionId) VALUES (?, ?, ?, ?, ?, ?)")
      .run(session.id, "", session.preset, session.provider, session.model, sectionId);
    return this.get(session.id) ?? session;
  }
  get(id: string) {
    const row = this.db.prepare(`${sessionQuery} WHERE sessions.id=?`).get(id);
    return row && sessionFromRow(row);
  }
  requireSession(id: string) {
    const session = this.get(id);
    if (!session) throw new WorkspaceError(404, "unknown_session");
    return session;
  }
  changeSessionSection(id: string, sectionId: string | null, previous: string | null, revision: number) {
    if (sectionId !== null && !this.sectionExists(sectionId)) throw new WorkspaceError(400, "invalid_section");
    if (this.isStreaming(id)) throw new WorkspaceError(409, "session_busy");
    const changed = this.db.prepare(`UPDATE sessions SET sectionId=?, sectionRevision=sectionRevision+1
      WHERE id=? AND sectionId IS ? AND sectionRevision=?`).run(sectionId, id, previous, revision);
    if (!changed.changes) throw new WorkspaceError(409, "session_section_changed");
    return this.get(id);
  }
  setSessionArchived(id: string, archived: boolean) {
    if (this.isStreaming(id)) throw new WorkspaceError(409, "archive_streaming");
    const sql = archived
      ? "INSERT OR IGNORE INTO archived_sessions(session_id) VALUES (?)"
      : "DELETE FROM archived_sessions WHERE session_id=?";
    if (!this.db.prepare(sql).run(id).changes) throw new WorkspaceError(409, "archive_changed");
    this.deleteConfirmations.delete(id);
  }
  private deletionState(id: string) {
    const session = this.requireSession(id);
    const activeReview = this.db.prepare(`SELECT 1 FROM reviews JOIN turns ON turns.id=reviews.id
      WHERE requester=? AND status='streaming' LIMIT 1`).get(id);
    if (this.isStreaming(id) || activeReview)
      throw new WorkspaceError(409, "delete_busy");
    const details = this.db.prepare(`SELECT
      (SELECT COUNT(*) FROM turns WHERE session_id=?) AS turns,
      (SELECT group_concat(id) FROM file_references WHERE session=?) AS attachments,
      (SELECT group_concat(id) FROM developer_keys WHERE session=?) AS developerKeys,
      (SELECT group_concat(path) FROM checkpoints WHERE session=?) AS summaries,
      (SELECT count(*) FROM checkpoints WHERE session=? AND saved=1) AS savedSummaries,
      (SELECT count(*) FROM section_completions c JOIN checkpoints k ON k.path=c.checkpoint WHERE k.session=?) AS completions,
      (SELECT group_concat(id) FROM reviews WHERE requester=?) AS reviews`).get(id, id, id, id, id, id, id);
    return {
      title: session.title, turns: Number(details?.turns), savedSummaries: Number(details?.savedSummaries), completions: Number(details?.completions),
      snapshot: JSON.stringify([session, details, this.sources(id).revision, this.limits(id),this.handoffNote(id).revision,
        this.checkpointAttempt(id)?.id]),
    };
  }
  prepareDeletion(id: string) {
    const { title, turns, savedSummaries, completions, snapshot } = this.deletionState(id);
    const token = randomUUID();
    this.deleteConfirmations.set(id, { token, snapshot });
    return { title, turns, savedSummaries, completions, confirmation: token };
  }
  deleteSession(id: string, token: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { snapshot } = this.deletionState(id);
      const pending = this.deleteConfirmations.get(id);
      if (!pending || pending.token !== token || pending.snapshot !== snapshot)
        throw new WorkspaceError(409, "delete_changed");
      this.db.prepare("DELETE FROM reviews WHERE requester=? OR id IN (SELECT id FROM turns WHERE session_id=?)").run(id, id);
      this.db.prepare("DELETE FROM checkpoints WHERE session=?").run(id);
      this.db.prepare("DELETE FROM file_references WHERE session=?").run(id);
      this.db.prepare("DELETE FROM call_log WHERE json_extract(summary,'$.session')=?").run(id);
      for (const table of ["context_limits", "session_sources", "archived_sessions", "turns"]) {
        this.db.prepare(`DELETE FROM ${table} WHERE session_id=?`).run(id);
      }
      this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
      this.db.exec("COMMIT");
      this.deleteConfirmations.delete(id);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  recordToolRead(turn: string, project: string, sequence: number, read: WorkspaceRead, root?: RegisteredRoot) {
    this.db.exec("BEGIN");
    try {
      const detail = sequence === 1 && root
        ? { ...read, workspaceSource: { project, rootKey: sourceRootKey(root) } }
        : read;
      this.db.prepare("INSERT INTO turn_workspace_reads VALUES(?,?,?)").run(turn, sequence, JSON.stringify(detail));
      const actions = { list_entries: "tool_list", read_file: "tool_read", search_workspace: "tool_search" } as const;
      const hits = read.tool === "search_workspace" ? read.hits ?? (read.hit ? [read.hit] : []) : [];
      if (hits.length) {
        for (const hit of hits) this.recordFileActivity(project, actions[read.tool], hit.path, null, hit.line, hit.line);
      } else {
        this.recordFileActivity(project, actions[read.tool], read.path, read.failed ? "workspace_read_failed" : null,
          read.tool === "read_file" ? read.start : null, read.tool === "read_file" ? read.end : null);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  handoffNote(id: string): HandoffNote {
    this.requireSession(id);
    const row = this.db.prepare("SELECT revision,items FROM handoff_notes WHERE session=?").get(id);
    return row ? {revision:Number(row.revision),items:JSON.parse(String(row.items))} : {revision:0,items:[]};
  }
  saveHandoff(id: string, revision: number, items: HandoffItem[]): HandoffNote {
    this.requireSession(id);
    const data = JSON.stringify(items);
    const write = revision === 0
      ? this.db.prepare("INSERT OR IGNORE INTO handoff_notes VALUES(?,1,?)").run(id,data)
      : this.db.prepare("UPDATE handoff_notes SET revision=revision+1,items=? WHERE session=? AND revision=?").run(data,id,revision);
    if (!write.changes) throw new WorkspaceError(409,"handoff_changed");
    return {revision:revision+1,items};
  }
  completedReply(session: string, id: string) {
    const row = this.db.prepare("SELECT reply FROM turns WHERE session_id=? AND id=? AND status='completed'").get(session,id);
    return typeof row?.reply === "string" ? row.reply : undefined;
  }
  hasCompletedReply(session: string, id: string) {
    return Boolean(this.db.prepare("SELECT 1 FROM turns WHERE session_id=? AND id=? AND status='completed' AND reply<>''").get(session,id));
  }
  turns(id: string) {
    const turns = this.db
      .prepare(
        "SELECT id,message,reply,status,finishReason,preset,provider,model FROM turns WHERE session_id=? ORDER BY rowid",
      )
      .all(id) as unknown as Turn[];
    const byId = new Map(turns.map(turn => [turn.id, turn]));
    for (const row of this.db.prepare(`SELECT id, json_extract(summary,'$.failedTurnId') AS turn FROM call_log
      WHERE json_extract(summary,'$.session')=? AND json_extract(summary,'$.failedTurnId') IS NOT NULL`).iterate(id)) {
      const turn = byId.get(String(row.turn));
      if (turn?.status === "failed") turn.failedCallId = String(row.id);
    }
    for (const row of this.db.prepare(`SELECT r.turn,r.detail FROM turns t JOIN turn_workspace_reads r ON r.turn=t.id
      WHERE t.session_id=? ORDER BY t.rowid,r.sequence`).iterate(id)) {
      const turn = byId.get(String(row.turn));
      if (turn) {
        turn.workspaceReads ??= [];
        const { workspaceSource, ...read } = JSON.parse(String(row.detail));
        if (workspaceSource) turn.workspaceSource = workspaceSource;
        turn.workspaceReads.push(read);
      }
    }
    return turns;
  }
  async searchTurns(query: string, disconnected: () => boolean = () => false): Promise<TurnSearchResponse> {
    const needle = query.normalize("NFC");
    const results: TurnSearchHit[] = [];
    const batch = this.db.prepare(`SELECT turns.rowid AS sequence, turns.id, session_id, message, reply,
      ${displayedTitle} AS title FROM turns JOIN sessions ON sessions.id=turns.session_id
      WHERE turns.rowid <= ? ORDER BY turns.rowid DESC LIMIT 32`);
    const ordinal = this.db.prepare("SELECT COUNT(*) AS n FROM turns WHERE session_id=? AND rowid<=?");
    let through = Number(this.db.prepare("SELECT MAX(rowid) AS n FROM turns").get()?.n);
    // End the SQLite statement before yielding so long searches can coexist with streaming writes.
    while (through > 0 && !disconnected()) {
      const ceiling = through;
      through = 0;
      for (const row of batch.iterate(ceiling)) {
        through = Number(row.sequence) - 1;
        for (const field of ["message", "reply"] as const) {
          const text = String(row[field]).normalize("NFC");
          const match = text.indexOf(needle);
          if (match === -1) continue;
          if (results.length === maxTurnSearchResults) return { results, truncated: true };
          const start = Math.max(0, match - 48);
          const end = Math.min(text.length, match + needle.length + 48);
          const excerpt = text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
          results.push({
            sessionId: String(row.session_id), title: String(row.title), turnId: String(row.id),
            turnNumber: Number(ordinal.get(String(row.session_id), Number(row.sequence))?.n), field,
            snippet: (start ? "…" : "") + excerpt + (end < text.length ? "…" : ""),
          });
        }
      }
      if (through > 0) await yieldToServer();
    }
    return { results, truncated: false };
  }
  limits(id: string): ContextLimits {
    const row = this.db.prepare("SELECT turns,inputBudget,outputBudget,logKeepTurns FROM context_limits WHERE session_id=?")
      .get(id);
    if (!row) return defaultLimits;
    const { logKeepTurns, ...limits } = row;
    return { ...limits, ...(logKeepTurns !== null && { logKeepTurns }) } as unknown as ContextLimits;
  }
  setLimits(id: string, limits: ContextLimits) {
    this.db
      .prepare(
        `INSERT INTO context_limits(session_id,turns,inputBudget,outputBudget,logKeepTurns) VALUES (?,?,?,?,?)
          ON CONFLICT(session_id) DO UPDATE SET turns=excluded.turns,inputBudget=excluded.inputBudget,
          outputBudget=excluded.outputBudget,logKeepTurns=excluded.logKeepTurns`,
      )
      .run(id, limits.turns, limits.inputBudget, limits.outputBudget, limits.logKeepTurns ?? null);
  }
  prompt(): string {
    return String(this.db.prepare("SELECT prompt FROM shared_prompt WHERE id=1").get()?.prompt ?? "");
  }
  promptSettings(): PromptSettings {
    const row = this.db
      .prepare("SELECT prompt,responseLanguage,block_order FROM shared_prompt LEFT JOIN prompt_layout USING(id) WHERE id=1")
      .get();
    return {
      prompt: String(row?.prompt ?? ""),
      responseLanguage: isResponseLanguage(row?.responseLanguage) ? row.responseLanguage : "auto",
      order: row?.block_order ? JSON.parse(String(row.block_order)) : defaultOrder,
    };
  }
  setResponseLanguage(language: ResponseLanguage, previous: ResponseLanguage) {
    return this.db.prepare("UPDATE shared_prompt SET responseLanguage=? WHERE id=1 AND responseLanguage=?")
      .run(language, previous).changes === 1;
  }
  setPromptSettings(value: Pick<PromptSettings, "prompt" | "order">, previous: string, previousOrder: Block[]) {
    const current = this.promptSettings();
    if (current.prompt !== previous || current.order.join() !== previousOrder.join()) return false;
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE shared_prompt SET prompt=? WHERE id=1").run(value.prompt);
      this.db
        .prepare(
          "INSERT INTO prompt_layout VALUES (1,?) ON CONFLICT(id) DO UPDATE SET block_order=excluded.block_order",
        )
        .run(JSON.stringify(value.order));
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  sources(id: string): SessionSources {
    return (
      (this.db
        .prepare("SELECT memory,retrieval,revision FROM session_sources WHERE session_id=?")
        .get(id) as unknown as SessionSources) ?? emptySources
    );
  }
  setSources(id: string, value: SessionSources) {
    // The synchronous store owns this database exclusively.
    if (this.sources(id).revision !== value.revision) return false;
    this.db
      .prepare(
        "INSERT INTO session_sources VALUES(?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET memory=excluded.memory,retrieval=excluded.retrieval,revision=excluded.revision",
      )
      .run(id, value.memory, value.retrieval, value.revision + 1);
    return true;
  }
  setPrompt(prompt: string, previous: string) {
    return (
      this.db.prepare("UPDATE shared_prompt SET prompt=? WHERE id=1 AND prompt=?").run(prompt, previous)
        .changes === 1
    );
  }
  isStreaming(id: string) {
    return !!this.db.prepare("SELECT 1 FROM turns WHERE session_id=? AND status='streaming' LIMIT 1").get(id);
  }
  // Only the expanded local preview needs this scan. Keep the archived text in SQLite.
  historyPlan(id: string, turnLimit: number, includedTurns: number): HistoryPlan {
    const plan: HistoryPlan = {
      totalTurns: 0, latestId: null, turnLimit, originalTokens: 0, outsideTokens: 0,
      budgetTokens: 0, toolReplies: 0, includedToolReplies: 0,
    };
    const rows = this.db.prepare(`SELECT id, length(CAST(message AS BLOB)) AS questionBytes,
      length(CAST(reply AS BLOB)) AS replyBytes,
      EXISTS(SELECT 1 FROM turn_workspace_reads r WHERE r.turn=turns.id) AS tool
      FROM turns WHERE session_id=? AND status='completed' ORDER BY rowid DESC`);
    const framing = messageCost("");
    let largest: { offset: number; estimatedTokens: number } | undefined;
    for (const row of rows.iterate(id)) {
      plan.latestId ??= String(row.id);
      const offset = plan.totalTurns++;
      const reply = Number(row.replyBytes) + framing;
      const pair = Number(row.questionBytes) + framing + reply;
      plan.originalTokens += pair;
      if (offset >= turnLimit) plan.outsideTokens += pair;
      else if (offset >= includedTurns) plan.budgetTokens += pair;
      if (row.tool) {
        plan.toolReplies++;
        if (offset < includedTurns) plan.includedToolReplies++;
        if (!largest || reply > largest.estimatedTokens) largest = { offset, estimatedTokens: reply };
      }
    }
    if (largest) plan.largestToolReply = { turn: plan.totalTurns - largest.offset, estimatedTokens: largest.estimatedTokens };
    return plan;
  }
  history(id: string, count = defaultLimits.turns) {
    const rows = this.db
      .prepare(`SELECT message,${historyReply} AS reply FROM turns WHERE session_id=? AND status='completed'
      ORDER BY rowid DESC LIMIT ?`)
      .all(id, count) as unknown as Pick<Turn, "message" | "reply">[];
    return rows.reverse().flatMap((t) => [
      { role: "user" as const, content: t.message },
      { role: "assistant" as const, content: t.reply },
    ]);
  }
  setModel(id: string, selection: ModelSelection) {
    this.db
      .prepare("UPDATE sessions SET provider=?, model=? WHERE id=?")
      .run(selection.provider, selection.model, id);
  }
  customPresets(includeArchived = false): CustomPresetSummary[] {
    const rows = this.db
      .prepare("SELECT id,name,archived FROM custom_presets WHERE archived=0 OR ?=1 ORDER BY name,id")
      .all(Number(includeArchived));
    return rows.map((row) => ({
      id: row.id as CustomPresetId,
      name: String(row.name),
      ...(includeArchived && { archived: row.archived === 1 }),
    }));
  }
  setPresetArchived(id: CustomPresetId, archived: boolean) {
    const result = this.db.prepare("UPDATE custom_presets SET archived=? WHERE id=?").run(Number(archived), id);
    if (!result.changes) throw new WorkspaceError(404, "unknown_preset");
  }
  presetContent(id: Preset) {
    if (isBuiltinPreset(id)) return id;
    const row = this.db.prepare("SELECT id,name,instructions FROM custom_presets WHERE id=?").get(id);
    if (!row) throw new WorkspaceError(404, "unknown_preset");
    return row as unknown as CustomPreset;
  }
  addPreset(name: string, text: string): CustomPreset {
    const instructions = normalizePresetText(text);
    const existing = this.db.prepare("SELECT * FROM custom_presets WHERE name=?").get(name);
    if (existing) {
      if (normalizePresetText(String(existing.instructions)) !== instructions) throw new WorkspaceError(409, "preset_name_taken");
      return {
        id: existing.id as CustomPresetId,
        name,
        instructions: String(existing.instructions),
        ...(existing.archived === 1 && { archived: true }),
      };
    }
    const id: CustomPresetId = `custom-${randomUUID()}`;
    this.db.prepare("INSERT INTO custom_presets(id,name,instructions) VALUES(?,?,?)").run(id, name, instructions);
    return { id, name, instructions };
  }
  rename(id: string, previous: string, title: string) {
    return this.db.prepare(`UPDATE sessions SET title=? WHERE id=? AND (${displayedTitle}=? OR title=?)`)
      .run(title, id, previous, title).changes === 1;
  }
  setPreset(id: string, preset: Preset) {
    this.db.prepare("UPDATE sessions SET preset=? WHERE id=?").run(preset, id);
  }
  begin(session: Session, id: string, message: string) {
    this.db.exec("BEGIN");
    try {
      const result = this.db
        .prepare(`INSERT INTO turns(id,session_id,message,status,preset,provider,model)
        SELECT ?,?,?,'streaming',?,?,? WHERE NOT EXISTS (SELECT 1 FROM turns WHERE session_id=? AND status='streaming')`)
        .run(id, session.id, message, session.preset, session.provider, session.model, session.id);
      if (result.changes) {
        this.db
          .prepare("UPDATE sessions SET title=? WHERE id=? AND title=''")
          .run(Array.from(message.trim()).slice(0, 32).join(""), session.id);
      }
      this.db.exec("COMMIT");
      return Boolean(result.changes);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  append(id: string, text: string) {
    this.db.prepare("UPDATE turns SET reply=reply||? WHERE id=? AND status='streaming'").run(text, id);
  }
  finish(id: string, status: Exclude<Turn["status"], "streaming">) {
    this.db.prepare("UPDATE turns SET status=? WHERE id=? AND status='streaming'").run(status, id);
  }
  close() {
    this.prReviews.close();
    this.github.clear();
    this.images.stop();
    this.videos.stop();
    this.db.close();
  }
}
