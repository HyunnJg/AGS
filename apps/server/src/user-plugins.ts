import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionArg, ExtensionManifest, WorkflowPreview, WorkflowStepKind } from "../../../packages/contracts/src/extensions.ts";
import { WorkspaceError } from "./workspace-files.ts";
import { isWorkspaceShortcut, shortcutPlacements } from "../../../packages/contracts/src/extensions.ts";

export const maxPluginBytes = 32_768;
const idPattern = /^user-[a-z][a-z0-9-]{0,39}$/;
const invalid = () => new WorkspaceError(400, "plugin_manifest");

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw invalid();
}
function label(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw invalid();
  return value;
}
function argument(raw: unknown): ExtensionArg {
  const arg = record(raw);
  const key = label(arg.key,32);
  if (!/^[a-z][a-zA-Z0-9]*$/.test(key) || key in Object.prototype || key === "prototype") throw invalid();
  const base = {key, label:label(arg.label,64), description:label(arg.description,240)};
  const keys = ["key","label","description","type","default"];
  switch (arg.type) {
    case "boolean":
      fields(arg,keys);
      if (typeof arg.default !== "boolean") throw invalid();
      return {...base,type:"boolean",default:arg.default};
    case "string": {
      fields(arg,[...keys,"maxLength"]);
      const limit = arg.maxLength;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 512 ||
        typeof arg.default !== "string" || arg.default.length > limit) throw invalid();
      return {...base,type:"string",default:arg.default,maxLength:limit};
    }
    case "number": {
      fields(arg,[...keys,"min","max"]);
      const {min,max,default:value} = arg;
      if (typeof min !== "number" || typeof max !== "number" || typeof value !== "number" ||
          ![min,max,value].every(Number.isSafeInteger) || value < min || value > max) throw invalid();
      return {...base,type:"number",default:value,min,max};
    }
    case "select": {
      fields(arg,[...keys,"options"]);
      if (!Array.isArray(arg.options) || !arg.options.length || arg.options.length > 16) throw invalid();
      const options = arg.options.map(raw => {
        const entry = record(raw);
        fields(entry,["value","label"]);
        return {value:label(entry.value,64),label:label(entry.label,64)};
      });
      const value = arg.default;
      if (typeof value !== "string" || !options.some(o => o.value === value) ||
          new Set(options.map(o => o.value)).size !== options.length) throw invalid();
      return {...base,type:"select",default:value,options};
    }
    default: throw invalid();
  }
}

export function inspectPlugin(raw: unknown) {
  const {manifest, digest, source} = previewPlugin(raw);
  const installed: ExtensionManifest = "workflow" in manifest
    ? {...manifest, runtime:"AGS", args:[], inputLabel:"실행 입력", sourceDigest:digest}
    : manifest;
  return {manifest: installed, digest, source};
}

export function previewPlugin(raw: unknown) {
  if (typeof raw !== "string" || !raw || raw.includes("\0")) throw invalid();
  if (Buffer.byteLength(raw) > maxPluginBytes) throw new WorkspaceError(413,"extension_size");
  const source = raw.replace(/^\uFEFF/,"").replaceAll("\r\n","\n");
  if (source.trimStart().startsWith("{")) return inspectPackage(source);
  const header = /^\/\* @ags-plugin\s+([\s\S]*?)\*\//.exec(source);
  if (!header || !source.slice(header[0].length).trim()) throw invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(header[1] ?? ""); } catch { throw invalid(); }
  const meta = record(parsed);
  fields(meta,["id","name","description","version","slots","permissions","args"]);
  const id = label(meta.id,45);
  if (!idPattern.test(id)) throw invalid();
  const slot = Array.isArray(meta.slots) && meta.slots.length === 1 ? meta.slots[0] : undefined;
  if (slot !== "display" && slot !== "panel") throw new WorkspaceError(400,"plugin_permissions");
  const permission = slot === "panel" ? "draft:insert" : "reply-display:read";
  if (!Array.isArray(meta.permissions) || meta.permissions.length !== 1 || meta.permissions[0] !== permission)
    throw new WorkspaceError(400,"plugin_permissions");
  if (!Array.isArray(meta.args) || meta.args.length > 12) throw invalid();
  const args = meta.args.map(argument);
  if (new Set(args.map(a => a.key)).size !== args.length) throw invalid();
  const digest = createHash("sha256").update(source).digest("hex");
  const manifest: ExtensionManifest = {id,name:label(meta.name,64),description:label(meta.description,320),
    version:label(meta.version,32),inputLabel:slot === "panel" ? "도구 입력" : "답변 표시문",runtime:"Browser JavaScript",slots:[slot],
    permissions:[permission],args,sourceDigest:digest};
  return {manifest,digest,source};
}
function inspectWorkflow(meta: Record<string, unknown>, source: string) {
  fields(meta, ["format", "id", "name", "description", "version", "slots", "permissions", "workflow"]);
  const id = label(meta.id, 45);
  if (meta.format !== 1 || !idPattern.test(id)) throw invalid();
  const workflow = record(meta.workflow);
  fields(workflow, ["timeoutSeconds", "steps"]);
  const {timeoutSeconds, steps: rawSteps} = workflow;
  if (typeof timeoutSeconds !== "number" || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 120 ||
      !Array.isArray(rawSteps) || rawSteps.length < 1 || rawSteps.length > 4) throw invalid();

  const ids = new Set(["input"]);
  let previous = "input";
  const steps = rawSteps.map(raw => {
    const step = record(raw);
    fields(step, step.kind === "model-call" ? ["id", "kind", "input", "instruction"] : ["id", "kind", "input"]);
    const stepId = label(step.id, 32);
    if (!/^[a-z][a-z0-9-]*$/.test(stepId) || ids.has(stepId) || step.input !== previous) throw invalid();
    if (step.kind !== "trim-text" && step.kind !== "model-call") throw invalid();
    const kind: WorkflowStepKind = step.kind;
    const input = previous;
    ids.add(stepId);
    previous = stepId;
    return {id: stepId, kind, input, ...(step.instruction !== undefined && {instruction: label(step.instruction, 320)})};
  });
  const permissions: WorkflowPreview["permissions"] = ["input:read"];
  if (steps.some(step => step.kind === "model-call")) permissions.push("models:invoke");
  const requested = meta.permissions;
  if (!Array.isArray(requested) || requested.length !== permissions.length ||
      !permissions.every(permission => requested.includes(permission))) throw new WorkspaceError(400, "plugin_permissions");
  const manifest: WorkflowPreview = {
    id, name: label(meta.name, 64), version: label(meta.version, 32), description: label(meta.description, 320),
    slots: ["workflow"], permissions, workflow: {timeoutSeconds, steps},
  };
  return {manifest, digest: createHash("sha256").update(source).digest("hex"), source};
}

// The host defines these settings. A package can suggest defaults but cannot supply a route or handler.
function shortcutArgs(value: unknown, name: string): ExtensionArg[] {
  const shortcut = value === undefined ? {placement:"hidden",label:name.replace(/[\p{Zl}\p{Zp}]/gu," "),order:50} : value;
  if (!isWorkspaceShortcut(shortcut)) throw invalid();
  return [
    {key:"placement",label:"표시 위치",type:"select",default:shortcut.placement,
      options:Object.entries(shortcutPlacements).map(([value,label]) => ({value,label})),
      description:"왼쪽 목록은 유지됩니다. 작업실을 켜면 선택한 위치에도 표시됩니다."},
    {key:"label",label:"표시 이름",type:"string",maxLength:64,default:shortcut.label.trim(),
      description:"바로가기에 사용할 이름을 입력하세요. 작업실 이름은 그대로 유지됩니다."},
    {key:"order",label:"표시 순서",type:"number",min:0,max:99,default:shortcut.order,
      description:"0~99 중 작은 숫자부터 표시합니다."},
  ];
}

function inspectPackage(source: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { throw invalid(); }
  const meta = record(parsed);
  if (Array.isArray(meta.slots) && meta.slots.length === 1 && meta.slots[0] === "workflow") return inspectWorkflow(meta, source);
  fields(meta,["format","id","name","version","description","slots","permissions","fields","modelCall","shortcut"]);
  const id = label(meta.id,45);
  if (meta.format !== 1 || !idPattern.test(id) || !Array.isArray(meta.fields) || !meta.fields.length || meta.fields.length > 8) throw invalid();
  const requested = meta.permissions;
  const permissions: ExtensionManifest["permissions"] = ["plugin-storage:readwrite"];
  if (meta.modelCall !== undefined) {
    permissions.push("models:invoke");
    if (Array.isArray(requested) && requested.includes("draft:insert")) permissions.push("draft:insert");
  }
  if (!Array.isArray(meta.slots) || meta.slots.length !== 1 || meta.slots[0] !== "workspace" ||
      !Array.isArray(requested) || requested.length !== permissions.length ||
      !permissions.every(permission => requested.includes(permission)))
    throw new WorkspaceError(400,"workspace_permissions");
  const schema = meta.fields.map(raw => {
    const field = record(raw);
    fields(field,["key","label"]);
    const key = label(field.key,32);
    if (!/^[a-z][a-zA-Z0-9]*$/.test(key) || key in Object.prototype || key === "prototype") throw invalid();
    return {key,label:label(field.label,64)};
  });
  if (new Set(schema.map(f => f.key)).size !== schema.length) throw invalid();
  const digest = createHash("sha256").update(source).digest("hex");
  let modelCall: ExtensionManifest["modelCall"];
  if (meta.modelCall !== undefined) {
    const action = record(meta.modelCall);
    fields(action,["inputField","outputField","targetCount"]);
    if (action.targetCount !== undefined && action.targetCount !== 2) throw invalid();
    const inputField = label(action.inputField,32), outputField = label(action.outputField,32);
    if (!schema.some(f => f.key === inputField) || !schema.slice(1).some(f => f.key === outputField) || inputField === outputField) throw invalid();
    modelCall = {inputField,outputField,...(action.targetCount === 2 && {targetCount:2})};
  }
  const name = label(meta.name,64);
  const manifest: ExtensionManifest = {id,name,description:label(meta.description,320),version:label(meta.version,32),
    fields:schema,inputLabel:"",runtime:"AGS",slots:["workspace"],permissions, ...(modelCall && {modelCall}),
    args:shortcutArgs(meta.shortcut,name),sourceDigest:digest};
  return {manifest,digest,source};
}
export function pluginFile(directory: string, id: string, workspace = false) {
  if (!directory || !idPattern.test(id)) throw new WorkspaceError(404,"unknown_extension");
  const json = join(directory,"plugin-" + id + ".ags.json");
  return workspace || existsSync(json) ? json : join(directory,"plugin-" + id + ".js");
}
export function pluginIds(directory: string) {
  if (!directory || !existsSync(directory)) return [];
  return [...new Set(readdirSync(directory).flatMap(name => {
    const match = /^plugin-(user-[a-z][a-z0-9-]{0,39})\.(?:js|ags\.json)$/.exec(name);
    return match?.[1] ? [match[1]] : [];
  }))].sort();
}
export function installedPlugin(directory: string, id: string) {
  const path = pluginFile(directory,id);
  const stat = lstatSync(path,{throwIfNoEntry:false});
  if (!stat) throw new WorkspaceError(404,"unknown_extension");
  const script = pathToFileURL(path);
  if (stat.isFile() && stat.size <= maxPluginBytes) {
    try {
      const {manifest,digest} = inspectPlugin(readFileSync(path,"utf8"));
      if (manifest.id === id) return {manifest,digest,script};
    } catch { /* Keep the damaged registration removable from settings. */ }
  }
  const digest = createHash("sha256").update([id,stat.size,stat.mtimeMs,stat.ino].join("/")).digest("hex");
  const manifest: ExtensionManifest = {id,name:id,version:"?",description:"등록한 파일이 바뀌어 읽을 수 없습니다. 삭제 후 다시 등록하세요.",
    inputLabel:"",runtime:"Browser JavaScript",slots:[],permissions:[],args:[],sourceDigest:""};
  return {manifest,digest,script};
}
