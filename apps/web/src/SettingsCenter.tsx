import { ConversationExport } from "./ConversationExport.tsx";
import { DeveloperApiSettings } from "./DeveloperApiSettings.tsx";
import { ExtensionManager, ExtensionPage, type useLocalExtensions } from "./LocalExtensions.tsx";
import { PresetLibrary } from "./PresetLibrary.tsx";
import { LanguageSetting } from "./LanguageSetting.tsx";
import { CallHistory } from "./CallHistory.tsx";
import { ProviderConnection } from "./ProviderConnection.tsx";
import { EmbeddingSettings } from "./EmbeddingSearch.tsx";
import { CollaborationSetting, SectionMemorySetting } from "./SectionMemory.tsx";
import { DisplayRules } from "./DisplayRules.tsx";
import type { DisplayRule } from "../../../packages/contracts/src/display.ts";
import { SharedPrompt } from "./PromptLayout.tsx";
import { ContextSettings } from "./ContextSettings.tsx";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isModelSelection,
  providerNames,
  type CatalogModel,
  type ModelSelection,
  type ProviderId,
  type ProviderOption,
} from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";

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
          form="apply-chat-model"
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
        <input form="apply-chat-model" required maxLength={256} value={model} onChange={(e) => choose(e.target.value)} />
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

function Runtime({ token }: { token: string }) {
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
  return (
    <dl className="runtime">
      <dt>대화 저장 폴더</dt>
      <dd>{runtime.stateDirectory}</dd>
      <dt>유휴 시간 제한</dt>
      <dd>{runtime.idleTimeoutMs / 1000}초</dd>
      <dt>요청 전체 시간 제한</dt>
      <dd>{runtime.totalTimeoutMs / 1000}초</dd>
    </dl>
  );
}

export function SettingsCenter({
  openHandoff,
  token,
  extensions,
  selection,
  options,
  onOptions,
  close,
  save,
  session,
  onRulesSaved,
  draft,
  streaming,
}: {
  token: string;
  extensions: ReturnType<typeof useLocalExtensions>;
  openHandoff:()=>void;
  selection: ModelSelection;
  options: ProviderOption[];
  onOptions: (options: ProviderOption[]) => void;
  close: () => void;
  save: (value: ModelSelection) => Promise<void>;
  session?: Session;
  onRulesSaved: (rules: DisplayRule[]) => void;
  draft: string;
  streaming: boolean;
}) {
  const sessionTitle = session?.title;
  const [tab, setTab] = useState("컨텍스트 제어");
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSection] = useState("AI 제공자");
  const enabledExtensions = extensions.items.filter(item => item.enabled && item.available);
  const extension = enabledExtensions.find(item => item.id === selected);
  const section = selected.startsWith("user-") && !extension ? "확장 관리" : selected;
  const [providerHistory, setProviderHistory] = useState(false);
  const layout = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const providerScroll = useRef<number | null>(null);
  const activePage = providerHistory ? "호출 로그" : section;
  const [provider, setProvider] = useState(selection.provider);
  const [model, setModel] = useState(selection.model);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [catalogVersion, refreshCatalog] = useState(0);
  const enabled = options.some((o) => o.id === provider && o.enabled);
  useLayoutEffect(() => {
    if (!layout.current) return;
    if (providerHistory) {
      backButton.current?.focus({ preventScroll: true });
      layout.current.scrollTop = 0;
    } else {
      const returning = section === "AI 제공자" && providerScroll.current !== null;
      if (returning) historyButton.current?.focus({ preventScroll: true });
      layout.current.scrollTop = returning ? providerScroll.current ?? 0 : 0;
      providerScroll.current = null;
    }
  }, [section, providerHistory]);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  async function apply() {
    setSaving(true);
    setError("");
    try {
      await save({ provider, model: model.trim() });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "모델을 적용하지 못했습니다.");
      setSaving(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="settings-heading"
      className="settings-center"
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (providerHistory) setProviderHistory(false);
        else if (!saving) close();
      }}
    >
      <header>
        <h2 id="settings-heading">설정</h2>
        <button type="button" disabled={saving} aria-label="설정 닫기" onClick={close}>
          대화로 돌아가기
        </button>
      </header>
      <div className="settings-layout" ref={layout}>
        <fieldset disabled={saving} className="settings-rail" aria-label="설정 분류">
          {["AI 제공자", "화면 환경", "대화 설정", "기억·지식 검색", "토글형 모듈", "호출 로그", "API 사용량", "개발자 API", "고급 기능", "확장 관리", ...enabledExtensions.map(item => item.id)].map(
            (item) => (
              <button
                type="button"
                key={item}
                aria-pressed={activePage === item}
                onClick={() => { setProviderHistory(false); setSection(item); }}
              >
                {item.startsWith("user-") && "사용자 · "}{enabledExtensions.find(plugin => plugin.id === item)?.title ?? item}
              </button>
            ),
          )}
        </fieldset>
        <section className="settings-detail">
          <h3>{providerHistory ? `${providerNames[provider]} 최근 호출` : section === "고급 기능" ? "로컬 서버" : extension?.title ?? section}</h3>
          {section === "대화 설정" && (
            <fieldset disabled={saving} className="settings-tabs" aria-label="대화 설정 항목">
              {["컨텍스트 제어", "공용 프롬프트", "분야 프리셋", "응답 언어"].map((item) => (
                <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}>
                  {item}
                </button>
              ))}
            </fieldset>
          )}
          {section === "대화 설정" && tab === "분야 프리셋" ? (
            <PresetLibrary token={token} />
          ) : section === "화면 환경" ? (
            <><h4>답변 표시 규칙 · 정규식</h4><DisplayRules token={token} onSaved={onRulesSaved} /></>
          ) : section === "대화 설정" && tab === "공용 프롬프트" ? (
            <SharedPrompt token={token} session={session} />
          ) : section === "대화 설정" && tab === "응답 언어" ? (
            <LanguageSetting token={token} />
          ) : section === "대화 설정" ? (
            session ? (
              <ContextSettings key={session.id} session={session} token={token} draft={draft} />
            ) : (
              <small>대화를 시작하면 이 대화의 컨텍스트를 설정할 수 있습니다.</small>
            )
          ) : section === "AI 제공자" ? (
            <div hidden={providerHistory}>
              {sessionTitle && <small>적용할 대화 · {sessionTitle}</small>}
              <fieldset disabled={saving} className="provider-pills" aria-label="공급자">
                <legend>공급자</legend>
                {[...options, {id: "voyage" as const, defaultModel: ""}].map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={provider === o.id}
                    onClick={() => {
                      setProvider(o.id);
                      setError("");
                      setModel(o.id === selection.provider ? selection.model : o.defaultModel);
                    }}
                  >
                    {providerNames[o.id]}{o.id === "voyage" && " · 임베딩 전용"}
                  </button>
                ))}
              </fieldset>
              <button type="button" ref={historyButton} disabled={saving} onClick={() => {
                providerScroll.current = layout.current?.scrollTop ?? 0;
                setProviderHistory(true);
              }}>{providerNames[provider]} 최근 호출 보기</button>
              {provider !== "mock" && (
                <ProviderConnection
                  key={provider}
                  provider={provider}
                  token={token}
                  enabled={enabled}
                  locked={saving}
                  selectedModel={model.trim()}
                  onBusy={setSaving}
                  onSave={(choices, next, previous, connectionChanged) => {
                    onOptions(choices);
                    if (connectionChanged) {
                      if (!model || model === previous) setModel(next);
                      refreshCatalog((n) => n + 1);
                    }
                  }}
                >
                  {enabled && (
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
              {provider === "voyage" ? <p>설정 → 기억·지식 검색에서 비교에 사용할 임베딩 모델을 선택하세요.</p> : <form
                id="apply-chat-model"
                onSubmit={(e) => {
                  e.preventDefault();
                  void apply();
                }}
              >
                {provider === "mock" && <small>API 키 없이 응답을 확인하는 로컬 테스트 모델입니다.</small>}
                {error && <p role="alert">{error}</p>}
                {streaming && <small>이 대화의 응답이 끝나면 모델을 변경할 수 있습니다.</small>}
                <footer>
                  <button
                    type="submit"
                    className="primary"
                    disabled={
                      saving || streaming || !enabled || !isModelSelection({ provider, model: model.trim() })
                    }
                  >
                    {sessionTitle ? "적용" : "이 모델로 대화 시작"}
                  </button>
                </footer>
              </form>}
            </div>
          ) : section === "호출 로그" || section === "API 사용량" ? (
            <CallHistory view={section === "호출 로그" ? "logs" : "usage"} token={token} currentSession={session} />
          ) : section === "기억·지식 검색" ? (
            <><SectionMemorySetting token={token} /><EmbeddingSettings token={token} /></>
          ) : section === "확장 관리" ? (
            <ExtensionManager token={token} catalog={extensions} />
          ) : extension?.slots.includes("handoff") ? (
            <><p>{extension.description}</p><button type="button" disabled={!session} onClick={openHandoff}>현재 대화의 노트 열기</button></>
          ) : extension?.slots.includes("display") ? (
            <><p>{extension.description}</p><p>열린 대화에 자동 적용 중입니다. 답변의 ‘원문 보기’에서 저장된 내용을 확인할 수 있습니다.</p>
              <button type="button" onClick={() => setSection("확장 관리")}>확장 관리 열기</button></>
          ) : extension ? (
            <ExtensionPage key={extension.id + session?.id} token={token} session={session?.id} item={extension} />
          ) : section === "개발자 API" ? (
            <DeveloperApiSettings key={session?.id} token={token} session={session} />
          ) : section === "토글형 모듈" ? (
            <CollaborationSetting token={token} />
          ) : (
            <>
              <Runtime token={token} />
              {session && <ConversationExport key={session.id} token={token} session={session} />}
            </>
          )}
          {providerHistory && <>
            <button type="button" ref={backButton} onClick={() => setProviderHistory(false)}>
              {providerNames[provider]} 설정으로 돌아가기
            </button>
            <CallHistory token={token} view="logs" currentSession={session} providerScope={provider} />
          </>}
        </section>
      </div>
    </dialog>
  );
}
