import { WorkspacePanel } from "./WorkspacePanel.tsx";
import { WorkspaceRail } from "./WorkspaceRail.tsx";
import { CommandPalette, type Destination } from "./CommandPalette.tsx";
import { SkillReader, type SkillPosition } from "./DocumentSkills.tsx";
import { availableShortcuts, useRail, type Shortcut } from "./rail.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { workspaceShortcuts, type ShortcutMenu } from "./WorkspaceShortcuts.tsx";
import { desktop, restored, useDesktopResume } from "./desktop.ts";
import { restoreDrafts, type ChatDraft } from "./draft-restore.ts";
import { GroundingSources } from "./GroundingSources.tsx";
import { AnswerSpeech } from "./Speech.tsx";
import { ChatDialog } from "./ChatDialog.tsx";
import { ExtensionForm, useLocalExtensions } from "./LocalExtensions.tsx";
import type { LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import { WorkspaceReadDetails } from "./WorkspaceReadDetails.tsx";
import { SessionRow } from "./SessionRow.tsx";
import { ConversationSidebar } from "./ConversationSidebar.tsx";
import { MoveSession } from "./MoveSession.tsx";
import { ComposerSources } from "./ComposerSources.tsx";
import { FolderStart, type FolderDrop } from "./FolderStart.tsx";
import { useComposerFiles, type Mention } from "./ComposerFiles.tsx";
import { SessionList } from "./SessionList.tsx";
import { SectionConversations } from "./SectionConversations.tsx";
import { SectionChatMenu } from "./SectionChatMenu.tsx";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { ChatModelPicker } from "./ChatModelPicker.tsx";
import type { ReadGrant } from "./FolderReadControl.tsx";
import { ChatPresetEditor } from "./ChatPresetEditor.tsx";
import { ComposerPreset } from "./ComposerPreset.tsx";
import { SendComposition } from "./SendComposition.tsx";
import { ConversationOptions } from "./ConversationOptions.tsx";
import { WebWorkspace } from "./WebWorkspace.tsx";
import { fileSearchScope, type SearchBookmark } from "./WorkspaceSearch.tsx";
import type { MaterialLocation } from "./material-location.ts";
import { ConversationSearch } from "./ConversationSearch.tsx";
import { ReviewEditor, type ReviewDraftHandle } from "./ReviewEditor.tsx";
import { ReplyActions, type ReplyDialog, type ReplyTools } from "./ReplyActions.tsx";
import { ProductionExcerpt } from "./ProductionExcerpt.tsx";
import { HandoffNotes } from "./HandoffNotes.tsx";
import { CheckpointEditor } from "./CheckpointEditor.tsx";
import { ResumeWelcome } from "./SectionResume.tsx";
import { staleStateMessage, memoryUseLabel } from "../../../packages/contracts/src/context.ts";
import { AttachedReferences, AttachmentSummary, confirmReferenceChange, useFileReferences } from "./FileReferences.tsx";
import { type FileStart, type ProjectDestination, type ProjectPage, ProjectExcerptPicker, ProjectWorkspace } from "./ProjectWorkspace.tsx";
import { type ConversationTool, forgetPanelPage, isProjectPage, lastPanelPage, panelNames, rememberPanelPage } from "./panelHistory.ts";
import { forgetReadingPositions } from "./usePanelReadingPosition.ts";
import { forgetDocumentPositions } from "./DocumentText.tsx";
import { ReplyText } from "./DisplayRules.tsx";
import type { DisplayRule } from "../../../packages/contracts/src/display.ts";
import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type Ref, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { CallDetail } from "./CallHistory.tsx";
import { PartialReplyStatus } from "./PartialReplyStatus.tsx";
import { isSessionList, turnStatusLabel, type CustomPresetSummary, type Preset, type Session, type Turn, type TurnSearchHit } from "../../../packages/contracts/src/sessions.ts";
import { api, changeSessionSection, chatEvents, createSectionChat, outputBudgetMessage } from "./api.ts";
import {
  isModelSelection,
  providerNames,
  isChatProviderList,
  workspaceToolModes,
  folderShareFlags,
  isFolderProvider,
  type ProviderOption,
  type ModelSelection,
} from "../../../packages/contracts/src/providers.ts";
import { RecordsCenter, type RecordsTarget, type UsagePosition } from "./RecordsCenter.tsx";
import { WorkList, WorkListButton } from "./WorkList.tsx";
import { InstalledWorkspace } from "./InstalledWorkspace.tsx";
import { MediaStudio } from "./MediaStudio.tsx";
import { draftKeys, mediaDraftKey, readMediaDraft } from "./media-draft.ts";
import { maxMediaPrompt, mediaOutput, supportsReferenceImage, type MediaJob, type MediaKind, type ReferenceImage } from "../../../packages/contracts/src/media.ts";
import type { ReviewMedia } from "../../../packages/contracts/src/reviews.ts";
import { SettingsCenter, type SettingsPosition } from "./SettingsCenter.tsx";
import { initializeTheme } from "./theme-preferences.ts";
import { StartupStyles } from "./StartupStyles.tsx";
import { checkedHistory, type HistoryResponse, SentHistory, StartupHistory, type StartupList, StartupLists, StartupModels, StartupProjects } from "./StartupLists.tsx";
import { useRetryableRead } from "./useRetryableRead.ts";
import "./style.css";

function Mark() {
  return (
    <span className="mark" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}
function problem(e: unknown) {
  return e instanceof Error ? e.message : "잠시 후 다시 시도해 주세요.";
}

function Login({ enter }: { enter: (token: string) => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function connect(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const value = token.trim();
      await api(value, "/api/sessions");
      sessionStorage.setItem("ags-token", value);
      enter(value);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <form onSubmit={connect}>
        <div className="brand">
          <Mark /> AI General Staff
        </div>
        <h1>작업실 연결</h1>
        <label htmlFor="token">로컬 인증 토큰</label>
        <input
          id="token"
          type="password"
          required
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <small>
          Windows 실행기로 시작했다면 Ctrl+V로 토큰을 붙여 넣으세요. 직접 시작했다면 설정한 AGS_LOCAL_TOKEN을
          입력하세요.
        </small>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={busy}>
          작업실 열기
        </button>
      </form>
    </main>
  );
}

const closedPanel: {
  projectPage: ProjectPage | null;
  tool: ConversationTool | null;
  side: boolean;
  collapsed?: boolean;
  destination?: ProjectDestination | undefined;
  reviewId?: string | undefined;
  fromSkill?: SkillPosition | undefined;
} = {
  projectPage: null, tool: null, side: true,
};

type ConversationLauncher = {
  web:(opener:HTMLElement)=>void;
  file:(file:FileStart,opener:HTMLElement)=>void;
};

function Conversation({
  launcher,
  mediaReview,
  makeMedia,
  showMedia,
  onReferenceCount,
  handoffEnabled, newHandoffChat,
  token,
  replyActions,
  displayExtensions,
  session,
  update,
  activity,
  openModelSettings,
  favorites,
  customPresets,
  displayRules,
  options,
  providerList,
  onRemoteActivity,
  onReviewer,
  onPresetSaved,
  text,
  setText,
  draftUnsaved,
  searchHit,
  visible,
  sidebarButton,
  headerActions,
  panelTool,
  reviewId,
  returnToSkill,
  side,
  toggleSide,
  openTool,
  dismissPanel,
  showProject,
  openProjectPanel,
  pluginShortcuts,
  catalog,
  onCatalog,
  moveToSection,
}: {
  token: string;
  launcher: Ref<ConversationLauncher> | null;
  mediaReview: Ref<ReviewDraftHandle> | null;
  makeMedia: (kind:MediaKind,excerpt:string,opener:HTMLButtonElement) => boolean;
  showMedia: (media:ReviewMedia,opener:HTMLButtonElement) => void;
  onReferenceCount: (summary: {session: string; count: number | undefined}) => void;
  replyActions: LocalExtension[];
  handoffEnabled:boolean;
  newHandoffChat:(text:string)=>Promise<void>;
  displayExtensions: LocalExtension[];
  session: Session;
  update: (s: Partial<Session> & Pick<Session, "id">, previousTitle?: string) => void;
  activity: (id: string, running: boolean) => void;
  visible: boolean;
  sidebarButton: ReactNode;
  headerActions: ReactNode;
  panelTool: ConversationTool | null;
  reviewId?: string | undefined;
  returnToSkill?: () => void;
  side: boolean;
  toggleSide: () => void;
  openTool: (tool: ConversationTool, opener?: HTMLButtonElement) => void;
  dismissPanel: (target?: HTMLElement | null) => void;
  showProject: (page: ProjectPage) => void;
  openProjectPanel: (opener: HTMLElement, destination: ProjectDestination) => void;
  pluginShortcuts: ShortcutMenu;
  catalog: WorkspaceCatalog | undefined;
  onCatalog: (catalog: WorkspaceCatalog) => void;
  moveToSection: (opener: HTMLButtonElement) => void;
  openModelSettings: () => void;
  favorites: ModelSelection[];
  customPresets: CustomPresetSummary[];
  displayRules: DisplayRule[];
  options: ProviderOption[];
  providerList: StartupList;
  onPresetSaved: (preset: CustomPresetSummary) => void;
  onReviewer: (id: string, open?: boolean) => void;
  onRemoteActivity: (id: string, active: boolean) => void;
  text: string;
  setText: (value: string) => void;
  draftUnsaved: boolean;
  searchHit?: TurnSearchHit;
}) {
  const choices: ModelSelection[] = [];
  for (const option of options) {
    const models = new Set<string>();
    if (isModelSelection({ provider: option.id, model: option.defaultModel })) {
      models.add(option.defaultModel);
    }
    for (const pin of favorites) if (pin.provider === option.id) models.add(pin.model);
    if (session.provider === option.id) models.add(session.model);
    for (const model of models) choices.push({ provider: option.id, model });
  }
  const toolMode = workspaceToolModes[session.provider];
  const modelsReady = providerList.state === "ready";
  const providerEnabled = modelsReady && options.some(option => option.id === session.provider && option.enabled);
  const reviewChoices = choices.filter(choice => options.some(o => o.id === choice.provider && o.enabled));
  const references = useFileReferences(token, session.id);
  const referenceCount = references.loaded && !references.error ? references.refs.length : undefined;
  useEffect(() => {
    if (visible) onReferenceCount({session: session.id, count: referenceCount});
  }, [visible, session.id, referenceCount, onReferenceCount]);
  const path = `/api/sessions/${session.id}`;
  const initialTitle = useRef(session.title);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [readGrant, setReadGrant] = useState<ReadGrant>();
  const project = catalog?.projects.find(p => p.id === session.projectId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A grant must expire when the session changes scope.
  useLayoutEffect(() => {
    setReadGrant(undefined);
  }, [visible, session.id, session.sectionId, session.sectionRevision, session.provider, session.model, providerEnabled, project?.rootKey]);
  useEffect(() => {
    if (!readGrant) return;
    // Re-registering the same folder or provider also invalidates the server's scope.
    const changed = (event: Event) => {
      const route = (event as CustomEvent).detail;
      if (route === `/api/projects/${session.projectId}/root` || route === `/api/settings/connections/${session.provider}`) setReadGrant(undefined);
    };
    window.addEventListener("ags-context-changed",changed);
    return () => window.removeEventListener("ags-context-changed",changed);
  }, [readGrant,session.projectId,session.provider]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [lastMemory, setLastMemory] = useState("");
  const [pendingId, setPendingId] = useState("");
  const [historyCheck, setHistoryCheck] = useState<{turnId:string; previousTitle:string; previousTurns:readonly Turn[]}>();
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const visitedHit = useRef<TurnSearchHit | undefined>(undefined);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const resumeAfterRetry = useRef(false);
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (!ready || !resumeAfterRetry.current || !input) return;
    resumeAfterRetry.current = false;
    input.focus({preventScroll:true});
    input.setSelectionRange(input.value.length, input.value.length);
  }, [ready]);
  const reviewInsertion = useRef<{ draft: string; end: number } | null>(null);
  useLayoutEffect(() => {
    const insertion = reviewInsertion.current;
    if (!insertion) return;
    reviewInsertion.current = null;
    if (visible && text === insertion.draft && composerInput.current) {
      composerInput.current.focus();
      composerInput.current.setSelectionRange(insertion.end, insertion.end);
    }
  }, [text, visible]);
  const sending = useRef(false);
  const draftVersion = useRef(0);
  function editDraft(value: string) {
    draftVersion.current++;
    setText(value);
  }
  function restoreQuestion(message: string) {
    if (text !== message && !text.endsWith(`\n\n${message}`)) {
      editDraft(text ? `${text}\n\n${message}` : message);
    }
    composerInput.current?.focus();
  }
  const remoteStreaming = !busy && turns.some((t) => t.status === "streaming");
  useEffect(() => {
    if (!remoteStreaming) return;
    onRemoteActivity(session.id, true);
    return () => onRemoteActivity(session.id, false);
  }, [remoteStreaming, session.id, onRemoteActivity]);
  const loadedHit = useRef<TurnSearchHit | undefined>(undefined);
  const [refreshNotice, setRefreshNotice] = useState("");
  function showHistory(rows: Turn[]) {
    loadedHit.current = searchHit;
    setTurns(rows);
    setRefreshNotice(searchHit && !rows.some(t => t.id === searchHit.turnId)
      ? "검색한 턴을 찾을 수 없습니다. 본문을 다시 검색하세요." : "");
  }
  const acceptRefresh = useEffectEvent((data: HistoryResponse) => {
    showHistory(checkedHistory(data, session.id, turns).turns);
  });
  useEffect(() => {
    // StartupHistory owns the first read. Refresh only for a new search hit or a live reply.
    if (!ready || busy || (!remoteStreaming && (!searchHit || loadedHit.current === searchHit))) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function read() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      try {
        const data = await (await api(token, path, "GET", undefined, signal)).json();
        signal.throwIfAborted();
        if (!sending.current) acceptRefresh(data);
      } catch {
        if (controller.signal.aborted || sending.current) return;
        loadedHit.current = searchHit;
        setRefreshNotice(remoteStreaming ? "답변을 갱신하지 못했습니다. 자동으로 다시 확인합니다."
          : "대화 내용을 갱신하지 못했습니다. 본문을 다시 검색하세요.");
      }
      if (remoteStreaming && !controller.signal.aborted) timer = window.setTimeout(read, 600);
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [path, token, remoteStreaming, searchHit, ready, busy]);
  useEffect(() => {
    if (!visible || !turns.length) return;
    if (searchHit) {
      const target = document.getElementById(`turn-${searchHit.turnId}`);
      if (visitedHit.current !== searchHit) {
        if (target) {
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: "start" });
          visitedHit.current = searchHit;
        }
        return;
      }
      if (target === document.activeElement) return;
    }
    end.current?.scrollIntoView({ block: "nearest" });
  }, [turns, visible, searchHit]);

  async function changeSettings(value: { preset: Preset } | ModelSelection) {
    setSavingPreset(true);
    try {
      await api(token, path, "PATCH", value);
      update({ id: session.id, ...value });
      return true;
    } catch (e) {
      setError(problem(e));
      return false;
    } finally {
      setSavingPreset(false);
    }
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    const message = text.trim();
    if (!message || savingPreset || sending.current || remoteStreaming || !ready || !providerEnabled) return;
    const submittedVersion = draftVersion.current;
    sending.current = true;
    setBusy(true);
    activity(session.id, true);
    setError("");
    setRefreshNotice("");
    let turnId = "";
    try {
      const workspaceScope = session.sectionId && toolMode ? readGrant?.scope : undefined;
      setReadGrant(undefined);
      const r = await api(token, `${path}/chat`, "POST", { message, workspaceScope,
        ...(workspaceScope && isFolderProvider(session.provider) && {
          workspaceShare: readGrant && readGrant.mode !== "default" ? readGrant.mode : folderShareFlags[session.provider],
        }) });
      turnId = r.headers.get("x-request-id") ?? "";
      const usage = r.headers.get("x-ags-memory-use");
      const label = usage ? memoryUseLabel(JSON.parse(usage)) : "";
      setLastMemory(
        label ? `${session.provider === "mock" ? "직전 입력 구성 (mock)" : "직전 전송"} · ${label}` : "",
      );
      if (r.headers.get("x-ags-section-state") === "stale") setError(staleStateMessage);
      setPendingId(turnId);
      if (draftVersion.current === submittedVersion) setText("");
      setTurns((prev) => [
        ...prev,
        {
          id: turnId,
          message,
          reply: "",
          ...(workspaceScope && { workspaceReads: [] }),
          status: "streaming",
          preset: session.preset,
          provider: session.provider,
          model: session.model,
        },
      ]);
      for await (const event of chatEvents(r)) {
        if (event.type === "error") {
          const errors = {
            workspace_tool_budget: "작업 폴더 도구에 필요한 예산이 부족합니다. 입력·출력 한도를 확인하세요.",
            workspace_read_failed: "작업 폴더 조회를 마치지 못했습니다. 작업 활동과 원본 파일을 확인하세요.",
            storage_failed: "대화 기록을 저장하지 못했습니다. 저장 공간을 확인하세요.",
            provider_auth: "공급자 API 키와 접근 권한을 확인하세요.",
            provider_output_budget: outputBudgetMessage,
            provider_limit: "공급자 요청 한도에 도달했습니다.",
            timeout: "응답 시간이 초과되었습니다.",
            provider_failed: workspaceScope && toolMode === "share_root_list"
              ? `${providerNames[session.provider]} 도구 요청을 완료하지 못했습니다. 모델의 함수 호출 지원 여부와 호출 로그를 확인하세요.`
              : "공급자 응답을 완료하지 못했습니다. 모델 ID와 서버 설정을 확인하세요.",
          };
          setError(errors[event.code]);
        }
        setTurns((prev) =>
          prev.map((t) => {
            if (t.id !== turnId) return t;
            if (event.type === "delta") return { ...t, reply: t.reply + event.text };
            return {
              ...t,
              status:
                event.type === "done" ? "completed" : event.type === "cancelled" ? "cancelled" : "failed",
            };
          }),
        );
      }
    } catch (e) {
      setError(problem(e));
      if (turnId) setTurns(prev => prev.map(t =>
        t.id === turnId && t.status === "streaming" ? {...t, status:"interrupted"} : t));
    } finally {
      setPendingId("");
      setHistoryCheck({turnId, previousTitle:session.title, previousTurns:turns});
    }
  }
  async function cancel() {
    try {
      await api(token, `/api/chat/${pendingId}/cancel`, "POST");
    } catch (e) {
      setError(problem(e));
    }
  }
  const optionsOpener = useRef<HTMLButtonElement>(null);
  const webOpener = useRef<HTMLElement>(null);
  const lastDirectory = useRef<MaterialLocation | undefined>(undefined);
  const [lastSearch,setLastSearch] = useState<SearchBookmark>();
  const searchScope = fileSearchScope(session, project?.rootKey);
  const draftPosition = useRef<{version:number; start:number; end:number; direction:"forward"|"backward"|"none"; top:number} | undefined>(undefined);
  useEffect(()=>{
    if (!visible || lastDirectory.current?.scope !== searchScope) lastDirectory.current = undefined;
    if (lastSearch && (!visible || lastSearch.scope !== searchScope)) setLastSearch(undefined);
  },[visible,lastSearch,searchScope]);
  const [tool, setTool] = useState<"model" | "preset" | "options" | "web" | null>(null);
  const presetPicker = useRef<HTMLSelectElement>(null);
  function closePresetEditor() {
    flushSync(() => setTool(null));
    presetPicker.current?.focus({ preventScroll: true });
  }
  const [excerpt, setExcerpt] = useState<{ opener: HTMLElement; file?: FileStart; mention?: Mention }>();
  const [folder, setFolder] = useState<{ opener: HTMLElement; drop?: FolderDrop }>();
  function chooseFolder(opener: HTMLElement, drop?: FolderDrop) {
    if (session.projectId && session.sectionId)
      openProjectPanel(opener, { projectId: session.projectId, sectionId: session.sectionId, action: "folder", drop });
    else setFolder({opener, drop});
  }
  const toolsEnabled = ready && modelsReady && !busy && !remoteStreaming && !savingPreset;
  const files = useComposerFiles({
    token, input:composerInput, project,
    enabled: visible && toolsEnabled,
    openFolder: drop => { if (composerInput.current) chooseFolder(composerInput.current, drop); },
    openFile: (file, mention) => {
      if (composerInput.current) setExcerpt({opener:composerInput.current, file, mention});
    },
  });
  const focusAfterExcerpt = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (excerpt) return;
    const target = focusAfterExcerpt.current;
    focusAfterExcerpt.current = null;
    if (visible && target?.isConnected) target.focus({preventScroll:true});
  }, [excerpt, visible]);
  const [failedCall, setFailedCall] = useState<{id: string; turn: string; opener: HTMLButtonElement}>();
  function closeFailedCall() {
    setFailedCall(undefined);
    requestAnimationFrame(() => failedCall?.opener.focus({preventScroll:true}));
  }
  const reviewOpen = panelTool === "review";
  const referencesOpen = panelTool === "references";
  const checkpointOpen = panelTool === "checkpoint";
  const panelId = `conversation-panel-${session.id}`;
  function openWeb(origin: HTMLElement) {
    if (!visible || !session.sectionId) return;
    const opener = origin.checkVisibility() ? origin : optionsOpener.current;
    if (!opener) return;
    const input = composerInput.current;
    draftPosition.current = input ? {version:draftVersion.current, start:input.selectionStart, end:input.selectionEnd,
      direction:input.selectionDirection, top:input.scrollTop} : undefined;
    opener.focus({preventScroll:true});
    webOpener.current = opener;
    setTool("web");
  }
  function returnFromSearch(bookmark?:SearchBookmark) {
    const input = composerInput.current;
    const position = draftPosition.current;
    flushSync(()=>{
      setLastSearch(bookmark);
      setTool(null);
      if (document.querySelector(".workspace-panel:modal")) dismissPanel(input);
    });
    if (!input?.isConnected || !input.checkVisibility()) return;
    input.focus({preventScroll:true});
    if (position && position.version === draftVersion.current) {
      input.setSelectionRange(position.start,position.end,position.direction);
      input.scrollTop = position.top;
    }
  }
  useImperativeHandle(launcher, () => ({
    web:openWeb,
    file(file,opener) {
      if (visible && toolsEnabled && session.sectionId &&
          project?.id === file.projectId && project.rootKey === file.rootKey) setExcerpt({file,opener});
    }
  }));
  const handoffOpen = panelTool === "handoff";
  const panelTitle = handoffOpen ? "작업 인수인계 노트" : checkpointOpen ? "구간 요약" : referencesOpen ? "첨부 자료" : "독립 검토";
  const reviewDraft = useRef<ReviewDraftHandle>(null);
  useImperativeHandle(mediaReview, () => ({
    prepare: (...args) => reviewDraft.current?.prepare(...args) ?? false,
    selectReferences: ids => reviewDraft.current?.selectReferences(ids) ?? false,
  }));
  const [action, setAction] = useState<ReplyDialog & {turn:string; opener:HTMLButtonElement}>();
  const actionTurn = visible && action && turns.find(t => t.id === action.turn && t.status === "completed");
  const actionItem = action?.kind === "extension" && replyActions.find(item => item.activation === action.activation);
  function closeReplyDialog() {
    setAction(undefined);
    requestAnimationFrame(() => {
      if (!document.querySelector(":modal")) action?.opener.focus({preventScroll:true});
    });
  }
  function turnActions(t: Turn): ReplyTools | undefined {
    if (!modelsReady || !visible || t.status !== "completed" || !t.reply.trim()) return;
    return {
      review(excerpt,opener) {
        try {
          if (reviewDraft.current?.prepare(excerpt, t.id)) openTool("review", opener);
        } catch (e) { setError(problem(e)); }
      },
      open: (dialog,opener) => setAction({...dialog,turn:t.id,opener}),
      extensions: replyActions,
    };
  }
  const welcome = <div className="welcome"><Mark /><h1>무엇부터 시작할까요?</h1></div>;
  return (
    <>
    <section className="conversation" hidden={!visible}>
      <header>
        {sidebarButton}
        <div className="conversation-title">
          {session.sectionLabel && <span className="section-label" title={session.sectionLabel}>{session.sectionLabel}</span>}
          <h2 title={session.title}>{session.title}</h2>
          {session.archived && <small>보관된 대화</small>}
        </div>
        <div className="chat-controls">
          {headerActions}
          <button ref={optionsOpener} type="button" disabled={!modelsReady} aria-haspopup="dialog" onClick={() => setTool("options")}>이 대화 설정</button>
        </div>
      </header>
      {visible && tool === "web" && session.projectId && session.sectionId && (
        <WebWorkspace key={`${session.id}:${session.sectionId}:${session.sectionRevision}`} token={token} session={session} onCatalog={onCatalog} references={references}
          directoryMemory={lastDirectory}
          searchReturn={{previous:lastSearch,clear:()=>setLastSearch(undefined),finish:returnFromSearch}}
          openCheckpoint={()=>{
            flushSync(()=>setTool(null));
            const opener = webOpener.current;
            openTool("checkpoint",opener instanceof HTMLButtonElement && opener.checkVisibility() ? opener : undefined);
          }}
          openFolder={() => {
            const opener = webOpener.current?.checkVisibility() ? webOpener.current : optionsOpener.current;
            if (!opener || !session.projectId || !session.sectionId) return;
            flushSync(() => setTool(null));
            openProjectPanel(opener, {
              projectId:session.projectId, sectionId:session.sectionId,
              action:"folder",
            });
          }}
          close={() => {
            // Restore focus before the next keystroke can choose a different target.
            flushSync(() => setTool(null));
            if (document.querySelector(".workspace-panel:modal")) return;
            const target = webOpener.current?.checkVisibility() ? webOpener.current : composerInput.current;
            target?.focus({preventScroll:true});
          }} insert={value => {
            const next = text ? `${text}\n\n${value}` : value;
            reviewInsertion.current = { draft: next, end: next.length };
            editDraft(next);
            setTool(null);
          }} />
      )}
      {visible && tool === "options" && <ConversationOptions session={session} token={token} turns={turns} draft={text} references={references}
        close={() => {
          setTool(null);
          requestAnimationFrame(() => optionsOpener.current?.focus({ preventScroll: true }));
        }} />}
      {visible && tool === "preset" && <ChatPresetEditor token={token} preset={session.preset} close={closePresetEditor}
        disabled={!toolsEnabled} apply={async saved => {
          onPresetSaved(saved);
          return changeSettings({preset: saved.id});
        }} />}
      {visible && tool === "model" && <ChatDialog title="대화 모델 선택" close={() => setTool(null)}>
        <ChatModelPicker options={options} saved={choices} current={session}
          disabled={!toolsEnabled} manage={() => { setTool(null); openModelSettings(); }}
          choose={async value => {
            const changed = await changeSettings(value);
            if (changed) setTool(current => current === "model" ? null : current);
            return changed;
          }} />
      </ChatDialog>}
      <div className="messages">
        {!ready ? <StartupHistory token={token} sessionId={session.id} onReady={(data, resumeDraft) => {
          // The previous visit may have ended before the first message's title was read back.
          if (data.session.title !== initialTitle.current) {
            update({id:session.id, title:data.session.title}, initialTitle.current);
          }
          resumeAfterRetry.current = resumeDraft && !searchHit;
          showHistory(data.turns);
          setReady(true);
        }} /> : <div className="column">
          {!turns.length && (visible && session.sectionId
            ? <ResumeWelcome key={`${session.id}:${session.sectionRevision}`} token={token} session={session.id}>
                {welcome}
              </ResumeWelcome>
            : welcome)}
          {turns.map((t) => (
            <article key={t.id} id={`turn-${t.id}`} tabIndex={-1}>
              <div className="user-message">{t.message}</div>
              <div className="byline">
                <Mark /> AGS{" "}
                <small>
                  {providerNames[t.provider]} {t.model}
                </small>
              </div>
              {t.workspaceReads && t.provider === "mock" ? <>
                <div className="reply">{t.reply}</div>
                <ReplyActions copy={t.status !== "streaming" ? t.reply : ""} tools={turnActions(t)} />
              </> : <ReplyText text={t.reply} rules={displayRules} extensions={t.status === "completed" ? displayExtensions : []}
                finished={t.status !== "streaming" && visible} tools={turnActions(t)} />}
              {t.workspaceReads && <GroundingSources token={token} reads={t.workspaceReads} source={t.workspaceSource} />}
              {t.workspaceReads && <WorkspaceReadDetails reads={t.workspaceReads} />}
              {(t.status !== "completed" || t.finishReason === "output_limit") && (
                <div className="turn-status">
                  {t.finishReason === "output_limit" ? <PartialReplyStatus /> : <small className="status">{turnStatusLabel(t)}</small>}
                  {t.failedCallId && <button type="button" aria-haspopup="dialog"
                    onClick={event => { if (t.failedCallId) setFailedCall({id:t.failedCallId, turn:t.id, opener:event.currentTarget}); }}>실패한 호출 보기</button>}
                  {t.status !== "streaming" && t.status !== "completed" && (
                    <button type="button" onClick={() => restoreQuestion(t.message)}>
                      {text ? "초안 끝에 질문 추가" : "질문 다시 편집"}
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
          <div ref={end} />
        </div>}
      </div>
      {visible && folder && <FolderStart token={token} session={session} picker={!!catalog?.folderPicker} drop={folder.drop}
        close={() => {
          setFolder(undefined);
          requestAnimationFrame(() => folder.opener.focus({preventScroll:true}));
        }} linked={linked => {
          setFolder(undefined);
          update({id:linked.id, ...sectionFields(session, linked)});
          if (linked.projectId && linked.sectionId)
            openProjectPanel(folder.opener, {projectId:linked.projectId, sectionId:linked.sectionId});
        }} />}
      {visible && excerpt && <ProjectExcerptPicker key={`${session.id}:${session.sectionId}:${session.sectionRevision}`}
        token={token} session={session} initialFile={excerpt.file} close={attached => {
        const mention = excerpt.mention;
        if (attached && mention && text === mention.draft) {
          const draft = text.slice(0,mention.start) + text.slice(mention.end);
          reviewInsertion.current = {draft, end:mention.start};
          editDraft(draft);
        }
        focusAfterExcerpt.current = attached ? composerInput.current : excerpt.opener;
        setExcerpt(undefined);
      }} />}
      {visible && failedCall && <ChatDialog title="실패한 호출" close={closeFailedCall}>
        <CallDetail key={failedCall.id} token={token} sessionTitle={session.title} showFailureBody
          source={{id:failedCall.id, kind:"chat", session:session.id, failedTurnId:failedCall.turn}} />
      </ChatDialog>}
      {action?.kind === "media" && actionTurn && <ProductionExcerpt reply={actionTurn.reply} excerpt={action.excerpt} close={closeReplyDialog}
        add={(kind,text) => makeMedia(kind,text,action.opener)} />}
      {action?.kind === "speech" && actionTurn && <AnswerSpeech key={actionTurn.id} token={token} session={session.id} turn={actionTurn.id}
        reply={actionTurn.reply} close={closeReplyDialog} />}
      {actionItem && actionTurn && <ChatDialog className="extension-action" title={`답변에서 ${actionItem.name}`} close={closeReplyDialog}>
        <ExtensionForm key={actionTurn.id + actionItem.digest} token={token} session={session.id} item={actionItem}
          refs={references.refs} initialInput={actionTurn.reply} />
        {references.error && <p role="alert">{references.error}</p>}
      </ChatDialog>}
      <div className="composer">
        {refreshNotice && (remoteStreaming || searchHit) && <output className="send-controls sent-history">{refreshNotice}</output>}
        {visible && <StartupModels providers={providerList} input={composerInput} />}
        {historyCheck && <SentHistory token={token} sessionId={session.id} turnId={historyCheck.turnId}
          previous={historyCheck.previousTurns}
          onStalled={() => activity(session.id, false)}
          onReady={(data, resumeDraft) => {
            update(data.session, historyCheck.previousTitle);
            setTurns(data.turns);
            setHistoryCheck(undefined);
            sending.current = false;
            setBusy(false);
            activity(session.id, false);
            if (visible && resumeDraft) composerInput.current?.focus({preventScroll:true});
          }} />}
        {visible && ready && modelsReady && !busy && !remoteStreaming && <SendComposition
          key={JSON.stringify([session.sectionRevision,session.provider,session.model,project?.rootKey])}
          token={token} session={session} turns={turns} draft={text} folder={project?.root} connected={providerEnabled}
          grant={readGrant} apply={value => {
            setReadGrant(value);
            composerInput.current?.focus({preventScroll:true});
          }} navigate={(action, opener) => {
            if (action === "connect") chooseFolder(opener);
            else if (action === "attach") setExcerpt({opener});
            else setTool("model");
          }} />}
        {lastMemory && <small>{lastMemory}</small>}
        {references.error && !referencesOpen && <p role="alert">{references.error}</p>}
        <form onSubmit={send} {...files.form}>
          {files.menu}
          {modelsReady && <AttachmentSummary refs={references.refs} expanded={referencesOpen} panelId={panelId}
            toggle={opener => referencesOpen ? dismissPanel() : openTool("references", opener)} />}
          <textarea
            ref={composerInput}
            {...files.inputProps}
            disabled={!ready}
            aria-label="메시지"
            placeholder={modelsReady ? "메시지 입력 · @ 파일 검색 또는 파일·폴더 놓기" : "초안 작성 · 모델 목록 확인 후 전송 가능"}
            value={text}
            onChange={(e) => { editDraft(e.target.value); files.changed(e.target); }}
            onSelect={e => files.moved(e.currentTarget)}
            onKeyDown={(e) => {
              if (files.intercept(e)) return;
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          {draftUnsaved && <small role="alert">초안을 탭에 저장하지 못했습니다. 새로고침 전에 복사해 두세요.</small>}
          {modelsReady && !providerEnabled && <small>{providerNames[session.provider]} 연결을 확인하거나 다른 모델을 선택하세요.</small>}
          <div className="actions">
            <ComposerSources token={token} session={session} catalog={catalog} plugins={pluginShortcuts} disabled={!toolsEnabled}
              openLocation={(file,opener) => setExcerpt({file,opener})}
              choose={(source, opener) => {
                if (source === "web") openWeb(opener);
                else if (source === "attach") setExcerpt({opener});
                else if (source === "move") moveToSection(opener);
                else chooseFolder(opener);
              }} />
            <div className="composer-tools">
              <button type="button" className="composer-chip quick-model" aria-label="등록 모델 선택" aria-description={session.model || providerNames[session.provider]} aria-haspopup="dialog"
                disabled={!toolsEnabled} onClick={() => setTool("model")}>
                <span className="chip-label">모델</span>
                <span className="chip-value">{session.model || providerNames[session.provider]}</span>
                <span aria-hidden="true">▾</span>
              </button>
              <ComposerPreset value={session.preset} customPresets={customPresets} picker={presetPicker}
                disabled={!toolsEnabled}
                change={preset => void changeSettings({ preset })} edit={() => setTool("preset")} />
            </div>
            {busy && !historyCheck ? (
              <button type="button" disabled={!pendingId} onClick={() => void cancel()}>
                ■ 중단
              </button>
            ) : (
              <button
                type="submit"
                className="primary"
                disabled={!toolsEnabled || !text.trim() || !providerEnabled}
              >
                전송 ↑
              </button>
            )}
          </div>
        </form>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
    <WorkspacePanel id={panelId} title={panelTitle} open={panelTool !== null} side={side} toggleSide={toggleSide}
      referenceCount={referenceCount}
      close={() => dismissPanel()}
      pages={{"프로젝트 파일":() => showProject("files"), "지식 안내도":() => showProject("knowledge"),
        "첨부 자료":referencesOpen ? null : () => openTool("references"),
        "독립 검토":reviewOpen ? null : () => openTool("review"),
        "구간 요약":session.sectionId ? checkpointOpen ? null : () => openTool("checkpoint") : undefined,
        "인수인계 노트":handoffEnabled ? handoffOpen ? null : () => openTool("handoff") : undefined}}>
      {reviewOpen && returnToSkill && <button type="button" className="skill-return" onClick={returnToSkill}>작업 절차로 돌아가기</button>}
      {handoffEnabled && visible && <HandoffNotes open={handoffOpen} token={token} session={session.id} title={session.title} turns={turns}
        toChat={newHandoffChat} toReview={value => {
          if (!reviewDraft.current?.prepare(value)) return false;
          openTool("review"); return true;
        }} />}
      {referencesOpen && <AttachedReferences token={token} session={session.id} references={references}
        openFiles={() => showProject("files")} />}
      {session.sectionId && <CheckpointEditor key={session.sectionRevision} open={checkpointOpen} token={token} session={session}
        references={references.refs} lastCompleted={turns.findLast(t => t.status === "completed")?.id} />}
      <ReviewEditor handoffRef={reviewDraft} showMedia={showMedia} open={reviewOpen} reviewId={reviewId} token={token} session={session} choices={reviewChoices}
        references={references.refs} turns={turns} onCreated={onReviewer}
        insert={(value, atCursor) => {
          const input = composerInput.current;
          if (atCursor && input) {
            const offset = input.selectionEnd;
            const next = text.slice(0, offset) + value + text.slice(offset);
            reviewInsertion.current = { draft: next, end: offset + value.length };
            editDraft(next);
            if (document.getElementById(panelId)?.matches(":modal")) dismissPanel(input);
            return;
          }
          editDraft(text ? `${text}\n\n${value}` : value);
          if (document.getElementById(panelId)?.matches(":modal")) dismissPanel(composerInput.current);
        }} />
    </WorkspacePanel>
    </>
  );
}

function sectionFields(current: Session, patch: Partial<Session>) {
  const latest = patch.sectionRevision !== undefined && patch.sectionRevision >= (current.sectionRevision ?? 0) ? patch : current;
  return {
    sectionId: latest.sectionId, sectionLabel: latest.sectionLabel, sectionRevision: latest.sectionRevision,
    projectId: latest.projectId, projectName: latest.projectName, sectionName: latest.sectionName,
  };
}

function Workspace({ token }: { token: string }) {
  useEffect(() => {
    // A missed file drop must not navigate the browser away from the draft.
    function stay(event: DragEvent) {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    }
    window.addEventListener("drop", stay);
    return () => window.removeEventListener("drop", stay);
  }, []);
  const [wideChat, setWideChat] = useState(() => {
    try { return localStorage.getItem("ags-chat-width") === "wide"; }
    catch { return false; }
  });
  function toggleChatWidth() {
    setWideChat(!wideChat);
    try { localStorage.setItem("ags-chat-width", wideChat ? "default" : "wide"); }
    catch { /* The current workspace still keeps its choice when storage is unavailable. */ }
  }
  const [referenceSummary, setReferenceSummary] = useState<{session: string; count: number | undefined}>();
  const launcher = useRef<ConversationLauncher>(null);
  const sidebar = useRef<HTMLDialogElement>(null);
  const sidebarLauncher = useRef<HTMLButtonElement>(null);
  const [sessionRows, setSessions] = useState<Session[]>([]);
  const [sidebarCatalog, setSidebarCatalog] = useState<WorkspaceCatalog>();
  // A name change does not change membership or invalidate an in-flight chat response.
  const sectionNames = useMemo(() => new Map(sidebarCatalog?.sections.map(s => [s.id, s.name])), [sidebarCatalog]);
  const sessions = useMemo(() => sessionRows.map(row => {
    const name = row.sectionId && sectionNames.get(row.sectionId);
    if (!name || name === row.sectionName) return row;
    return { ...row, sectionName: name, sectionLabel: `${row.projectName} / ${name}` };
  }), [sessionRows, sectionNames]);
  function sectionRenamed(id: string, name: string) {
    setSidebarCatalog(catalog => catalog && {
      ...catalog, sections: catalog.sections.map(s => s.id === id ? {...s, name} : s),
    });
    if (!sectionNames.has(id)) setSessions(rows => rows.map(row => row.sectionId === id
      ? {...row, sectionName: name, sectionLabel: `${row.projectName} / ${name}`} : row));
  }
  const [move, setMove] = useState<{ id: string; opener?: HTMLButtonElement }>();
  const moving = move && sessions.find(s => s.id === move.id);
  const [editingTitles, setEditingTitles] = useState(() => new Map<string, string>());
  const focusAfterEdit = useRef<typeof move>(undefined);
  const trackRename = useCallback((id: string, title: string) => {
    setEditingTitles(prev => new Map(prev).set(id, title));
    return (restoreFocus: boolean) => {
      if (restoreFocus) focusAfterEdit.current = {id};
      setEditingTitles(prev => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    };
  }, []);
  useLayoutEffect(() => {
    const closed = focusAfterEdit.current;
    if (!closed) return;
    // Only the row's menu button is hidden while renaming. The composer stays available.
    if (!closed.opener && editingTitles.has(closed.id)) return;
    focusAfterEdit.current = undefined;
    if (move) return;
    // Resolve the row after the move dialog or title editor has gone and filtering has run.
    (closed.opener ?? document.getElementById(`manage-session-${closed.id}`) ??
      document.querySelector<HTMLInputElement>(".session-search input"))?.focus();
  }, [move, editingTitles]);
  function sectionChanged(linked: Session) {
    setSessions(prev => prev.map(s => s.id === linked.id ? { ...s, ...sectionFields(s, linked) } : s));
  }
  const [sessionQuery, setSessionQuery] = useState("");
  const [searchScope, setSearchScope] = useState<"title" | "body">("title");
  const terms = searchScope === "title" ? sessionQuery.trim().normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean) : [];
  const [showArchived, setShowArchived] = useState(false);
  const focusAfterArchive = useRef<{ from: HTMLButtonElement; neighbor?: string }>(undefined);
  function updateSessionRow(id: string, patch: Partial<Session>, leaving?: HTMLButtonElement) {
    if (leaving) {
      // Only rendered rows count. The stored session order ignores collapsed groups and sections.
      const list = leaving.closest("nav");
      const buttons = Array.from(list?.querySelectorAll<HTMLButtonElement>(".manage-session:not([hidden])") ?? []);
      const index = buttons.indexOf(leaving);
      if (index >= 0) {
        const neighbor = buttons[index + 1] ?? buttons[index - 1];
        focusAfterArchive.current = { from: leaving, neighbor: neighbor?.id };
      }
    }
    setSessions(prev => prev.map(item => item.id === id ? {...item, ...patch} : item));
  }
  useLayoutEffect(() => {
    const pending = focusAfterArchive.current;
    if (!pending || pending.from.isConnected) return;
    focusAfterArchive.current = undefined;
    if (document.activeElement !== document.body) return;
    const neighbor = pending.neighbor ? document.getElementById(pending.neighbor) : null;
    const fallback = terms.length ? ".session-search input" : ".archive-list";
    (neighbor ?? document.querySelector<HTMLElement>(fallback))?.focus();
  });
  const visibleSessions = sessions.filter(session => {
    if (Boolean(session.archived) !== showArchived) return false;
    // A conflicting title from another window must not filter out the editor and its draft.
    const title = editingTitles.get(session.id) ?? session.title;
    const searchable = [title, session.sectionLabel, providerNames[session.provider], session.provider, session.model]
      .join(" ").normalize("NFC").toLowerCase();
    return terms.every(term => searchable.includes(term));
  });
  const [id, setId] = useState("");
  const [searchHit, setSearchHit] = useState<TurnSearchHit>();
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState("");
  const [options, setOptions] = useState<ProviderOption[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ChatDraft>>({});
  const sessionList = useRetryableRead(token, "/api/sessions", async (rows, signal) => {
    // Draft restoration removes entries for deleted sessions. Never give it a partial list.
    if (!isSessionList(rows)) throw new Error();
    const saved = await restoreDrafts(token, rows, signal);
    if (signal.aborted) return;
    setDrafts(saved.drafts);
    setSessions(rows);
    if (restored) {
      select(rows.find(s => s.id === saved.last && !s.archived)?.id ?? "");
    } else {
      select(rows.find(s => s.id === saved.last)?.id ?? rows.find(s => !s.archived)?.id ?? "");
    }
  });
  const applyOptions = useCallback((rows: ProviderOption[]) => {
    if (!isChatProviderList(rows)) throw new Error("모델 목록을 불러오지 못했습니다.");
    setOptions(rows);
  }, []);
  const providerList = useRetryableRead(token, "/api/providers", applyOptions);
  const sessionsReady = sessionList.state === "ready";
  const ready = sessionsReady && providerList.state === "ready";
  useDesktopResume(sessionsReady, id, drafts);
  function saveDraft(id: string, text: string) {
    if (desktop) {
      setDrafts(prev => ({ ...prev, [id]: { text, unsaved: false } }));
      return;
    }
    const key = `ags-draft:${id}`;
    let unsaved = false;
    try {
      if (text) sessionStorage.setItem(key, text);
      else sessionStorage.removeItem(key);
    } catch {
      unsaved = true;
      // If the new text exceeds quota, do not restore an older version on reload.
      try { sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
    }
    setDrafts(prev => ({ ...prev, [id]: { text, unsaved } }));
  }
  function appendPluginDraft(text:string) {
    const existing = drafts[id]?.text;
    saveDraft(id, existing ? existing + "\n\n" + text : text);
  }
  const [panel, setPanel] = useState(closedPanel);
  const panelLauncher = useRef<HTMLButtonElement>(null);
  const activePage = panel.tool ?? (panel.collapsed ? null : panel.projectPage);
  const remembered = useMemo(() => activePage ?? lastPanelPage(id), [activePage, id]);
  const closePanel = () => setPanel(closedPanel);
  const panelOpener = useRef<HTMLElement | null>(null);
  const focusAfterOpen = useRef(false);
  const focusAfterDismiss = useRef<HTMLElement | null | undefined>(undefined);
  useLayoutEffect(() => {
    // The child dialog is open now. Waiting another frame can undo the user's first Tab.
    if (!focusAfterOpen.current) return;
    focusAfterOpen.current = false;
    const dialog = document.getElementById(panel.tool ? `conversation-panel-${id}` : "project-workspace");
    const target = dialog?.matches(":modal") ? '.panel-pages [aria-current="page"]' : "header h2";
    dialog?.querySelector<HTMLElement>(target)?.focus({preventScroll:true});
  });
  useLayoutEffect(() => {
    const target = focusAfterDismiss.current;
    focusAfterDismiss.current = undefined;
    if (activePage || target === undefined) return;
    (target?.getClientRects().length ? target : panelLauncher.current)?.focus({preventScroll:true});
  }, [activePage]);
  function dismissPanel(target: HTMLElement | null = panelOpener.current) {
    focusAfterDismiss.current = target;
    closePanel();
  }
  const toggleSide = () => setPanel(previous => ({ ...previous, side: !previous.side }));
  function openTool(tool: ConversationTool, opener?: HTMLElement, fromSkill?:SkillPosition) {
    if (opener || !activePage) panelOpener.current = opener ?? null;
    rememberPanelPage(id, tool);
    setPanel(previous => ({ ...previous, tool, reviewId: undefined, fromSkill }));
  }
  function showProject(page: ProjectPage, destination?: ProjectDestination) {
    rememberPanelPage(id, page);
    setPanel({ projectPage: page, tool: null, side: panel.side, destination });
  }
  function openProjectPanel(opener: HTMLElement, destination: ProjectDestination) {
    panelOpener.current = opener;
    focusAfterOpen.current = !destination.action;
    showProject("files", destination);
  }
  const [mediaKind, setMediaKind] = useState<MediaKind>();
  const [mediaResult,setMediaResult] = useState<string>();
  const [mediaTab,setMediaTab] = useState<MediaKind>(() => {
    try { return sessionStorage.getItem("ags-media-tab") === "video" ? "video" : "image"; }
    catch { return "image"; }
  });
  const mediaOpener = useRef<HTMLElement>(null);
  const mediaReview = useRef<ReviewDraftHandle>(null);
  function openMedia(kind:MediaKind, opener:HTMLElement | null, result?:string) {
    mediaOpener.current = opener;
    setMediaResult(result);
    setMediaKind(kind);
  }
  function openSkillMedia(kind:MediaKind,position:SkillPosition,ids:string[]) {
    if (ids.length) {
      const key=mediaDraftKey(kind,id);
      const draft=readMediaDraft(kind,drafts[key]?.text ?? "");
      if (!draft) throw new Error("작업실에서 기존 초안을 확인한 뒤 발췌를 선택하세요.");
      if (!confirmReferenceChange(draft.references,ids)) return;
      saveDraft(key,JSON.stringify({...draft,references:ids}));
    }
    setSkill(position);
    openMedia(kind,null);
  }
  // Only an explicit tab selection changes the next sidebar destination.
  function selectMediaTab(kind:MediaKind) {
    setMediaKind(kind);
    setMediaTab(kind);
    try { sessionStorage.setItem("ags-media-tab",kind); } catch { /* Keep the in-memory choice. */ }
  }
  useLayoutEffect(() => {
    if (mediaKind || !mediaOpener.current) return;
    const opener = mediaOpener.current;
    mediaOpener.current = null;
    const target = opener.checkVisibility() ? opener : sidebarLauncher.current;
    target?.focus({preventScroll:true});
  },[mediaKind]);
  function attachImage(kind:MediaKind, referenceImage:ReferenceImage, sourceRatio?:MediaJob["aspectRatio"]) {
    const key = mediaDraftKey(kind,id);
    const saved = drafts[key]?.text ?? "";
    const draft = readMediaDraft(kind,saved);
    if (!draft) throw new Error("작성 중인 초안을 읽지 못했습니다. 먼저 초안을 확인하세요.");
    if (!supportsReferenceImage(kind,draft.model)) throw new Error("참조 이미지를 지원하는 모델을 먼저 선택하세요.");
    if (draft.referenceImage && (draft.referenceImage.id !== referenceImage.id || draft.referenceImage.sha256 !== referenceImage.sha256) &&
        !window.confirm("초안의 기존 참조 이미지를 교체할까요? 문구와 발췌 선택은 유지됩니다.")) return false;
    // A saved draft can encode an intentional default even without an explicit ratio.
    if (kind==="video" && !saved && sourceRatio) {
      const video = mediaOutput("video",{aspectRatio:sourceRatio});
      if (video) {
        draft.aspectRatio = video.aspectRatio;
        draft.format = video.format;
      }
    }
    saveDraft(key,JSON.stringify({...draft,referenceImage}));
    setMediaKind(kind);
    return true;
  }
  function makeMedia(kind: MediaKind, excerpt: string, opener: HTMLButtonElement) {
    const key = mediaDraftKey(kind,id);
    const draft = readMediaDraft(kind,drafts[key]?.text ?? "");
    if (!draft) throw new Error("기존 초안을 읽지 못했습니다. 작업실에서 초안을 확인하세요.");
    const prompt = draft.prompt ? draft.prompt+"\n\n"+excerpt : excerpt;
    if (prompt.length > maxMediaPrompt) throw new Error("기존 초안과 합쳐 8,000자 이내로 줄여 주세요.");
    if (draft.prompt && !window.confirm("기존 제작 초안 끝에 선택한 내용을 추가할까요?")) return false;
    saveDraft(key,JSON.stringify({...draft,prompt}));
    openMedia(kind,opener);
    return true;
  }
  const [settings, setSettings] = useState<{ section?: string }>();
  const [settingsPosition, rememberSettings] = useState<SettingsPosition>();
  const [skill,setSkill] = useState<SkillPosition>();
  const [workListOpen, setWorkListOpen] = useState(false);
  const workListButton = useRef<HTMLButtonElement>(null);
  const restoreWorkListFocus = useRef(false);
  useLayoutEffect(() => {
    if (!workListOpen && restoreWorkListFocus.current) {
      restoreWorkListFocus.current = false;
      workListButton.current?.focus({preventScroll:true});
    }
  }, [workListOpen]);
  const [records, setRecords] = useState<RecordsTarget | null>(null);
  const usagePosition = useRef<UsagePosition>({});
  const extensions = useLocalExtensions(token, !!settings);
  const [workspacePath,setWorkspacePath] = useState("");
  const workspaces = extensions.items.flatMap(item => item.enabled && item.available && item.workspaceRecords && item.fields
    ? [{id:item.id,title:item.title,fields:item.fields,workspaceRecords:item.workspaceRecords,modelCall:item.modelCall,modelsPath:item.workspaceModels,canInsertDraft:item.permissions.includes("draft:insert")}] : []);
  const workspace = workspaces.find(item => item.workspaceRecords === workspacePath);
  const workspaceOpener = useRef<HTMLElement>(null);
  function openWorkspace(path:string, opener:HTMLElement) {
    if (!ready || locked || !workspaces.some(item => item.workspaceRecords === path)) return;
    workspaceOpener.current = opener;
    setWorkspacePath(path);
  }
  const shortcuts = (location: "composer" | "rail"): ShortcutMenu => ({
    items:workspaceShortcuts(extensions.items,location), disabled:!ready || locked, open:openWorkspace,
  });
  useEffect(() => {
    if (workspace) return;
    if (workspacePath) setWorkspacePath("");
    const opener = workspaceOpener.current;
    if (!opener) return;
    workspaceOpener.current = null;
    const target = opener.checkVisibility() ? opener : panelLauncher.current;
    target?.focus({preventScroll:true});
  },[workspace,workspacePath]);
  const handoffEnabled = extensions.items.some(item=>item.enabled && item.available && item.slots.includes("handoff"));
  useEffect(() => {
    if (!handoffEnabled) setPanel(previous => previous.tool === "handoff" ? closedPanel : previous);
  }, [handoffEnabled]);
  const displayExtensions = useMemo(() => extensions.items.filter(item => item.enabled && item.available &&
    (item.displayFrame || item.displayScript) && item.slots.includes("display") && item.permissions.includes("reply-display:read")), [extensions.items]);
  const replyActions = extensions.items.filter(item => item.activation && item.slots.includes("message-action"));
  const [displayRules, setDisplayRules] = useState<DisplayRule[]>([]);
  const [customPresets, setCustomPresets] = useState<CustomPresetSummary[]>([]);
  const presetRevision = useRef(0);
  async function restorePreset(id: CustomPresetSummary["id"]) {
    await api(token, `/api/settings/presets/${id}/archive`, "PUT", { archived: false });
    presetRevision.current++;
    setCustomPresets(rows => rows.map(row => row.id === id ? { ...row, archived: false } : row));
  }
  const [favorites, setFavorites] = useState<ModelSelection[]>([]);
  const providersReady = useEffectEvent(() => providerList.state === "ready");
  useEffect(() => {
    if (settings) return;
    let pending: AbortController | undefined;
    const reload = () => {
      pending?.abort();
      pending = new AbortController();
      const { signal } = pending;
      async function read<T>(path: string, update: (value: T) => void) {
        try {
          const response = await api(token, path, "GET", undefined, signal);
          const data: T = await response.json();
          if (!signal.aborted) update(data);
        } catch (e) {
          if (!signal.aborted) setError(problem(e));
        }
      }
      if (providersReady()) void read<ProviderOption[]>("/api/providers", applyOptions);
      const revision = presetRevision.current;
      void read<CustomPresetSummary[]>("/api/settings/presets?includeArchived=1", rows => {
        if (revision === presetRevision.current) setCustomPresets(rows);
      });
      void read<ModelSelection[]>("/api/settings/favorites", setFavorites);
      void read<{ rules: DisplayRule[] }>("/api/settings/display-rules", ({ rules }) => {
        setDisplayRules((prev) => JSON.stringify(prev) === JSON.stringify(rules) ? prev : rules);
      });
    };
    reload();
    window.addEventListener("focus", reload);
    return () => {
      pending?.abort();
      window.removeEventListener("focus", reload);
    };
  }, [token, settings, applyOptions]);
  const currentSession = sessions.find((s) => s.id === id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Never carry recent call filters into another project.
  useLayoutEffect(() => { usagePosition.current = {}; }, [currentSession?.projectId]);
  const rail = useRail(!!currentSession?.sectionId);
  const mediaKey = mediaKind && mediaDraftKey(mediaKind, currentSession?.id ?? "");
  useEffect(() => {
    if (panel.tool === "checkpoint" && !currentSession?.sectionId) setPanel(closedPanel);
  }, [panel.tool, currentSession?.sectionId]);
  const resumePage = !currentSession || (remembered === "handoff" && !handoffEnabled)
    || (remembered === "checkpoint" && !currentSession.sectionId) ? "files" : remembered;
  function togglePanel(origin: HTMLElement | null) {
    if (activePage) {
      dismissPanel(origin?.closest(".workspace-panel") ? panelOpener.current : origin);
      return;
    }
    panelOpener.current = origin;
    if (isProjectPage(resumePage)) {
      setPanel({ ...closedPanel, projectPage: resumePage });
    } else {
      setPanel({ ...closedPanel, tool: resumePage });
    }
  }
  const [paletteOrigin,setPaletteOrigin] = useState<HTMLElement>();
  const dialogOrigin = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (settings || skill || records || workListOpen || !dialogOrigin.current) return;
    const opener = dialogOrigin.current;
    dialogOrigin.current = null;
    if (!mediaKind && opener.checkVisibility()) opener.focus({preventScroll:true});
  },[settings,skill,records,workListOpen,mediaKind]);
  function openSkillReview(position:SkillPosition,ids:string[]=[]) {
    if (!currentSession) return;
    if (ids.length && !mediaReview.current?.selectReferences(ids)) return;
    focusAfterOpen.current=true;
    openTool("review",dialogOrigin.current ?? undefined,position);
    dialogOrigin.current=null;
    setSkill(undefined);
  }
  const onPanelShortcut = useEffectEvent((event: KeyboardEvent) => {
    if ((event.key.toLowerCase() === "k" || event.code === "KeyK") && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
        ready && !locked && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229) {
      if (document.querySelector(":modal:not(.sidebar-drawer), :popover-open")) return;
      event.preventDefault();
      const origin = document.activeElement;
      if (!event.repeat) setPaletteOrigin(origin instanceof HTMLElement && origin !== document.body ? origin : panelLauncher.current ?? document.body);
      return;
    }
    if (event.key !== "F8" || !ready || event.defaultPrevented || event.repeat || event.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (document.querySelector(":modal:not(.workspace-panel, .sidebar-drawer), :popover-open")
      || (sidebar.current?.matches(":modal") && !document.querySelector(".workspace-panel:modal"))) return;
    event.preventDefault();
    const focus = document.activeElement;
    togglePanel(focus instanceof HTMLElement && focus !== document.body ? focus : null);
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => onPanelShortcut(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const [remoteId, setRemoteId] = useState("");
  const onRemoteActivity = useCallback(
    (key: string, active: boolean) =>
      setRemoteId((previous) => (active ? key : previous === key ? "" : previous)),
    [],
  );
  const [running, setRunning] = useState<string[]>([]);
  const activity = (key: string, active: boolean) =>
    setRunning((prev) => (active ? [...prev, key] : prev.filter((item) => item !== key)));
  const mounted = sessionsReady ? sessions.filter((s) => s.id === id || running.includes(s.id)) : [];
  // Another window may have created the target since this sidebar loaded.
  async function loadMissingSession(target: string, signal: AbortSignal, missing: string) {
    let rows: unknown;
    try {
      rows = await (await api(token, "/api/sessions", "GET", undefined, signal)).json();
    } catch {
      // Do not expose browser errors or fragments of a malformed response in the dialog.
      throw new Error("대화 목록을 불러오지 못했습니다. 같은 항목을 다시 선택하세요.");
    }
    if (signal.aborted) return;
    if (!isSessionList(rows)) throw new Error("대화 목록을 확인하지 못했습니다. 같은 항목을 다시 선택하세요.");
    const found = rows.find(row => row.id === target);
    if (!found) throw new Error(missing);
    setSessions(previous => previous.some(row => row.id === target) ? previous : [found, ...previous]);
    return found;
  }
  const select = useCallback((id: string, keepSearch = false, hit?: TurnSearchHit) => {
    if (sidebar.current?.matches(":modal")) {
      sidebar.current.close();
      // Changing sessions replaces the header button that launched the drawer.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) sidebarLauncher.current?.focus({preventScroll:true});
      });
    }
    setSearchHit(hit ? { ...hit } : undefined);
    if (!keepSearch) setSessionQuery("");
    setPanel(previous => previous.collapsed || previous.tool || previous.projectPage === "knowledge" ? closedPanel : { ...previous, destination: undefined });
    setId(id);
    sessionStorage.setItem("ags-session", id);
  }, []);
  const deletedChannel = useRef<BroadcastChannel | null>(null);
  const forgetSession = useCallback((deleted: string) => {
    forgetPanelPage(deleted);
    forgetReadingPositions(deleted);
    forgetDocumentPositions(deleted);
    const keys = draftKeys(deleted);
    try {
      for (const key of keys) sessionStorage.removeItem(`ags-draft:${key}`);
    } catch { /* Storage may be unavailable. */ }
    setSessions(prev => prev.filter(s => s.id !== deleted));
    setDrafts(prev => {
      const next = { ...prev };
      for (const key of keys) delete next[key];
      return next;
    });
  }, []);
  useEffect(() => {
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("ags-deleted-sessions") : null;
    deletedChannel.current = channel;
    if (channel) channel.onmessage = event => {
      if (typeof event.data === "string") forgetSession(event.data);
    };
    const missing = (event: Event) => forgetSession((event as CustomEvent<string>).detail);
    window.addEventListener("ags-session-missing", missing);
    return () => {
      window.removeEventListener("ags-session-missing", missing);
      deletedChannel.current = null;
      channel?.close();
    };
  }, [forgetSession]);
  useEffect(() => {
    if (!sessionsReady || !id || sessions.some(s => s.id === id)) return;
    const next = sessions.find(s => Boolean(s.archived) === showArchived) ?? sessions[0];
    setShowArchived(Boolean(next?.archived));
    select(next?.id ?? "");
  }, [sessionsReady, id, sessions, showArchived, select]);
  function openNewChat(session: Session) {
    setSessions((prev) => [session, ...prev]);
    setShowArchived(false);
    select(session.id);
  }
  async function newChat(draft = "") {
    const session: Session = await (await api(token, "/api/sessions", "POST")).json();
    if (draft) saveDraft(session.id,draft);
    openNewChat(session);
  }
  async function create(section?: string, preset?: string) {
    setLocked(true);
    try {
      if (section) openNewChat(await createSectionChat(token, section, preset));
      else await newChat();
      setError("");
    } catch (e) {
      setError(problem(e));
    } finally {
      setLocked(false);
    }
  }
  async function changeCurrentSection(section: string | null) {
    if (!currentSession || locked) return;
    setLocked(true);
    setError("");
    try {
      sectionChanged(await changeSessionSection(token, currentSession, section));
    } catch (e) {
      setError(problem(e));
      try {
        const data = await (await api(token, `/api/sessions/${currentSession.id}`)).json();
        sectionChanged(data.session);
      } catch { /* Keep the original error when a refresh is unavailable. */ }
    } finally { setLocked(false); }
  }
  const available = availableShortcuts(!!currentSession,!!currentSession?.sectionId,handoffEnabled);
  function goToTool(page:Shortcut, opener:HTMLElement, toggle:boolean) {
    if (!available.includes(page)) return;
    if (page === "web") {
      launcher.current?.web(opener);
      return;
    }
    if (page === activePage && toggle) {
      // Keep the file and its selection mounted until the conversation changes.
      focusAfterDismiss.current = opener;
      setPanel({ ...closedPanel, projectPage: panel.projectPage, destination: panel.destination, collapsed: true });
      return;
    }
    // A command invoked inside the panel switches tools without replacing the return target.
    if (!activePage || (!toggle && !opener.closest(".workspace-panel"))) panelOpener.current = opener;
    focusAfterOpen.current = true;
    if (page === activePage) setPanel({...panel});
    else if (isProjectPage(page)) showProject(page);
    else openTool(page, activePage ? undefined : opener);
  }
  function chooseDestination(target:Destination) {
    if (!paletteOrigin || locked || !ready) return;
    setPaletteOrigin(undefined);
    if (sidebar.current?.open) sidebar.current.close();
    const opener = paletteOrigin.checkVisibility() ? paletteOrigin : sidebarLauncher.current ?? paletteOrigin;
    switch (target.type) {
      case "desktop": return; // Preload handles the trusted gesture. Only dismiss the palette here.
      case "panel": goToTool(target.id,opener,false); return;
      case "skill": dialogOrigin.current=opener; setSkill({id:target.id}); return;
      case "file": launcher.current?.file(target.file,opener); return;
      case "session": setShowArchived(false); select(target.id); return;
      case "plugin": {
        const item = workspaces.find(entry => entry.id === target.id);
        if (item) openWorkspace(item.workspaceRecords,opener);
        return;
      }
      case "settings":
        dialogOrigin.current = opener;
        setSettings({ section: target.id });
        return;
      case "action":
        switch (target.id) {
          case "new": void create(); return;
          case "tasks": dialogOrigin.current = opener; setWorkListOpen(true); return;
          case "records": dialogOrigin.current = opener; setRecords("all"); return;
          case "studio": openMedia(mediaTab,opener); return;
          case "image": case "video": openMedia(target.id,opener); return;
        }
    }
  }
  const panelPage = activePage ?? resumePage;
  const referenceCount = referenceSummary?.session === id ? referenceSummary.count : undefined;
  const sidebarButton = <button ref={sidebarLauncher} type="button" className="sidebar-toggle"
    aria-label="대화 목록 열기" aria-haspopup="dialog" aria-controls="conversation-sidebar"
    onClick={() => sidebar.current?.showModal()}><span aria-hidden="true">☰</span></button>;
  const panelButton = <button type="button" className="panel-toggle" ref={panelLauncher}
    aria-label={`작업 패널 ${panelNames[panelPage]}`} aria-expanded={Boolean(activePage)}
    aria-controls={isProjectPage(panelPage) ? "project-workspace" : `conversation-panel-${id}`}
    aria-keyshortcuts="F8" title={`작업 패널 ${activePage ? "닫기" : "열기"} (F8) · ${panelNames[panelPage]}`}
    disabled={!ready} onClick={e => togglePanel(e.currentTarget)}>
    <span className="panel-glyph" aria-hidden="true"/>
  </button>;
  return (
    <main className={panel.side && activePage ? "layout with-workspace" : "layout"} data-wide-chat={wideChat}>
      <ConversationSidebar drawer={sidebar}>
        <div className="sidebar-heading">
          <div className="brand">
            <Mark />
            <span className="brand-name">AI General Staff</span><span className="brand-short">AGS</span>
          </div>
          <button type="button" className="command-launch" aria-label="명령 팔레트 열기" aria-keyshortcuts="Control+K Meta+K"
            title="명령, 대화, 파일 찾기 (Ctrl+K)" aria-haspopup="dialog" disabled={!ready || locked}
            onClick={event=>setPaletteOrigin(event.currentTarget)}>
            <WorkspaceIcon name="command" size={18}/>명령 팔레트<kbd>Ctrl+K</kbd>
          </button>
          <button type="button" className="sidebar-close" aria-label="대화 목록 닫기" title="대화 목록 닫기" onClick={() => sidebar.current?.close()}>
            <WorkspaceIcon name="close" size={19}/>
          </button>
        </div>
        <div className="list-heading">
          <button type="button" disabled={locked || !ready} onClick={() => void create()}>＋ 새 대화</button>
          <button type="button" disabled={!ready} aria-controls="project-workspace" onClick={e => {
            panelOpener.current = e.currentTarget;
            showProject("files", { action: "create" });
          }}>＋ 새 프로젝트</button>
        </div>
        {ready && <ConversationSearch token={token} query={sessionQuery} setQuery={setSessionQuery}
          scope={searchScope} setScope={setSearchScope} openHit={async (hit, close, signal) => {
          const session = sessions.find(s => s.id === hit.sessionId) ??
            await loadMissingSession(hit.sessionId, signal, "검색한 대화를 찾을 수 없습니다.");
          if (!session || signal.aborted) return;
          close();
          setShowArchived(Boolean(session.archived));
          select(hit.sessionId, true, hit);
        }} />}
        {!sidebarCatalog && <StartupProjects token={token} onCatalog={catalog => setSidebarCatalog(previous => previous ?? catalog)} />}
        {(showArchived || sessions.some(s => s.archived)) && <button type="button" className="archive-list"
          aria-pressed={showArchived} onClick={() => setShowArchived(value => !value)}>
          {showArchived ? "일반 대화 보기" : "보관함 보기"}
        </button>}
        <SessionList sessions={visibleSessions} catalog={sidebarCatalog} current={currentSession} searching={terms.length > 0}
          manageProject={(projectId, action, opener) => {
            if (action === "files") openProjectPanel(opener, {projectId});
            else {
              panelOpener.current = opener;
              showProject("files", {projectId, action});
            }
          }}
          sectionAction={(project, section, label, chats, name) => <>
            <SectionConversations token={token} project={project} section={section} name={name} renamed={value=>sectionRenamed(section,value)}
              label={label} chats={chats} current={currentSession}
              locked={locked || running.includes(id) || remoteId === id} changeSection={changeCurrentSection}
              openSession={chat => select(chat.id)} openFiles={opener => openProjectPanel(opener, {projectId:project, sectionId:section})} />
            <SectionChatMenu token={token} project={project}
              label={label} restorePreset={restorePreset} disabled={locked || !ready} providers={options} customPresets={customPresets}
              create={preset => void create(section, preset)} />
          </>}
          archived={showArchived} renderRow={s => (
            <SessionRow key={s.id} token={token} session={s} running={running.includes(s.id) || remoteId === s.id}
              trackRename={trackRename}
              move={() => setMove({id:s.id})}
              update={(patch, leaving) => updateSessionRow(s.id, patch, leaving)}
              deleted={key => { forgetSession(key); deletedChannel.current?.postMessage(key); }}>
              <button className="session-link"
                type="button"
                disabled={locked}
                aria-current={s.id === id ? "page" : undefined}
                onClick={() => select(s.id, true)}
              >
                {s.title}
                {running.includes(s.id) && <small> · 응답 중</small>}
                {terms.length > 0 && <small className="session-match-detail">
                  {[s.sectionLabel, providerNames[s.provider], s.model].filter(Boolean).join(" · ")}
                </small>}
              </button>
            </SessionRow>
          )} />
        {error && <p role="alert">{error}</p>}
        {workspaces.length > 0 && <section className="installed-workspaces" aria-label="작업실 목록">
          {workspaces.map(item => <button type="button" key={item.id} aria-haspopup="dialog" disabled={!ready || locked}
            onClick={event => openWorkspace(item.workspaceRecords,event.currentTarget)}>{item.title}</button>)}
        </section>}
        <section className="sidebar-tools" aria-label="작업실 메뉴">
          <WorkListButton token={token} buttonRef={workListButton} disabled={!ready || locked} open={workListOpen} show={() => setWorkListOpen(true)}/>
          <button type="button" aria-haspopup="dialog" disabled={!ready || locked} onClick={event => openMedia(mediaTab,event.currentTarget)}>
            <WorkspaceIcon name="media" size={18}/>미디어 작업실
          </button>
          <button type="button" aria-haspopup="dialog" disabled={!ready || locked} onClick={() => setRecords("all")}>
            <WorkspaceIcon name="history" size={18}/>기록
          </button>
          <button type="button" aria-haspopup="dialog" disabled={!ready || locked} onClick={() => setSettings({})}>
            <WorkspaceIcon name="adjust" size={18}/>설정
          </button>
        </section>
      </ConversationSidebar>
      {paletteOrigin && <CommandPalette token={token} available={available} sessions={sessions} extensions={extensions.items}
        workspaceMenu={!!desktop && ready && !locked}
        session={currentSession?.id ?? ""}
        project={currentSession?.sectionId && !running.includes(id) && remoteId !== id ?
          sidebarCatalog?.projects.find(project=>project.id === currentSession.projectId) : undefined}
        choose={chooseDestination} cancel={()=>setPaletteOrigin(undefined)}/>}
      {skill && !mediaKind && <SkillReader key={currentSession?.id} token={token} position={skill} session={currentSession?.id ?? ""}
        sectionId={currentSession?.sectionId ?? null}
        close={()=>setSkill(undefined)} navigate={(destination,index,ids)=>{
          const position={id:skill.id,index};
          if (destination==="review") openSkillReview(position,ids);
          else openSkillMedia(destination,position,ids);
        }}/>}
      {workListOpen && <WorkList token={token} returnToChat={task=>{
        const owner=sessions.find(row=>row.id===task.session && row.sectionId===task.section);
        if(!owner) return false;
        if(owner.id!==id){select(owner.id);setShowArchived(Boolean(owner.archived));}
        setWorkListOpen(false);
        return true;
      }} close={() => {
        restoreWorkListFocus.current = true;
        setWorkListOpen(false);
      }} openMedia={item=>{
        const owner = sessions.find(s=>s.id === item.sessionId);
        if (owner && owner.id !== id) {
          select(owner.id);
          setShowArchived(Boolean(owner.archived));
        }
        setWorkListOpen(false);
        openMedia(item.kind,workListButton.current,item.id);
      }} openReview={async (item, signal) => {
        const owner = sessions.find(s => s.id === item.requester) ??
          await loadMissingSession(item.requester, signal, "검토를 요청한 대화를 찾을 수 없습니다.");
        if (!owner || signal.aborted) return;
        select(owner.id);
        setShowArchived(Boolean(owner.archived));
        panelOpener.current = workListButton.current;
        rememberPanelPage(owner.id, "review");
        setPanel({projectPage:null, tool:"review", side:panel.side, reviewId:item.id});
        setWorkListOpen(false);
      }}/>}
      {mediaKind && mediaKey && <MediaStudio kind={mediaKind} changeKind={selectMediaTab} token={token} fromSkill={!!skill}
        attachImage={attachImage}
        initialResult={mediaResult} reviewMedia={media => {
          if (!mediaReview.current?.prepare("이 결과의 장점과 수정할 점을 근거와 함께 알려 주세요.",undefined,media)) return;
          mediaOpener.current = null;
          setMediaKind(undefined); setMediaResult(undefined);
          if (skill) openSkillReview(skill);
          else openTool("review");
          if (window.matchMedia("(width < 768px)").matches) setPanel(previous=>({...previous,side:false}));
        }}
        current={currentSession} sessions={sessions} catalog={sidebarCatalog} onOptions={setOptions}
        saved={drafts[mediaKey]?.text ?? ""} unsaved={!!drafts[mediaKey]?.unsaved}
        save={value => saveDraft(mediaKey, value)} close={() => {setMediaKind(undefined); setMediaResult(undefined);}} />}
      {workspace?.fields && <InstalledWorkspace key={workspacePath} name={workspace.title} fields={workspace.fields} path={workspacePath} modelCall={workspace.modelCall} modelsPath={workspace.modelsPath}
        canInsertDraft={workspace.canInsertDraft}
        destination={currentSession && !running.includes(id) && remoteId !== id ? currentSession : undefined}
        append={appendPluginDraft} token={token} close={() => setWorkspacePath("")} />}
      {moving && <MoveSession key={moving.id} token={token} session={moving}
        running={running.includes(moving.id) || remoteId === moving.id} changed={sectionChanged} close={() => {
          focusAfterEdit.current = move;
          setMove(undefined);
        }} />}
      {panel.projectPage && (
        <ProjectWorkspace
          sectionNames={sectionNames}
          referenceCount={referenceCount}
          onCatalog={setSidebarCatalog}
          destination={panel.destination}
          open={!panel.tool && !panel.collapsed}
          tab={panel.projectPage}
          showProject={showProject}
          openActivity={project => setRecords({project})}
          openReview={() => openTool("review")}
          openReferences={() => openTool("references")}
          openCheckpoint={() => openTool("checkpoint")}
          openHandoff={handoffEnabled ? () => openTool("handoff") : undefined}
          side={panel.side}
          toggleSide={toggleSide}
          token={token}
          providers={options}
          customPresets={customPresets}
          restorePreset={restorePreset}
          current={currentSession}
          close={() => dismissPanel()}
          openSession={(s) => {
            setSessions((prev) => (prev.some((item) => item.id === s.id) ? prev : [s, ...prev]));
            select(s.id);
            if (!panel.side || !window.matchMedia("(min-width: 1000px)").matches) closePanel();
          }}
        />
      )}
      {settings && (
        <SettingsCenter
          initialSection={settings.section}
          position={settings.section ? undefined : settingsPosition}
          rail={rail}
          token={token}
          extensions={extensions}
          openProviderHistory={setRecords}
          openHandoff={()=>{setSettings(undefined); openTool("handoff");}}
          insertPluginDraft={text => {
            appendPluginDraft(text);
            setSettings(undefined);
          }}
          session={currentSession}
          streaming={running.includes(id) || Boolean(id && remoteId === id)}
          options={options}
          close={position => {
            if (!settings.section) rememberSettings(position);
            setSettings(undefined);
          }}
          onOptions={setOptions}
          onRulesSaved={setDisplayRules}
        />
      )}
      {records && <RecordsCenter token={token} session={currentSession} target={records} memory={usagePosition}
        close={() => setRecords(null)} />}
      {mounted.length ? (
        mounted.map((current) => (
          <Conversation
            launcher={current.id === id ? launcher : null}
            mediaReview={current.id === id ? mediaReview : null}
            showMedia={(media,opener) => openMedia(media.kind,opener,media.id)}
            makeMedia={makeMedia}
            onReferenceCount={setReferenceSummary}
            key={current.id}
            replyActions={replyActions}
            handoffEnabled={handoffEnabled} newHandoffChat={newChat}
            displayExtensions={displayExtensions}
            token={token}
            session={current}
            activity={activity}
            searchHit={searchHit?.sessionId === current.id ? searchHit : undefined}
            visible={current.id === id}
            sidebarButton={current.id === id ? sidebarButton : null}
            headerActions={current.id === id && <>
              <button type="button" className="chat-width-toggle" aria-label="대화 폭 넓게 보기" aria-pressed={wideChat}
                title={wideChat ? "기본 대화 폭으로 돌아가기" : "대화 폭 넓게 보기"} onClick={toggleChatWidth}>
                <WorkspaceIcon name="width" size={20}/>
              </button>
              {panelButton}
            </>}
            panelTool={current.id === id ? panel.tool : null}
            reviewId={current.id === id ? panel.reviewId : undefined}
            returnToSkill={panel.fromSkill ? ()=>{
              dialogOrigin.current=panelOpener.current;
              setSkill(panel.fromSkill);
              closePanel();
            } : undefined}
            side={panel.side}
            toggleSide={toggleSide}
            openTool={openTool}
            dismissPanel={dismissPanel}
            showProject={showProject}
            openProjectPanel={openProjectPanel}
            pluginShortcuts={shortcuts("composer")}
            catalog={sidebarCatalog}
            onCatalog={setSidebarCatalog}
            moveToSection={opener => setMove({id:current.id, opener})}
            text={drafts[current.id]?.text ?? ""}
            draftUnsaved={drafts[current.id]?.unsaved ?? false}
            setText={value => saveDraft(current.id, value)}
            onPresetSaved={saved => setCustomPresets(prev => [...prev.filter(p => p.id !== saved.id), saved])}
            onReviewer={async (reviewer, open) => {
              try {
                const data = await (await api(token,`/api/sessions/${reviewer}`)).json();
                setSessions(prev => {
                  const existing = prev.find(s => s.id === reviewer);
                  const next = existing ? { ...data.session, ...sectionFields(existing, data.session) } : data.session;
                  return [next, ...prev.filter(s => s.id !== reviewer)];
                });
                if (open) select(reviewer);
              } catch (e) { setError(problem(e)); }
            }}
            onRemoteActivity={onRemoteActivity}
            displayRules={displayRules}
            openModelSettings={() => setSettings({ section: "AI 제공자" })}
            favorites={favorites}
            customPresets={customPresets}
            options={options}
            providerList={providerList}
            update={(patch, previousTitle) => setSessions(prev => prev.map(item => {
              if (item.id !== patch.id) return item;
              // A chat refresh can arrive after an explicit rename has already succeeded.
              const title = previousTitle === undefined || previousTitle === item.title ? patch.title : item.title;
              return { ...item, ...patch, ...sectionFields(item, patch), title: title ?? item.title };
            }))}
          />
        ))
      ) : (
        <section className="empty">
          <Mark />
          <header>{sidebarButton}<h1>작업실</h1>{panelButton}</header>
          {ready && restored && (restored.session || sessions.length > 0) && (
            <output>{restored.session && "마지막 대화가 보관되었거나 더 이상 열 수 없습니다. "}
              {sessions.length ? "대화 목록에서 이어 쓸 대화를 선택하세요." : "새 대화를 시작하세요."}</output>
          )}
          {ready ? (
            <button type="button" className="primary" disabled={locked} onClick={() => void create()}>
              {sessions.length ? "새 대화 시작" : "첫 대화 시작"}
            </button>
          ) : <StartupLists sessions={sessionList} providers={providerList} />}
        </section>
      )}
      {ready && <WorkspaceRail active={activePage} available={available} layout={rail.layout} plugins={shortcuts("rail")}
        referenceCount={referenceCount} choose={(page,opener)=>goToTool(page,opener,true)}
        customize={opener=>{dialogOrigin.current = opener; setSettings({ section: "작업 바로가기" });}} />}
    </main>
  );
}
function App() {
  const [token, setToken] = useState(desktop ? "ags-desktop" : sessionStorage.getItem("ags-token") ?? "");
  useEffect(() => {
    const reset = () => setToken("");
    window.addEventListener("ags-unauthorized", reset);
    return () => window.removeEventListener("ags-unauthorized", reset);
  }, []);
  return token ? <Workspace token={token} /> : <Login enter={setToken} />;
}
const root = document.getElementById("root");
initializeTheme();
if (root) createRoot(root).render(<StartupStyles><App /></StartupStyles>);
