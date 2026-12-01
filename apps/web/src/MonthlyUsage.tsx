import { useEffect, useState } from "react";
import { callKinds, usageLabels, type MonthlyUsage as UsageRow } from "../../../packages/contracts/src/calls.ts";
import { providerNames } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";

export function MonthlyUsage({ token, refreshKey }: { token: string; refreshKey: object }) {
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [rows, setRows] = useState<UsageRow[]>();
  const [error, setError] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: The call log refresh action also refreshes the selected month.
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
  return <section aria-label="월간 API 사용량">
    <label>조회 월 (UTC) <input type="month" value={month} onChange={e => setMonth(e.target.value)} /></label>
    <small>이 기능을 설치한 뒤 호출 기록을 켜고 시작한 모델 요청을 종료 월에 집계합니다.</small>
    {error && <p role="alert">{error}</p>}
    {month && !rows && !error && <output>사용량을 읽는 중…</output>}
    {rows?.length === 0 && <p>이 달에 집계된 모델 API 호출이 없습니다.</p>}
    {rows?.map(row => <details key={JSON.stringify([row.projectId, row.provider, row.model, row.kind])}>
      <summary>{row.projectName ?? "프로젝트 미지정"} · {providerNames[row.provider]} · {row.model} · {callKinds[row.kind]} · {row.calls}건</summary>
      <table>
        <thead><tr><th>항목</th><th>토큰 합계</th><th>보고한 호출</th></tr></thead>
        <tbody>{(Object.keys(usageLabels) as (keyof typeof usageLabels)[]).map(field => {
          const item = row.tokens[field];
          return <tr key={field}><th scope="row">{usageLabels[field]}</th>
            <td>{item ? BigInt(item.total).toLocaleString() : "미보고"}</td><td>{item?.reports ?? 0} / {row.calls}건</td></tr>;
        })}</tbody>
      </table>
    </details>)}
  </section>;
}
