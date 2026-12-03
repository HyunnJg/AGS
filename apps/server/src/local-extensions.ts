import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { ExtensionId, ExtensionResult, LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import { maxReferences, type FileReference } from "../../../packages/contracts/src/workspace.ts";
import { WorkspaceError } from "./workspace-files.ts";

const bundled = new URL(import.meta.url.endsWith(".ts") ? "../../../examples/extensions/" : "../../../../examples/extensions/", import.meta.url);
const catalog = [
  {id: "citation", title: "인용 검증기", runtime: "Python", file: "citation.py",
    digest: "cd08d9650c38e138f72b665fbcd441b58443f0a204092b3bd8ca55d8c81efc9b"},
  {id: "word-rank", title: "낱말 순위", runtime: "JavaScript", file: "word-rank.mjs",
    digest: "415f532df22e410831921d2514a40fc79ca7c3506db5833cbe185213603b9f8e"},
] as const;

function definition(id: string) {
  const item = catalog.find(row => row.id === id);
  if (!item) throw new WorkspaceError(404, "unknown_extension");
  return item;
}

export function verifiedSource(file: URL, digest: string) {
  try {
    if (statSync(file).size <= 32_768) {
      const source = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
      if (createHash("sha256").update(source).digest("hex") === digest) return source;
    }
  } catch { /* Missing and changed assets both fail closed. */ }
  throw new WorkspaceError(409, "extension_integrity");
}

type Excerpt = Pick<FileReference, "id" | "text">;
function selected(ids: unknown, refs: FileReference[]): Excerpt[] {
  if (!Array.isArray(ids) || !ids.length || ids.length > maxReferences || new Set(ids).size !== ids.length)
    throw new WorkspaceError(400, "extension_selection");
  return ids.map(id => {
    const ref = refs.find(row => row.id === id && !row.paused);
    if (!ref) throw new WorkspaceError(409, "extension_selection");
    return {id: ref.id, text: ref.text};
  });
}

function result(raw: string, id: ExtensionId, excerpts: Excerpt[]): ExtensionResult {
  const invalid = () => new WorkspaceError(502, "extension_output");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw invalid(); }
  if (!parsed || typeof parsed !== "object" || !("protocol" in parsed) || parsed.protocol !== 1 ||
      !("rows" in parsed) || !Array.isArray(parsed.rows) || parsed.rows.length > excerpts.length ||
      (id === "word-rank" && parsed.rows.length !== excerpts.length)) throw invalid();
  const rows: ExtensionResult["rows"] = [];
  for (const row of parsed.rows) {
    const ref = excerpts.find(item => item.id === row?.id);
    if (!ref || rows.some(item => item.id === ref.id) || !Number.isFinite(row.value) || row.value < 0 ||
        (id === "citation" ? !Number.isInteger(row.value) || row.value >= ref.text.split("\n").length : row.value > 1))
      throw invalid();
    rows.push({id: ref.id, value: row.value});
  }
  return {protocol: 1, rows};
}

function runProcess(binary: string, args: string[], payload: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {cwd: tmpdir(), shell: false, windowsHide: true,
      env: process.platform === "win32" ? {SystemRoot: process.env.SystemRoot} : {},
      stdio: ["pipe", "pipe", "ignore"], signal, killSignal: "SIGKILL"});
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 8192) chunks.push(chunk);
      else child.kill("SIGKILL");
    });
    child.stdin.on("error", () => { /* close also reports early exit */ });
    child.on("error", () => reject(new WorkspaceError(503, "extension_stopped")));
    child.once("close", code => {
      if (code !== 0 || signal.aborted || size > 8192) reject(new WorkspaceError(503, "extension_stopped"));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
    child.stdin.end(payload);
  });
}

export class LocalExtensions {
  private directory: string;
  private python: string;
  private active = new Map<ExtensionId, AbortController>();
  constructor(directory: string, python = process.env.AGS_EXTENSION_PYTHON ?? "") {
    this.directory = directory;
    this.python = python;
  }
  private receipt(id: ExtensionId) { return join(this.directory, `extension-${id}.approval`); }
  private approved(id: ExtensionId, digest: string) {
    if (!this.directory) return false;
    try { return readFileSync(this.receipt(id), "utf8") === digest; } catch { return false; }
  }
  list(): LocalExtension[] {
    return catalog.map(({id, title, runtime, digest, file}) => {
      let available = id === "word-rank" || (isAbsolute(this.python) && existsSync(this.python));
      try { verifiedSource(new URL(file, bundled), digest); } catch { available = false; }
      return {id, title, runtime, digest, available, enabled: this.approved(id, digest)};
    });
  }
  configure(key: string, body: unknown) {
    const {id, file, digest} = definition(key);
    if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean")
      throw new WorkspaceError(400, "extension_consent");
    if (!this.directory) throw new WorkspaceError(503, "extension_storage");
    const path = this.receipt(id);
    if (body.enabled) {
      if (!("digest" in body) || body.digest !== digest || !("approved" in body) || body.approved !== true)
        throw new WorkspaceError(409, "extension_consent");
      verifiedSource(new URL(file, bundled), digest);
      if (!this.list().find(row => row.id === id)?.available) throw new WorkspaceError(409, "extension_runtime");
      const temporary = `${path}.${randomUUID()}`;
      try { writeFileSync(temporary, digest, {mode: 0o600, flag: "wx"}); renameSync(temporary, path); }
      finally { rmSync(temporary, {force: true}); }
    } else {
      this.active.get(id)?.abort();
      rmSync(path, {force: true});
    }
    return this.list();
  }
  stop() { for (const controller of this.active.values()) controller.abort(); }
  async run(key: string, body: unknown, references: () => FileReference[], signal: AbortSignal) {
    const {id, file, digest} = definition(key);
    if (!this.approved(id, digest)) throw new WorkspaceError(403, "extension_disabled");
    if (!body || typeof body !== "object" || !("approved" in body) || body.approved !== true ||
        !("digest" in body) || body.digest !== digest || !("ids" in body) || !("input" in body) ||
        typeof body.input !== "string" || !body.input.trim() || body.input.length > 2000)
      throw new WorkspaceError(400, "extension_consent");
    const excerpts = selected(body.ids, references());
    const payload = JSON.stringify({protocol: 1, input: body.input, excerpts});
    if (Buffer.byteLength(payload) > 128 * 1024) throw new WorkspaceError(413, "extension_size");
    const source = verifiedSource(new URL(file, bundled), digest);
    if (this.active.has(id)) throw new WorkspaceError(409, "extension_busy");
    const controller = new AbortController();
    this.active.set(id, controller);
    const deadline = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(5000)]);
    try {
      const args = id === "citation" ? ["-I", "-S", "-B", "-X", "utf8", "-c", source]
        : ["--permission", "--input-type=module", "-e", source];
      const binary = id === "citation" ? this.python : process.execPath;
      if (!isAbsolute(binary)) throw new WorkspaceError(409, "extension_runtime");
      const raw = await runProcess(binary, args, payload, deadline);
      if (deadline.aborted || !this.approved(id, digest)) throw new WorkspaceError(403, "extension_disabled");
      selected(body.ids, references());
      return result(raw, id, excerpts);
    } finally { this.active.delete(id); }
  }
}
