import type { MonthlyUsage } from "../../../packages/contracts/src/calls.ts";
import { providerNames } from "../../../packages/contracts/src/providers.ts";

const tokenFields = ["inputTokens", "outputTokens", "totalTokens"] as const;
type TokenField = typeof tokenFields[number];
export type Metric = "calls" | TokenField;
export type Dimension = "provider" | "model" | "project";
export type Totals = { calls: number } & Partial<Record<TokenField, { total: bigint; reports: number }>>;
type Group = Totals & { id: string; label: string };

// Reports can cover different calls for each field. Never infer a total from components.
function add(target: Totals, row: MonthlyUsage) {
  target.calls += row.calls;
  for (const field of tokenFields) {
    const item = row.tokens[field];
    if (!item) continue;
    const sum = target[field] ?? { total: 0n, reports: 0 };
    sum.total += BigInt(item.total);
    sum.reports += item.reports;
    target[field] = sum;
  }
}

function projectLabels(rows: MonthlyUsage[]) {
  const labels = new Map(rows.map(row => [row.projectId, row.projectName ?? "프로젝트 미지정"]));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of labels.values()) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  for (const [id, name] of labels) {
    if (id && duplicates.has(name)) labels.set(id, `${name} · ${id}`);
  }
  return labels;
}

export function summarizeUsage(rows: MonthlyUsage[], dimension: Dimension) {
  const summary: Totals = { calls: 0 };
  const groups = new Map<string, Group>();
  const projects = projectLabels(rows);
  for (const row of rows) {
    const provider = providerNames[row.provider];
    const id = dimension === "project" ? row.projectId
      : dimension === "model" ? JSON.stringify([row.provider, row.model]) : row.provider;
    let group = groups.get(id);
    if (!group) {
      const label = dimension === "project" ? projects.get(id) ?? "프로젝트 미지정"
        : dimension === "model" ? `${row.model} · ${provider}` : provider;
      group = { id, label, calls: 0 };
      groups.set(id, group);
    }
    add(group, row);
    add(summary, row);
  }
  return { summary, groups: [...groups.values()], projects };
}

export function metricValue(totals: Totals, metric: Metric) {
  return metric === "calls" ? BigInt(totals.calls) : totals[metric]?.total;
}

export function compareUsage(groups: Group[], metric: Metric) {
  const values = groups.map(group => ({ ...group, value: metricValue(group, metric) }));
  values.sort((a, b) => {
    if (a.value === b.value) return a.label.localeCompare(b.label, "ko");
    if (a.value === undefined) return 1;
    if (b.value === undefined) return -1;
    return a.value > b.value ? -1 : 1;
  });
  const max = values[0]?.value;
  return values.map(group => ({
    ...group,
    // Only convert the bounded display ratio to Number, never the stored token total.
    percent: max && group.value ? Number(group.value * 10000n / max) / 100 : 0,
  }));
}
