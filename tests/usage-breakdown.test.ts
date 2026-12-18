import assert from "node:assert/strict";
import test from "node:test";
import { summarizeUsage, compareUsage } from "../apps/web/src/usage-breakdown.ts";
import type { MonthlyUsage } from "../packages/contracts/src/calls.ts";

const rows: MonthlyUsage[] = [
  { provider: "openai", model: "shared", projectId: "a", projectName: "전시", kind: "chat", calls: 2,
    tokens: { inputTokens: { total: "9007199254740992", reports: 2 }, outputTokens: { total: "0", reports: 1 },
      cachedInputTokens: { total: "32", reports: 2 }, totalTokens: { total: "400", reports: 1 } } },
  { provider: "openai", model: "shared", projectId: "b", projectName: "전시", kind: "review", calls: 1,
    tokens: { inputTokens: { total: "1", reports: 1 }, reasoningTokens: { total: "25", reports: 1 } } },
  { provider: "custom", model: "shared", projectId: "a", projectName: "전시", kind: "chat", calls: 5,
    tokens: { totalTokens: { total: "100", reports: 3 } } },
  { provider: "gemini", model: "other", projectId: "", projectName: null, kind: "embedding", calls: 1, tokens: {} },
];

test("월간 항목은 독립적으로 더해 큰 수, 부분 보고와 0을 보존하고 합계를 추정하지 않는다", () => {
  const { summary, groups } = summarizeUsage(rows, "provider");
  assert.equal(summary.calls, 9);
  assert.deepEqual(summary.inputTokens, { total: 9007199254740993n, reports: 3 });
  assert.deepEqual(summary.outputTokens, { total: 0n, reports: 1 });
  assert.deepEqual(summary.totalTokens, { total: 500n, reports: 4 });
  const ordered = compareUsage(groups, "totalTokens");
  assert.deepEqual(ordered.map(g => [g.value, g.percent]), [[400n, 100], [100n, 25], [undefined, 0]]);
  assert.deepEqual(compareUsage(groups, "calls").map(g => g.value), [5n, 3n, 1n]);
  assert.deepEqual(compareUsage(groups, "outputTokens").map(g => [g.value, g.percent]),
    [[0n, 0], [undefined, 0], [undefined, 0]]);
  assert.equal(summarizeUsage(rows.slice(1, 2), "provider").summary.totalTokens, undefined);
});

test("월간 비교는 같은 모델 ID라도 공급자가 다르면 나누고, 동명 프로젝트는 ID로 구분한다", () => {
  const models = summarizeUsage(rows, "model").groups;
  assert.deepEqual(models.map(g => g.calls).sort(), [1, 3, 5]);
  assert.equal(new Set(models.map(g => g.label)).size, 3);
  const projects = summarizeUsage(rows, "project").groups;
  assert.deepEqual(projects.map(g => g.calls).sort(), [1, 1, 7]);
  assert.equal(new Set(projects.map(g => g.label)).size, 3);
  assert.equal(projects.find(g => g.label === "프로젝트 미지정")?.calls, 1);
  assert.deepEqual(compareUsage([], "calls"), []);
});
