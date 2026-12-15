import { useState } from "react";
import type { ContextPreview } from "../../../packages/contracts/src/context.ts";
import type { Turn } from "../../../packages/contracts/src/sessions.ts";
import { SourceReader } from "./SourceReader.tsx";
import "./history-breakdown.css";

type Selection = { label: string; first: number; last: number; current: number };

function estimate(value: number) {
  return `약 ${value.toLocaleString()}토큰`;
}

function change(difference: number) {
  return difference ? `${estimate(Math.abs(difference))} ${difference > 0 ? "감소" : "증가"}` : "변화 없음";
}

export function HistoryBreakdown({ preview, turns }: { preview: ContextPreview; turns: Turn[] }) {
  const [selection, setSelection] = useState<Selection>();
  const plan = preview.historyPlan;
  const folds = preview.logFolds ?? [];
  if (!plan || (!folds.length && !plan.toolReplies && plan.totalTurns === preview.includedTurns)) return null;
  const omitted = plan.totalTurns - preview.includedTurns;
  const summary = folds.length && plan.toolReplies ? "이전 대화 정리" : folds.length ? "반복 로그 정리" : "폴더 조회 답변 대체";
  const outside = Math.max(0, plan.totalTurns - plan.turnLimit);
  const included = preview.blockUsage.find(row => row.block === "history")?.estimatedTokens ?? 0;
  const difference = plan.originalTokens - included;
  const logSavings = folds.reduce((sum, fold) => sum + fold.savedTokens, 0);
  const replaced = difference - plan.outsideTokens - plan.budgetTokens - logSavings;
  const largest = plan.largestToolReply;
  const completed = turns.filter(turn => turn.status === "completed");
  // The open conversation may lag another tab. Never map a new interval to old text.
  const matches = completed.length === plan.totalTurns && completed.at(-1)?.id === plan.latestId;
  const turn = matches && selection ? completed[selection.current - 1] : undefined;
  function range(title: string, first: number, last: number, tokens: number, prefix = "") {
    if (first > last) return null;
    const label = `${title} · ${first === last ? first : first + "–" + last}턴`;
    return <div className="history-range">
      <div><strong>{label}</strong><small>{prefix}{estimate(tokens)}</small></div>
      <button type="button" aria-label={label + " 원문 열기"} disabled={!matches}
        onClick={() => setSelection({ label, first, last, current: last })}>원문 열기</button>
    </div>;
  }
  const logRanges = folds.map(fold => {
    const number = plan.totalTurns - fold.fromLatest + 1;
    return <div key={number}>{range("반복 로그", number, number, fold.savedTokens,
      `${fold.hiddenLines.toLocaleString()}줄 접음 · 절약 `)}</div>;
  });
  return <>
    <details className="history-plan">
      <summary>
        {omitted ? `이전 대화 ${omitted}턴 제외` : summary}
        {" · "}{change(difference)}
      </summary>
      <p>완료 대화 {plan.totalTurns}턴의 원문 {estimate(plan.originalTokens)} → 이번 구성 {estimate(included)}</p>
      {outside > 0 && <small>{plan.turnLimit ? `최근 ${plan.turnLimit}턴까지 사용하도록 설정했습니다.` : "직전 대화 사용을 껐습니다."}</small>}
      {range("턴 수 설정", 1, outside, plan.outsideTokens)}
      {range("입력 예산", outside + 1, omitted, plan.budgetTokens)}
      {range(preview.fits ? "전송에 포함" : "구성에 포함", omitted + 1, plan.totalTurns, included)}
      {folds.length === 1 && <div className="history-tools">{logRanges}</div>}
      {folds.length > 1 && <details className="history-tools">
        <summary>반복 로그 {preview.foldedLogLines?.toLocaleString()}줄 접음 · {change(logSavings)}</summary>
        {logRanges}
      </details>}
      {largest && <div className="history-tools">
        {plan.includedToolReplies > 0 && <p>폴더 조회 답변 {plan.includedToolReplies}건을 안내문으로 대체 · {change(replaced)}</p>}
        {plan.toolReplies > plan.includedToolReplies && <small>
          폴더 조회 답변 {plan.toolReplies - plan.includedToolReplies}건은 위의 제외 구간에 포함됩니다.
        </small>}
        {range("가장 큰 폴더 조회 답변", largest.turn, largest.turn, largest.estimatedTokens,
          largest.turn <= omitted ? "제외된 원문 " : "대체 전 원문 ")}
      </div>}
      {!matches && <p role="alert">대화가 바뀌었습니다. 대화를 다시 불러온 뒤 원문을 확인하세요.</p>}
    </details>
    {selection && turn && <SourceReader title="이전 대화 원문" close={() => setSelection(undefined)}>
      <section className="reader-turn">
        <small>{selection.label}</small>
        <h3 aria-live="polite">완료 대화 {selection.current}턴</h3>
        {selection.first !== selection.last && <nav aria-label="구간 안에서 이동" className="history-navigation">
          <button type="button" disabled={selection.current === selection.first}
            onClick={() => setSelection({ ...selection, current: selection.first })}>처음</button>
          <button type="button" disabled={selection.current === selection.first}
            onClick={() => setSelection({ ...selection, current: selection.current - 1 })}>이전 턴</button>
          <button type="button" disabled={selection.current === selection.last}
            onClick={() => setSelection({ ...selection, current: selection.current + 1 })}>다음 턴</button>
          <button type="button" disabled={selection.current === selection.last}
            onClick={() => setSelection({ ...selection, current: selection.last })}>끝</button>
        </nav>}
        <div className="reader-question"><h4>질문</h4><pre>{turn.message}</pre></div>
        <div className="reader-answer">
          <h4>답변</h4>
          {!!turn.workspaceReads?.length && <p>폴더 조회 답변의 원문은 이번 입력에 넣지 않습니다.</p>}
          <pre>{turn.reply}</pre>
        </div>
      </section>
    </SourceReader>}
  </>;
}
