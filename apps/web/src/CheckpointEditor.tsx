import { useEffect, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { maxCheckpointTurns, maxSummary, type CheckpointDraft } from "../../../packages/contracts/src/checkpoints.ts";
import { providerNames } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { CopyText } from "./CopyText.tsx";
import { MemoryComparison } from "./MemoryComparison.tsx";
import { downloadMarkdown } from "./download.ts";
import { referenceLocation, referenceVersionLabel } from "./reference-location.ts";

const sourceHeading = "## 참고할 파일·줄";

function addLocation(text: string, line: string) {
  const lines = text.split("\n");
  const heading = lines.findIndex(item => item.trimEnd() === sourceHeading);
  if (heading === -1) return text + (text && !text.endsWith("\n") ? "\n" : "") + line;
  let insert = heading + 1;
  while (lines[insert]?.startsWith("- ")) insert++;
  lines.splice(insert, 0, line);
  return lines.join("\n");
}

function CheckpointHandoff({ section, summary, references }: { section: string; summary: string; references: FileReference[] }) {
  const [text, setText] = useState<string>();
  const lines = text?.split("\n") ?? [];
  return (
    <details onToggle={e => {
      if (e.currentTarget.open && text === undefined)
        setText(`# ${section} 작업 인계\n\n## 목적\n\n${sourceHeading}\n\n## 결정·미해결 사항\n${summary.trim()}\n\n## 기대 결과\n`);
    }}>
      <summary>외부 작업 인계</summary>
      {text !== undefined && <>
        {references.length > 0 && <fieldset className="handoff-locations">
          <legend>첨부 자료 위치 추가</legend>
          {references.map(ref => {
            const { location, line } = referenceLocation(ref);
            return <button key={ref.id} type="button" disabled={ref.paused || lines.includes(line)}
              onClick={() => setText(addLocation(text, line))}>
              {location}{referenceVersionLabel(ref, references)}{ref.paused && " · 참조 꺼짐"}
            </button>;
          })}
        </fieldset>}
        <label>인계문 Markdown
          <textarea rows={9} value={text} onChange={e => setText(e.target.value)} />
        </label>
        <small>요약을 저장하거나 대화를 떠나기 전에 필요한 인계문을 복사하거나 내려받으세요.</small>
        {text.trim() && <>
          <CopyText text={text} label="인계문 복사" />
          <button type="button" onClick={() => downloadMarkdown(text, section, "-인계")}>인계문 Markdown 다운로드</button>
        </>}
      </>}
    </details>
  );
}

function CheckpointCount({ path, token }: { path: string; token: string }) {
  const [pending, setPending] = useState<number>();
  useEffect(() => {
    const controller = new AbortController();
    api(token, path, "GET", undefined, controller.signal)
      .then(response => response.json())
      .then(data => { if (!controller.signal.aborted) setPending(data.pending); })
      .catch(() => { /* The draft action remains available when the count cannot be loaded. */ });
    return () => controller.abort();
  }, [path, token]);
  if (pending === undefined) return `기록하지 않은 완료 턴을 앞에서 최대 ${maxCheckpointTurns}개 읽습니다.`;
  if (!pending) return "요약할 완료 턴이 없습니다.";
  return `미기록 완료 턴 ${pending}개 · 이번 초안에 오래된 순서로 ${Math.min(pending, maxCheckpointTurns)}개 포함`;
}

export function CheckpointEditor({ session, token, references, lastCompleted }: {
  session: Session; token: string; references: FileReference[]; lastCompleted: string | undefined;
}) {
  const [draft, setDraft] = useState<CheckpointDraft>();
  const [compare, setCompare] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const path = `/api/sessions/${session.id}/checkpoint`;
  async function run() {
    setBusy(true);
    setNotice("");
    try {
      const body = draft
        ? {
            binding: draft.binding,
            first: draft.first,
            last: draft.last,
            summary: draft.summary,
            action: "save",
            approved: true,
          }
        : { action: "draft", provider: session.provider, model: session.model };
      const result = await (await api(token, path, "POST", body)).json();
      if (draft) {
        setNotice(`구간 요약을 저장했습니다 · ${result.path}`);
        setDraft(undefined);
      } else setDraft(result);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "구간 요약 요청에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="checkpoint-editor" onToggle={e => {
      if (e.target === e.currentTarget) setOpen(e.currentTarget.open);
    }}>
      <summary>구간 요약</summary>
      <fieldset disabled={busy}>
        {draft ? (
          <>
            <label>
              구간 요약 초안
              <textarea
                aria-label="구간 요약 초안"
                rows={5}
                maxLength={maxSummary}
                value={draft.summary}
                onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              />
            </label>
            <details>
              <summary>요약에 사용한 대화</summary>
              {draft.sources.map((t, i) => (
                <div key={t.id}>
                  <strong>출처 [{i + 1}]</strong>
                  <p>{t.question}</p>
                  <p>{t.reply}</p>
                </div>
              ))}
            </details>
            <small>
              완료 턴 {draft.count}개 · {draft.path}
            </small>
            <CheckpointHandoff section={session.sectionLabel ?? session.title} summary={draft.summary} references={references} />
          </>
        ) : (
          <small>
            {open && !busy && <CheckpointCount key={lastCompleted} path={path} token={token} />}
            {" "}질문과 답변은 각각 3,000자를 넘으면 앞뒤를 발췌하고 중간 생략을 표시합니다.{" "}
            {session.provider === "mock"
              ? "로컬 mock은 요청에 적힌 결정과 할 일을 발췌합니다."
              : `${session.model}에 이 범위를 보내 요약합니다. API 사용료가 발생할 수 있습니다.`}
          </small>
        )}
        <button type="button" disabled={!!draft && !draft.summary.trim()} onClick={() => void run()}>
          {draft ? "승인하고 요약 저장" : `${providerNames[session.provider]}으로 요약 초안 만들기`}
        </button>
        {draft && (
          <button
            type="button"
            onClick={() => {
              setDraft(undefined);
              setNotice("");
            }}
          >
            초안 취소
          </button>
        )}
      </fieldset>
      <button type="button" aria-haspopup="dialog" onClick={() => setCompare(true)}>장기기억 검색 비교</button>
      {compare && <MemoryComparison token={token} session={session.id} close={() => setCompare(false)} />}
      {busy && <output>처리 중…</output>}
      {notice && <output>{notice}</output>}
    </details>
  );
}
