import type { DatabaseSync } from "node:sqlite";
import { usageLabels, type CallLog, type MonthlyTokenTotals, type MonthlyUsage } from "../../../packages/contracts/src/calls.ts";

// Called inside the same transaction as the retained call log.
export function recordMonthlyUsage(db: DatabaseSync, project: string, log: CallLog) {
  if (log.provider === "mock" || log.kind === "catalog") return;
  const month = new Date(log.started + log.durationMs).toISOString().slice(0, 7);
  const key = [month, project, log.provider, log.model, log.kind];
  const previous = db.prepare("SELECT tokens FROM monthly_usage WHERE month=? AND project=? AND provider=? AND model=? AND kind=?").get(...key);
  const tokens: MonthlyTokenTotals = previous ? JSON.parse(String(previous.tokens)) : {};
  for (const field of Object.keys(usageLabels) as (keyof MonthlyTokenTotals)[]) {
    const value = log.usage?.[field];
    if (value === undefined) continue;
    const prior = tokens[field];
    tokens[field] = { total: String(BigInt(prior?.total ?? 0) + BigInt(value)), reports: (prior?.reports ?? 0) + 1 };
  }
  db.prepare(`INSERT INTO monthly_usage(month, project, provider, model, kind, calls, tokens) VALUES(?,?,?,?,?,1,?)
    ON CONFLICT(month, project, provider, model, kind) DO UPDATE SET calls=calls+1, tokens=excluded.tokens`)
    .run(...key, JSON.stringify(tokens));
}

export function readMonthlyUsage(db: DatabaseSync, month: string): MonthlyUsage[] {
  const rows = db.prepare(`SELECT u.project AS projectId, p.name AS projectName, u.provider, u.model, u.kind, u.calls, u.tokens
    FROM monthly_usage u LEFT JOIN projects p ON p.id=u.project WHERE u.month=?
    ORDER BY p.name, u.project, u.provider, u.model, u.kind`).all(month) as unknown as (Omit<MonthlyUsage, "tokens"> & { tokens: string })[];
  return rows.map(row => ({ ...row, tokens: JSON.parse(row.tokens) }));
}
