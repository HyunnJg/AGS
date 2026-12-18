import { type RefObject, useEffect, useMemo, useState } from "react";
import { callKinds, usageLabels, type MonthlyUsage as UsageRow } from "../../../packages/contracts/src/calls.ts";
import { providerNames } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { compareUsage, metricValue, summarizeUsage, type Dimension, type Metric, type Totals } from "./usage-breakdown.ts";
import "./monthly-usage.css";

const metrics = { calls: "호출 수", inputTokens: "입력 토큰", outputTokens: "출력 토큰", totalTokens: "전체 토큰" };
const dimensions = { provider: "공급자별", model: "모델별", project: "프로젝트별" };
const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/;
type MonthlySelection = { month: string; dimension: Dimension; metric?: Metric };
export type MonthlyPosition = { monthly?: MonthlySelection };

function reportCount(totals: Totals, metric: Metric) {
  if (metric === "calls") return "기록된 모델 요청";
  const count = totals[metric]?.reports ?? 0;
  const partial = count > 0 && count < totals.calls;
  return `${partial ? "일부 보고" : "보고"} ${count.toLocaleString()} / ${totals.calls.toLocaleString()}건`;
}

function displayValue(value: bigint | undefined, metric: Metric) {
  if (value === undefined) return "미보고";
  return value.toLocaleString() + (metric === "calls" ? "건" : "");
}

function UsageOverview({ rows, selection, change }: {
  rows: UsageRow[]; selection: MonthlySelection; change: (selection: MonthlySelection) => void;
}) {
  const { dimension, metric: selected } = selection;
  const { summary, groups, projects } = useMemo(() => summarizeUsage(rows, dimension), [rows, dimension]);
  const metric = selected ?? (summary.totalTokens ? "totalTokens" : "calls");
  const comparison = useMemo(() => compareUsage(groups, metric), [groups, metric]);
  if (!rows.length) return null;
  return <>
    <fieldset className="usage-metrics" aria-label="월간 비교 항목">
      {(Object.keys(metrics) as Metric[]).map(key => (
        <button type="button" key={key} aria-pressed={metric === key} onClick={() => change({ ...selection, metric: key })}>
          <span>{metrics[key]}</span>
          <strong>{displayValue(metricValue(summary, key), key)}</strong>
          <small>{reportCount(summary, key)}</small>
        </button>
      ))}
    </fieldset>
    <div className="usage-comparison">
      <div className="usage-heading">
        <h4>{metrics[metric]} 비교</h4>
        <fieldset className="usage-dimensions" aria-label="비교 기준">
          {(Object.keys(dimensions) as Dimension[]).map(key => (
            <button type="button" key={key} aria-pressed={key === dimension}
              onClick={() => change({ ...selection, dimension: key })}>{dimensions[key]}</button>
          ))}
        </fieldset>
      </div>
      <ol key={`${dimension}-${metric}`} aria-label={`${dimensions[dimension]} ${metrics[metric]}`}>
        {comparison.map(group => (
          <li key={group.id}>
            <span className="usage-name">{group.label}</span>
            <strong>{displayValue(group.value, metric)}</strong>
            {group.value !== undefined && <div className="usage-track" aria-hidden="true">
              <div className="usage-fill" style={{width: `${group.percent}%`}} />
            </div>}
            {metric !== "calls" && <small>{reportCount(group, metric)}</small>}
          </li>
        ))}
      </ol>
      <small>가장 큰 값을 기준으로 비교합니다. {metric === "totalTokens" && "전체 토큰은 공급자가 합계를 보고한 호출만 포함합니다."}</small>
    </div>
    <MonthlyDetails rows={rows} projects={projects} />
  </>;
}

function MonthlyDetails({ rows, projects }: { rows: UsageRow[]; projects: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="usage-breakdown" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>월간 상세 내역 · {rows.length.toLocaleString()}개 항목</summary>
      {open && rows.map(row => <details key={JSON.stringify([row.projectId, row.provider, row.model, row.kind])}>
        <summary>{projects.get(row.projectId)} · {providerNames[row.provider]} · {row.model} · {callKinds[row.kind]} · {row.calls}건</summary>
        <table>
          <thead><tr><th>항목</th><th>토큰 합계</th><th>보고한 호출</th></tr></thead>
          <tbody>{(Object.keys(usageLabels) as (keyof typeof usageLabels)[]).map(field => {
            const item = row.tokens[field];
            return <tr key={field}><th scope="row">{usageLabels[field]}</th>
              <td>{item ? BigInt(item.total).toLocaleString() : "미보고"}</td><td>{item?.reports ?? 0} / {row.calls}건</td></tr>;
          })}</tbody>
        </table>
      </details>)}
    </details>
  );
}

export function MonthlyUsage({ token, refreshKey, reload, position }: {
  token: string; refreshKey: object; reload: () => void;
  position: RefObject<MonthlyPosition>;
}) {
  const [selection, setSelection] = useState<MonthlySelection>(() => position.current.monthly ?? {
    month: new Date().toISOString().slice(0, 7), dimension: "provider",
  });
  const month = validMonth.test(selection.month) ? selection.month : "";
  function change(next: MonthlySelection) {
    setSelection(next);
    position.current.monthly = validMonth.test(next.month) ? next : undefined;
  }
  const [rows, setRows] = useState<UsageRow[]>();
  const [error, setError] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh the selected month when the user reloads usage.
  useEffect(() => {
    const controller = new AbortController();
    setRows(undefined);
    setError("");
    if (month) {
      api(token, `/api/usage/monthly?month=${encodeURIComponent(month)}`, "GET", undefined, controller.signal)
        .then(r => r.json())
        .then(items => { if (!controller.signal.aborted) setRows(items); })
        .catch(() => { if (!controller.signal.aborted) setError("월간 사용량을 읽지 못했습니다."); });
    }
    return () => controller.abort();
  }, [month, token, refreshKey]);
  return <section className="monthly-usage" aria-label="월간 API 사용량">
    <div className="usage-period">
      <label>조회 월 (UTC) <input type="month" max="9999-12" value={selection.month} onChange={e => change({ ...selection, month: e.target.value })} /></label>
      <button type="button" onClick={reload}>사용량 새로고침</button>
    </div>
    <p>기록을 켠 상태에서 시작한 모델 요청을 종료 월에 집계합니다. {rows?.length ? "비교할 항목을 고르세요." : ""}</p>
    {error && <p role="alert">{error}</p>}
    {!month && <output>조회할 월을 선택하세요.</output>}
    {month && !rows && !error && <output>사용량을 읽는 중…</output>}
    {rows?.length === 0 && <p>이 달에 집계된 모델 API 호출이 없습니다.</p>}
    <UsageOverview rows={rows ?? []} selection={selection} change={change} />
  </section>;
}
