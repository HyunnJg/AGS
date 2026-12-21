import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync, statSync } from "node:fs";
import { atomicWrite } from "./private-settings.ts";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";
import { isWorkspaceShortcut } from "../../../packages/contracts/src/extensions.ts";
import type { ExtensionArg, ExtensionId, ExtensionManifest, ExtensionResult, ExtensionValues, LocalExtension, WorkflowRecoveryTask, WorkflowResultTask, WorkspaceField, WorkspaceModelCall, WorkspaceComparison, WorkspaceOutcome, WorkspaceRecord } from "../../../packages/contracts/src/extensions.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { WorkspaceError } from "./workspace-files.ts";
import { quoteMcp } from "./mcp-quote.ts";
import { ToolApprovals } from "./tool-approvals.ts";
import type { WorkflowHistory } from "./workflow-history.ts";
import { inspectPlugin, installedPlugin, pluginFile, pluginIds } from "./user-plugins.ts";

const bundled = new URL(import.meta.url.endsWith(".ts") ? "../../../examples/extensions/" : "../../../../examples/extensions/", import.meta.url);
// Only reviewed manifests can describe a process. Each manifest pins its script.
const trusted = new Map([
  ["citation", "d562ecdd02a65d28dc3fe40e956a90e8e91fb1d5498d09a6517a836da5ae51fa"],
  ["word-rank", "505689a5bbf5e2459a5790f579889acd55ab86cb8ec6148b92a97515b07dcf77"],
  ["task-list", "cc38401f60b27174c509ab1cc050ff1563e15ca0369422e801f6219cda807f77"],
  ["handoff", "6c6ede35297d0187fcd0a254012487a8dfbdca4f8f77161d632c59ffae60bc77"],
  ["mcp-quote", "a57b15619ba39f3f38c2a76cb18f47d43fcb0fea42f8f348939b3d4cd44b7c6a"],
]);

function definition(id: string) {
  const digest = trusted.get(id);
  if (!digest) throw new WorkspaceError(404, "unknown_extension");
  const manifest: ExtensionManifest = JSON.parse(verifiedSource(new URL(`${id}.manifest.json`, bundled), digest));
  if (manifest.id !== id) throw new WorkspaceError(409, "extension_integrity");
  // The editor runs in the AGS build. Its pinned manifest describes the host feature and its grants.
  if (manifest.runtime === "AGS") return {manifest:{...manifest,sourceDigest:digest},digest,script:new URL(`${id}.manifest.json`,bundled)};
  const script = new URL(`${id}.${manifest.runtime === "Python" ? "py" : "mjs"}`, bundled);
  return {manifest, digest, script};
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
type InputSource = (() => FileReference[]) | { summaries: (ids: string[]) => Promise<Excerpt[]> };
function selected(ids: string[], refs: FileReference[]): Excerpt[] {
  return ids.map(id => {
    const ref = refs.find(row => row.id === id && !row.paused);
    if (!ref) throw new WorkspaceError(409, "extension_selection");
    return {id: ref.id, text: ref.text};
  });
}

function result(raw: string, ranked: boolean, excerpts: Excerpt[], wire: Excerpt[]): ExtensionResult {
  const invalid = () => new WorkspaceError(502, "extension_output");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw invalid(); }
  if (!parsed || typeof parsed !== "object" || !("protocol" in parsed) || parsed.protocol !== 1 ||
      !("rows" in parsed) || !Array.isArray(parsed.rows) || parsed.rows.length > excerpts.length ||
      (ranked && parsed.rows.length !== excerpts.length)) throw invalid();
  const rows: ExtensionResult["rows"] = [];
  for (const row of parsed.rows) {
    const ref = excerpts[wire.findIndex(item => item.id === row?.id)];
    if (!ref || rows.some(item => item.id === ref.id) || !Number.isFinite(row.value) || row.value < 0 ||
        (ranked ? row.value > 1 : !Number.isInteger(row.value) || row.value >= ref.text.split("\n").length))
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

function validatedValues(args: ExtensionArg[], input: unknown): ExtensionValues {
  const invalid = () => new WorkspaceError(400, "extension_args");
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== args.length) throw invalid();
  const entries = args.map(arg => {
    const value = Object.hasOwn(input, arg.key) ? (input as Record<string, unknown>)[arg.key] : undefined;
    switch (arg.type) {
      case "boolean": if (typeof value !== "boolean") throw invalid(); break;
      case "number": if (typeof value !== "number" || !Number.isInteger(value) || value < arg.min || value > arg.max) throw invalid(); break;
      case "select": if (typeof value !== "string" || !arg.options.some(option => option.value === value)) throw invalid(); break;
      case "string": if (typeof value !== "string" || value.length > arg.maxLength) throw invalid(); break;
    }
    return [arg.key, value] as const;
  });
  return Object.fromEntries(entries);
}

const workspaceRecordId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function readComparison(value: unknown): WorkspaceComparison {
  const invalid = () => new WorkspaceError(400,"workspace_record");
  if (!value || typeof value !== "object" || !("outcomes" in value) || !Array.isArray(value.outcomes) ||
      value.outcomes.length !== 2 || !("selected" in value)) throw invalid();
  const outcomes: WorkspaceOutcome[] = value.outcomes.map((entry:unknown) => {
    if (!entry || typeof entry !== "object" || !("target" in entry) || !isModelSelection(entry.target) ||
        !("result" in entry) || !entry.result || typeof entry.result !== "object") throw invalid();
    const {provider,model} = entry.target;
    const result = entry.result;
    const logId = "logId" in result ? result.logId : undefined;
    if (logId !== undefined && (typeof logId !== "string" || !workspaceRecordId.test(logId))) throw invalid();
    const log = logId ? {logId} : {};
    if (!("ok" in result)) throw invalid();
    if (result.ok === true && "answer" in result && typeof result.answer === "string" && result.answer.trim() &&
        result.answer.length <= 16_000 && "limited" in result && typeof result.limited === "boolean")
      return {target:{provider,model},result:{ok:true,answer:result.answer,limited:result.limited,...log}};
    if (result.ok === false && "error" in result && typeof result.error === "string" && result.error.trim() && result.error.length <= 1000)
      return {target:{provider,model},result:{ok:false,error:result.error,...log}};
    throw invalid();
  });
  if (new Set(outcomes.map(o => JSON.stringify(o.target))).size !== 2) throw invalid();
  const selected = value.selected;
  if (selected !== null && !((selected === 0 || selected === 1) && outcomes[selected]?.result.ok)) throw invalid();
  return {outcomes,selected};
}

function workspaceRecord(value: unknown, fields: WorkspaceField[], modelCall?:WorkspaceModelCall): WorkspaceRecord {
  const invalid = () => new WorkspaceError(400,"workspace_record");
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" ||
      !workspaceRecordId.test(value.id) || !("values" in value)) throw invalid();
  const data = value.values;
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== fields.length) throw invalid();
  const entries = fields.map(({key},index) => {
    const text = Object.hasOwn(data,key) ? (data as Record<string,unknown>)[key] : undefined;
    const limit = modelCall?.targetCount === 2 && modelCall.outputField === key ? 16_000 : index === 0 ? 120 : 4000;
    if (typeof text !== "string" || text.length > limit || (index === 0 && !text.trim())) throw invalid();
    return [key,text];
  });
  const values = Object.fromEntries(entries);
  if (modelCall?.targetCount === 2) {
    if (!("comparison" in value) || !values[modelCall.inputField]?.trim()) throw invalid();
    const comparison = readComparison(value.comparison);
    const chosen = comparison.selected === null ? undefined : comparison.outcomes[comparison.selected]?.result;
    if (values[modelCall.outputField] !== (chosen?.ok ? chosen.answer : "")) throw invalid();
    return {id:value.id,values,comparison};
  }
  return {id:value.id,values};
}

export class LocalExtensions {
  private directory: string;
  private python: string;
  private active = new Map<ExtensionId, AbortController>();
  private frameTickets = new Map<ExtensionId, string>();
  private tools = new ToolApprovals();
  private mcp = {connection:"", enabled:false};
  private history:WorkflowHistory | undefined;
  constructor(directory: string, python = process.env.AGS_EXTENSION_PYTHON ?? "", history?:WorkflowHistory) {
    this.history = history;
    this.directory = directory;
    this.python = python;
  }
  private receipt(id: ExtensionId) { return join(this.directory, `extension-${id}.approval`); }
  private definition(id: string) {
    return id.startsWith("user-") ? installedPlugin(this.directory,id) : definition(id);
  }
  install(body: unknown) {
    if (!body || typeof body !== "object" || !("source" in body)) throw new WorkspaceError(400,"plugin_manifest");
    const {manifest,digest,source} = inspectPlugin(body.source);
    if (!("reviewed" in body) || body.reviewed !== true || !("digest" in body) || body.digest !== digest)
      throw new WorkspaceError(409,"extension_consent");
    const path = pluginFile(this.directory,manifest.id,!!(manifest.fields || manifest.workflow));
    if (existsSync(pluginFile(this.directory,manifest.id))) throw new WorkspaceError(409,"plugin_exists");
    if (pluginIds(this.directory).length >= 16) throw new WorkspaceError(409,"plugin_limit");
    // A fresh installation always starts disabled, including recovery after partial removal.
    rmSync(this.receipt(manifest.id),{force:true});
    rmSync(join(this.directory,`extension-${manifest.id}.settings.json`),{force:true});
    rmSync(this.recordsPath(manifest.id),{force:true});
    this.history?.remove(manifest.id);
    atomicWrite(path,source);
    return this.list();
  }
  remove(id: string, body: unknown) {
    const path = pluginFile(this.directory,id);
    const {digest} = installedPlugin(this.directory,id);
    if (!body || typeof body !== "object" || !("digest" in body) || body.digest !== digest)
      throw new WorkspaceError(409,"extension_settings_changed");
    this.active.get(id)?.abort();
    this.frameTickets.delete(id);
    rmSync(this.receipt(id),{force:true});
    rmSync(join(this.directory,`extension-${id}.settings.json`),{force:true});
    rmSync(this.recordsPath(id),{force:true});
    this.history?.remove(id);
    rmSync(path);
    return this.list();
  }
  private approved(id: ExtensionId, digest: string) {
    if (!this.directory) return false;
    if (id==="mcp-quote") return !!this.mcp.connection && this.mcp.enabled && trusted.get(id)===digest;
    try { return readFileSync(this.receipt(id), "utf8") === digest; } catch { return false; }
  }
  private preferences(manifest: ExtensionManifest, digest: string) {
    const path = join(this.directory, `extension-${manifest.id}.settings.json`);
    let values = Object.fromEntries(manifest.args.map(arg => [arg.key, arg.default]));
    if (this.directory && existsSync(path)) {
      try {
        const saved = JSON.parse(readFileSync(path, "utf8"));
        // Older workspaces had no settings and could persist an empty object.
        const legacy = manifest.fields && saved.values && typeof saved.values === "object" &&
          !Array.isArray(saved.values) && Object.keys(saved.values).length === 0;
        if (!legacy && (saved.digest === digest || manifest.compatibleSettingsDigests?.includes(saved.digest)))
          values = validatedValues(manifest.args, saved.values);
      } catch { throw new WorkspaceError(503, "extension_storage"); }
    }
    return {path, values, revision: createHash("sha256").update(JSON.stringify(values)).digest("hex")};
  }
  saveArgs(key: string, body: unknown) {
    const {manifest, digest} = this.definition(key);
    if (!this.directory) throw new WorkspaceError(503, "extension_storage");
    const current = this.preferences(manifest, digest);
    if (!body || typeof body !== "object" || !("values" in body)) throw new WorkspaceError(400, "extension_args");
    if (!("digest" in body) || body.digest !== digest || !("revision" in body) || body.revision !== current.revision)
      throw new WorkspaceError(409, "extension_settings_changed");
    const values = validatedValues(manifest.args, body.values);
    if (manifest.fields && !isWorkspaceShortcut(values)) throw new WorkspaceError(400,"extension_args");
    atomicWrite(current.path, JSON.stringify({digest, values}));
    this.tools.revoke(key);
    return this.list();
  }
  private workflowPlugins(rows: {plugin:string}[]) {
    const plugins = this.list(new Set(rows.map(row => row.plugin)));
    return new Map(plugins.map(item => [item.id,item]));
  }
  recoveryTasks(): WorkflowRecoveryTask[] {
    const rows = this.history?.recoverable() ?? [];
    if (!rows.length) return [];
    const byId = this.workflowPlugins(rows);
    const tasks: WorkflowRecoveryTask[] = [];
    for (const row of rows) {
      const item = byId.get(row.plugin);
      const step = item?.workflow?.steps[row.index];
      if (item?.digest === row.digest && item.workflowPath && item.workflow && step?.kind === "model-call") {
        tasks.push({title:item.title,workflowPath:item.workflowPath,runId:row.runId,stepId:step.id,
          index:row.index,stepCount:item.workflow.steps.length,status:row.status,updated:row.updated});
      }
    }
    return tasks;
  }
  workflowResults(): WorkflowResultTask[] {
    const rows = this.history?.completed() ?? [];
    if (!rows.length) return [];
    const byId = this.workflowPlugins(rows);
    const results: WorkflowResultTask[] = [];
    for (const row of rows) {
      const item = byId.get(row.plugin);
      if (item?.digest !== row.digest || !item.workflowPath || item.workflow?.steps.length !== row.stepCount) continue;
      // Local steps can follow the final model call.
      const index = item.workflow.steps.findLastIndex(step => step.kind === "model-call");
      const step = item.workflow.steps[index];
      if (!step || !this.history?.completedCall(row.runId,index,step.id)) continue;
      results.push({title:item.title,workflowPath:item.workflowPath,runId:row.runId,stepId:step.id,
        index,stepCount:row.stepCount,status:"completed",updated:row.updated});
      if (results.length === 5) break;
    }
    return results;
  }
  list(only?: ReadonlySet<string>): LocalExtension[] {
    const ids = [...trusted.keys(), ...pluginIds(this.directory)];
    return (only ? ids.filter(id => only.has(id)) : ids).map(id => {
      const {manifest, digest, script} = this.definition(id);
      let available = manifest.runtime !== "Python" || (isAbsolute(this.python) && existsSync(this.python));
      if (!manifest.sourceDigest) available = false;
      else try { verifiedSource(script, manifest.sourceDigest); } catch { available = false; }
      const {values, revision} = this.preferences(manifest, digest);
      const enabled = this.approved(id, digest);
      const item: LocalExtension = {...manifest, title: manifest.name, digest, available, enabled, values, revision};
      if (manifest.runtime==="MCP" && this.mcp.connection) item.connection=this.mcp.connection;
      if (manifest.runtime==="MCP" || manifest.runtime==="Python" || manifest.runtime==="JavaScript") {
        if (available && enabled) item.activation=this.tools.grant(id);
        else this.tools.revoke(id);
      }
      if (available && enabled && (manifest.runtime === "Browser JavaScript" || manifest.slots.includes("workspace") || manifest.workflow)) {
        const ticket = this.frameTickets.get(id) ?? randomUUID();
        this.frameTickets.set(id, ticket);
        if (manifest.workflow) item.workflowPath = `/api/settings/plugins/${id}/workflow/${ticket}`;
        else if (manifest.slots.includes("workspace")) {
          item.workspaceRecords = `/api/settings/plugins/${id}/records/${ticket}`;
          if (manifest.modelCall) item.workspaceModels = `/api/settings/plugins/${id}/models/${ticket}`;
        }
        else if (manifest.slots.includes("panel") && manifest.permissions.includes("draft:insert")) {
          item.panelFrame = `/panel-frame/${id}/${ticket}`;
          item.panelScript = `/panel-script/${id}/${ticket}`;
        } else if (id.startsWith("user-")) item.displayScript = `/display-script/${id}/${ticket}`;
        else item.displayFrame = `/display-frame/${id}/${ticket}`;
      }
      return item;
    });
  }
  private disconnect() {
    this.active.get("mcp-quote")?.abort();
    this.tools.revoke("mcp-quote");
    this.mcp={connection:"",enabled:false};
  }
  async connect(body:unknown, signal:AbortSignal) {
    if (!this.directory || !body || typeof body!=="object" || !("connected" in body) ||
      typeof body.connected!=="boolean" || Object.keys(body).some(k=>k!=="connected" && k!=="digest"))
      throw new WorkspaceError(400,"extension_consent");
    if (!body.connected) {
      this.disconnect();
      return this.list();
    }
    const {manifest,script,digest}=definition("mcp-quote");
    if (!("digest" in body) || body.digest!==digest) throw new WorkspaceError(409,"extension_consent");
    if (this.active.has(manifest.id) || this.mcp.connection) throw new WorkspaceError(409,"extension_busy");
    const controller=new AbortController();
    this.active.set(manifest.id,controller);
    const deadline=AbortSignal.any([controller.signal,signal,AbortSignal.timeout(5000)]);
    try {
      await quoteMcp(verifiedSource(script,manifest.sourceDigest),deadline);
      if (deadline.aborted) throw new WorkspaceError(503,"extension_stopped");
      this.mcp={connection:randomUUID(),enabled:false};
      return this.list();
    } finally { this.active.delete(manifest.id); }
  }
  configure(key: string, body: unknown) {
    const {manifest, script, digest} = this.definition(key);
    const id = manifest.id;
    if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean")
      throw new WorkspaceError(400, "extension_consent");
    if (!this.directory) throw new WorkspaceError(503, "extension_storage");
    const path = this.receipt(id);
    if (body.enabled) {
      if (!("digest" in body) || body.digest !== digest || !("approved" in body) || body.approved !== true)
        throw new WorkspaceError(409, "extension_consent");
      if (!manifest.sourceDigest) throw new WorkspaceError(409,"extension_integrity");
      verifiedSource(script, manifest.sourceDigest);
      if (!this.list().find(row => row.id === id)?.available) throw new WorkspaceError(409, "extension_runtime");
      if (manifest.runtime==="MCP") {
        if (!this.mcp.connection || !("connection" in body) || body.connection!==this.mcp.connection)
          throw new WorkspaceError(409,"extension_connection");
        this.mcp.enabled=true;
      } else atomicWrite(path, digest);
      this.active.get(id)?.abort();
      this.frameTickets.delete(id);
    } else {
      this.frameTickets.delete(id);
      this.active.get(id)?.abort();
      if (manifest.runtime==="MCP") this.mcp.enabled=false;
      else rmSync(path, {force: true});
    }
    this.tools.revoke(id);
    this.history?.revoke(id);
    return this.list();
  }
  requireWorkflow(id: string, ticket: string) {
    const {manifest, digest} = this.definition(id);
    if (!manifest.workflow || this.frameTickets.get(id) !== ticket || !this.approved(id, digest))
      throw new WorkspaceError(403, "extension_disabled");
    return {plan:manifest.workflow,scope:{plugin:id,digest,title:manifest.name}};
  }

  reserveWorkflow(id: string) {
    if (this.active.has(id)) throw new WorkspaceError(409, "extension_busy");
    const controller = new AbortController();
    this.active.set(id, controller);
    return {signal:controller.signal, release:() => this.active.delete(id)};
  }

  private recordsPath(id: string) { return join(this.directory,`extension-${id}.records.json`); }
  requireWorkspace(id: string, ticket: string, permission: "plugin-storage:readwrite" | "models:invoke") {
    const {manifest,digest} = this.definition(id);
    const fields = manifest.fields;
    if (!fields || !manifest.slots.includes("workspace") || !manifest.permissions.includes(permission))
      throw new WorkspaceError(403,"workspace_permissions");
    if (this.frameTickets.get(id) !== ticket || !this.approved(id,digest)) throw new WorkspaceError(403,"extension_disabled");
    return {...manifest,fields};
  }
  async withWorkspaceCall<T>(id: string, ticket: string, run: (signal:AbortSignal)=>Promise<T>) {
    this.requireWorkspace(id,ticket,"models:invoke");
    if (this.active.has(id)) throw new WorkspaceError(409,"extension_busy");
    const controller = new AbortController();
    this.active.set(id,controller);
    try { return await run(controller.signal); } finally { this.active.delete(id); }
  }
  workspaceRecords(id: string, ticket: string, method: "GET" | "PUT" | "DELETE", body?: unknown) {
    const {fields,modelCall} = this.requireWorkspace(id,ticket,"plugin-storage:readwrite");
    const path = this.recordsPath(id);
    let rows: WorkspaceRecord[] = [];
    if (existsSync(path)) {
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
        const data = JSON.parse(readFileSync(path,"utf8"));
        if (!Array.isArray(data) || data.length > 100) throw new Error();
        rows = data.map(row => workspaceRecord(row,fields,modelCall));
      } catch { throw new WorkspaceError(503,"extension_storage"); }
    }
    if (method === "GET") return rows;
    if (method === "DELETE") {
      if (!body || typeof body !== "object" || !("id" in body) || typeof body.id !== "string" || !workspaceRecordId.test(body.id))
        throw new WorkspaceError(400,"workspace_record");
      rows = rows.filter(row => row.id !== body.id);
    } else {
      const row = workspaceRecord(body,fields,modelCall);
      const previous = rows.find(item => item.id === row.id);
      if (previous) {
        if (JSON.stringify(previous) !== JSON.stringify(row)) throw new WorkspaceError(409,"workspace_record_conflict");
        return rows;
      }
      rows.unshift(row);
    }
    const serialized = JSON.stringify(rows);
    if (rows.length > 100 || Buffer.byteLength(serialized) > 1024 * 1024) throw new WorkspaceError(409,"workspace_full");
    atomicWrite(path,serialized);
    return rows;
  }
  stop() {
    this.disconnect();
    this.tools = new ToolApprovals();
    for (const controller of this.active.values()) controller.abort("shutdown");
  }
  requireHandoff() {
    const {digest} = definition("handoff");
    if (!this.approved("handoff",digest)) throw new WorkspaceError(403,"extension_disabled");
  }
  browserSource(key: string, ticket: string, kind: "display-frame" | "display-script" | "panel-frame" | "panel-script") {
    const panel = kind.startsWith("panel-");
    const userScript = kind !== "display-frame";
    if (userScript !== key.startsWith("user-") || this.frameTickets.get(key) !== ticket) throw new WorkspaceError(403, "extension_disabled");
    const {manifest, digest, script} = this.definition(key);
    if (manifest.runtime !== "Browser JavaScript" || !manifest.slots.includes(panel ? "panel" : "display") ||
        !manifest.permissions.includes(panel ? "draft:insert" : "reply-display:read")) throw new WorkspaceError(403, "extension_scope");
    if (!this.approved(key, digest)) throw new WorkspaceError(403, "extension_disabled");
    return verifiedSource(script, manifest.sourceDigest);
  }
  private tool(key:string, session:string, memory:boolean) {
    const {manifest, script, digest} = definition(key);
    const {id, runtime} = manifest;
    if (runtime !== "JavaScript" && runtime !== "Python" && runtime !== "MCP") throw new WorkspaceError(403, "extension_scope");
    if (!this.approved(id, digest)) throw new WorkspaceError(403, "extension_disabled");
    if ((runtime==="MCP" && memory) || !manifest.permissions.includes("input:read") || (memory ?
      !manifest.slots.includes("ranker") || !manifest.permissions.includes("selected-summaries:read") :
      !manifest.permissions.includes("selected-excerpts:read"))) throw new WorkspaceError(403,"extension_scope");
    const {values,revision}=this.preferences(manifest,digest);
    return {manifest,script,values,target:{id,session,memory,digest,revision}};
  }
  prepare(key:string, session:string, body:unknown, memory:boolean) {
    return this.tools.prepare(this.tool(key,session,memory).target,body);
  }
  async run(key: string, body: unknown, source: InputSource, signal: AbortSignal, session:string) {
    const memory = typeof source !== "function";
    const {manifest,script,values,target}=this.tool(key,session,memory);
    const {id,runtime}=manifest;
    const {ids,input,activation}=this.tools.take(target,body);
    const code = verifiedSource(script, manifest.sourceDigest);
    if (this.active.has(id)) throw new WorkspaceError(409, "extension_busy");
    const controller = new AbortController();
    this.active.set(id, controller);
    const deadline = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(5000)]);
    const checkActive = () => {
      if (deadline.aborted || !this.approved(id,target.digest) || !this.tools.current(id,activation))
        throw new WorkspaceError(403, "extension_disabled");
      if (this.preferences(manifest,target.digest).revision!==target.revision) throw new WorkspaceError(409,"extension_settings_changed");
    };
    try {
      const excerpts = memory ? await source.summaries(ids) : selected(ids, source());
      checkActive();
      const verifySelection=(current:Excerpt[])=>{
        if (current.length!==excerpts.length || current.some((ref,i)=>ref.id!==excerpts[i]?.id || ref.text!==excerpts[i]?.text))
          throw new WorkspaceError(409,"extension_selection");
      };
      // Keep the memory and MCP source identifiers on the host.
      const wire = memory || runtime==="MCP" ? excerpts.map((ref, i) => ({id: String(i), text: ref.text})) : excerpts;
      const payload = JSON.stringify({protocol:1,args:values,input,excerpts:wire});
      if (Buffer.byteLength(payload) > 128 * 1024) throw new WorkspaceError(413, "extension_size");
      let raw:string;
      if (runtime==="MCP") {
        if (memory) throw new WorkspaceError(403,"extension_scope");
        const response=await quoteMcp(code,deadline,()=>{
          checkActive();
          verifySelection(selected(ids,source()));
          return {input,excerpts:wire.map(ref=>ref.text)};
        });
        if (!response) throw new WorkspaceError(502,"extension_output");
        raw=response;
      } else {
        const args = runtime === "Python" ? ["-I", "-S", "-B", "-X", "utf8", "-c", code]
          : ["--permission", "--input-type=module", "-e", code];
        const binary = runtime === "Python" ? this.python : process.execPath;
        if (!isAbsolute(binary)) throw new WorkspaceError(409, "extension_runtime");
        raw = await runProcess(binary, args, payload, deadline);
      }
      verifySelection(memory ? await source.summaries(ids) : selected(ids,source()));
      checkActive();
      return result(raw, manifest.slots.includes("ranker"), excerpts, wire);
    } finally { this.active.delete(id); }
  }
}
