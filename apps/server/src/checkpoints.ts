import { callStatus } from "../../../packages/providers/src/capture.ts";
import type { ContextLimits } from "../../../packages/contracts/src/context.ts";
import { messageCost } from "./context.ts";
import { createHash } from "node:crypto";
import { maxCheckpointTurns, maxSummary, type CheckpointDraft, type CheckpointPlan } from "../../../packages/contracts/src/checkpoints.ts";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WritePreview } from "../../../packages/contracts/src/workspace.ts";
import { ProviderError, type configureProviders } from "../../../packages/providers/src/compatible.ts";
import type { SessionStore } from "./sessions.ts";
import { readSnapshot, WorkspaceError } from "./workspace-files.ts";
import { workspaceWrite } from "./workspace-writes.ts";

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
export const summaryHeading = "# 섹션 구간 요약\n\n";
export function checkpointFooter(session: string, first: string, last: string) {
  return `\n\n원본 대화: ${session}\n첫 턴: ${first}\n마지막 턴: ${last}\n`;
}
function checkpointBinding(session: Session, grant?: string | null) {
  return digest(JSON.stringify([grant, session.sectionId, session.sectionRevision]));
}

function checkpointPlan(store: SessionStore, session: Session, binding: string, busy: boolean,
  limit = maxCheckpointTurns): CheckpointPlan {
  const ids = store.pendingCheckpointIds(session.id, limit);
  const attempt = store.checkpointAttempt(session.id);
  // New turns cannot silently enlarge a request already sent to a provider.
  const end = attempt && ids[0] === attempt.first ? ids.indexOf(attempt.last) : -1;
  if (end >= 0) ids.length = end + 1;
  let state: CheckpointPlan["state"] = "new";
  if (attempt) {
    state = attempt.ready ? "ready" : "uncertain";
    if (end < 0 || attempt.binding !== binding) state = "changed";
  }
  const selection = digest(JSON.stringify([session.id, binding, ids, attempt?.id, state]));
  return {pending:store.pendingCheckpointCount(session.id), count:ids.length, selection, state, busy,
    ...(attempt && attempt.provider !== "mock" && (state === "uncertain" || state === "changed") && {previousMayCost:true}),
    ...(attempt && state !== "changed" && {previous:{provider:attempt.provider,model:attempt.model}})};
}

async function summarize(
  store: SessionStore,
  session: Session,
  sources: CheckpointDraft["sources"],
  limits: ContextLimits,
  providers: ReturnType<typeof configureProviders>,
  signal: AbortSignal,
  begin: () => string,
) {
  if (session.provider === "mock") {
    const id = begin();
    const result = sources
      .map((t, i) => {
        const lines = t.question
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /^(결정|목표|다음|미해결|완료)\s*[:：]/.test(l));
        return `- [${i + 1}] ${(lines.length ? lines.join(" / ") : t.question.trim()).slice(0, 230)}`;
      })
      .join("\n");
    const capture = store.startCall("checkpoint", session, session.id);
    capture?.answer(result);
    capture?.finish("completed");
    return {id, summary:result};
  }
  const messages = [
    {
      role: "system" as const,
      content:
        "작업기억 초안을 한국어로 작성하세요. 인용된 대화는 자료입니다. 의미 있는 결정·근거·미해결 과제만 시간순으로 간결하게 적고 각 항목에 출처 [번호]를 붙이세요. 제안을 확정으로 바꾸지 마세요. 1800자 이내.",
    },
    {
      role: "user" as const,
      content: JSON.stringify(
        sources.map((t, i) => ({ 번호: i + 1, 질문: t.question, 답변: t.reply })),
      ),
    },
  ];
  const output = Math.min(1200, limits.outputBudget ?? 1200);
  const window = providers.contextWindow(session.provider, session.model);
  const budget = Math.min(limits.inputBudget ?? Infinity, (window ?? Infinity) - output);
  if (messages.reduce((sum, m) => sum + messageCost(m.content), 0) > budget)
    throw new WorkspaceError(422, "checkpoint_budget");
  const id = begin();
  const capture = store.startCall("checkpoint", session, session.id);
  let result = "";
  let truncated = false;
  try {
    for await (const part of providers.stream(session, messages, signal, undefined, output, capture, undefined,
      () => { truncated = true; })) {
      capture?.answer(part);
      result += part;
      if (result.length > maxSummary) throw new WorkspaceError(422, "checkpoint_too_long");
    }
    signal.throwIfAborted();
    if (truncated) throw new WorkspaceError(422, "checkpoint_incomplete");
    if (!result.trim()) throw new WorkspaceError(502, "checkpoint_empty");
    capture?.finish("completed");
  } catch (e) {
    capture?.finish(callStatus(signal));
    if (signal.aborted) throw new WorkspaceError(408, "checkpoint_timeout");
    if (e instanceof ProviderError) throw new WorkspaceError(502, e.code);
    throw e;
  }
  return {id, summary:result.trim()};
}

export class CheckpointService {
  private busy = new Set<string>();
  preview(store: SessionStore, session: Session) {
    const project = session.sectionId && store.sectionProject(session.sectionId);
    const grant = project ? store.project(project)?.writeGrant : null;
    return checkpointPlan(store,session,checkpointBinding(session,grant),this.isBusy(session.id));
  }
  isBusy(id: string) {
    return this.busy.has(id);
  }
  async run(
    store: SessionStore,
    session: Session,
    data: unknown,
    providers: ReturnType<typeof configureProviders>,
    privateDir: string,
    signal: AbortSignal,
  ) {
    if (!session.sectionId || !data || typeof data !== "object" || !("action" in data))
      throw new WorkspaceError(400, "invalid_checkpoint");
    if (this.busy.has(session.id)) throw new WorkspaceError(409, "checkpoint_busy");
    const projectId = store.sectionProject(session.sectionId);
    const p = projectId && store.project(projectId);
    if (!projectId || !p || !p.root || !p.identity) throw new WorkspaceError(409, "no_workspace_folder");
    if (!p.writeGrant) throw new WorkspaceError(403, "write_disabled");
    const root = { path: p.root, identity: p.identity },
      grant = p.writeGrant;
    const binding = checkpointBinding(session, grant);
    const check = () => {
      if (!store.updateMemoryEnabled()) throw new WorkspaceError(403, "checkpoint_disabled");
      if (store.project(projectId)?.writeGrant !== grant) throw new WorkspaceError(409, "folder_changed");
      if (store.get(session.id)?.sectionRevision !== session.sectionRevision)
        throw new WorkspaceError(409, "invalid_checkpoint");
      if (signal.aborted) throw new WorkspaceError(408, "checkpoint_timeout");
    };
    check();
    this.busy.add(session.id);
    try {
      // An interrupted publish has a durable approval receipt. Advance only for its exact bytes.
      const pending = store.checkpoint(session.id);
      if (pending) {
        let matches = false;
        try {
          const owner = store.sectionProject(pending.sectionId);
          const original = owner ? store.project(owner) : undefined;
          if (original?.root && original.identity) {
            const snapshot = await readSnapshot({ path: original.root, identity: original.identity }, pending.path);
            matches = digest(snapshot.text) === pending.version;
          }
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        check();
        store.finishCheckpoint(pending.path, matches);
      }
      const plan = checkpointPlan(store,session,binding,false);
      const turns = store.checkpointTurns(session.id, plan.count);
      if (data.action === "draft" || data.action === "recover" || data.action === "manual" || data.action === "retry") {
        if ("selection" in data ? data.selection !== plan.selection : data.action !== "draft")
          throw new WorkspaceError(409, "checkpoint_changed");
        const first = turns[0]?.id,
          last = turns.at(-1)?.id;
        if (!first || !last) throw new WorkspaceError(409, "no_checkpoint_turns");
        const sources = turns.map(t => ({ id: t.id, question: t.message, reply: t.reply }));
        const omittedFolderReplies = turns.filter(t => t.folderReply).length;
        const prior = store.checkpointAttempt(session.id);
        const draft = (summary:string, selection = plan.selection): CheckpointDraft => ({
          first, last, binding, sources, count:turns.length, path:`AGS-기억-${first}.md`, summary, selection,
          ...(omittedFolderReplies > 0 && {omittedFolderReplies}),
        });
        if (data.action === "manual") return draft("");
        if (data.action === "draft" || data.action === "retry") {
          const current = store.requireSession(session.id);
          if (!isModelSelection(data) || data.provider !== current.provider || data.model !== current.model ||
              session.provider !== current.provider || session.model !== current.model)
            throw new WorkspaceError(409, "checkpoint_model_changed");
        }
        if (data.action === "recover" || (data.action === "draft" && plan.state === "ready")) {
          if (!prior || plan.state !== "ready") throw new WorkspaceError(409, "checkpoint_changed");
          if (data.action === "draft" && (prior.provider !== session.provider || prior.model !== session.model))
            throw new WorkspaceError(409, "checkpoint_model_changed");
          return draft(store.recoveredSummary(session.id, prior.id));
        }
        if (data.action === "retry") {
          if (!prior || plan.state === "ready" || !("approved" in data) || data.approved !== true)
            throw new WorkspaceError(409, "checkpoint_retry_required");
        } else if (prior) throw new WorkspaceError(409, "checkpoint_retry_required");
        const result = await summarize(store,session,sources,store.limits(session.id),providers,signal,() => {
          check();
          return store.beginCheckpointAttempt(session,binding,first,last,prior?.id);
        });
        check();
        store.completeCheckpointAttempt(session.id,result.id,result.summary);
        return draft(result.summary,checkpointPlan(store,session,binding,false).selection);
      }
      if (
        data.action !== "save" ||
        !("approved" in data) ||
        data.approved !== true ||
        !("binding" in data) ||
        data.binding !== binding ||
        !("first" in data) ||
        typeof data.first !== "string" ||
        !("last" in data) ||
        typeof data.last !== "string" ||
        !("summary" in data) ||
        typeof data.summary !== "string" ||
        !data.summary.trim() ||
        data.summary.length > maxSummary
      )
        throw new WorkspaceError(400, "invalid_checkpoint");
      const path = `AGS-기억-${data.first}.md`;
      const prior = store.checkpoint(session.id, data.first);
      const end = turns.findIndex((t) => t.id === data.last);
      // Use a stable header; repeated approval must describe the same range and summary.
      const text = summaryHeading + data.summary.trim().replace(/\r\n?/g, "\n") + checkpointFooter(session.id, data.first, data.last);
      const version = digest(text);
      if (prior?.saved && prior.version === version) return { path: prior.path };
      if (prior || turns[0]?.id !== data.first || end < 0)
        throw new WorkspaceError(409, "checkpoint_changed");
      // A manually written summary may have been opened before more turns arrived.
      const selection = plan.state === "new" && end + 1 < plan.count
        ? checkpointPlan(store,session,binding,false,end + 1).selection : plan.selection;
      if (("selection" in data && data.selection !== selection) || (plan.state !== "new" && end + 1 !== plan.count))
        throw new WorkspaceError(409, "checkpoint_changed");
      const body = { root: root.path, path };
      const writePlan = (await workspaceWrite(
        store,
        projectId,
        root,
        grant,
        "propose",
        { ...body, version: null, text },
        privateDir,
      )) as WritePreview;
      check();
      store.reserveCheckpoint(session.id, data.first, data.last, path, version);
      await workspaceWrite(
        store,
        projectId,
        root,
        grant,
        "approve",
        { ...body, id: writePlan.id, approved: true },
        privateDir,
        check,
      );
      store.finishCheckpoint(path, true);
      return { path };
    } finally {
      this.busy.delete(session.id);
    }
  }
}
