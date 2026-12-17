import { isEmbeddingProvider, type EmbeddingStage, type EmbeddingTarget, type SearchComparison } from "../../../packages/contracts/src/embeddings.ts";
import { ProviderError } from "../../../packages/providers/src/errors.ts";
import { maxReferences } from "../../../packages/contracts/src/workspace.ts";
import { ConnectionError, type Connections } from "./connections.ts";
import type { SessionStore } from "./sessions.ts";
import { readLines, sourceRootKey, WorkspaceError } from "./workspace-files.ts";

export class EmbeddingFailure extends Error {
  readonly stage: EmbeddingStage;
  constructor(stage: EmbeddingStage, error: unknown) {
    super(error instanceof ProviderError ? error.code : "embedding_request_failed");
    this.stage = stage;
  }
}

export function comparisonRequest(body: unknown) {
  if (!body || typeof body !== "object" || !("approved" in body) || body.approved !== true ||
      !("provider" in body) || !isEmbeddingProvider(body.provider) || !("model" in body) || typeof body.model !== "string" ||
      !("revision" in body) || typeof body.revision !== "number" || !("baseUrl" in body) || typeof body.baseUrl !== "string" ||
      !("query" in body) || typeof body.query !== "string" ||
      !body.query.trim() || body.query.length > 120 || /[\r\n]/.test(body.query) ||
      !("ids" in body) || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > maxReferences ||
      !body.ids.every(id => typeof id === "string") || new Set(body.ids).size !== body.ids.length)
    throw new WorkspaceError(400, "invalid_comparison");
  const { provider, model, revision, baseUrl, ids } = body;
  return { provider, model, revision, baseUrl, ids: ids as string[], query: body.query.trim() };
}

export async function compareSearch(store: SessionStore, connections: Connections, session: string, body: unknown,
  signal: AbortSignal): Promise<SearchComparison> {
  const request = comparisonRequest(body);
  const { ids, query } = request;
  store.requireSession(session);
  const sources = ids.map(id => {
    const ref = store.referenceSource(session, id);
    const project = ref && store.project(ref.project);
    if (!ref || !project?.root || !project.identity) throw new WorkspaceError(409, "embedding_source_changed");
    return { id, ref, root: { path: project.root, identity: project.identity }, registration: store.rootRegistration(ref.project) };
  });
  function checkSelection() {
    signal.throwIfAborted();
    const available = store.references(session);
    for (const { id, ref, registration } of sources) {
      if (!available.some(item => item.id === id && !item.paused) || store.rootRegistration(ref.project) !== registration)
        throw new WorkspaceError(409, "embedding_source_changed");
    }
  }
  async function verifyFiles() {
    checkSelection();
    for (const { ref, root } of sources) {
      try {
        const page = await readLines(root, ref.path, ref.start, ref.version, ref.end - ref.start + 1);
        if (page.clipped || page.text !== ref.text || page.end !== ref.end) throw new Error("changed");
      } catch {
        throw new WorkspaceError(409, "embedding_source_changed");
      }
    }
    checkSelection();
  }
  const semantic = await semanticScores(store, connections, session, request, sources.map(s => ({ id:s.id, text:s.ref.text })), signal, verifyFiles);
  const literal = sources.filter(s => s.ref.text.toLowerCase().includes(query.toLowerCase())).map(s => s.id);
  return { literal, semantic, sources: Object.fromEntries(sources.map(({ id, ref, root }) =>
    [id, { project: ref.project, rootKey: sourceRootKey(root) }])) };
}

export async function semanticScores(store: SessionStore, connections: Connections, session: string,
  {provider, model, revision, baseUrl, query}: Pick<EmbeddingTarget, "provider" | "model" | "revision" | "baseUrl"> & { query: string },
  sources: { id: string; text: string }[], signal: AbortSignal, verifyFiles: () => Promise<void>) {
  async function verify() {
    await verifyFiles();
    signal.throwIfAborted();
    const target = connections.view(provider);
    if (target.revision !== revision || target.baseUrl !== baseUrl) throw new WorkspaceError(409, "embedding_model_changed");
  }
  async function embed(inputs: string[], inputType?: "query" | "document") {
    await verify();
    try {
      return await connections.embed(provider, model, revision, inputs, signal,
        () => store.startCall("embedding", {provider, model}, session), inputType);
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw new EmbeddingFailure(inputType ?? "batch", error);
    }
  }
  const texts = sources.map(s => s.text);
  let vectors: number[][];
  if (provider === "voyage") {
    const questions = await embed([query], "query");
    const documents = await embed(texts, "document");
    vectors = questions.concat(documents);
  } else {
    vectors = await embed([query, ...texts]);
  }
  await verify();
  const [question, ...documents] = vectors;
  if (!question) throw new WorkspaceError(502, "embedding_request_failed");
  return sources.map(({ id }, i) => {
    const vector = documents[i];
    if (!vector || vector.length !== question.length) throw new WorkspaceError(502, "embedding_dimension_mismatch");
    const score = vector.reduce((sum, x, j) => sum + x * (question[j] ?? 0), 0);
    return { id, score: Math.max(-1, Math.min(1, score)) };
  }).sort((a, b) => b.score - a.score);
}
