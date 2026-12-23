import { defaultClaudeOutput } from "../../../packages/providers/src/anthropic.ts";
import { DocumentSkills } from "./document-skills.ts";
import { isSkillPositionUpdate } from "../../../packages/contracts/src/document-skills.ts";
import { callStatus } from "../../../packages/providers/src/capture.ts";
import { WorkspaceApprovals, registeredModels, invokeWorkspaceModel, checkWorkspaceBudget } from "./workspace-models.ts";
import { runReview } from "./reviews.ts";
import { type Connections, ConnectionError } from "./connections.ts";
import { CheckpointService } from "./checkpoints.ts";
import { loadSectionState, loadCheckpoints, checkpointSource } from "./section-state.ts";
import { recordCompletion, sectionResume, resumeSource } from "./section-resume.ts";
import { folderCallBudget, folderOutputFits, providerFolderTurn } from "./folder-turn.ts";
import { folderOfferCost } from "../../../packages/providers/src/folder-tools.ts";
import type { WorkspaceRead } from "../../../packages/contracts/src/workspace.ts";
import { workspaceScope, mockWorkspaceReply, mockWorkspaceRequest } from "./workspace-tools.ts";
import { compareSearch, EmbeddingFailure } from "./search-comparison.ts";
import { developerExcerptsPath } from "../../../packages/contracts/src/developer-api.ts";
import { memoryCandidates, compareMemory } from "./memory-comparison.ts";
import { workspaceApi } from "./workspace-api.ts";
import { checkReferenceSource } from "./reference-source.ts";
import { sourceRootKey, WorkspaceError } from "./workspace-files.ts";
import { LocalExtensions } from "./local-extensions.ts";
import { ExtensionProcessError } from "./extension-process.ts";
import { servePanelFrame } from "./panel-frame.ts";
import { serveDisplayFrame } from "./display-frame.ts";
import { WorkflowRuns } from "./workflow-runs.ts";
import { inspectPlugin } from "./user-plugins.ts";
import { updateHandoff } from "./handoff.ts";
import { ruleError, type DisplayRule } from "../../../packages/contracts/src/display.ts";
import { isBlockOrder, isResponseLanguage, maxSourceLength } from "../../../packages/contracts/src/context.ts";
import { assembleContext } from "./context.ts";
import { type ContextLimits, isLimits, maxPromptLength } from "../../../packages/contracts/src/context.ts";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { encodeEvent, isChatRequest, type ChatEvent } from "../../../packages/contracts/src/chat.ts";
import { type Session, maxTurnSearchQuery, validSessionTitle, isPreset, isCustomPresetId, isPresetDraft, isSessionPresenceRequest } from "../../../packages/contracts/src/sessions.ts";
import { type ModelSelection, isFolderProvider, folderShareFlags, searchShareFor, candidateShareFor, contextShareFor, lineShareFor, isConnectionId, isModelSelection } from "../../../packages/contracts/src/providers.ts";
import { configureProviders, ProviderError } from "../../../packages/providers/src/compatible.ts";
import { streamMock } from "../../../packages/providers/src/mock.ts";
import type { SessionStore } from "./sessions.ts";
import { serveWeb } from "./web.ts";

import { isAdoptionRequest, isMediaRequest } from "../../../packages/contracts/src/media.ts";
import { pipeline } from "node:stream/promises";
import { maxSpeechText } from "../../../packages/contracts/src/speech.ts";

const maxBodyBytes = 64 * 1024;
const cancelRoute = /^\/api\/chat\/([a-f0-9-]{36})\/cancel$/;

class RequestError extends Error {
  status: number;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

function rejectRequest(res: ServerResponse, status: number, code: string) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    connection: "close",
  });
  res.end(JSON.stringify({ error: code }));
}

async function readBody(req: IncomingMessage, limit = maxBodyBytes): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new RequestError(415, "expected_json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, "body_too_large");
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new RequestError(400, "invalid_json");
  }
  return body;
}

type Provider = (message: string, signal: AbortSignal, preset?: string) => AsyncIterable<string>;

export function createChatServer(
  token: string,
  provider: Provider = streamMock,
  timeoutMs = 60_000,
  store?: SessionStore,
  providers = configureProviders({}),
  { totalTimeoutMs = 600_000, stateDirectory = "", connections, pickFolder }: { totalTimeoutMs?: number; stateDirectory?: string; connections?: Connections; pickFolder?: (signal: AbortSignal) => Promise<string | null> } = {},
) {
  if (!/^[A-Za-z0-9._~-]{32,256}$/.test(token)) throw new Error("invalid_local_token");
  if (connections) providers = connections.adapters;
  if (store)
    store.protectCall = (capture) => {
      capture.protect(token);
      providers.protect(capture);
    };
  let pickerOpen = false;
  const extensions = new LocalExtensions(stateDirectory,undefined,store?.workflowHistory);
  const skills = new DocumentSkills(stateDirectory);
  const workflows = new WorkflowRuns(totalTimeoutMs,store?.workflowHistory);
  const workspaceApprovals = new WorkspaceApprovals();
  const authorization = Buffer.from(`Bearer ${token}`);
  const active = new Map<string, AbortController>();

  function modelConnection({provider}:ModelSelection) {
    const view = isConnectionId(provider) ? connections?.view(provider) : undefined;
    return {revision:view?.revision ?? 0,destination:provider === "custom" && view?.baseUrl ? new URL(view.baseUrl).origin : ""};
  }

  function readScope(db: SessionStore, session: Session) {
    return workspaceScope(db, session, isFolderProvider(session.provider) ? connections?.view(session.provider).revision : undefined);
  }
  const checkpoints = new CheckpointService();
  function memoryFor(db: SessionStore, section: Session["sectionId"]) {
    return Promise.all([loadSectionState(db, section), loadCheckpoints(db, section)]);
  }
  function contextFor(
    db: SessionStore,
    session: Session,
    message: string,
    [state, summaries]: Awaited<ReturnType<typeof memoryFor>>,
    limits: ContextLimits = db.limits(session.id),
  ) {
    const shared = db.promptSettings();
    const current =
      state && session.sectionId && db.activeState(session.sectionId)?.key === state.key ? state : undefined;
    const enabled = db.memoryEnabled();
    const refs =
      session.sectionId && enabled && summaries.length ? db.recentCheckpoints(session.sectionId) : [];
    const pinned = summaries.filter((s) => refs.some((r) => r.path === s.path && r.version === s.version));
    const texts = pinned.map((s) => s.text).filter(Boolean);
    const assembled = assembleContext(
      db.presetContent(session.preset),
      shared.prompt,
      session.provider === "anthropic" && limits.outputBudget === null ? { ...limits, outputBudget: defaultClaudeOutput } : limits,
      db.history(session.id, limits.turns),
      message,
      providers.contextWindow(session.provider, session.model) ?? null,
      shared.order,
      db.sources(session.id),
      db.references(session.id),
      current?.text,
      texts,
      shared.responseLanguage,
    );
    const included = new Set(
      assembled.messages.filter((_, i) => assembled.blocks[i] === "memory").map((m) => m.content),
    );
    return {
      ...assembled,
      checkpointSources: pinned.flatMap(summary => {
        const messageIndex = assembled.messages.findIndex((m, n) =>
          assembled.blocks[n] === "memory" && m.content === summary.text);
        const recentRank = refs.findIndex(ref => ref.path === summary.path) + 1;
        return messageIndex < 0 ? [] : [{ messageIndex, version: summary.version, recentRank }];
      }),
      omittedCheckpoints: pinned.filter(s => s.text && !included.has(s.text)).map(s => ({
        version: s.version, recentRank: refs.findIndex(ref => ref.path === s.path) + 1,
      })),
      stateStale: !!current?.stale,
      memoryUse: {
        enabled,
        state: !!current?.text && included.has(current.text),
        summaries: texts.filter((t) => included.has(t)).length,
        stale: pinned.filter((s) => !s.text).length + Number(!!current?.stale),
        omitted:
          texts.filter((t) => !included.has(t)).length +
          Number(!!current?.text && !included.has(current.text)),
      },
    };
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const host = req.headers.host?.toLowerCase();
    const suffix = req.socket.localPort === 80 ? "" : `:${req.socket.localPort}`;
    if (host !== `127.0.0.1${suffix}` && host !== `localhost${suffix}`) {
      throw new RequestError(403, "invalid_host");
    }
    if (req.headers.origin !== undefined && req.headers.origin.toLowerCase() !== `http://${host}`) {
      throw new RequestError(403, "invalid_origin");
    }
    const path = req.url ?? "";
    const frame = /^\/(display-frame|display-script|panel-frame|panel-script)\/([a-z0-9-]+)\/([a-f0-9-]{36})$/.exec(path);
    if (req.method === "GET" && frame?.[2] && frame[3]) {
      const kind = frame[1];
      if (kind !== "panel-frame" && kind !== "display-frame" && kind !== "panel-script" && kind !== "display-script") throw new RequestError(404,"not_found");
      const source = extensions.browserSource(frame[2],frame[3],kind);
      if (kind === "panel-frame") return servePanelFrame(res);
      if (kind === "display-frame") return serveDisplayFrame(res,source);
      res.writeHead(200,{"content-type":"application/json","cache-control":"no-store","x-content-type-options":"nosniff",
        "content-security-policy":"sandbox; default-src 'none'","referrer-policy":"no-referrer"}).end(JSON.stringify({source}));
      return;
    }
    if (req.method === "GET" && (await serveWeb(path, res))) return;
    if (store && path === developerExcerptsPath) {
      if (req.method !== "GET") return allow("GET");
      return json({ excerpts: store.developerKeys.excerpts(req.headers.authorization) });
    }
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
      throw new RequestError(401, "unauthorized");
    }

    function json(value: unknown, status = 200) {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    }
    function allow(methods: string) {
      res.setHeader("Allow", methods);
      throw new RequestError(405, "method_not_allowed");
    }
    if (store && path === "/api/tasks/approvals")
      return req.method === "GET" ? json(workflows.pendingApprovals()) : allow("GET");
    if (store && (path === "/api/tasks" || path === "/api/tasks?include=media")) {
      if (req.method !== "GET") return allow("GET");
      const media = path === "/api/tasks" ? undefined : [...store.images.tasks(),...store.videos.tasks()]
        .sort((a,b)=>Number(b.status === "running") - Number(a.status === "running") || b.created - a.created);
      return json({approvals:workflows.pendingApprovals(),reviews:store.arrivedReviews(),
        recoveries:extensions.recoveryTasks(),media,prReviews:media ? store.prReviews.tasks() : undefined,
        workflowResults:media ? extensions.workflowResults() : undefined,
        prApprovalCount:store.prReviews.requestCount() || undefined});
    }
    const skillPosition = /^\/api\/settings\/skills\/([a-f0-9-]{36})\/position$/.exec(path);
    if (store && skillPosition?.[1]) {
      if (req.method!=="PUT") return allow("PUT");
      const body=await readBody(req,512);
      if (!isSkillPositionUpdate(body)) throw new RequestError(400,"invalid_skill_position");
      return json(skills.savePosition(skillPosition[1],store.requireSession(body.session),body));
    }
    const scopedSkills = /^\/api\/settings\/skills(?:\?enabled=1&|\/([a-f0-9-]{36})\?)session=([a-f0-9-]{36})$/.exec(path);
    if (store && scopedSkills?.[2]) {
      if (req.method!=="GET") return allow("GET");
      const chat=store.requireSession(scopedSkills[2]);
      return json(scopedSkills[1] ? skills.open(scopedSkills[1],chat) : skills.list(true,chat));
    }
    const skillRoute = /^\/api\/settings\/skills(?:\/(preview|[a-f0-9-]{36})|(\?enabled=1))?$/.exec(path);
    if (store && skillRoute) {
      const [,id,enabledOnly] = skillRoute;
      if (id==="preview") return req.method==="POST" ? json(skills.preview(await readBody(req,40_000))) : allow("POST");
      if (!id) {
        if (req.method==="GET") return json(skills.list(!!enabledOnly));
        if (!enabledOnly && req.method==="POST") return json(skills.install(await readBody(req,40_000)),201);
        return allow(enabledOnly ? "GET" : "GET, POST");
      }
      if (req.method==="GET") return json(skills.open(id));
      if (req.method!=="PUT" && req.method!=="DELETE") return allow("GET, PUT, DELETE");
      return json(skills.update(id,req.method==="DELETE",await readBody(req,256)));
    }
    if (store && path === "/api/settings/extensions")
      return req.method === "GET" ? json(extensions.list()) : allow("GET");
    if (store && (path === "/api/settings/plugins/preview" || path === "/api/settings/plugins")) {
      if (req.method !== "POST") return allow("POST");
      const body = await readBody(req,200_000);
      if (path.endsWith("/preview")) {
        const {manifest,digest} = inspectPlugin(body && typeof body === "object" && "source" in body ? body.source : undefined);
        return json({manifest,digest});
      }
      return json(extensions.install(body),201);
    }
    const workflowRoute = /^\/api\/settings\/plugins\/(user-[a-z0-9-]+)\/workflow\/([a-f0-9-]{36})(?:\/(start|invoke|resume|stop|restore|history)(?:\/([a-f0-9-]{36}))?)?$/.exec(path);
    if (store && workflowRoute?.[1] && workflowRoute[2]) {
      const [,id,ticket,action,historyId] = workflowRoute;
      if (historyId && action !== "history") throw new WorkspaceError(404,"not_found");
      const method = !action || action === "history" ? "GET" : "POST";
      if (req.method !== method) return allow(method);
      const body = method === "POST" ? await readBody(req) : undefined;
      const {plan,scope} = extensions.requireWorkflow(id,ticket);
      if (action === "history") {
        if (!historyId) return json(store.workflowHistory.list(scope));
        const {run,canRestore,trace} = store.workflowHistory.read(scope,historyId);
        return json({run,canRestore,trace});
      }
      const choices = plan.steps.some(step => step.kind === "model-call") ? registeredModels(providers.options,store.favorites()) : [];
      if (!action) return json({models:choices, run:workflows.current(ticket)});
      if (!body || typeof body !== "object") throw new WorkspaceError(400, "extension_consent");
      if (action === "stop") return json(workflows.stop(ticket,"run" in body && body.run));
      if (!("approved" in body) || body.approved !== true) throw new WorkspaceError(400, "extension_consent");
      const runId = "run" in body && body.run;
      const resolveModel = (selection:unknown) => {
        const target = isModelSelection(selection) && choices.find(m => m.provider === selection.provider && m.model === selection.model);
        return target ? {target, ...modelConnection(target)} : null;
      };
      if (action === "restore") return json(workflows.restore(ticket,scope,plan,runId,resolveModel,() => extensions.reserveWorkflow(id)));
      const model = resolveModel(action === "start" ? ("target" in body && body.target) : workflows.current(ticket)?.target);
      if (action === "start") {
        if (!("input" in body) || typeof body.input !== "string" || !body.input.trim() || body.input.length > 4000)
          throw new WorkspaceError(400,"workspace_call_input");
        if (plan.steps.some(step => step.kind === "model-call") && !model) throw new WorkspaceError(409,"workspace_model_changed");
        return json(workflows.start(ticket,plan,body.input,model,extensions.reserveWorkflow(id),scope));
      }
      if (Object.keys(body).length !== 3 || !("run" in body) || !("step" in body))
        throw new WorkspaceError(400,"extension_consent");
      if (res.destroyed || req.socket.destroyed) return;
      return json(workflows.invoke(ticket, body.run, body.step, model,
        (input,target,signal,onCapture) => invokeWorkspaceModel(store,providers,{input,target},signal,timeoutMs,"workflow",onCapture),
        action === "resume" ? () => extensions.reserveWorkflow(id) : undefined));
    }
    const modelRoute = /^\/api\/settings\/plugins\/(user-[a-z0-9-]+)\/models\/([a-f0-9-]{36})(?:\/(preview|invoke))?$/.exec(path);
    if (store && modelRoute?.[1] && modelRoute[2]) {
      const [,id,ticket,action] = modelRoute;
      if (req.method !== (action ? "POST" : "GET")) return allow(action ? "POST" : "GET");
      const body = action ? await readBody(req) : undefined;
      const {modelCall} = extensions.requireWorkspace(id,ticket,"models:invoke");
      const choices = registeredModels(providers.options,store.favorites());
      if (!action) return json(choices);
      const paired = modelCall?.targetCount === 2;
      if (action === "preview") {
        const previews=workspaceApprovals.preview(ticket,body,choices,modelConnection,paired);
        return json(paired ? previews : previews[0]);
      }
      const previews=workspaceApprovals.take(ticket,body,choices,modelConnection,paired);
      if (!previews.length) return json({cancelled:true});
      if (res.destroyed || req.socket.destroyed) return;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close",cancel);
      try {
        const results = await extensions.withWorkspaceCall(id,ticket,signal => {
          const deadline = AbortSignal.any([signal,controller.signal,AbortSignal.timeout(totalTimeoutMs)]);
          // Check both budgets before either provider can receive a potentially billable request.
          for (const preview of previews) checkWorkspaceBudget(providers,preview);
          return Promise.all(previews.map(async preview => {
            try { return await invokeWorkspaceModel(store,providers,preview,deadline,timeoutMs); }
            catch (error) {
              if (!paired) throw error;
              return {ok:false,error:error instanceof WorkspaceError && error.message === "workspace_call_budget"
                ? "이 모델의 입력·출력 예산을 초과했습니다." : "모델 호출을 완료하지 못했습니다."};
            }
          }));
        });
        if (!res.destroyed) return json(paired ? results : results[0]);
      } finally { res.off("close",cancel); }
      return;
    }
    const recordsRoute = /^\/api\/settings\/plugins\/(user-[a-z0-9-]+)\/records\/([a-f0-9-]{36})$/.exec(path);
    if (store && recordsRoute?.[1] && recordsRoute[2]) {
      const method = req.method;
      if (method !== "GET" && method !== "PUT" && method !== "DELETE") return allow("GET, PUT, DELETE");
      const limit = method === "PUT" && extensions.requireWorkspace(recordsRoute[1],recordsRoute[2],"plugin-storage:readwrite").modelCall?.targetCount === 2
        ? 512_000 : 200_000;
      const body = method === "GET" ? undefined : await readBody(req,limit);
      return json(extensions.workspaceRecords(recordsRoute[1],recordsRoute[2],method,body));
    }
    const pluginRemoval = /^\/api\/settings\/plugins\/(user-[a-z0-9-]+)$/.exec(path);
    if (store && pluginRemoval?.[1]) {
      if (req.method !== "DELETE") return allow("DELETE");
      return json(extensions.remove(pluginRemoval[1],await readBody(req)));
    }
    if (store && path==="/api/settings/extensions/mcp-quote/connection") {
      if (req.method!=="PUT") return allow("PUT");
      const controller=new AbortController();
      const cancel=()=>controller.abort();
      res.once("close",cancel);
      try { return json(await extensions.connect(await readBody(req),controller.signal)); }
      finally { res.off("close",cancel); }
    }
    const extensionSettings = /^\/api\/settings\/extensions\/([a-z0-9-]+)(\/args)?$/.exec(path);
    if (store && extensionSettings?.[1]) {
      if (req.method !== "PUT") return allow("PUT");
      const body = await readBody(req);
      return json(extensionSettings[2] ? extensions.saveArgs(extensionSettings[1], body) : extensions.configure(extensionSettings[1], body));
    }
    const extensionRun = /^\/api\/sessions\/([a-f0-9-]{36})\/extensions\/([a-z-]+)(\/memory-rank)?(\/prepare)?$/.exec(path);
    if (store && extensionRun?.[1] && extensionRun[2]) {
      if (req.method !== "POST") return allow("POST");
      const id = extensionRun[1];
      const body = await readBody(req);
      if (extensionRun[4]) {
        store.requireSession(id);
        return json(extensions.prepare(extensionRun[2],id,body,!!extensionRun[3]));
      }
      const controller = new AbortController();
      const disconnected = () => controller.abort();
      res.once("close", disconnected);
      try {
        if (extensionRun[3]) {
          if (!body || typeof body !== "object" || !("scope" in body) || typeof body.scope !== "string")
            throw new WorkspaceError(400, "invalid_comparison");
          const scope = body.scope;
          const ranking = await extensions.run(extensionRun[2], body, {summaries: async ids => {
            const {candidates} = await memoryCandidates(store, id, {scope, ids});
            return candidates.map(c => ({id: c.id, text: c.summary}));
          }}, controller.signal,id);
          return json({...ranking, sources: {}});
        }
        const result = await extensions.run(extensionRun[2], body, () => {
          store.requireSession(id);
          return store.references(id);
        }, controller.signal,id);
        const sources: Record<string, {project: string; rootKey: string}> = {};
        for (const {id: refId} of result.rows) {
          const ref = store.referenceSource(id, refId);
          const project = ref && store.project(ref.project);
          if (ref && project?.root && project.identity)
            sources[refId] = {project: ref.project, rootKey: sourceRootKey({path: project.root, identity: project.identity})};
        }
        return json({...result, sources});
      } catch (error) {
        if (error instanceof ExtensionProcessError) return json({error:error.message, reason:error.reason}, error.status);
        throw error;
      } finally { res.off("close", disconnected); }
    }
    if (store && path === "/api/settings/developer-keys") {
      if (req.method === "GET") return json(store.developerKeys.list());
      if (req.method === "POST") return json(store.developerKeys.issue(await readBody(req)), 201);
      return allow("GET, POST");
    }
    const developerKey = /^\/api\/settings\/developer-keys\/([a-f0-9-]{36})$/.exec(path);
    if (store && developerKey?.[1]) {
      if (req.method !== "DELETE") return allow("DELETE");
      store.developerKeys.revoke(developerKey[1]);
      return json({ revoked: true });
    }
    if (path === "/api/providers") {
      if (req.method !== "GET") return allow("GET");
      return json(providers.options);
    }
    const connection = /^\/api\/settings\/connections\/([^/]+)$/.exec(path);
    if (connections && isConnectionId(connection?.[1])) {
      const id = connection[1];
      if (req.method === "GET") return json(connections.view(id));
      if (req.method !== "PUT") return allow("GET, PUT");
      const view = await connections.save(id, await readBody(req));
      providers = connections.adapters;
      return json({ view, options: providers.options });
    }
    if (path === "/api/settings/call-logs" && store) {
      if (req.method === "PUT") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean")
          throw new RequestError(400, "invalid_setting");
        store.setLogsEnabled(body.enabled);
      } else if (req.method !== "GET") return allow("GET, PUT");
      return json({ enabled: store.logsEnabled() });
    }
    if (store && (path === "/api/usage/monthly" || path.startsWith("/api/usage/monthly?"))) {
      if (req.method !== "GET") return allow("GET");
      const month = new URL(path, "http://localhost").searchParams.get("month");
      if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RequestError(400, "invalid_month");
      return json(store.monthlyUsage(month));
    }
    if (store && req.method === "DELETE" && (path === "/api/call-logs?usage=1" || path === "/api/call-logs")) {
      const tag = req.headers["if-match"];
      if (path === "/api/call-logs?usage=1" && !tag) throw new RequestError(428, "call_selection_required");
      const deleted = store.clearCallLogs(tag);
      if (deleted === null) throw new RequestError(412, "call_selection_changed");
      return json({deleted});
    }
    if (path === "/api/call-logs?usage=1" && store) {
      if (req.method !== "GET") return allow("GET, DELETE");
      const { rows, tag } = store.callLogSnapshot();
      res.setHeader("ETag", tag);
      return json(rows);
    }
    const logRoute = /^\/api\/call-logs(?:\/(export|[a-f0-9-]{36}))?$/.exec(path);
    if (logRoute && store) {
      if (logRoute[1] === "export") {
        if (req.method === "GET") return json(store.callDetails());
        if (req.method !== "POST") return allow("GET, POST");
        const body = await readBody(req);
        const ids = body && typeof body === "object" && "ids" in body ? body.ids : undefined;
        if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 ||
            !ids.every(id => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) ||
            new Set(ids).size !== ids.length)
          throw new RequestError(400, "invalid_call_selection");
        const entries = store.callDetails(ids);
        if (entries.length !== ids.length) throw new RequestError(409, "call_selection_changed");
        return json(entries);
      }
      if (req.method !== "GET") return allow(logRoute[1] ? "GET" : "GET, DELETE");
      if (!logRoute[1]) return json(store.callList());
      const entry = store.callDetails(logRoute[1])[0];
      if (!entry) throw new RequestError(404, "unknown_call");
      return json(entry);
    }
    const catalog = /^\/api\/providers\/([^/]+)\/(models|embedding-models)(\?refresh=1)?$/.exec(path);
    if (catalog && (catalog[1] === "mock" || isConnectionId(catalog[1]))) {
      if (req.method !== "GET") return allow("GET");
      const embedding = catalog[2] === "embedding-models";
      if (embedding && catalog[1] !== "openai" && catalog[1] !== "gemini")
        throw new RequestError(400, "unsupported_embedding_catalog");
      const option = providers.options.find((item) => item.id === catalog[1]);
      if (!option?.enabled) throw new RequestError(400, "provider_unavailable");
      try {
        const list = embedding ? providers.embeddingModels : providers.models;
        return json(
          await list(option.id, Boolean(catalog[3]), () =>
            store?.startCall("catalog", { provider: option.id, model: "" }, null),
          ),
        );
      } catch (error) {
        throw new RequestError(502, error instanceof ProviderError && error.code === "provider_auth" ? "provider_auth" : "catalog_unavailable");
      }
    }
    if (path === "/api/settings/display-rules" && store) {
      if (req.method === "GET") return json(store.displaySettings());
      if (req.method !== "PUT") return allow("GET, PUT");
      const body = await readBody(req);
      if (
        !body ||
        typeof body !== "object" ||
        !("revision" in body) ||
        typeof body.revision !== "number" ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 0 ||
        !("rules" in body) ||
        ruleError(body.rules)
      )
        throw new RequestError(400, "invalid_rules");
      if (!store.setDisplayRules(body.revision, body.rules as DisplayRule[]))
        throw new RequestError(409, "settings_changed");
      return json(store.displaySettings());
    }
    if (path === "/api/settings/presets" && store) {
      if (req.method === "GET") return json(store.customPresets());
      if (req.method !== "POST") return allow("GET, POST");
      const body = await readBody(req);
      if (!isPresetDraft(body)) throw new RequestError(400, "invalid_preset");
      return json(store.addPreset(body.name.trim(), body.instructions));
    }
    if (path === "/api/settings/presets?includeArchived=1" && store) {
      if (req.method !== "GET") return allow("GET");
      return json(store.customPresets(true));
    }
    const presetRoute = /^\/api\/settings\/presets\/([^/]+)(\/archive)?$/.exec(path);
    const customId = presetRoute?.[1];
    if (store && isCustomPresetId(customId)) {
      if (presetRoute?.[2]) {
        if (req.method !== "PUT") return allow("PUT");
        const body = await readBody(req);
        if (!body || typeof body !== "object" || !("archived" in body) || typeof body.archived !== "boolean")
          throw new RequestError(400, "invalid_preset");
        store.setPresetArchived(customId, body.archived);
        return json({ archived: body.archived });
      }
      if (req.method !== "GET") return allow("GET");
      return json(store.presetContent(customId));
    }
    if (path === "/api/settings/response-language" && store) {
      if (req.method === "GET") return json({ language: store.promptSettings().responseLanguage });
      if (req.method !== "PUT") return allow("GET, PUT");
      const body = await readBody(req);
      if (!body || typeof body !== "object" ||
          !("language" in body) || !isResponseLanguage(body.language) ||
          !("previous" in body) || !isResponseLanguage(body.previous))
        throw new RequestError(400, "invalid_language");
      if (!store.setResponseLanguage(body.language, body.previous))
        throw new RequestError(409, "settings_changed");
      return json({ language: body.language });
    }
    if (path === "/api/settings/prompt" && store) {
      if (req.method === "GET") return json(store.promptSettings());
      if (req.method !== "PUT") return allow("GET, PUT");
      const body = await readBody(req);
      if (
        !body ||
        typeof body !== "object" ||
        !("prompt" in body) ||
        typeof body.prompt !== "string" ||
        body.prompt.length > maxPromptLength ||
        !("previous" in body) ||
        typeof body.previous !== "string"
      )
        throw new RequestError(400, "invalid_prompt");
      if ("order" in body || "previousOrder" in body) {
        if (
          !("order" in body) ||
          !isBlockOrder(body.order) ||
          !("previousOrder" in body) ||
          !isBlockOrder(body.previousOrder)
        )
          throw new RequestError(400, "invalid_order");
        if (
          !store.setPromptSettings(
            { prompt: body.prompt, order: body.order },
            body.previous,
            body.previousOrder,
          )
        )
          throw new RequestError(409, "settings_changed");
      } else if (!store.setPrompt(body.prompt, body.previous))
        throw new RequestError(409, "settings_changed");
      return json(store.promptSettings());
    }
    if (store && path === "/api/settings/collaboration") {
      if (req.method === "PUT") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean")
          throw new RequestError(400, "invalid_setting");
        store.setCollaborationEnabled(body.enabled);
      } else if (req.method !== "GET") return allow("GET, PUT");
      return json({ enabled: store.collaborationEnabled() });
    }
    if (store && ["/api/settings/section-memory", "/api/settings/memory-update", "/api/settings/knowledge"].includes(path)) {
      const knowledge = path.endsWith("/knowledge");
      const updating = path.endsWith("memory-update");
      if (req.method === "PUT") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean")
          throw new RequestError(400, "invalid_setting");
        if (knowledge) store.setKnowledgeEnabled(body.enabled);
        else if (updating) store.setUpdateMemoryEnabled(body.enabled);
        else store.setMemoryEnabled(body.enabled);
      } else if (req.method !== "GET") return allow("GET, PUT");
      return json({ enabled: knowledge ? store.knowledgeEnabled() : updating ? store.updateMemoryEnabled() : store.memoryEnabled() });
    }
    if (path === "/api/settings/runtime") {
      if (req.method !== "GET") return allow("GET");
      return json({ idleTimeoutMs: timeoutMs, totalTimeoutMs, stateDirectory });
    }
    if (path === "/api/settings/favorites" && store) {
      if (req.method === "GET") return json(store.favorites());
      if (req.method !== "PUT") return allow("GET, PUT");
      const body = await readBody(req);
      if (
        !isModelSelection(body) ||
        body.provider === "mock" ||
        !("pinned" in body) ||
        typeof body.pinned !== "boolean"
      )
        throw new RequestError(400, "invalid_favorite");
      store.setFavorite(body, body.pinned);
      return json(store.favorites());
    }
    if (store && path === "/api/projects/pick-folder") {
      if (req.method !== "POST") return allow("POST");
      if (!pickFolder) throw new RequestError(404, "folder_picker_unavailable");
      if (pickerOpen) throw new RequestError(409, "folder_picker_open");
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close", cancel);
      pickerOpen = true;
      try {
        return json({ path: await pickFolder(controller.signal) });
      } catch {
        if (!res.destroyed) throw new RequestError(503, "folder_picker_unavailable");
        return;
      } finally {
        res.off("close", cancel);
        pickerOpen = false;
      }
    }
    if (pickFolder && store && path === "/api/projects" && req.method === "GET")
      return json({ ...store.catalog(), folderPicker: true });
    if ((path === "/api/projects" || path.startsWith("/api/projects/")) && store)
      return workspaceApi(path, req, store, stateDirectory, readBody, json, allow);
    if (path === "/api/sessions/presence" && store) {
      if (req.method !== "POST") return allow("POST");
      const body = await readBody(req);
      if (!isSessionPresenceRequest(body)) throw new RequestError(400, "invalid_session_ids");
      return json({sessions:store.sessionPresence(body.ids)});
    }
    if (path === "/api/sessions/search" && store) {
      if (req.method !== "POST") return allow("POST");
      const body = await readBody(req);
      const query = body && typeof body === "object" && "query" in body && typeof body.query === "string"
        ? body.query.trim().normalize("NFC") : "";
      if (!query || query.length > maxTurnSearchQuery || !query.isWellFormed() || query.includes("\0"))
        throw new RequestError(400, "invalid_search_query");
      const matches = await store.searchTurns(query, () => res.destroyed);
      if (!res.destroyed) return json(matches);
      return;
    }
    if (path === "/api/sessions" && store) {
      if (req.method === "GET") return json(store.list());
      if (req.method === "POST") {
        let sectionId: string | null = null;
        if (Number(req.headers["content-length"]) || req.headers["transfer-encoding"]) {
          const selection = await readBody(req);
          if (selection && typeof selection === "object" && "sectionId" in selection) {
            if (typeof selection.sectionId !== "string" || !store.sectionExists(selection.sectionId))
              throw new RequestError(400, "invalid_section");
            sectionId = selection.sectionId;
          }
          if (selection && typeof selection === "object" && "projectPresetId" in selection) {
            if (!sectionId || typeof selection.projectPresetId !== "string" || Object.keys(selection).length !== 2)
              throw new RequestError(400, "invalid_project_preset");
            const choice = store.chatPresetForSection(sectionId, selection.projectPresetId);
            if (!isModelSelection(choice) || !providers.options.some(o => o.id === choice.provider && o.enabled))
              throw new RequestError(409, "provider_unavailable");
            return json(store.create(choice, sectionId, choice.preset), 201);
          }
          if (isModelSelection(selection)) {
            if (!providers.options.find((o) => o.id === selection.provider)?.enabled)
              throw new RequestError(400, "invalid_model");
            return json(store.create(selection, sectionId), 201);
          }
          if (!sectionId || Object.keys(selection as object).length !== 1)
            throw new RequestError(400, "invalid_model");
        }
        const preferred = providers.options.find(o =>
          (o.id !== "mock" && o.id !== "custom") && o.enabled &&
          isModelSelection({ provider: o.id, model: o.defaultModel }),
        );
        const selection = preferred && { provider: preferred.id, model: preferred.defaultModel };
        return json(store.create(selection, sectionId), 201);
      }
      return allow("GET, POST");
    }
    const reviewRoute = /^\/api\/sessions\/([a-f0-9-]{36})\/review(?:\/(history|[a-f0-9-]{36})(\/acknowledge)?)?$/.exec(path);
    if (reviewRoute?.[1] && store) {
      const id = reviewRoute[1];
      if (!store.get(id)) throw new RequestError(404, "unknown_session");
      const entry = reviewRoute[2];
      if (entry && reviewRoute[3]) {
        if (entry === "history") throw new RequestError(404,"not_found");
        if (req.method !== "PUT") return allow("PUT");
        store.acknowledgeReview(id,entry);
        return json({acknowledged:true});
      }
      if (entry) {
        if (req.method !== "GET") return allow("GET");
        if (entry === "history") return json(store.reviewHistory(id));
        const result = store.review(id, entry);
        if (!result) throw new RequestError(404, "unknown_review");
        return json(result);
      }
      if (req.method === "GET") return json(store.review(id) ?? null);
      if (req.method !== "POST") return allow("GET, POST");
      const body = await readBody(req);
      if (res.destroyed) return;
      const controller = new AbortController();
      store.requireSession(id);
      let reviewId: string | undefined;
      const abort = () => controller.abort();
      res.once("close", abort);
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(totalTimeoutMs)]);
        const result = await runReview(store, id, body, providers, signal, turn => {
          reviewId = turn;
          active.set(turn, controller);
        });
        return json(result);
      } finally {
        if (reviewId) active.delete(reviewId);
        res.off("close", abort);
      }
    }
    if (store && connections && (path === "/api/images" || path === "/api/videos")) {
      const video = path === "/api/videos";
      const jobs = video ? store.videos : store.images;
      if (req.method === "GET") return json(jobs.list());
      if (req.method !== "POST") return allow("GET, POST");
      const body = await readBody(req, 128 * 1024);
      if (!isMediaRequest(body, video ? "video" : "image")) throw new RequestError(400, video ? "invalid_video_request" : "invalid_image_request");
      jobs.start(body, body.references.length ? store.references(body.session) : [], connections, totalTimeoutMs,
        image => store.images.checkedInput(store.requireSession(body.session),{kind:"image",...image},"media_image_unavailable").data);
      return json({ id: body.id }, 202);
    }
    const mediaDetail = /^\/api\/(images|videos)\/([a-f0-9-]{36})\/(settings|selection|reviews|adoptions)$/.exec(path);
    if (store && mediaDetail?.[2]) {
      const jobs = mediaDetail[1] === "images" ? store.images : store.videos;
      if (mediaDetail[3] === "adoptions") {
        if (req.method==="GET") return json(jobs.adoptions(mediaDetail[2]));
        if (req.method!=="POST") return allow("GET, POST");
        const body=await readBody(req,16_384);
        if (!isAdoptionRequest(body)) throw new RequestError(400,"invalid_adoption");
        return json(jobs.recordAdoption(mediaDetail[2],body,store.requireSession(body.session),skills.open(body.skillId)));
      }
      if (mediaDetail[3] === "reviews")
        return req.method === "GET" ? json(jobs.reviews(mediaDetail[2])) : allow("GET");
      if (mediaDetail[3] === "settings") {
        if (req.method !== "GET") return allow("GET");
        return json(jobs.settings(mediaDetail[2]));
      }
      if (req.method !== "PATCH") return allow("PATCH");
      return json(jobs.select(mediaDetail[2], await readBody(req, 1024)));
    }
    const mediaStop = /^\/api\/(images|videos)\/([a-f0-9-]{36})\/stop$/.exec(path);
    if (store && mediaStop?.[2]) {
      if (req.method !== "POST") return allow("POST");
      const jobs = mediaStop[1] === "images" ? store.images : store.videos;
      jobs.stop(mediaStop[2]);
      return json({id:mediaStop[2]});
    }
    const video = /^\/api\/videos\/([a-f0-9-]{36})\/result$/.exec(path);
    if (store && video?.[1]) {
      if (req.method !== "GET") return allow("GET");
      const { stream, size } = store.videos.videoResult(video[1]);
      res.writeHead(200, { "content-type":"video/mp4", "content-length":size, "cache-control":"no-store", "x-content-type-options":"nosniff" });
      await pipeline(stream,res);
      return;
    }
    const image = /^\/api\/images\/([a-f0-9-]{36})\/result$/.exec(path);
    if (store && image?.[1]) {
      if (req.method !== "GET") return allow("GET");
      const png = store.images.result(image[1]);
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(png);
      return;
    }
    if (connections && path === "/api/settings/speech") {
      if (req.method === "GET") return json(connections.speechSettings());
      if (req.method !== "PUT") return allow("GET, PUT");
      return json(await connections.saveSpeech(await readBody(req)));
    }
    const speech = /^\/api\/sessions\/([a-f0-9-]{36})\/turns\/([a-f0-9-]{36})\/speech$/.exec(path);
    if (store && connections && speech?.[1] && speech[2]) {
      if (req.method !== "POST") return allow("POST");
      const body = await readBody(req);
      const reply = store.completedReply(speech[1], speech[2]);
      if (!body || typeof body !== "object" || !("text" in body) || typeof body.text !== "string" ||
        !body.text.trim() || body.text.length > maxSpeechText || !reply?.includes(body.text) ||
        !("revision" in body) || typeof body.revision !== "number")
        throw new RequestError(400, "invalid_speech_text");
      if (active.has(path)) throw new RequestError(409, "speech_busy");
      const controller = new AbortController();
      active.set(path, controller);
      const stop = () => controller.abort();
      res.once("close", stop);
      try {
        const audio = await connections.speak(body.revision, body.text,
          AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(totalTimeoutMs, 120_000))]));
        res.writeHead(200, { "content-type": "audio/wav", "cache-control": "no-store" });
        res.end(audio);
        return;
      } finally { active.delete(path); res.off("close", stop); }
    }
    if (connections && path === "/api/settings/embeddings") {
      if (req.method === "GET") return json(connections.embeddingTargets());
      if (req.method !== "PUT") return allow("GET, PUT");
      return json(await connections.saveEmbedding(await readBody(req)));
    }
    const handoff = /^\/api\/sessions\/([a-f0-9-]{36})\/handoff(\/transfer)?$/.exec(path);
    if (store && handoff?.[1]) {
      extensions.requireHandoff();
      const transfer = Boolean(handoff[2]);
      if (!transfer && req.method === "GET") return json(store.handoffNote(handoff[1]));
      if (req.method !== (transfer ? "POST" : "PUT")) return allow(transfer ? "POST" : "GET, PUT");
      return json(await updateHandoff(store,extensions,handoff[1],await readBody(req,1_200_000),transfer));
    }
    const comparison = /^\/api\/sessions\/([a-f0-9-]{36})\/(search-comparison|memory-comparison)$/.exec(path);
    if (store && connections && comparison?.[1]) {
      const memory = comparison[2] === "memory-comparison";
      if (memory && req.method === "GET") return json(await memoryCandidates(store, comparison[1]));
      if (req.method !== "POST") return allow(memory ? "GET, POST" : "POST");
      const body = await readBody(req);
      if (res.destroyed) return;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close", cancel);
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
        const compare = memory ? compareMemory : compareSearch;
        return json(await compare(store, connections, comparison[1], body, signal));
      } catch (error) {
        if (error instanceof EmbeddingFailure) return json({error: error.message, stage: error.stage}, 502);
        throw error;
      } finally {
        res.off("close", cancel);
      }
    }
    const references =
      /^\/api\/sessions\/([a-f0-9-]{36})\/references(?:\/([a-f0-9-]{36})(\/check)?)?$/.exec(path);
    if (references && store) {
      const sessionId = references[1] as string;
      if (!store.get(sessionId)) throw new RequestError(404, "unknown_session");
      if (!references[2]) return req.method === "GET" ? json(store.references(sessionId)) : allow("GET");
      if (references[3]) {
        if (req.method !== "POST") return allow("POST");
        return json(await checkReferenceSource(store, sessionId, references[2]));
      }
      if (req.method !== "DELETE") return allow("DELETE");
      store.removeReference(sessionId, references[2]);
      return json(store.references(sessionId));
    }
    const resumeRoute = /^\/api\/sessions\/([a-f0-9-]{36})\/resume(\/source|\?include=state)?$/.exec(path);
    if (resumeRoute?.[1] && store) {
      if (resumeRoute[2] === "?include=state") return req.method === "GET"
        ? json(await sectionResume(store, resumeRoute[1], true)) : allow("GET");
      if (resumeRoute[2]) return req.method === "POST"
        ? json(await resumeSource(store, resumeRoute[1], await readBody(req))) : allow("POST");
      if (req.method === "GET") return json(await sectionResume(store, resumeRoute[1]));
      if (req.method === "POST") return json(await recordCompletion(store, resumeRoute[1], await readBody(req)));
      return allow("GET, POST");
    }
    const checkpointLink = /^\/api\/sessions\/([a-f0-9-]{36})\/checkpoint-source\/([a-f0-9]{64})$/.exec(path);
    if (checkpointLink && store) {
      if (req.method !== "GET") return allow("GET");
      return json(await checkpointSource(store, checkpointLink[1] as string, checkpointLink[2] as string));
    }
    const route =
      /^\/api\/sessions\/([a-f0-9-]{36})(\/workspace-read|\/chat|\/context|\/context-preview|\/delete-preview|\/checkpoint|\/sources|\/title|\/archive|\/section)?$/.exec(
        path,
      );
    let session = route?.[1] && store ? store.get(route[1]) : undefined;
    if (route && !session) throw new RequestError(404, "unknown_session");
    if (session && store && route?.[2] === "/workspace-read") {
      if (req.method !== "GET") return allow("GET");
      const { grant, reason } = readScope(store, session);
      if (!grant) return json({ error: "workspace_read_unavailable", reason }, 409);
      return json({ scope: grant.scope, folder: grant.root.path, provider: session.provider, model: session.model,
        sectionId: session.sectionId, sectionRevision: session.sectionRevision });
    }
    if (session && store && route?.[2] === "/delete-preview") {
      if (req.method !== "POST") return allow("POST");
      if (checkpoints.isBusy(session.id)) throw new RequestError(409, "delete_busy");
      return json(store.prepareDeletion(session.id));
    }
    if (session && store && !route?.[2] && req.method === "DELETE") {
      const data = await readBody(req);
      if (!data || typeof data !== "object" || !("confirmation" in data) || typeof data.confirmation !== "string")
        throw new RequestError(400, "invalid_delete");
      if (checkpoints.isBusy(session.id)) throw new RequestError(409, "delete_busy");
      store.deleteSession(session.id, data.confirmation);
      return json({ deleted: session.id });
    }
    if (session && store && route?.[2] === "/section") {
      if (req.method !== "PUT") return allow("PUT");
      const body = await readBody(req);
      store.requireSession(session.id);
      if (!body || typeof body !== "object" || !("sectionId" in body)) throw new RequestError(400, "invalid_section");
      const revision = "sectionRevision" in body ? body.sectionRevision : undefined;
      if (revision !== undefined && (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0))
        throw new RequestError(400, "invalid_section");
      if ("previousSectionId" in body && typeof body.previousSectionId === "string") {
        if (revision === undefined || (body.sectionId !== null && typeof body.sectionId !== "string") ||
            body.sectionId === body.previousSectionId) throw new RequestError(400, "invalid_section");
        if (checkpoints.isBusy(session.id)) throw new RequestError(409, "checkpoint_busy");
        return json(store.changeSessionSection(session.id, body.sectionId, body.previousSectionId, revision));
      }
      if (typeof body.sectionId !== "string" || ("previousSectionId" in body && body.previousSectionId !== null))
        throw new RequestError(400, "invalid_section");
      // Older clients can still make a first assignment, but cannot replay it after an unlink.
      return json(store.changeSessionSection(session.id, body.sectionId, null, revision ?? 0));
    }
    if (session && store && route?.[2] === "/archive") {
      if (req.method !== "PUT") return allow("PUT");
      const body = await readBody(req);
      store.requireSession(session.id);
      if (!body || typeof body !== "object" || !("archived" in body) || typeof body.archived !== "boolean")
        throw new RequestError(400, "invalid_archive");
      store.setSessionArchived(session.id, body.archived);
      return json({ archived: body.archived });
    }
    if (session && store && route?.[2] === "/title") {
      if (req.method !== "PUT") return allow("PUT");
      const body = await readBody(req);
      store.requireSession(session.id);
      if (!body || typeof body !== "object" || !("title" in body) || !validSessionTitle(body.title) ||
          !("previous" in body) || typeof body.previous !== "string") throw new RequestError(400, "invalid_title");
      const title = body.title.trim();
      if (!store.rename(session.id, body.previous, title))
        return json({ error: "title_changed", title: store.get(session.id)?.title }, 409);
      return json({ title });
    }
    if (session && store && route?.[2] === "/checkpoint") {
      if (req.method === "GET") return json(checkpoints.preview(store, session));
      if (req.method !== "POST") return allow("GET, POST");
      const body = await readBody(req);
      if(res.destroyed) return;
      const controller = new AbortController();
      const abort = () => controller.abort();
      res.once("close", abort);
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(totalTimeoutMs)]);
        return json(
          await checkpoints.run(
            store,
            store.requireSession(session.id),
            body,
            providers,
            stateDirectory,
            signal,
          ),
        );
      } finally {
        res.off("close", abort);
      }
    }
    if (session && store && route?.[2] === "/sources") {
      if (req.method === "GET") return json(store.sources(session.id));
      if (req.method !== "PUT") return allow("GET, PUT");
      const data = await readBody(req);
      store.requireSession(session.id);
      if (
        !data ||
        typeof data !== "object" ||
        !("memory" in data) ||
        typeof data.memory !== "string" ||
        data.memory.length > maxSourceLength ||
        !("retrieval" in data) ||
        typeof data.retrieval !== "string" ||
        data.retrieval.length > maxSourceLength ||
        !("revision" in data) ||
        typeof data.revision !== "number" ||
        !Number.isSafeInteger(data.revision) ||
        data.revision < 0
      )
        throw new RequestError(400, "invalid_sources");
      if (
        !store.setSources(session.id, {
          memory: data.memory,
          retrieval: data.retrieval,
          revision: data.revision,
        })
      )
        throw new RequestError(409, "settings_changed");
      return json(store.sources(session.id));
    }
    if (session && store && route?.[2] === "/context") {
      if (req.method === "GET") return json(store.limits(session.id));
      if (req.method !== "PUT") return allow("GET, PUT");
      const limits = await readBody(req);
      store.requireSession(session.id);
      if (!isLimits(limits)) throw new RequestError(400, "invalid_limits");
      store.setLimits(session.id, limits);
      return json(store.limits(session.id));
    }
    if (session && store && route?.[2] === "/context-preview") {
      if (req.method !== "POST") return allow("POST");
      const body = await readBody(req);
      if (
        !body ||
        typeof body !== "object" ||
        !("message" in body) ||
        typeof body.message !== "string" ||
        ("summaryOnly" in body && typeof body.summaryOnly !== "boolean")
      )
        throw new RequestError(400, "invalid_preview");
      const limits = "limits" in body ? body.limits : undefined;
      if (limits !== undefined && !isLimits(limits)) throw new RequestError(400, "invalid_preview");
      session = store.requireSession(session.id);
      const state = await memoryFor(store, session.sectionId);
      const latest = store.requireSession(session.id);
      if (latest.sectionRevision !== session.sectionRevision) throw new RequestError(409, "session_section_changed");
      const effective = limits ?? store.limits(latest.id);
      const preview = contextFor(store, latest, body.message, state, effective);
      if ("summaryOnly" in body && body.summaryOnly) {
        const { blockUsage, includedTurns, estimatedInput, fits, foldedLogLines } = preview;
        return json({ blockUsage, includedTurns, estimatedInput, fits, foldedLogLines });
      }
      return json({ ...preview, historyPlan: store.historyPlan(latest.id, effective.turns, preview.includedTurns) });
    }
    if (session && store && !route?.[2]) {
      if (req.method === "GET") return json({ session, turns: store.turns(session.id) });
      if (req.method !== "PATCH") return allow("GET, PATCH, DELETE");
      const body = await readBody(req);
      store.requireSession(session.id);
      if (isModelSelection(body)) {
        if (store.isStreaming(session.id)) throw new RequestError(409, "session_busy");
        if (!providers.options.find((o) => o.id === body.provider)?.enabled)
          throw new RequestError(400, "provider_unavailable");
        store.setModel(session.id, body);
        return json(store.get(session.id));
      }
      if (!body || typeof body !== "object" || !("preset" in body) || !isPreset(body.preset)) {
        throw new RequestError(400, "invalid_preset");
      }
      if (isCustomPresetId(body.preset)) store.presetContent(body.preset);
      store.setPreset(session.id, body.preset);
      return json(store.get(session.id));
    }
    const cancelId = cancelRoute.exec(req.url ?? "")?.[1];
    if (!session && !cancelId && req.url !== "/api/chat") throw new RequestError(404, "not_found");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      throw new RequestError(405, "method_not_allowed");
    }
    if (cancelId) {
      const controller = active.get(cancelId);
      if (!controller) throw new RequestError(404, "not_active");
      controller.abort();
      res.writeHead(204).end();
      return;
    }

    const body = await readBody(req);
    if (!isChatRequest(body)) throw new RequestError(400, "invalid_message");
    const { message } = body;
    if (res.destroyed) return;
    // Read settings at admission, after receiving the complete request body.
    if (session && store) session = store.requireSession(session.id);
    const revisionAtAdmission = session?.sectionRevision;
    const state = session && store ? await memoryFor(store, session.sectionId) : undefined;
    if (res.destroyed) return;
    if (session && store) session = store.requireSession(session.id);
    if (session?.sectionRevision !== revisionAtAdmission) throw new RequestError(409, "session_section_changed");
    const context = session && store && state ? contextFor(store, session, message, state) : undefined;
    if (context && !context.fits) throw new RequestError(422, "input_budget_exceeded");
    const scope = body.workspaceScope && store && session ? readScope(store, session).grant : undefined;
    if (body.workspaceScope && (!scope || scope.scope !== body.workspaceScope))
      throw new RequestError(409, "workspace_read_unavailable");
    const folderProvider = scope && isFolderProvider(session?.provider) ? session.provider : undefined;
    const share = body.workspaceShare;
    const searchMode = !share ? undefined : share === contextShareFor(folderProvider) ? "context"
      : share === candidateShareFor(folderProvider) ? "candidates" : share === lineShareFor(folderProvider) ? "line"
      : share === searchShareFor(folderProvider) ? "location" : undefined;
    const tool = searchMode ? "search_workspace" : "list_entries";
    if (!searchMode && share !== (folderProvider ? folderShareFlags[folderProvider] : undefined))
      throw new RequestError(409, "workspace_read_unavailable");
    const offerCost = folderProvider ? folderOfferCost(folderProvider, tool) : 0;
    if (folderProvider && context && (!folderOutputFits(folderProvider, context.outputBudget) ||
        (context.inputCeiling !== null && context.estimatedInput + offerCost > context.inputCeiling)))
      throw new RequestError(422, "workspace_tool_budget");
    const toolRequest = scope && session?.provider === "mock" ? mockWorkspaceRequest(message) : undefined;
    const admittedProviders = providers;
    const connectionRevision = folderProvider ? connections?.view(folderProvider).revision : undefined;
    const id = randomUUID();
    if (session && !store?.begin(session, id, message)) throw new RequestError(409, "session_busy");
    const controller = new AbortController();
    const { signal } = controller;
    const disconnected = () => controller.abort();
    const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
    const deadline = setTimeout(() => controller.abort("timeout"), totalTimeoutMs);
    active.set(id, controller);
    res.once("close", disconnected);
    let storageFailed = false;
    let pending = "";
    let checkpoint: ReturnType<typeof setTimeout> | undefined;
    function flush() {
      clearTimeout(checkpoint);
      checkpoint = undefined;
      if (pending) {
        try {
          store?.append(id, pending);
          pending = "";
        } catch (error) {
          storageFailed = true;
          throw error;
        }
      }
    }
    function saveChunk(text: string) {
      if (!session) return;
      pending += text;
      if (pending.length >= 8192) flush();
      else if (!checkpoint)
        checkpoint = setTimeout(() => {
          try {
            flush();
          } catch {
            controller.abort("storage_failed");
          }
        }, 150);
    }
    let capture = store?.startCall(
      "chat",
      session ?? { provider: "mock", model: "" },
      session?.id ?? null,
      session?.provider === "mock" ? undefined : context && folderProvider ? folderCallBudget(context, offerCost, 0) : context,
    );
    try {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-request-id": id,
        ...(session?.sectionId && context && { "x-ags-memory-use": JSON.stringify(context.memoryUse) }),
        ...(context?.stateStale && { "x-ags-section-state": "stale" }),
      });
      res.flushHeaders();
      let sequence = 0;
      function checkWorkspace() {
        signal.throwIfAborted();
        if (!scope || !store) throw new WorkspaceError(409, "workspace_read_unavailable");
        const current = store.project(scope.project);
        if (current?.root !== scope.root.path || current.identity !== scope.root.identity || store.rootRegistration(scope.project) !== scope.registration ||
            (folderProvider && connections?.view(folderProvider).revision !== connectionRevision))
          throw new WorkspaceError(409, "folder_changed");
      }
      function recordRead(read: WorkspaceRead) {
        if (!scope || !store) throw new WorkspaceError(409, "workspace_read_unavailable");
        try {
          store.recordToolRead(id, scope.project, ++sequence, read, scope.root);
        } catch (error) {
          storageFailed = true;
          throw error;
        }
        capture?.workspaceRead(read);
      }
      const reply = folderProvider && context && session && store && scope
        ? providerFolderTurn(admittedProviders, session, context, scope.root, tool, searchMode ?? "location", signal, () => timer.refresh(),
            checkWorkspace, recordRead, capture, (extraInput, extraMessages) => {
              capture?.finish("completed");
              capture = store.startCall("chat", session, session.id, folderCallBudget(context, extraInput, extraMessages));
              return capture;
            })
        : scope && toolRequest
          ? mockWorkspaceReply(scope.root, toolRequest, checkWorkspace, recordRead)
        : session && session.provider !== "mock" && context
          ? providers.stream(
              session,
              context.messages,
              signal,
              () => timer.refresh(),
              context.outputBudget,
              capture,
            )
          : provider(message, signal, isCustomPresetId(session?.preset) ? "사용자 프리셋" : session?.preset);
      for await (const text of reply) {
        signal.throwIfAborted();
        timer.refresh();
        capture?.answer(text);
        saveChunk(text);
        if (!res.write(encodeEvent({ type: "delta", text }))) {
          await once(res, "drain", { signal });
        }
      }
      signal.throwIfAborted();
      flush();
      try {
        if (session) store?.finish(id, "completed");
      } catch (error) {
        storageFailed = true;
        throw error;
      }
      capture?.finish("completed");
      res.end(encodeEvent({ type: "done" }));
    } catch (error) {
      capture?.finish(storageFailed ? "failed" : callStatus(signal), session ? id : undefined);
      try {
        flush();
      } catch {
        storageFailed = true;
      }
      const cancelled = signal.aborted && signal.reason !== "timeout" && signal.reason !== "storage_failed";
      try {
        if (session) store?.finish(id, cancelled && !storageFailed ? "cancelled" : "failed");
      } catch {
        storageFailed = true;
      }
      if (!res.destroyed) {
        const terminal: ChatEvent = storageFailed
          ? { type: "error", code: "storage_failed" }
          : cancelled
            ? { type: "cancelled" }
            : {
                type: "error",
                code:
                  signal.reason === "timeout"
                    ? "timeout"
                    : error instanceof ProviderError ? error.code
                    : error instanceof WorkspaceError && error.message === "workspace_tool_budget" ? "workspace_tool_budget"
                    : scope ? "workspace_read_failed" : "provider_failed",
              };
        res.end(encodeEvent(terminal));
      }
    } finally {
      clearTimeout(checkpoint);
      clearTimeout(timer);
      clearTimeout(deadline);
      active.delete(id);
      res.off("close", disconnected);
    }
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      if (err instanceof RequestError || err instanceof WorkspaceError || err instanceof ConnectionError)
        rejectRequest(res, err.status, err.message);
      else rejectRequest(res, 500, "internal_error");
    });
  });
  return Object.assign(server, {
    stopStreams() {
      store?.prReviews.close();
      store?.images.stop();
      store?.videos.stop();
      extensions.stop();
      for (const controller of active.values()) controller.abort();
    },
  });
}
