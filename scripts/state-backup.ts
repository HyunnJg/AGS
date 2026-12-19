import { isSpeechSelection } from "../packages/contracts/src/speech.ts";
import { isEmbeddingProvider, validEmbeddingModel } from "../packages/contracts/src/embeddings.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { SessionStore, migrateCheckpointSections, recoverCheckpointTimes, migrateUntitledSessions, sessionSchemaVersion } from "../apps/server/src/sessions.ts";
import { isConnectionId, isModelSelection, supportsRole } from "../packages/contracts/src/providers.ts";
import { customEndpoint, officialBaseUrls } from "../packages/providers/src/compatible.ts";

import { maxVideoBytes, openVideo, videoPath } from "../apps/server/src/video-files.ts";

const videoChunkBytes = 384 * 1024;
const format = "AGS-private-state";
const backupName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.bak$/;
class BackupError extends Error {}
class BackupChanged extends BackupError {}
const invalid = () => new BackupError("백업 형식 또는 무결성 검사에 실패했습니다.");

function schema(db: DatabaseSync) {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}
function tables(db: DatabaseSync) {
  const result = new Map<string, string[]>();
  for (const { name } of db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name")
    .all()) {
    if (typeof name !== "string" || !/^\w+$/.test(name)) throw invalid();
    // External app grants and installed plugin state do not travel with a workspace backup.
    if (name === "developer_keys" || name === "developer_key_refs" || name === "workflow_history" || name === "github_cli_accounts") continue;
    // Preserve private mode, never export or accept credentials from a backup.
    if (name === "github_link_access") {
      result.set(name, ["link"]);
      continue;
    }
    const columns = db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(name);
    result.set(
      name,
      columns.map((c) => String(c.name)),
    );
  }
  return result;
}

// Rebuild connection records from public fields. Never read environment keys or decrypt stored credentials.
function connection(id: unknown, record: Record<string, unknown>) {
  if (
    !isConnectionId(id) ||
    typeof record.defaultModel !== "string" ||
    typeof record.baseUrl !== "string" ||
    (record.defaultModel && !isModelSelection({ provider: id, model: record.defaultModel })) ||
    (record.source !== "none" && record.source !== "supplied" && record.source !== "environment")
  )
    throw invalid();
  const baseUrl = id === "custom" ? (customEndpoint(record.baseUrl) ?? "") : officialBaseUrls[id];
  const embeddingModel = record.embeddingModel;
  if (embeddingModel !== undefined && (!isEmbeddingProvider(id) || typeof embeddingModel !== "string" ||
    !validEmbeddingModel(id, embeddingModel))) throw invalid();
  const speech = record.speech;
  if (speech !== undefined && (!supportsRole(id, "speech") || !isSpeechSelection(speech))) throw invalid();
  return { ...(speech && { speech: { model: speech.model, voice: speech.voice } }), revision: 0, baseUrl, defaultModel: record.defaultModel, source: record.source,
    ...(embeddingModel !== undefined && {embeddingModel}) };
}

function exportState(source: string, destination: string) {
  const db = new DatabaseSync(join(source, "sessions.sqlite"), { readOnly: true });
  const temp = join(dirname(destination), `.ags-export-${randomUUID()}`);
  let fd: number | undefined;
  try {
    db.exec("BEGIN");
    const layout = tables(db);
    if (schema(db) !== sessionSchemaVersion)
      throw new BackupError("DB 버전을 확인하세요. 현재 AGS에서 작업실을 열고 종료한 뒤 다시 시도하세요.");
    if (
      !layout.has("sessions") ||
      !layout.has("turns") ||
      db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()
    )
      throw invalid();
    const output = openSync(temp, "wx", 0o600);
    fd = output;
    const hash = createHash("sha256");
    function emit(...record: unknown[]) {
      const line = `${JSON.stringify(record)}\n`;
      writeFileSync(output, line);
      hash.update(line);
    }
    emit(format, 1, schema(db));
    for (const [table, columns] of layout) {
      emit("table", table, columns);
      for (const row of db.prepare(`SELECT rowid AS __rowid, * FROM "${table}" ORDER BY rowid`).iterate()) {
        emit(
          "row",
          row.__rowid,
          ...columns.map((c) => (table === "projects" && c === "writeGrant" ? null : row[c])),
        );
      }
    }
    for (const row of db.prepare("SELECT id,bytes FROM video_jobs WHERE status='completed'").iterate()) {
      if (typeof row.id !== "string" || typeof row.bytes !== "number") throw invalid();
      const input = openVideo(source, row.id, row.bytes);
      try {
        const chunk = Buffer.alloc(videoChunkBytes);
        for (let offset = 0; offset < row.bytes;) {
          const n = readSync(input, chunk, 0, Math.min(videoChunkBytes, row.bytes - offset), offset);
          if (!n) throw invalid();
          emit("video", row.id, offset, chunk.subarray(0,n).toString("base64"));
          offset += n;
        }
      } finally { closeSync(input); }
    }
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const id = /^connection-(\w+)\.json$/.exec(entry.name)?.[1];
      if (!isConnectionId(id)) continue;
      if (!entry.isFile()) throw invalid();
      emit("connection", id, connection(id, JSON.parse(readFileSync(join(source, entry.name), "utf8"))));
    }
    const backups = join(source, "backups");
    if (existsSync(backups)) {
      if (!lstatSync(backups).isDirectory()) throw invalid();
      for (const entry of readdirSync(backups, { withFileTypes: true })) {
        if (!backupName.test(entry.name)) continue;
        if (!entry.isFile()) throw invalid();
        emit("original", entry.name, readFileSync(join(backups, entry.name)).toString("base64"));
      }
    }
    writeFileSync(output, `${JSON.stringify(["sha256", hash.digest("hex")])}\n`);
    fsyncSync(output);
    closeSync(output);
    fd = undefined;
    try {
      linkSync(temp, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "ENOSYS") throw error;
      copyFileSync(temp, destination, constants.COPYFILE_EXCL);
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(temp, { force: true });
    db.close();
  }
}

// Preview and restore must agree on exactly which records the user confirmed.
async function* backupRecords(file: string, expectedDigest?: string) {
  const stream = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const hash = createHash("sha256");
  let header = false, verified = false;
  try {
    for await (const line of lines) {
      const record = JSON.parse(line);
      if (!Array.isArray(record) || verified) throw invalid();
      const [kind, key, value] = record;
      if (!header) {
        if (kind !== format || key !== 1 || !Number.isInteger(value) || value < 5 || value > sessionSchemaVersion)
          throw new BackupError("이 AGS 버전에서 복원할 수 없는 백업 형식 또는 DB 버전입니다.");
        header = true;
      } else if (kind === format) throw invalid();
      if (kind === "sha256") {
        if (key !== hash.digest("hex")) throw invalid();
        if (expectedDigest !== undefined && key !== expectedDigest)
          throw new BackupChanged("확인한 백업 파일이 바뀌었습니다.");
        verified = true;
      } else hash.update(`${line}\n`);
      yield record;
    }
    if (!verified) throw invalid();
  } finally {
    lines.close();
    stream.destroy();
  }
}

// Count records without opening the live DB or materializing backup contents on disk.
async function preview(file: string) {
  const counts = { projects: 0, sessions: 0, turns: 0 };
  const missing = new Set(Object.keys(counts));
  let table = "", digest = "";
  for await (const [kind, key, value] of backupRecords(file)) {
    if (kind === "table" && typeof key === "string" && Array.isArray(value)) {
      table = key;
      if (Object.hasOwn(counts, table) && !missing.delete(table)) throw invalid();
    } else if (kind === "row" && table) {
      if (table === "projects" || table === "sessions" || table === "turns") counts[table]++;
    } else if (kind === "sha256") digest = key;
    else if (kind !== format && kind !== "video" && kind !== "connection" && kind !== "original") throw invalid();
  }
  if (missing.size) throw invalid();
  return { ...counts, digest };
}

async function restoreInto(file: string, stage: string, expectedDigest?: string) {
  const path = join(stage, "sessions.sqlite");
  new SessionStore(path).close();
  const db = new DatabaseSync(path);
  try {
    const remaining = tables(db);
    db.exec("PRAGMA foreign_keys=ON; BEGIN; PRAGMA defer_foreign_keys=ON");
    for (const table of remaining.keys()) db.exec(`DELETE FROM "${table}"`);
    let legacyTitles = false;
    let legacySections = false;
    let legacyCheckpointTimes = false;
    let insert: StatementSync | undefined;
    let grantIndex = -1;
    for await (const record of backupRecords(file, expectedDigest)) {
      const [kind, key, value] = record;
      if (kind === format) {
        // v5 shared_prompt rows predate the language column. SQLite supplies its default on insert.
        if (value === 5 || value === 6) remaining.delete("custom_presets");
        if (value === 5) remaining.set("shared_prompt", ["id", "prompt"]);
        if (value === 7) remaining.set("custom_presets", ["id", "name", "instructions"]);
        if (value < 10) remaining.delete("archived_sessions");
        if (value < 22) remaining.delete("section_completions");
        if (value < 23) remaining.set("reviews", ["id","requester","selectionKey"]);
        if (value < 24) remaining.delete("section_web_links");
        if (value < 25) remaining.delete("github_link_access");
        if (value < 27) remaining.delete("project_locations");
        if (value < 34) remaining.delete("checkpoint_attempts");
        if (value < 33) remaining.set("context_limits", ["session_id", "turns", "inputBudget", "outputBudget"]);
        if (value < 32) remaining.delete("media_adoptions");
        if (value < 31) remaining.delete("pr_reviews");
        if (value < 30) remaining.delete("media_reviews");
        if (value < 29) remaining.delete("media_details");
        if (value < 28) remaining.delete("media_origins");
        if (value < 20) remaining.delete("video_jobs");
        if (value < 19) remaining.delete("image_jobs");
        if (value < 18) remaining.delete("handoff_notes");
        if (value < 12) remaining.delete("turn_workspace_reads");
        if (value < 13) remaining.delete("monthly_usage");
        if (value < 14) remaining.delete("project_chat_presets");
        if (value < 15) remaining.set("turns", remaining.get("turns")?.filter(column => column !== "finishReason") ?? []);
        legacySections = value < 11;
        legacyCheckpointTimes = value < 16;
        if (legacyCheckpointTimes) remaining.set("checkpoints", remaining.get("checkpoints")?.filter(column => column !== "savedAt") ?? []);
        if (legacySections) {
          remaining.set("sessions", ["id", "title", "preset", "provider", "model", "sectionId"]);
          remaining.set("checkpoints", ["session", "first", "last", "path", "version", "saved"]);
        }
        legacyTitles = value < 9;
      } else if (kind === "sha256") {
        if (remaining.size) throw invalid();
      } else if (kind === "table") {
        const columns = remaining.get(key);
        if (
          !columns ||
          !Array.isArray(value) ||
          value.length !== columns.length ||
          new Set(value).size !== columns.length ||
          !value.every((c) => columns.includes(c))
        )
          throw invalid();
        remaining.delete(key);
        grantIndex = key === "projects" ? value.indexOf("writeGrant") + 2 : -1;
        const fields = ["rowid", ...value.map((c) => `"${c}"`)];
        insert = db.prepare(
          `INSERT INTO "${key}" (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`,
        );
      } else if (kind === "row" && insert) {
        if (grantIndex >= 0) record[grantIndex] = null;
        insert.run(...record.slice(1));
      } else if (kind === "video") {
        const encoded = record[3];
        if (typeof key !== "string" || !Number.isSafeInteger(value) || value < 0 || typeof encoded !== "string" ||
          !encoded.length || encoded.length > videoChunkBytes * 4 / 3 || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw invalid();
        const size = db.prepare("SELECT bytes FROM video_jobs WHERE id=? AND status='completed'").get(key)?.bytes;
        const chunk = Buffer.from(encoded,"base64");
        if (typeof size !== "number" || size > maxVideoBytes || value + chunk.length > size) throw invalid();
        const dest = videoPath(stage,key,true);
        if (value !== 0 && lstatSync(dest).size !== value) throw invalid();
        writeFileSync(dest,chunk,{flag:value === 0 ? "wx" : "a",mode:0o600});
      } else if (kind === "connection" && isConnectionId(key)) {
        writeFileSync(join(stage, `connection-${key}.json`), JSON.stringify(connection(key, value)), {
          flag: "wx",
          mode: 0o600,
        });
      } else if (
        kind === "original" &&
        typeof key === "string" &&
        backupName.test(key) &&
        typeof value === "string"
      ) {
        const backups = join(stage, "backups");
        mkdirSync(backups, { recursive: true, mode: 0o700 });
        writeFileSync(join(backups, key), Buffer.from(value, "base64"), { flag: "wx", mode: 0o600 });
      } else throw invalid();
    }
    if (
      db.prepare("PRAGMA foreign_key_check").get() ||
      db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok"
    )
      throw invalid();
    for (const row of db.prepare("SELECT id,bytes FROM video_jobs WHERE status='completed'").iterate()) {
      if (typeof row.id !== "string" || typeof row.bytes !== "number") throw invalid();
      closeSync(openVideo(stage,row.id,row.bytes));
    }
    if (legacySections) migrateCheckpointSections(db);
    if (legacyCheckpointTimes) recoverCheckpointTimes(db);
    if (legacyTitles) migrateUntitledSessions(db);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

async function restore(file: string, destination: string, expectedDigest?: string) {
  if (existsSync(destination)) throw new BackupError("복원 대상은 아직 존재하지 않는 새 폴더여야 합니다.");
  const stage = mkdtempSync(join(dirname(destination), ".ags-restore-"));
  try {
    await restoreInto(file, stage, expectedDigest);
    if (existsSync(destination)) throw new BackupError("복원 대상이 이미 있습니다.");
    renameSync(stage, destination);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const [command, file, target, extra, ...rest] = process.argv.slice(2);
try {
  if (command === "export" && file && !target) {
    exportState(resolve(process.env.AGS_STATE_DIR || join(homedir(), ".ags", "private")), resolve(file));
    console.log("백업을 저장했습니다 ·", resolve(file));
  } else if (command === "preview" && file && target === undefined) {
    console.log(JSON.stringify(await preview(resolve(file))));
  } else if (command === "restore" && file && target && !rest.length &&
    (extra === undefined || /^--expect-sha256=[a-f0-9]{64}$/.test(extra))) {
    await restore(resolve(file), resolve(target), extra?.slice("--expect-sha256=".length));
    console.log("복원을 완료했습니다 ·", resolve(target));
  } else
    throw new BackupError(
      "사용법: state-backup export <새 백업 파일> 또는 preview <백업 파일> 또는 restore <백업 파일> <새 상태 폴더> [--expect-sha256=<SHA-256>]",
    );
} catch (error) {
  // Database and parser errors can contain private text or values from the backup.
  const safe = error instanceof BackupError;
  console.error(
    safe
      ? error.message
      : "작업을 완료하지 못했습니다. AGS를 종료하고 파일 경로·권한·백업 상태를 확인하세요.",
  );
  process.exitCode = error instanceof BackupChanged ? 2 : 1;
}
