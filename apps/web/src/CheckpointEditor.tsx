import { useEffect, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { maxSummary, type CheckpointDraft, type CheckpointPlan } from "../../../packages/contracts/src/checkpoints.ts";
import { providerNames, type ModelSelection } from "../../../packages/contracts/src/providers.ts";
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

type DraftAction = "draft" | "recover" | "manual" | "retry";

function targetName({provider, model}: ModelSelection) {
  return model ? `${providerNames[provider]} · ${model}` : providerNames[provider];
}

function CheckpointActions({ path, token, session, run }: {
  path: string; token: string; session: Session; run: (action: DraftAction, selection: string) => void;
}) {
  const [plan, setPlan] = useState<CheckpointPlan>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    api(token, path, "GET", undefined, controller.signal)
      .then(response => response.json())
      .then((data: CheckpointPlan) => {
        if (controller.signal.aborted) return;
        setPlan(data);
        if (data.busy) timer = window.setTimeout(() => setRevision(revision + 1), 1000);
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path, token, revision]);
  if (error) return <><output>{error}</output><button type="button" onClick={() => {
    setError(""); setRevision(revision + 1);
  }}>구간 다시 확인</button></>;
  if (!plan || plan.busy) return <output>{plan ? "진행 중인 요약을 확인하고 있습니다." : "구간 확인 중…"}</output>;
  if (!plan.pending) return <small>요약할 완료 턴이 없습니다.</small>;
  const target = targetName(session);
  const previous = plan.previous && targetName(plan.previous);
  const retry = plan.state === "uncertain" || plan.state === "changed";
  if (retry && confirm) return <>
    <strong>{target}에 {plan.count}턴을 다시 보냅니다.{session.provider !== "mock" && " 추가 비용이 발생할 수 있습니다."}</strong>
    <small>미기록 구간의 처음부터 질문과 답변을 각각 3,000자까지 발췌합니다.</small>
    <div className="checkpoint-choices">
      <button type="button" onClick={() => setConfirm(false)}>재요청 취소</button>
      <button type="button" className="primary" onClick={() => run("retry",plan.selection)}>확인하고 다시 요청</button>
    </div>
  </>;
  return <>
    <small>미기록 완료 턴 {plan.pending}개 · 이번 초안에 오래된 순서로 {plan.count}개 포함</small>
    {plan.state === "ready" ? <>
      <small>{previous}의 미승인 초안이 있습니다. 새로 호출하지 않고 보관한 초안을 엽니다.</small>
      <button type="button" onClick={() => run("recover",plan.selection)}>보관한 초안 열기</button>
    </> : <>
      {retry && <output>{plan.state === "changed"
        ? "요약 범위나 폴더 연결이 바뀌어 이전 초안을 사용할 수 없습니다."
        : `${previous}에서 완성된 초안을 받지 못했습니다.`}
        {plan.previousMayCost && " 이전 요청은 이미 과금됐을 수 있습니다."} 자동으로 재요청하지 않습니다.</output>}
      {!retry && <small>질문과 답변은 각각 3,000자를 넘으면 앞뒤를 발췌하고 중간 생략을 표시합니다.{" "}
        {session.provider === "mock" ? "로컬 mock은 요청에 적힌 결정과 할 일을 발췌합니다."
          : `${target}에 이 범위를 보내 요약합니다. API 사용료가 발생할 수 있습니다.`}</small>}
      {!retry && <button type="button" onClick={() => run("draft",plan.selection)}>
        {providerNames[session.provider]}으로 요약 초안 만들기
      </button>}
      <div className="checkpoint-choices">
        <button type="button" onClick={() => run("manual",plan.selection)}>호출 없이 직접 작성</button>
        {retry && <button type="button" onClick={() => setConfirm(true)}>요약 다시 요청…</button>}
      </div>
    </>}
  </>;
}

export function CheckpointEditor({ session, token, references, lastCompleted, open }: {
  session: Session; token: string; references: FileReference[]; lastCompleted: string | undefined;
  open: boolean;
}) {
  const [draft, setDraft] = useState<CheckpointDraft>();
  const [controller, setController] = useState<AbortController>();
  useEffect(() => () => controller?.abort(), [controller]);
  const [compare, setCompare] = useState(false);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const path = `/api/sessions/${session.id}/checkpoint`;
  async function run(action: DraftAction | "save", selection: string) {
    setBusy(true);
    setNotice("");
    const request = action === "draft" || action === "retry" ? new AbortController() : undefined;
    setController(request);
    try {
      const body = draft
        ? {
            selection,
            binding: draft.binding,
            first: draft.first,
            last: draft.last,
            summary: draft.summary,
            action: "save",
            approved: true,
          }
        : { action, selection, provider: session.provider, model: session.model, approved: action === "retry" };
      const result = await (await api(token, path, "POST", body, request?.signal)).json();
      if (draft) {
        setNotice(`구간 요약을 저장했습니다 · ${result.path}`);
        setDraft(undefined);
      } else {
        setDraft(result);
        setNotice(action === "manual" ? "아래 대화를 확인하고 직접 작성하세요. 모델을 호출하지 않았습니다."
          : "생성된 초안은 이 대화에 보관됩니다. 승인 전 수정 내용은 새로고침하면 사라집니다.");
      }
    } catch (e) {
      setNotice(request?.signal.aborted ? "요약 요청을 중단했습니다."
        : e instanceof Error ? e.message : "구간 요약 요청에 실패했습니다.");
    } finally {
      setController(undefined);
      setBusy(false);
    }
  }
  return (
    <div className="checkpoint-editor" hidden={!open}>
      {notice && <output>{notice}</output>}
      <fieldset disabled={busy}>
        {draft ? (
          <>
            {!!draft.omittedFolderReplies && <small>
              원문 보호를 위해 폴더 조회 답변 {draft.omittedFolderReplies}건을 요약에서 제외했습니다. 필요한 결론은 직접 보완하세요.
            </small>}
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
          open && !busy && <CheckpointActions key={JSON.stringify([lastCompleted,session.provider,session.model])}
            session={session} path={path} token={token} run={run} />
        )}
        {draft && <button type="button" disabled={!draft.summary.trim()}
          onClick={() => void run("save",draft.selection)}>승인하고 요약 저장</button>}
        {draft && (
          <button
            type="button"
            onClick={() => {
              setDraft(undefined);
              setNotice("");
            }}
          >
            초안 닫기
          </button>
        )}
      </fieldset>
      {controller && <button type="button" onClick={() => controller.abort()}>요약 요청 중단</button>}
      <button type="button" aria-haspopup="dialog" onClick={() => setCompare(true)}>구간 요약 검색 비교</button>
      {open && compare && <MemoryComparison token={token} session={session.id} close={() => setCompare(false)} />}
      {busy && <output>처리 중…</output>}
    </div>
  );
}
