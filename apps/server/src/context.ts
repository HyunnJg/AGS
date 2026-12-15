import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import {
  systemText,
  type ResponseLanguage,
  type PresetContent,
  defaultOrder,
  emptySources,
  blockNames,
  type Block,
  type BlockUsage,
  type SessionSources,
  type ContextLimits,
  type ContextPreview,
  type LogFold,
  type Message,
} from "../../../packages/contracts/src/context.ts";

export function messageCost(text: string) {
  return Buffer.byteLength(text, "utf8") + 8;
}

// Match explicit log prefixes only. Dates, IDs, indentation and message text
// must all match byte for byte. Never infer the status of a decision from text.
const logPrefix = /^[ \t]*(?:\[(?:TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|stdout|stderr|로그)\]|(?:TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|stdout|stderr)(?:[ \t]+|:))/;

function foldLogs(message: Message) {
  let hiddenLines = 0, savedTokens = 0;
  const text = message.content;
  if (!text.includes("\n")) return { message, hiddenLines, savedTokens };
  const lines = text.split("\n");
  const output: string[] = [];
  let copied = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line !== lines[i + 1] || !logPrefix.test(line)) continue;
    let last = i + 1;
    while (lines[last + 1] === line) last++;
    const count = last - i - 1;
    const note = `[동일 로그 ${count}줄 생략]${line.endsWith("\r") ? "\r" : ""}`;
    const saved = count * (Buffer.byteLength(line) + 1) - (Buffer.byteLength(note) + 1);
    if (saved > 0) {
      output.push(lines.slice(copied, i + 1).join("\n"), note);
      copied = last;
      hiddenLines += count;
      savedTokens += saved;
    }
    i = last;
  }
  if (!hiddenLines) return { message, hiddenLines, savedTokens };
  output.push(lines.slice(copied).join("\n"));
  return { message: { ...message, content: output.join("\n") }, hiddenLines, savedTokens };
}

function selectHistory(history: Message[], turns: number, room: number, keep?: number) {
  const eligible = Math.min(turns, Math.floor(history.length / 2));
  const messages: Message[] = [];
  const folds: LogFold[] = [];
  let tokens = 0;
  for (let fromLatest = 1; fromLatest <= eligible; fromLatest++) {
    const start = history.length - fromLatest * 2;
    const question = history[start], reply = history[start + 1];
    if (!question || !reply) break;
    const fold = keep && fromLatest > keep;
    const q = fold ? foldLogs(question) : undefined;
    const a = fold ? foldLogs(reply) : undefined;
    const savedTokens = (q?.savedTokens ?? 0) + (a?.savedTokens ?? 0);
    const size = messageCost(question.content) + messageCost(reply.content) - savedTokens;
    if (tokens + size > room) break;
    if (savedTokens) folds.push({ fromLatest, savedTokens, hiddenLines: (q?.hiddenLines ?? 0) + (a?.hiddenLines ?? 0) });
    messages.push(a?.message ?? reply, q?.message ?? question);
    tokens += size;
  }
  return { messages: messages.reverse(), tokens, omitted: eligible * 2 - messages.length, folds: folds.reverse() };
}

// UTF-8 bytes plus framing is a conservative estimate for an unknown model tokenizer.
export function assembleContext(
  preset: PresetContent,
  prompt: string,
  limits: ContextLimits,
  history: Message[],
  draft: string,
  modelWindow: number | null = null,
  order: Block[] = defaultOrder,
  sources: SessionSources = emptySources,
  references: FileReference[] = [],
  sectionState = "",
  summaries: string[] = [],
  language: ResponseLanguage = "auto",
): ContextPreview {
  const system: Message = { role: "system", content: systemText(prompt, preset, language) };
  const request: Message = { role: "user", content: draft };
  const systemCost = messageCost(system.content);
  const requestCost = messageCost(request.content);
  let estimatedInput = systemCost + requestCost;
  const blockUsage: BlockUsage[] = [
    { block: "system", estimatedTokens: systemCost, includedMessages: 1, omittedMessages: 0 },
  ];
  const windowInput = modelWindow === null ? Infinity : modelWindow - (limits.outputBudget ?? 0);
  const budget = Math.min(limits.inputBudget ?? Infinity, windowInput);
  const content: Record<Block, Message[]> = { memory: [], history: [], retrieval: [], input: [request] };
  let historyUsage: BlockUsage | undefined;
  const referenceUsage = { saved: references.length, included: 0, paused: 0, omitted: 0 };
  // Keep the fixed instructions and current request. Admit optional blocks by layout order.
  for (const block of order) {
    const usage = { block, estimatedTokens: 0, includedMessages: 0, omittedMessages: 0 };
    blockUsage.push(usage);
    if (block === "input") {
      usage.estimatedTokens = requestCost;
      usage.includedMessages = 1;
      continue;
    }
    const previousTotal = estimatedInput;
    if (block === "history") {
      const selected = selectHistory(history, limits.turns, budget - estimatedInput);
      content.history = selected.messages;
      estimatedInput += selected.tokens;
      usage.omittedMessages = selected.omitted;
      historyUsage = usage;
    } else {
      const excerpts = sources[block].trim()
        ? [
            `${blockNames[block]} (참고 자료)
${sources[block]}`,
          ]
        : [];
      if (block === "memory" && sectionState) excerpts.push(sectionState);
      const reserveExcerpt = (text: string) => {
        const size = messageCost(text);
        if (estimatedInput + size > budget) {
          usage.omittedMessages++;
          return false;
        }
        estimatedInput += size;
        return true;
      };
      const included = excerpts.filter(reserveExcerpt);
      if (block === "retrieval") {
        for (const ref of references) {
          if (ref.paused) {
            referenceUsage.paused++;
            continue;
          }
          const label = ref.kind === "knowledge" ? "지식 발췌" : "첨부 파일";
          const text = `${label} (참고 자료) · ${ref.project} / ${ref.path} · ${ref.start}–${ref.end}줄
${ref.text}`;
          if (reserveExcerpt(text)) {
            included.push(text);
            referenceUsage.included++;
          } else referenceUsage.omitted++;
        }
      }
      if (block === "memory") {
        // Checkpoints arrive newest first. Present the selected ones in approval order.
        included.push(...summaries.filter(reserveExcerpt).reverse());
      }
      content[block] = included.map(content => ({ role: "user", content }));
    }
    usage.estimatedTokens = estimatedInput - previousTotal;
    usage.includedMessages = content[block].length;
  }
  // Freeze all other blocks first. Even a history-first layout must not
  // displace a selected checkpoint or evidence excerpt with an older turn.
  let logFolds: LogFold[] = [];
  if (historyUsage && limits.logKeepTurns && limits.turns > limits.logKeepTurns) {
    const fixed = estimatedInput - historyUsage.estimatedTokens;
    const selected = selectHistory(history, limits.turns, budget - fixed, limits.logKeepTurns);
    content.history = selected.messages;
    estimatedInput = fixed + selected.tokens;
    historyUsage.estimatedTokens = selected.tokens;
    historyUsage.includedMessages = selected.messages.length;
    historyUsage.omittedMessages = selected.omitted;
    logFolds = selected.folds;
  }
  const excluded = order.filter(block => blockUsage.some(row => row.block === block && row.omittedMessages > 0));
  const messages = [system, ...order.flatMap((block) => content[block])];
  const blocks: ContextPreview["blocks"] = [
    "system",
    ...order.flatMap((block) => content[block].map(() => block)),
  ];
  return {
    messages,
    ...(logFolds.length && { logFolds, foldedLogLines: logFolds.reduce((sum, fold) => sum + fold.hiddenLines, 0) }),
    blocks,
    excluded,
    modelWindow,
    inputCeiling: Number.isFinite(budget) ? Math.max(0, budget) : null,
    blockUsage,
    referenceUsage,
    includedTurns: content.history.length / 2,
    estimatedInput,
    fits: estimatedInput <= budget,
    outputBudget: limits.outputBudget,
  };
}
