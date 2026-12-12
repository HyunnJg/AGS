import { useRef, useState } from "react";
import type { ExtensionManifest, LocalExtension, WorkflowPreview, WorkflowStepKind } from "../../../packages/contracts/src/extensions.ts";
import { isWorkspaceShortcut, shortcutPlacements } from "../../../packages/contracts/src/extensions.ts";
import { api } from "./api.ts";

const stepNames: Record<WorkflowStepKind, string> = {"trim-text": "앞뒤 공백 정리", "model-call": "등록 모델 호출"};

export function WorkflowDetails({workflow}: Pick<WorkflowPreview, "workflow">) {
  const calls = workflow.steps.filter(step => step.kind === "model-call").length;
  return <>
    <p>실행 계획 · {workflow.steps.length}단계 · 최대 {workflow.timeoutSeconds}초</p>
    <ol>{workflow.steps.map((step, index) => <li key={step.id}>
      {stepNames[step.kind]} · 입력은 {index === 0 ? "직접 입력한 문구" : "이전 단계의 결과"}
      {step.instruction && <p>지시문 · {step.instruction}</p>}
    </li>)}</ol>
    <p>{calls ? `외부 모델 최대 ${calls}회 호출 · 모델에 따라 비용이 발생할 수 있습니다.` : "외부 모델 호출 없음"}</p>

  </>;
}

type Preview = {manifest:ExtensionManifest; digest:string; source:string; fileName:string};
function ShortcutPreview({manifest}: {manifest:ExtensionManifest}) {
  const shortcut = Object.fromEntries(manifest.args.map(arg => [arg.key,arg.default]));
  if (!isWorkspaceShortcut(shortcut) || shortcut.placement === "hidden") return null;
  return <p>바로가기 · {shortcut.label} · {shortcutPlacements[shortcut.placement]} · 순서 {shortcut.order}</p>;
}
export function PluginRegistration({token,update}: {token:string; update:(items:LocalExtension[]) => void}) {
  const [preview,setPreview] = useState<Preview>();
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  async function inspect(file?: File) {
    const version = ++request.current;
    setNotice(""); setPreview(undefined);
    if (!file) return;
    try {
      if (!/(?:\.js|\.ags\.json)$/i.test(file.name) || file.size > 32_768) throw new Error("32 KiB 이하의 .js 또는 .ags.json 파일을 선택하세요.");
      const source = new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
      const response = await api(token,"/api/settings/plugins/preview","POST",{source});
      const data = await response.json();
      if (version === request.current) setPreview({...data,source,fileName:file.name});
    } catch (e) {
      if (version === request.current) setNotice(e instanceof Error ? e.message : "파일을 읽지 못했습니다.");
    }
  }
  function clear() {
    ++request.current;
    setPreview(undefined);
    if (input.current) input.current.value = "";
  }
  async function register() {
    if (!preview) return;
    setBusy(true); setNotice("");
    try {
      const response = await api(token,"/api/settings/plugins","POST",{source:preview.source,digest:preview.digest,reviewed:true});
      update(await response.json());
      setNotice(preview.manifest.name + " 플러그인을 등록했습니다. 사용하려면 아래 목록에서 켜세요.");
      clear();
    } catch (e) { setNotice(e instanceof Error ? e.message : "등록하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <section><h4>사용자 플러그인 등록</h4>
    <label>플러그인 파일 (.js, .ags.json)<input ref={input} type="file" accept=".js,.json" disabled={busy}
      onChange={e => void inspect(e.target.files?.[0])} /></label>
    {preview && <fieldset disabled={busy}><legend>등록 전 권한 미리보기</legend>
      <h4>{preview.manifest.name} · {preview.manifest.version}</h4><p>{preview.manifest.description}</p>
      <p>{preview.fileName} · {preview.manifest.id}</p>
      {preview.manifest.workflow ? <WorkflowDetails workflow={preview.manifest.workflow}/> : preview.manifest.fields ? <><p>기능 · 왼쪽 메뉴 작업실</p><p>허용 범위 · 이 작업실의 기록 읽기·저장·삭제</p>
        <ShortcutPreview manifest={preview.manifest} />
        {preview.manifest.modelCall && <p>모델 권한 · 등록 모델을 조회하고, {preview.manifest.modelCall.targetCount === 2 ? "모델 두 개와 공통 입력을 확인한 후 각각 한 번 호출합니다." : "모델과 입력을 확인한 후 한 번 호출합니다."}</p>}
        {preview.manifest.permissions.includes("draft:insert") && <p>초안 권한 · 채택한 답변을 확인한 뒤 현재 대화 초안 끝에 추가합니다.</p>}
        <p>기록 항목 · {preview.manifest.fields.map(field => field.label).join(", ")}</p></> : preview.manifest.slots.includes("panel") ? <>
        <p>기능 · 전용 도구 화면</p><p>허용 범위 · 도구에 직접 입력한 내용으로 문구를 제안합니다. 확인하면 현재 대화 초안 끝에 추가합니다.</p>
      </> : <><p>기능 · 답변 표시</p><p>허용 범위 · 켜면 열린 대화에서 완료된 답변의 표시문을 자동으로 읽습니다.</p>
      <p>파일은 이 PC에서 실행되며 표시문과 자신의 전역 설정값만 전달받습니다.</p></>}
      {!preview.manifest.fields && preview.manifest.args.length > 0 && <><p>전역 설정 {preview.manifest.args.length}개</p>
      {preview.manifest.args.map(arg => <p key={arg.key}>{arg.label} · {arg.description} · 기본값 {String(arg.default)}</p>)}</>}
      <details><summary>파일 내용과 SHA-256 확인</summary><code>{preview.digest}</code><pre>{preview.source}</pre></details>
      <button type="button" onClick={() => void register()}>확인하고 꺼진 상태로 등록</button>
      <button type="button" onClick={clear}>등록 취소</button>
    </fieldset>}
    {notice && <output>{notice}</output>}
  </section>;
}
