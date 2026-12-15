import { useState } from "react";
import { blockNames, memoryUseLabel, staleStateMessage, type ContextPreview } from "../../../packages/contracts/src/context.ts";
import type { Session, Turn } from "../../../packages/contracts/src/sessions.ts";
import { HistoryBreakdown } from "./HistoryBreakdown.tsx";
import { BlockBudgetTable } from "./BlockBudgetTable.tsx";
import { CheckpointSourceDialog } from "./CheckpointSourceDialog.tsx";

export function ContextPreviewDetails({ preview, token, session, turns, expandBudget }: {
  preview: ContextPreview; token: string; session: Session; turns: Turn[]; expandBudget?: boolean;
}) {
  const [sourceVersion, setSourceVersion] = useState<string>();
  return (
    <div className="context-preview">
      <strong>
        포함된 대화 {preview.includedTurns}턴 · 입력 약 {preview.estimatedInput.toLocaleString()}토큰
      </strong>
      {preview.inputCeiling !== null && (
        <small>
          입력 한도 {preview.inputCeiling.toLocaleString()} · {preview.fits ? "남은 예산" : "입력 초과"}{" "}
          약 {Math.abs(preview.inputCeiling - preview.estimatedInput).toLocaleString()}토큰
        </small>
      )}
      <HistoryBreakdown preview={preview} turns={turns} />
      <BlockBudgetTable rows={preview.blockUsage} expanded={expandBudget} />
      {preview.modelWindow !== null && (
        <small>
          모델 컨텍스트 {preview.modelWindow.toLocaleString()}토큰 ·{" "}
          {preview.outputBudget === null
            ? "출력은 공급자 기본값"
            : `출력 예약 ${preview.outputBudget}토큰`}
        </small>
      )}
      {session.sectionId && preview.memoryUse && <small>{memoryUseLabel(preview.memoryUse)}</small>}
      {!!preview.omittedCheckpoints?.length && <details>
        <summary>예산으로 빠진 승인 요약 {preview.omittedCheckpoints.length}건</summary>
        <p>저장한 요약과 원본 대화를 확인할 수 있습니다. 이번 전송에는 추가되지 않습니다.</p>
        {preview.omittedCheckpoints.map(item => <button key={item.version} type="button"
          onClick={() => setSourceVersion(item.version)}>최근 {item.recentRank}번째 요약과 원문 열기</button>)}
      </details>}
      {preview.stateStale && <output>{staleStateMessage}</output>}
      {!preview.fits && <p role="alert">지침과 현재 메시지가 남은 입력 예산을 넘습니다.</p>}
      {session.provider === "mock" && <small>로컬 mock은 외부로 전송하지 않습니다.</small>}
      {!!preview.excluded.length && (
        <small>
          예산으로 일부 또는 전체 제외 · {preview.excluded.map((b) => blockNames[b]).join(", ")}
        </small>
      )}
      {preview.messages.at(-1)?.role === "assistant" && (
        <small>
          마지막 메시지는 이전 모델 응답입니다. 사용자 메시지로 끝내려면 ‘현재 입력’을 마지막에
          배치하세요.
        </small>
      )}
      {preview.messages.some((m, i) => m.role === "user" && preview.messages[i - 1]?.role === "user") && (
        <small>
          사용자 역할 메시지가 연속됩니다. 역할 교대를 요구하는 공급자에서는 이 순서를 확인하세요.
        </small>
      )}
      {preview.messages.map((m, i) => {
        const source = preview.checkpointSources?.find(item => item.messageIndex === i);
        const block = preview.blocks[i];
        let label: string = block && block !== "system" ? blockNames[block] : "고정 지침";
        if (block === "history") label = m.role === "user" ? "직전 대화 · 요청" : "직전 대화 · 응답";
        if (source) label = `섹션 기억 · 최근 ${source.recentRank}번째 구간 요약`;
        return (
          <details key={`${m.role}-${i}`}>
            <summary>{label}</summary>
            <pre>{m.content || "(비어 있음)"}</pre>
            {source && <>
              <p>이 섹션의 최근 요약을 최대 3건까지 확인합니다. 이 요약은 저장한 버전과 일치하고 입력 예산에 들어와 포함했습니다.</p>
              <button type="button" onClick={() => setSourceVersion(source.version)}>원본 대화 구간 열기</button>
            </>}
          </details>
        );
      })}
      {sourceVersion && <CheckpointSourceDialog key={sourceVersion} token={token} sessionId={session.id}
        showSummary={!!preview.omittedCheckpoints?.some(item => item.version === sourceVersion)}
        version={sourceVersion} close={() => setSourceVersion(undefined)} />}
    </div>
  );
}
