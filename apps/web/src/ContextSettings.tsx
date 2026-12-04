import { ContextPreviewDetails } from "./ContextPreviewDetails.tsx";
import { SourceEditor } from "./PromptLayout.tsx";
import { useState, useEffect } from "react";
import {
  defaultLimits,
  isLimits,
  maxBudget,
  maxTurns,
  type ContextLimits,
  type ContextPreview,
} from "../../../packages/contracts/src/context.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";

function problem(err: unknown) {
  return err instanceof Error ? err.message : "설정을 읽거나 저장하지 못했습니다.";
}

export function ContextSettings({
  token,
  session,
  draft,
}: {
  token: string;
  session: Session;
  draft: string;
}) {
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
      saved.inputBudget !== limits.inputBudget ||
      saved.outputBudget !== limits.outputBudget);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run("save");
      }}
    >
      <small>적용할 대화 · {session.title}</small>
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
      </fieldset>
      <small>
        한글 한 글자는 보통 3바이트로 계산합니다. 입력은 UTF-8 바이트 수와 메시지 여유분으로 추정합니다.
        지침과 현재 입력의 공간을 먼저 확보한 뒤, 설정한 블록 순서에 따라 참고 자료와 최근 대화를 포함합니다.
      </small>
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
      {preview && <ContextPreviewDetails token={token} session={session} preview={preview} />}
    </form>
  );
}
