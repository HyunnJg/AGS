import { ContextPreviewDetails } from "./ContextPreviewDetails.tsx";
import { SourceEditor } from "./PromptLayout.tsx";
import { useState, useEffect, useId } from "react";
import {
  defaultLimits,
  isLimits,
  maxBudget,
  maxTurns,
  type ContextLimits,
  type ContextPreview,
} from "../../../packages/contracts/src/context.ts";
import type { Session, Turn } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";

function problem(err: unknown) {
  return err instanceof Error ? err.message : "설정을 읽거나 저장하지 못했습니다.";
}

export function ContextSettings({
  token,
  session,
  turns,
  draft,
}: {
  token: string;
  session: Session;
  turns: Turn[];
  draft: string;
}) {
  const helpId = useId();
  const path = `/api/sessions/${session.id}/context`;
  const [limits, setLimits] = useState<ContextLimits>(defaultLimits);
  const [saved, setSaved] = useState<ContextLimits>();
  const [preview, setPreview] = useState<ContextPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    api(token, path)
      .then((r) => r.json())
      .then((data) => {
        if (alive) {
          setSaved(data);
          setLimits(data);
        }
      })
      .catch((e) => {
        if (alive) setError(problem(e));
      });
    return () => {
      alive = false;
    };
  }, [token, path]);
  async function run(action: "preview" | "save") {
    setBusy(true);
    setError("");
    try {
      if (action === "preview")
        setPreview(
          await (await api(token, `${path}-preview`, "POST", { message: draft.trim(), limits })).json(),
        );
      else setSaved(await (await api(token, path, "PUT", limits)).json());
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }
  const valid = !!saved && isLimits(limits);
  const changed =
    saved &&
    (saved.turns !== limits.turns ||
      saved.logKeepTurns !== limits.logKeepTurns ||
      saved.inputBudget !== limits.inputBudget ||
      saved.outputBudget !== limits.outputBudget);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run("save");
      }}
    >
      <div className="context-limit-heading">
        <small>현재 대화에만 적용 · {session.title}</small>
        <button type="button" popoverTarget={helpId} aria-haspopup="dialog">예산 계산 방법</button>
      </div>
      <dialog id={helpId} popover="auto" className="context-budget-help" aria-labelledby={`${helpId}-title`}>
        <header>
          <strong id={`${helpId}-title`}>예산 계산 방법</strong>
          <button type="button" popoverTarget={helpId} popoverTargetAction="hide" aria-label="예산 도움말 닫기">닫기</button>
        </header>
        <p>AGS는 각 메시지의 UTF-8 바이트 수에 8을 더해 입력 토큰 수를 추정합니다. 한글 한 글자는 보통 3바이트입니다.</p>
        <p>지침과 현재 입력을 먼저 담고, 남은 예산 안에서 설정한 블록 순서대로 참고 자료와 최근 대화를 포함합니다.
          모델의 컨텍스트 길이를 알면 지정한 최대 출력 토큰만큼 공간을 남깁니다.</p>
      </dialog>
      <fieldset className="limit-fields" disabled={!saved || busy}>
        {(
          [
            ["turns", "최근 완료 대화 (턴)"],
            ["inputBudget", "입력 예산 (추정 토큰)"],
            ["outputBudget", "최대 출력 토큰"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              min={key === "turns" ? 0 : 1}
              max={key === "turns" ? maxTurns : maxBudget}
              step={1}
              required={key === "turns"}
              value={Number.isNaN(limits[key]) ? "" : (limits[key] ?? "")}
              placeholder={key === "inputBudget" ? "제한 없음" : "공급자 기본값"}
              onChange={(e) => {
                const val = e.target.valueAsNumber;
                setLimits({ ...limits, [key]: Number.isNaN(val) && key !== "turns" ? null : val });
                setPreview(undefined);
              }}
            />
          </label>
        ))}
        <label className="log-cleanup">
          <span>반복 로그 자동 정리</span>
          <select value={limits.logKeepTurns ?? ""} aria-label="반복 로그 자동 정리"
            onChange={e => {
              const { logKeepTurns: _, ...rest } = limits;
              const keep = Number(e.target.value);
              setLimits(keep === 1 || keep === 2 || keep === 4 ? { ...rest, logKeepTurns: keep } : rest);
              setPreview(undefined);
            }}>
            <option value="">끄기</option>
            {[1, 2, 4].map(n => <option value={n} key={n}>최근 {n}턴 보호</option>)}
          </select>
          <small>오래된 대화에서 INFO·WARN 등 같은 로그가 이어지면 첫 줄과 끝 줄만 남깁니다. 원문과 승인 요약은 유지됩니다.</small>
          {limits.logKeepTurns && limits.turns > limits.logKeepTurns && <small>절약한 예산으로 최근 {limits.turns}턴 안에서 이전 대화가 더 포함될 수 있습니다.</small>}
          {limits.logKeepTurns && limits.turns <= limits.logKeepTurns && <small>현재 설정에서는 정리할 이전 턴이 없습니다.</small>}
        </label>
      </fieldset>
      <SourceEditor token={token} id={session.id} onSaved={() => setPreview(undefined)} />
      <footer>
        <button type="button" disabled={!valid || busy} onClick={() => void run("preview")}>
          전송 미리보기
        </button>
        <button type="submit" className="primary" disabled={!valid || busy || !changed}>
          저장
        </button>
      </footer>
      {error && <p role="alert">{error}</p>}
      {preview && <ContextPreviewDetails token={token} session={session} preview={preview} turns={turns} />}
    </form>
  );
}
