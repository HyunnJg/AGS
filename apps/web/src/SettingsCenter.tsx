import { mediaTypes } from "../../../packages/contracts/src/media.ts";
import { SpeechOptions } from "./Speech.tsx";
import { ThemeSetting } from "./ThemeSetting.tsx";
import { desktop } from "./desktop.ts";
import { RailSettings } from "./RailSettings.tsx";
import type { useRail } from "./rail.ts";
import { DeveloperApiSettings } from "./DeveloperApiSettings.tsx";
import { PluginPanel } from "./PluginPanel.tsx";
import { WorkflowPanel } from "./WorkflowPanel.tsx";
import { ExtensionManager, ExtensionPage, type useLocalExtensions } from "./LocalExtensions.tsx";
import { PresetLibrary } from "./PresetLibrary.tsx";
import { LanguageSetting } from "./LanguageSetting.tsx";
import { ProviderActions, ProviderConnection, ProviderPicker } from "./ProviderConnection.tsx";
import { EmbeddingSettings, EmbeddingSummary } from "./EmbeddingSearch.tsx";
import type { EmbeddingProvider } from "../../../packages/contracts/src/embeddings.ts";
import { CollaborationSetting, SectionMemorySetting } from "./SectionMemory.tsx";
import { DisplayRules } from "./DisplayRules.tsx";
import type { DisplayRule } from "../../../packages/contracts/src/display.ts";
import { SharedPrompt } from "./PromptLayout.tsx";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isModelSelection, supportsRole, type ProviderRole,
  type CatalogModel,
  type ModelSelection,
  type ProviderId,
  type ProviderOption,
} from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { SkillManager } from "./DocumentSkills.tsx";

const categories = ["AI 제공자", "테마", "작업 바로가기", "모든 대화의 기본값", "기억·지식 검색", "기능·확장", "고급 기능"];
const featurePages = ["확장 관리", "작업 절차", "독립 검토", "개발자 API"];

function ModelList({
  token,
  provider,
  model,
  choose,
}: {
  token: string;
  provider: ProviderId;
  model: string;
  choose: (id: string) => void;
}) {
  const [rows, setRows] = useState<CatalogModel[]>([]);
  const [favorites, setFavorites] = useState<ModelSelection[]>([]);
  const [initialPins, setInitialPins] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"loading" | "failed" | "ready">("loading");
  const [catalogError, setCatalogError] = useState("");
  const [attempt, retry] = useState(0);
  const [pinning, setPinning] = useState(true);
  const [pinError, setPinError] = useState("");
  useEffect(() => {
    let current = true;
    setStatus("loading");
    api(token, `/api/providers/${provider}/models${attempt ? "?refresh=1" : ""}`)
      .then((r) => r.json())
      .then((data) => {
        if (current) {
          setRows(data);
          setStatus("ready");
        }
      })
      .catch(error => {
        if (current) { setCatalogError(error instanceof Error ? error.message : "모델 목록을 읽지 못했습니다."); setStatus("failed"); }
      });
    return () => {
      current = false;
    };
  }, [token, provider, attempt]);
  useEffect(() => {
    let current = true;
    api(token, "/api/settings/favorites")
      .then((r) => r.json())
      .then((data) => {
        if (!current) return;
        setFavorites(data);
        setInitialPins(new Set(data.filter((item: ModelSelection) => item.provider === provider)
          .map((item: ModelSelection) => item.model)));
      })
      .catch(() => {
        if (current) setPinError("사용 목록을 읽지 못했습니다.");
      })
      .finally(() => {
        if (current) setPinning(false);
      });
    return () => {
      current = false;
    };
  }, [token, provider]);
  const pins = new Set(favorites.filter((f) => f.provider === provider).map((f) => f.model));
  const all = new Map(rows.map((r) => [r.id, r]));
  for (const id of new Set([...initialPins, ...pins])) if (!all.has(id)) all.set(id, { id, name: id });
  const search = query.trim().toLowerCase();
  const matches = [...all.values()]
    .filter((r) => `${r.name} ${r.id}`.toLowerCase().includes(search))
    .sort((a, b) => Number(initialPins.has(b.id)) - Number(initialPins.has(a.id)) ||
      a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  async function toggle(id: string) {
    if (pinning) return;
    setPinning(true);
    setPinError("");
    try {
      setFavorites(
        await (
          await api(token, "/api/settings/favorites", "PUT", { provider, model: id, pinned: !pins.has(id) })
        ).json(),
      );
    } catch {
      setPinError("사용 목록을 저장하지 못했습니다.");
    } finally {
      setPinning(false);
    }
  }
  return (
    <div className="catalog">
      <h3>대화에서 사용할 모델</h3>
      <small>자주 쓰는 모델을 목록에 추가하세요. 공급자 기본 모델도 함께 표시됩니다.</small>
      {provider === "anthropic" && <small>Claude API의 워크스페이스 전용 키를 사용하세요. 최대 출력을 비워 두면 채팅당 4,096토큰을 요청합니다.</small>}
      {provider === "gemini" && <small>Gemini Developer API의 콘텐츠 생성 모델입니다. 텍스트 응답을 지원하는 모델을 선택하세요.</small>}
      {provider === "openai" && <small>계정에서 사용할 수 있는 모델 목록입니다. 텍스트 채팅에는 Chat Completions 지원 모델을 선택하세요.</small>}
      <label>
        모델 검색
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="이름 또는 모델 ID"
        />
      </label>
      {status === "ready" && (
        <button type="button" className="refresh-models" onClick={() => retry((n) => n + 1)}>
          목록 새로고침
        </button>
      )}
      {status === "loading" && <output>목록을 불러오는 중…</output>}
      {status === "failed" && (
        <div className="catalog-error">
          {catalogError}{" "}
          <button type="button" onClick={() => retry((n) => n + 1)}>
            다시 조회
          </button>
        </div>
      )}
      {status === "ready" && !matches.length && (
        <small>{search ? "검색 결과가 없습니다." : "공급자가 반환한 모델이 없습니다."}</small>
      )}
      {!!matches.length && (
        <ul aria-label="모델 목록">
          {matches.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="model-row"
                aria-pressed={model === row.id}
                onClick={() => choose(row.id)}
              >
                <strong>{row.name}</strong>
                {row.name !== row.id && <small>{row.id}</small>}
                {row.contextLength && <small>컨텍스트 {row.contextLength.toLocaleString()} 토큰</small>}
              </button>
              <button
                type="button"
                className="pin"
                aria-label={`${row.id} 사용 목록`}
                aria-pressed={pins.has(row.id)}
                disabled={!isModelSelection({ provider, model: row.id })}
                aria-disabled={pinning}
                onClick={() => void toggle(row.id)}
              >
                {pins.has(row.id) ? "✓ 추가됨" : "＋ 추가"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <label>
        모델 ID
        <input maxLength={256} value={model} onChange={(e) => choose(e.target.value)} />
      </label>
      {!rows.some(row => row.id === model.trim()) && isModelSelection({ provider, model: model.trim() }) && (
        <button type="button" aria-disabled={pinning} aria-pressed={pins.has(model.trim())} onClick={() => void toggle(model.trim())}>
          {pins.has(model.trim()) ? "이 ID를 사용 목록에서 제거" : "이 ID를 사용 목록에 추가"}
        </button>
      )}
      {pinError && <small role="alert">{pinError}</small>}
    </div>
  );
}

function Runtime({ token, streaming }: { token: string; streaming: boolean }) {
  const [runtime, setRuntime] = useState<{
    idleTimeoutMs: number;
    totalTimeoutMs: number;
    stateDirectory: string;
  }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    api(token, "/api/settings/runtime")
      .then((r) => r.json())
      .then((data) => {
        if (current) setRuntime(data);
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [token]);
  if (error) return <p role="alert">서버 설정을 읽지 못했습니다.</p>;
  if (!runtime) return <output>불러오는 중…</output>;
  return <>
    <dl className="runtime">
      <dt>대화 저장 폴더</dt>
      <dd>{runtime.stateDirectory}</dd>
      <dt>유휴 시간 제한</dt>
      <dd>{runtime.idleTimeoutMs / 1000}초</dd>
      <dt>요청 전체 시간 제한</dt>
      <dd>{runtime.totalTimeoutMs / 1000}초</dd>
    </dl>
    {desktop && <section className="workspace-backup" aria-label="작업실 백업과 복원">
      <h4>작업실 백업과 복원</h4>
      <div>
        <p>최근 작업실을 다시 열거나 폴더에서 직접 선택합니다.
          <small>이미 열려 있으면 해당 창으로 이동하고, 닫혀 있으면 새 창에서 엽니다.</small>
        </p>
        <button type="button" data-ags-backup="reopen" aria-haspopup="menu">다른 작업실 열기</button>
      </div>
      <div>
        <p>종료를 확인하면 대화와 설정, 첨부 발췌, 호출 기록을 파일 하나에 저장합니다.
          <small>암호화되지 않은 파일입니다. 개인 폴더에 보관하세요.</small>
          {streaming && <small>답변 생성이 끝난 뒤 백업할 수 있습니다.</small>}
        </p>
        <button type="button" data-ags-backup="export" disabled={streaming} aria-haspopup="dialog">백업 파일 만들기</button>
      </div>
      <div>
        <p>선택한 폴더 안에 새 작업실을 만듭니다.
          <small>현재 작업실을 유지하고 복원본은 새 창에서 열 수 있습니다.</small>
        </p>
        <button type="button" data-ags-backup="restore" aria-haspopup="dialog">백업에서 복원</button>
      </div>
      <small>등록한 API 키, 미전송 초안, 연결한 폴더의 원본 파일은 백업에 포함되지 않습니다.</small>
    </section>}
  </>;
}

export type SettingsPosition = { section: string; tab?: string; role?: ProviderRole };

export function SettingsCenter({
  initialSection,
  position,
  rail,
  openHandoff,
  insertPluginDraft,
  openProviderHistory,
  token,
  extensions,
  options,
  onOptions,
  close,
  session,
  onRulesSaved,
  streaming,
}: {
  token: string;
  extensions: ReturnType<typeof useLocalExtensions>;
  initialSection?: string;
  position?: SettingsPosition;
  rail: ReturnType<typeof useRail>;
  openHandoff:()=>void;
  insertPluginDraft:(text:string)=>void;
  openProviderHistory: (provider: ProviderId) => void;
  options: ProviderOption[];
  onOptions: (options: ProviderOption[]) => void;
  close: (position: SettingsPosition) => void;
  session?: Session;
  onRulesSaved: (rules: DisplayRule[]) => void;
  streaming: boolean;
}) {
  const [tab, setTab] = useState(position?.tab ?? "공용 지침");
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSection] = useState(initialSection ?? position?.section ?? "AI 제공자");
  const [embeddingVisit, setEmbeddingVisit] = useState<{
    provider: EmbeddingProvider; opener: HTMLButtonElement; top: number;
  }>();
  const embeddingButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const enabledExtensions = extensions.items.filter(item => item.enabled && item.available && !item.slots.includes("workspace"));
  const extension = enabledExtensions.find(item => item.id === selected);
  const section = embeddingVisit ? "AI 제공자" : selected.startsWith("user-") && !extension ? "확장 관리" : selected;
  const featureSelected = featurePages.includes(section);
  const category = featureSelected ? "기능·확장" : section;
  const layout = useRef<HTMLDivElement>(null);
  // Keep the previous form mounted while previewing, including unsaved edits.
  const [themeOpen, setThemeOpen] = useState(selected === "테마");
  const themeButton = useRef<HTMLButtonElement>(null);
  const previousTop = useRef(0);
  function returnToMemory() {
    if (!embeddingVisit) return;
    previousTop.current = embeddingVisit.top;
    returnFocus.current = embeddingVisit.opener;
    setEmbeddingVisit(undefined);
  }
  function selectCategory(item: string) {
    if (item === "테마") {
      if (!themeOpen) previousTop.current = layout.current?.scrollTop ?? 0;
      setThemeOpen(true);
      return;
    }
    setThemeOpen(false);
    if (embeddingVisit) {
      if (item === "기억·지식 검색") return returnToMemory();
      if (item === "AI 제공자") return;
      setEmbeddingVisit(undefined);
    }
    previousTop.current = 0;
    setSection(item === "기능·확장" ? "확장 관리" : item);
  }
  function finishTheme() {
    if (selected === "테마") return finishSettings();
    setThemeOpen(false);
    themeButton.current?.focus({preventScroll:true});
  }
  const [chosenRole,chooseRole] = useState<ProviderRole>(position?.role ?? "chat");
  const role = embeddingVisit ? "embedding" : chosenRole;
  function setRole(next: ProviderRole) {
    if (embeddingVisit && next !== "embedding") {
      setEmbeddingVisit(undefined);
      setSection("AI 제공자");
    }
    chooseRole(next);
  }
  const [deferCatalog, setDeferCatalog] = useState(position?.role === "chat");
  function finishSettings() {
    // A plugin page can run code on mount. Only return to its manager.
    if (themeOpen) close({ section: "테마" });
    else if (embeddingVisit) returnToMemory();
    else if (section === "모든 대화의 기본값") close({ section, tab });
    else if (section === "AI 제공자") close({ section, role });
    else close({ section: categories.includes(category) ? section : "확장 관리" });
  }
  const [provider, setProvider] = useState<ProviderId>(session?.provider ?? "mock");
  const [model, setModel] = useState(() => options.find(option => option.id === provider)?.defaultModel ?? "");
  const [saving, setSaving] = useState(false);
  const [catalogVersion, refreshCatalog] = useState(0);
  const enabled = options.some((o) => o.id === provider && o.enabled);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset the shared scroll area when the visible category changes.
  useLayoutEffect(() => {
    if (embeddingVisit || returnFocus.current) {
      layout.current?.querySelector('.settings-rail button[aria-pressed="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    if (layout.current) layout.current.scrollTop = themeOpen ? 0 : previousTop.current;
    if (returnFocus.current) {
      returnFocus.current.focus();
      returnFocus.current = null;
    }
    if (!themeOpen) previousTop.current = 0;
  }, [section, themeOpen, embeddingVisit]);
  useLayoutEffect(() => {
    if (embeddingVisit) embeddingButton.current?.focus({preventScroll:true});
  }, [embeddingVisit]);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    if (position) el?.querySelector<HTMLButtonElement>('.settings-rail button[aria-pressed="true"]')?.focus();
    return () => el?.close();
  }, [position]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="settings-heading"
      className="settings-center"
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (themeOpen) finishTheme();
        else if (!saving) finishSettings();
      }}
    >
      <header>
        <h2 id="settings-heading">설정</h2>
        <button type="button" disabled={saving} aria-label={embeddingVisit && !themeOpen ? undefined : "설정 닫기"} onClick={finishSettings}>
          {embeddingVisit && !themeOpen ? "기억·지식 검색으로 돌아가기" : "대화로 돌아가기"}
        </button>
      </header>
      <div className="settings-layout" ref={layout}>
        <fieldset disabled={saving} className="settings-rail" aria-label="설정 분류">
          {[...categories, ...enabledExtensions.map(item => item.id)].map(
            (item) => (
              <button
                type="button"
                key={item}
                ref={item === "테마" ? themeButton : undefined}
                aria-pressed={(themeOpen ? "테마" : category) === item}
                onClick={() => selectCategory(item)}
              >
                {item.startsWith("user-") && "사용자 · "}{enabledExtensions.find(plugin => plugin.id === item)?.title ?? item}
              </button>
            ),
          )}
        </fieldset>
        {themeOpen && <ThemeSetting close={finishTheme} />}
        {section !== "테마" && <section className="settings-content" hidden={themeOpen}><div className="settings-detail">
          <h3>{section === "고급 기능" ? "로컬 서버" : extension?.title ?? category}</h3>
          {selected === "기억·지식 검색" && <div hidden={!!embeddingVisit}>
            <SectionMemorySetting token={token} />
            <EmbeddingSummary token={token} editing={!!embeddingVisit} edit={(provider, opener) =>
              setEmbeddingVisit({ provider, opener, top: layout.current?.scrollTop ?? 0 })} />
          </div>}
          {featureSelected && (
            <fieldset className="settings-tabs" aria-label="기능·확장 항목">
              {featurePages.map(item => (
                <button key={item} type="button" aria-pressed={section === item} onClick={() => setSection(item)}>
                  {item}
                </button>
              ))}
            </fieldset>
          )}
          {section === "모든 대화의 기본값" && (
            <fieldset disabled={saving} className="settings-tabs" aria-label="모든 대화의 기본값 항목">
              {["공용 지침", "분야 프리셋", "응답 언어", "답변 표시 규칙"].map((item) => (
                <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}>
                  {item}
                </button>
              ))}
            </fieldset>
          )}
          {section === "작업 바로가기" ? (
            <RailSettings rail={rail} token={token} extensions={extensions} />
          ) : section === "모든 대화의 기본값" && tab === "분야 프리셋" ? (
            <PresetLibrary token={token} />
          ) : section === "모든 대화의 기본값" && tab === "답변 표시 규칙" ? (
            <DisplayRules token={token} onSaved={onRulesSaved} />
          ) : section === "모든 대화의 기본값" && tab === "응답 언어" ? (
            <LanguageSetting token={token} />
          ) : section === "모든 대화의 기본값" ? (
            <SharedPrompt token={token} session={session} />
          ) : section === "AI 제공자" ? (
            <div>
              <fieldset disabled={saving} className="settings-tabs provider-roles" aria-label="공급자 역할">
                <button type="button" aria-pressed={role === "chat"} onClick={() => setRole("chat")}>대화 모델</button>
                <button type="button" ref={embeddingButton} aria-pressed={role === "embedding"} onClick={() => setRole("embedding")}>임베딩 모델</button>
                <button type="button" aria-pressed={role === "speech"} onClick={() => setRole("speech")}>음성 모델</button>
                <button type="button" aria-pressed={role === "image"} onClick={() => setRole("image")}>이미지 모델</button>
                <button type="button" aria-pressed={role === "video"} onClick={() => setRole("video")}>영상 모델</button>
              </fieldset>
              {role === "image" || role === "video" ? (
                <section className="provider-setup">
                  <ProviderPicker value={mediaTypes[role].provider} />
                  <ProviderConnection key={role} provider={mediaTypes[role].provider} token={token}
                    enabled={options.some(o => o.id === mediaTypes[role].provider && o.enabled)}
                    openHistory={openProviderHistory} locked={saving} onBusy={setSaving} onSave={onOptions} />
                  <p>미디어 작업실에서 {mediaTypes[role].label} 모델을 선택해 생성합니다.</p>
                </section>
              ) : role === "speech" ? (
                <SpeechOptions token={token} onOptions={onOptions} openHistory={openProviderHistory} onBusy={setSaving} />
              ) : role === "embedding" ? (
                <EmbeddingSettings token={token} onOptions={onOptions} openHistory={openProviderHistory} onBusy={setSaving}
                  onSaved={embeddingVisit ? returnToMemory : undefined}
                  initialProvider={embeddingVisit?.provider ?? (supportsRole(provider,"embedding") ? provider : "openai")} />
              ) : <section className="provider-setup">
              <ProviderPicker label="대화 공급자" value={provider} disabled={saving}
                choices={options.map(o=>o.id).filter(id=>supportsRole(id,"chat"))}
                select={id=>{ setDeferCatalog(false); setProvider(id); setModel(options.find(o=>o.id===id)?.defaultModel ?? ""); }} />
              {provider === "mock" ? (
                <ProviderActions provider={provider} status="로컬 실행 · 키 불필요" openHistory={openProviderHistory} disabled={saving} />
              ) : (
                <ProviderConnection
                  key={provider}
                  provider={provider}
                  token={token}
                  openHistory={openProviderHistory}
                  enabled={enabled}
                  locked={saving}
                  selectedModel={model.trim()}
                  onBusy={setSaving}
                  onSave={(choices, next, previous, connectionChanged) => {
                    onOptions(choices);
                    if (connectionChanged) {
                      setDeferCatalog(false);
                      if (!model || model === previous) setModel(next);
                      refreshCatalog((n) => n + 1);
                    }
                  }}
                >
                  {enabled && (deferCatalog ?
                    <button type="button" disabled={saving} onClick={() => setDeferCatalog(false)}>모델 목록 불러오기</button> :
                    <ModelList
                      key={provider + catalogVersion}
                      token={token}
                      provider={provider}
                      model={model}
                      choose={setModel}
                    />
                  )}
                </ProviderConnection>
              )}
              </section>}
            </div>
          ) : section === "기억·지식 검색" ? null : section === "확장 관리" ? (
            <ExtensionManager token={token} catalog={extensions} />
          ) : section === "작업 절차" ? (
            <SkillManager token={token}/>
          ) : extension?.workflow && extension.workflowPath ? (
            <WorkflowPanel key={extension.workflowPath} token={token} path={extension.workflowPath} workflow={extension.workflow}/>
          ) : extension?.slots.includes("handoff") ? (
            <><p>{extension.description}</p><button type="button" disabled={!session} onClick={openHandoff}>현재 대화의 노트 열기</button></>
          ) : extension?.slots.includes("panel") ? (
            session && !streaming ? <PluginPanel key={[extension.id,extension.digest,extension.revision,extension.panelFrame,session.id].join(":")}
              item={extension} insert={insertPluginDraft} /> : <p>대화를 열고 답변 생성이 끝난 뒤 도구를 사용하세요.</p>
          ) : extension?.slots.includes("display") ? (
            <><p>{extension.description}</p><p>열린 대화에 자동 적용 중입니다. 답변의 ‘원문 보기’에서 저장된 내용을 확인할 수 있습니다.</p>
              <button type="button" onClick={() => setSection("확장 관리")}>확장 관리 열기</button></>
          ) : extension ? (
            <ExtensionPage key={extension.id + session?.id} token={token} session={session?.id} item={extension} />
          ) : section === "개발자 API" ? (
            <DeveloperApiSettings token={token} />
          ) : section === "독립 검토" ? (
            <CollaborationSetting token={token} />
          ) : (
            <Runtime token={token} streaming={streaming} />
          )}
        </div></section>}
      </div>
    </dialog>
  );
}
