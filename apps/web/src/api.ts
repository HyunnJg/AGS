export class TitleConflict extends Error {
  currentTitle: string;
  constructor(currentTitle: string) {
    super(`현재 이름이 ‘${currentTitle}’(으)로 바뀌었습니다. 입력한 이름으로 바꾸려면 다시 저장하세요.`);
    this.currentTitle = currentTitle;
  }
}
export class SearchResultChanged extends Error {}
export class MissingCallLog extends Error {}
export class CallSelectionChanged extends Error {}
export class GitHubAuthError extends Error {}
export class WriteConflict extends Error {}
export class SettingsConflict extends Error {
  constructor() {
    super("다른 창에서 설정이 바뀌었습니다. 최신 내용과 비교해 주세요.");
  }
}
import type { ChatEvent } from "../../../packages/contracts/src/chat.ts";
import { maxSessionPresenceIds, type Session } from "../../../packages/contracts/src/sessions.ts";
import type { EmbeddingStage } from "../../../packages/contracts/src/embeddings.ts";
import { extensionStopReason, type ExtensionStopReason } from "../../../packages/contracts/src/extensions.ts";

export const outputBudgetMessage = "표시할 답변을 받기 전에 출력 예산을 모두 사용했습니다. 사고 토큰도 한도에 포함됩니다.";

const extensionStopMessages: Record<ExtensionStopReason, string> = {
  start_failed: "확장 프로그램을 시작하지 못했습니다. 실행 파일의 경로와 권한을 확인하세요.",
  exit_failed: "확장 프로그램이 비정상 종료됐습니다. 실행 환경을 확인하세요.",
  timeout: "확장 실행이 5초를 넘어 중단됐습니다. 선택한 자료를 줄여 다시 시도하세요.",
  output_limit: "확장 결과가 8 KiB를 넘어 중단됐습니다. 선택한 자료를 줄여 다시 시도하세요.",
};

const workspaceMessages: Record<string, string> = {
  invalid_web_link: "링크 이름과 HTTPS 주소를 확인하세요. 인증 정보가 포함된 주소는 등록할 수 없습니다.",
  web_link_changed: "다른 창에서 링크가 변경되거나 삭제됐습니다. 목록으로 돌아가 다시 확인하세요.",
  unknown_section: "이 프로젝트에서 섹션을 찾을 수 없습니다.",
  invalid_name: "이름은 100자 이내로 입력하세요. 공백만 사용할 수 없습니다.",
  invalid_github_document: "GitHub 문서의 전체 커밋 SHA가 포함된 고정 링크를 확인하세요.",
  github_document_missing: "GitHub에서 문서를 찾을 수 없습니다. 커밋과 파일 경로, 읽기 권한을 확인하세요.",
  invalid_github_key: "github_pat_로 시작하는 GitHub 세분화 토큰을 입력하세요.",
  invalid_github_account: "연결할 GitHub 계정을 다시 확인하세요.",
  github_cli_missing: "GitHub CLI를 찾지 못했습니다. CLI를 설치하거나 아래 고급 옵션에서 토큰을 사용하세요.",
  github_cli_login: "GitHub CLI에 로그인이 필요합니다. 터미널에서 gh auth login --hostname github.com --web 을 실행한 뒤 다시 연결하세요.",
  github_cli_changed: "GitHub CLI 계정이 바뀌었습니다. 기존 계정으로 돌아가거나 연결 관리에서 새 계정을 확인하세요.",
  github_auth_invalid: "GitHub 인증이 거부됐습니다. 토큰이 만료·취소됐거나 잘못됐을 수 있습니다. 새 토큰으로 연결하세요.",
  github_access_denied: "GitHub가 읽기를 거부했습니다. 계정의 저장소 읽기 권한과 조직 승인을 확인하세요.",
  github_repository_unavailable: "저장소를 확인할 수 없습니다. 저장소 주소와 접근 권한을 확인하세요.",
  github_disconnected: "이 문서의 비공개 연결이 해제됐습니다. 목록에서 다시 연결하세요.",
  github_unlock_failed: "저장한 토큰을 이 Windows 계정에서 열 수 없습니다. 연결 관리에서 토큰을 교체하세요.",
  key_storage_failed: "Windows에서 토큰을 암호화하지 못했습니다. 다시 시도하세요.",
  github_document_invalid: "원문을 확인할 수 없습니다. 512 KiB 이하의 UTF-8 텍스트 문서인지 확인하세요.",
  github_forbidden: "GitHub에서 공개 읽기를 허용하지 않았습니다. 브라우저에서 접근 권한을 확인하세요.",
  github_rate_limit: "GitHub 요청 한도에 도달했습니다. 잠시 후 다시 대조하세요.",
  github_unavailable: "GitHub에 연결하지 못했습니다. 저장된 링크는 그대로 사용할 수 있습니다.",
  pr_changed: "대상이 바뀌었거나 승인이 만료됐습니다. 변경분을 다시 확인하세요.",
  pr_busy: "검토가 이미 진행 중입니다. 작업 목록에서 확인하세요.",
  pr_not_active: "이미 종료됐거나 중단을 요청한 검토입니다. 최신 상태를 확인하세요.",
  pr_request_expired: "이미 처리됐거나 연결이 끝난 권한 요청입니다. 최신 상태를 확인하세요.",
  pr_unavailable: "공개 PR과 GitHub 조회 한도를 확인하세요. 비공개 PR은 기존 CLI 검토를 이용하세요.",
  pr_diff_invalid: "비어 있거나 256 KiB를 넘는 변경분 또는 지원하지 않는 형식입니다.",
  codex_missing: "Codex CLI 실행 파일을 찾을 수 없습니다. 설치 경로나 AGS_CODEX_PATH 설정을 확인하세요.",
  invalid_pr_review: "GitHub PR 주소와 확인한 검토 범위를 다시 확인하세요.",
  invalid_handoff: "항목의 내용과 선택 범위를 확인하세요.",
  handoff_changed: "다른 창에서 노트를 수정했습니다. 초안을 복사해 두고 최신 노트를 다시 여세요.",
  handoff_source: "선택한 답변 원문을 현재 대화에서 확인할 수 없습니다.",
  extension_disabled: "확장 관리에서 작업 인수인계 노트를 켜세요.",
  invalid_developer_key: "앱 이름과 공유할 발췌를 확인하세요.",
  developer_scope_changed: "선택한 발췌가 삭제되었거나 참조가 꺼졌습니다. 설정을 다시 열어 확인하세요.",
  memory_comparison_unavailable: "작업 폴더를 연결하고 설정에서 섹션 기억 참조를 켜세요.",
  memory_candidates_changed: "선택한 기억이나 섹션 연결이 바뀌었습니다. 비교 창을 다시 열고 요약을 확인하세요.",
  checkpoint_source_unavailable: "이 기억의 출처를 열 수 없습니다. 섹션과 기억 참조 설정, 요약 파일의 현재 버전을 확인하세요.",
  invalid_embedding_model: "공급자와 임베딩 모델 ID를 확인하세요.",
  invalid_comparison: "비교할 질문과 발췌를 선택하고 전송을 승인하세요.",
  embedding_source_changed: "발췌 원본이나 연결 상태가 바뀌었습니다. 최신 원문을 확인해 다시 첨부하세요.",
  embedding_model_changed: "모델 연결이 변경됐습니다. 창을 다시 열어 보낼 모델을 확인하세요.",
  embedding_request_failed: "임베딩 결과를 받지 못했습니다. 모델의 임베딩 지원 여부와 연결·입력 한도를 확인하세요.",
  embedding_dimension_mismatch: "질문과 문서의 벡터 차원이 달라 비교할 수 없습니다. 임베딩 모델 설정을 확인하세요.",
  folder_picker_open: "이미 열린 Windows 폴더 선택 창을 확인하세요.",
  folder_picker_unavailable: "폴더 선택 창을 열 수 없습니다. 경로를 직접 입력하세요.",
  preset_unavailable: "분야 지침이 보관되었거나 삭제됐습니다. 설정에서 복원하거나 다른 작업 템플릿을 선택하세요.",
  provider_unavailable: "이 작업 템플릿의 모델 공급자 연결을 확인하세요.",
  unknown_project_preset: "이 프로젝트에서 작업 템플릿을 찾을 수 없습니다. 작업 템플릿을 다시 열어 주세요.",
  project_preset_name_taken: "이 프로젝트에 같은 이름의 작업 템플릿이 있습니다. 다른 이름을 입력하세요.",
  invalid_project_preset: "작업 템플릿 이름과 모델·분야 설정을 확인하세요.",
  workspace_read_failed: "작업 폴더 조회를 마치지 못했습니다. 파일 변경 여부와 줄 길이를 확인하세요.",
  workspace_read_unavailable: "현재 대화 모델과 연결 폴더를 확인한 뒤 읽기를 다시 허용하세요.",
  invalid_tool_folder: "폴더 목록 뒤에 큰따옴표로 감싼 상대 경로를 입력하세요. 숨김·제외 폴더는 조회할 수 없습니다.",
  invalid_tool_query: "찾을 문구를 큰따옴표 안에 1~120자로 입력하세요.",
  source_unavailable: "현재 연결 폴더에서 원본을 확인할 수 없습니다.",
  knowledge_disabled: "설정 → 기억·지식 검색에서 외부 지식 참조를 켜면 지식 발췌를 추가할 수 있습니다.",
  reference_kind_conflict: "이 범위는 이미 다른 방식으로 첨부했습니다. 첨부 자료에서 뺀 뒤 다시 선택하세요.",
  review_reference_unavailable: "선택한 자료가 삭제됐거나 지식 참조가 꺼졌습니다. 첨부 목록을 다시 확인하세요.",
  review_input_limit: "발췌를 포함한 검토 요청을 8,000자 이내로 줄여 주세요.",
  invalid_review: "보낼 내용과 검토 모델을 확인하세요.",
  review_budget: "검토 내용이 대상 모델의 입력 예산을 넘습니다. 내용을 줄여 주세요.",
  review_busy: "이 대화에서 요청한 검토가 진행 중입니다.",
  review_media_unsupported: "원본을 검토할 수 있는 Gemini 모델을 선택하세요.",
  review_media_unavailable: "원본이나 대화 범위가 바뀌었습니다. 작업실에서 다시 확인하세요.",
  review_id_conflict: "요청 내용이 변경됐습니다. 새 검토를 요청하세요.",
  review_cancelled: "검토가 중단됐거나 제한 시간을 넘었습니다.",
  review_disabled: "독립 검토 요청이 꺼져 있습니다. 검토 패널에서 허용한 뒤 다시 요청하세요.",
  review_target_unavailable: "선택한 검토 모델의 연결 설정을 확인하세요.",
  review_empty: "검토 모델이 빈 응답을 반환했습니다.",
  review_too_long: "검토 결과가 길이 제한을 넘었습니다.",
  checkpoint_too_long: "생성된 요약이 너무 길어 초안으로 사용하지 않았습니다.",
  checkpoint_incomplete: "출력 한도로 요약이 잘렸습니다. 부분 응답을 초안으로 사용하지 않았습니다.",
  checkpoint_retry_required: "이 구간에 요청 기록이 있습니다. 현재 상태를 확인한 뒤 다시 선택하세요.",
  checkpoint_busy: "이 대화의 구간 요약을 처리 중입니다.",
  no_checkpoint_turns: "아직 기록할 새 완료 턴이 없습니다.",
  checkpoint_disabled: "설정 → 기억·지식 검색에서 구간 요약 작성을 켜세요.",
  checkpoint_model_changed: "대화 모델이 바뀌었습니다. 새로 열어 확인하세요.",
  checkpoint_changed: "요약할 구간이나 요청 상태가 바뀌었습니다. 현재 구간을 확인하세요.",
  invalid_checkpoint: "폴더 연결과 요약 내용을 확인하고 초안을 다시 만드세요.",
  checkpoint_timeout: "요약 요청이 중단됐습니다. 이 구간의 처리 상태를 확인하세요.",
  checkpoint_budget: "요약할 대화가 입력 예산을 넘습니다. 컨텍스트 제어에서 입력 예산 또는 모델을 확인하세요.",
  checkpoint_empty: "모델이 빈 요약을 반환했습니다.",
  provider_output_budget: outputBudgetMessage,
  provider_limit: "공급자 요청 한도에 도달했습니다.",
  provider_auth: "공급자 키와 접근 권한을 확인하세요.",
  provider_failed: "공급자가 요청을 완료하지 못했습니다. 모델 설정을 확인하세요.",
  search_cancelled: "검색이 중단됐습니다.",
  no_workspace_folder: "연결된 작업 폴더가 없습니다.",
  invalid_state_file: "첫 줄부터 전체가 보이는 80줄·6,000자 이내의 상태 파일을 선택하세요.",
  state_source_changed: "섹션의 지정 파일이 바뀌었습니다. 작업공간을 다시 열어 확인하세요.",
  invalid_search: "검색할 문구를 확인하세요.",
  reference_too_large: "6,000자 이하로 줄 범위를 좁혀 주세요. 화면에서 잘린 긴 줄은 첨부할 수 없습니다.",
  reference_limit: "대화에 첨부한 자료가 8개입니다. 기존 자료를 뺀 뒤 다시 첨부하세요.",
  write_disabled: "이 폴더는 읽기 전용입니다. 연결 폴더 변경에서 승인형 저장을 켜세요.",
  write_conflict: "원본 또는 폴더가 변경됐습니다. 최신 원본과 다시 비교하거나 새 파일 이름을 확인하세요.",
  invalid_proposal: "수정안이 만료됐거나 폴더 연결이 바뀌었습니다. 다시 비교하세요.",
  write_busy: "저장을 처리하고 있습니다. 잠시 후 확인하세요.",
  no_changes: "원본과 내용이 같습니다.",
  invalid_edit: "1 MiB 이하의 UTF-8 텍스트를 입력하세요.",
  write_pending: "저장 완료 기록이 없습니다. 현재 원본과 백업을 확인하세요.",
  write_failed: "파일을 저장하지 못했습니다. 파일 상태와 쓰기 권한을 확인하세요.",
  excluded_folder: "이 폴더는 기본 검색 범위에서 제외됩니다.",
  hardlink_not_supported: "하드링크 파일은 다른 경로와 내용을 공유해 열 수 없습니다.",
  search_result_changed: "검색 후 원본이 변경됐습니다. 다시 검색해 현재 줄을 확인하세요.",
  workspace_not_empty: "이미 프로젝트가 있습니다. 작업공간을 다시 열어 목록을 확인하세요.",
  example_unavailable: "예제 복사본을 만들지 못했습니다. 동봉된 예제와 작업실 저장 폴더의 쓰기 권한을 확인하세요.",
  invalid_folder: "서버 PC에 있는 작업 폴더의 절대 경로를 입력하세요.",
  session_section_changed: "대화 소속이 이미 변경됐습니다. 새로고침해 현재 섹션을 확인하세요.",
  session_busy: "응답이 끝난 뒤 대화를 연결하세요.",
  outside_workspace: "이 경로는 열 수 없습니다. 실제 작업 폴더와 접근 권한을 확인하세요.",
  path_unavailable: "경로를 찾을 수 없습니다. 폴더 연결과 파일 위치를 확인하세요.",
  file_too_large: "1 MiB를 넘는 파일은 미리볼 수 없습니다.",
  not_text: "UTF-8 텍스트 파일만 미리볼 수 있습니다.",
  folder_changed: "연결 폴더가 바뀌었습니다. 작업공간을 다시 열어 주세요.",
  invalid_shortcut: "이 위치는 즐겨찾기에 추가할 수 없습니다.",
  shortcut_limit: "프로젝트당 20개까지 등록할 수 있습니다. 기존 항목을 해제하고 다시 시도하세요.",
  resume_changed: "섹션 기억이나 마지막 승인 요약이 바뀌었습니다. 다시 열어 확인하세요.",
  invalid_completion: "완료한 일과 근거로 선택한 줄을 확인하세요.",
  file_changed: "읽는 동안 파일이 변경됐습니다. 다시 열어 주세요.",
  invalid_range: "표시할 줄 범위를 확인하세요.",
};

export function fileActivityError(code: string) {
  return Object.hasOwn(workspaceMessages, code) ? workspaceMessages[code] : "활동을 완료하지 못했습니다.";
}

const embeddingStages: Record<EmbeddingStage, string> = {
  query: "질문 임베딩 실패",
  document: "문서 임베딩 실패",
  batch: "질문·문서 일괄 임베딩 실패",
};

export function embeddingFailureMessage(code: string, stage: EmbeddingStage) {
  if (!Object.hasOwn(embeddingStages, stage)) return;
  const advice = code === "provider_auth" ? "API 키와 모델 접근 권한을 확인하세요."
    : code === "provider_limit" ? "공급자의 요청 한도와 잔여 사용량을 확인하세요."
    : code === "provider_failed" ? "공급자가 요청을 처리하지 못했습니다. 모델 설정과 공급자 상태를 확인하세요."
    : workspaceMessages.embedding_request_failed;
  return `${embeddingStages[stage]} · ${advice}`;
}

export async function api(
  token: string,
  path: string,
  method = "GET",
  value?: unknown,
  signal?: AbortSignal,
  ifMatch?: string,
) {
  const res = await fetch(path, {
    method,
    ...(signal && { signal }),
    headers: {
      Authorization: `Bearer ${token}`,
      ...(ifMatch !== undefined && { "If-Match": ifMatch }),
      ...(value !== undefined && { "Content-Type": "application/json" }),
    },
    body: value === undefined ? undefined : JSON.stringify(value),
  });
  if (!res.ok) {
    if (res.status === 401) {
      sessionStorage.removeItem("ags-token");
      window.dispatchEvent(new Event("ags-unauthorized"));
      throw new Error("로컬 인증 토큰을 확인해 주세요.");
    }
    const sessionId = /^\/api\/sessions\/([a-f0-9-]{36})(?:\/|$)/.exec(path)?.[1];
    if (res.status === 404 && sessionId) {
      const body = await res.clone().json().catch(() => ({}));
      if (body?.error === "unknown_session") {
        // A single failed request must not discard the chat and both media drafts.
        const timeout = AbortSignal.timeout(10_000);
        const check = signal ? AbortSignal.any([signal, timeout]) : timeout;
        try {
          await confirmSessionsAbsent(token, [sessionId], check);
          check.throwIfAborted();
        } catch {
          signal?.throwIfAborted();
          throw new Error("대화 상태를 확인하지 못했습니다. 최근 대화 내용을 확인해 주세요.");
        }
        window.dispatchEvent(new CustomEvent("ags-session-missing", { detail: sessionId }));
        throw new Error("이미 삭제된 대화입니다.");
      }
    }
    if (path.includes("/extensions") || path.startsWith("/api/settings/plugins") || path.startsWith("/api/settings/skills")) {
      const body = await res.json().catch(() => null);
      const reason = res.status === 503 && extensionStopReason(body);
      if (reason) throw new Error(extensionStopMessages[reason]);
      const error = body?.error;
      const messages: Record<string, string> = {
        workflow_changed: "실행 상태가 바뀌었습니다. 최신 단계를 확인하세요.",
        skill_format: "SKILL.md의 이름·설명과 단계별 입력·결과·권한 형식을 확인하세요.",
        skill_storage: "작업 절차 파일을 읽거나 저장할 수 없습니다.",
        skill_changed: "문서나 사용 상태가 바뀌었습니다. 작업 절차 목록을 다시 여세요.",
        invalid_skill_position: "해당 단계에 위치를 저장할 수 없습니다.",
        skill_position_changed: "대화 소속이나 저장 위치가 바뀌었습니다. 작업 절차를 다시 여세요.",
        skill_duplicate: "같은 이름의 작업 절차가 이미 설치되어 있습니다.",
        skill_limit: "작업 절차는 최대 32개까지 설치할 수 있습니다.",
        plugin_manifest: "플러그인 선언과 파일 형식을 확인하세요.",
        workspace_model_changed: "모델 등록 또는 연결이 변경됐습니다. 모델 목록을 새로고침하고 다시 선택하세요.",
        workspace_call_approval: "사용할 수 없는 확인 요청입니다. 모델과 입력을 다시 확인하세요.",
        workspace_call_input: "등록 모델과 4,000자 이내의 입력을 확인하세요.",
        workspace_call_budget: "이 모델의 입력·출력 예산을 초과했습니다.",
        workspace_record: "첫 항목은 필수입니다. 제목은 120자, 나머지 항목은 각각 4,000자까지 저장할 수 있습니다.",
        workspace_record_conflict: "이미 사용한 기록 ID입니다. 작업실을 다시 열어 확인하세요.",
        workspace_permissions: "작업실의 기록 권한과 모델 호출 기능에 필요한 권한을 확인하세요.",
        workspace_full: "저장 한도에 도달했습니다. 이전 기록을 삭제하고 다시 저장하세요.",
        plugin_permissions: "플러그인 기능과 권한 조합을 확인하세요. 답변 표시는 표시문 읽기, 전용 도구 화면은 초안 추가를 사용합니다.",
        plugin_exists: "같은 ID가 이미 등록되어 있습니다. 교체하려면 기존 등록을 먼저 삭제하세요.",
        plugin_limit: "사용자 플러그인은 최대 16개까지 등록할 수 있습니다.",
        extension_integrity: "배포 파일의 지문이 달라 실행을 막았습니다.",
        extension_args: "확장에 선언된 설정 값과 범위를 확인하세요.",
        extension_settings_changed: "다른 곳에서 설정이나 버전이 바뀌었습니다. 설정을 다시 열어 확인하세요.",
        extension_storage: "확장 설정 파일을 읽거나 저장할 수 없습니다.",
        extension_disabled: "꺼진 확장입니다. 확장 관리에서 사용 상태를 확인하세요.",
        extension_scope: "허용된 도구와 읽을 수 있는 자료 범위를 확인하세요.",
        extension_approval: "실행 승인이 만료됐거나 대상이 바뀌었습니다. 문구와 자료를 다시 확인하세요.",
        extension_connection: "MCP 연결이 바뀌었습니다. 도구를 다시 확인하고 켜세요.",
        extension_consent: "확장 버전과 전달할 문구를 확인하고 다시 승인하세요.",
        extension_selection: "선택한 발췌를 확인하세요. 첨부가 제거되거나 참조가 꺼졌을 수 있습니다.",
        extension_size: "선택한 자료가 큽니다. 발췌 수나 구간을 줄이세요.",
        extension_busy: "이 확장이 실행 중입니다. 잠시 후 다시 시도하세요.",
        extension_runtime: "확장 실행 환경을 확인하세요.",
        extension_output: "확장 결과가 약속한 형식과 달라 표시할 수 없습니다.",
        extension_stopped: "실행이 중지되었습니다. 사용 상태와 실행 환경을 확인하세요.",
      };
      throw new Error(messages[error] ?? workspaceMessages[error] ?? "확장 설정 또는 실행 결과를 읽지 못했습니다.");
    }
    if (path.endsWith("/delete-preview") || (sessionId && method === "DELETE" && path === `/api/sessions/${sessionId}`)) {
      const body = await res.json().catch(() => ({}));
      if (body.error === "delete_busy") throw new Error("응답이나 검토·요약이 끝난 뒤 다시 시도하세요.");
      if (body.error === "delete_changed") throw new Error("대화나 확인 상태가 바뀌었습니다. 삭제 대상을 다시 확인하세요.");
      throw new Error(`대화를 삭제하지 못했습니다 (HTTP ${res.status}).`);
    }
    if (path.endsWith("/title") && res.status === 409) {
      const { title } = await res.json();
      throw new TitleConflict(title);
    }
    if (/^\/api\/(images|videos)(?:\/|$)/.test(path)) {
      const body = await res.json().catch(() => ({}));
      if (body.error === "settings_changed") throw new Error("공급자 연결이 바뀌었습니다. 작업실을 다시 열어 확인하세요.");
      if (body.error === "media_image_unavailable") throw new Error("참조 이미지 원본이나 섹션이 바뀌었습니다. 다시 편집해서 원본을 확인하세요.");
      if (body.error === "skill_changed") throw new Error("작업 절차가 변경되었거나 꺼졌습니다. 다시 열어 주세요.");
      if (body.error === "adoption_changed") throw new Error("채택 상태나 원본, 검토 근거를 확인할 수 없습니다. 채택작을 다시 선택하세요.");
      if (body.error === "invalid_adoption") throw new Error("선택 이유와 남은 일을 각각 1,000자 이내로 확인하세요.");
      if (body.error === "image_reference_changed" || body.error === "video_reference_changed") throw new Error("참조 발췌가 바뀌었습니다. 작업실을 다시 열어 선택하세요.");
      if (body.error === "video_key_required") throw new Error("Gemini 키를 등록하세요.");
      if (body.error === "video_not_running" || body.error === "image_not_running") throw new Error("이미 종료된 작업입니다.");
      if (body.error === "media_retry_changed") throw new Error("원래 대화의 소속이나 생성 설정이 달라져 재실행할 수 없습니다.");
      if (body.error === "image_key_required") throw new Error("OpenAI 키를 등록하세요.");
      if (body.error === "image_busy" || body.error === "video_busy") throw new Error("다른 작업이 진행 중입니다. 완료 후 다시 시도하세요.");
      throw new Error("미디어 작업을 처리하지 못했습니다.");
    }
    if (path === "/api/settings/speech" || path.endsWith("/speech")) {
      const body = await res.json().catch(() => ({}));
      if (body.error === "settings_changed") throw new SettingsConflict();
      if (body.error === "invalid_speech_text") throw new Error("완료된 답변 원문의 구간을 다시 선택하세요.");
      if (body.error === "speech_busy") throw new Error("이 답변의 음성을 생성하고 있습니다. 잠시 후 다시 시도하세요.");
      if (body.error === "speech_key_required") throw new Error("OpenAI 키를 등록하세요.");
      throw new Error("음성 요청을 완료하지 못했습니다. 모델 접근 권한과 연결을 확인하세요.");
    }
    if (path === "/api/settings/embeddings" || path.endsWith("/search-comparison") || path.endsWith("/memory-comparison")) {
      const body = await res.json().catch(() => ({}));
      if (body.error === "settings_changed") throw new SettingsConflict();
      const failure = embeddingFailureMessage(body.error, body.stage);
      if (failure) throw new Error(failure);
      throw new Error(workspaceMessages[body.error] ?? "검색 비교 설정 또는 요청을 확인하세요.");
    }
    if (path.includes("/handoff") || path.startsWith("/api/projects") || path.startsWith("/api/settings/developer-keys") || path.includes("/resume") || path.endsWith("/checkpoint") || path.includes("/checkpoint-source/") || path.endsWith("/review") ||
      (path === "/api/sessions" && value && typeof value === "object" && "projectPresetId" in value)) {
      const body = await res.json().catch(() => ({}));
      if (body.error === "github_auth_invalid" || body.error === "github_cli_login")
        throw new GitHubAuthError(workspaceMessages[body.error]);
      if (body.error === "write_conflict") throw new WriteConflict(workspaceMessages.write_conflict);
      if (body.error === "section_name_changed") throw new TitleConflict(body.name);
      if (body.error === "search_result_changed")
        throw new SearchResultChanged(workspaceMessages.search_result_changed);
      throw new Error(
        workspaceMessages[body.error] ?? `작업공간 요청을 완료하지 못했습니다 (HTTP ${res.status}).`,
      );
    }
    if (path.endsWith("/chat") && res.status === 400) {
      const { error } = await res.json();
      throw new Error(workspaceMessages[error] ?? "보낼 메시지를 확인하세요.");
    }
    if (path.endsWith("/archive") && res.status === 409) {
      const body = await res.json();
      throw new Error(body.error === "archive_streaming" ? "응답이 끝난 뒤 보관 상태를 변경하세요." : "다른 창에서 대화 보관 상태를 변경했습니다.");
    }
    if (path.startsWith("/api/providers/")) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error === "provider_auth" ? workspaceMessages.provider_auth : "목록을 가져오지 못했습니다. 모델 ID를 직접 입력할 수 있습니다.");
    }
    if (path.startsWith("/api/settings/connections/")) {
      if (res.status === 409) throw new SettingsConflict();
      const { error } = await res.json().catch(() => ({}));
      if (error === "key_storage_failed") throw new Error("Windows에서 API 키를 암호화하지 못했습니다. 잠시 후 연결 저장을 다시 눌러 주세요.");
      if (error === "new_endpoint_key") throw new Error("주소가 바뀌었습니다. 새 키를 입력하거나 기존 키 제거를 선택하세요.");
      if (error === "invalid_connection_url") throw new Error("API 기본 주소를 확인하세요. 원격 서버는 HTTPS를 사용하세요.");
      if (error === "invalid_connection") throw new Error("모델 ID와 API 키에 공백이나 허용되지 않는 문자가 있는지 확인하세요.");
      throw new Error("연결 설정을 저장하거나 읽지 못했습니다. 서버의 사용자 계정과 저장 권한을 확인하세요.");
    }
    if (path === "/api/call-logs?usage=1" && res.status === 412)
      throw new CallSelectionChanged("호출 목록이나 월간 사용량이 바뀌어 삭제하지 않았습니다.");
    if (path.startsWith("/api/call-logs/") && res.status === 404) throw new MissingCallLog("이 호출 로그는 더 이상 보관되어 있지 않습니다.");
    if (path === "/api/call-logs/export" && res.status === 409)
      throw new CallSelectionChanged("목록에 있던 호출이 삭제되었거나 보관 한도를 벗어났습니다. 목록을 새로고침한 뒤 다시 내려받으세요.");
    if (path === "/api/settings/presets" && res.status === 409)
      throw new Error("같은 이름의 프리셋이 있습니다. 다른 이름으로 저장하세요.");
    if (res.status === 422 && (await res.clone().json().catch(() => ({}))).error === "workspace_tool_budget")
      throw new Error("작업 폴더 도구에 필요한 예산이 부족합니다. 입력·출력 한도를 확인하세요.");
    if (res.status === 422)
      throw new Error(
        "현재 메시지와 지침이 입력 예산을 넘습니다. 입력·출력 예산을 조정하거나 메시지를 줄여 주세요.",
      );
    if (
      res.status === 409 &&
      (path === "/api/settings/prompt" || path === "/api/settings/response-language" || path.endsWith("/sources") || path === "/api/settings/display-rules")
    )
      throw new SettingsConflict();
    if (path.endsWith("/section") && res.status === 400) throw new Error("연결할 섹션을 다시 선택하세요.");
    if (res.status === 409) {
      const body = await res.json().catch(() => ({}));
      if (body.error === "workspace_read_unavailable") {
        if (body.reason === "folder_required") throw new Error("프로젝트에서 작업 폴더를 연결한 뒤 읽기를 다시 허용하세요.");
        if (body.reason === "section_required") throw new Error("대화를 프로젝트 섹션에 연결한 뒤 작업 폴더 읽기를 허용하세요.");
        if (body.reason === "unsupported_provider") throw new Error("이 연결에서는 작업 폴더 자동 조회를 지원하지 않습니다.");
        throw new Error(workspaceMessages.workspace_read_unavailable);
      }
      if (body.error === "checkpoint_busy") throw new Error(workspaceMessages.checkpoint_busy);
      if (body.error === "session_section_changed") throw new Error("대화 소속이 이미 변경됐습니다. 현재 섹션을 확인하세요.");
      throw new Error("이 대화에서 응답이 진행 중입니다.");
    }
    throw new Error(`요청을 완료하지 못했습니다 (HTTP ${res.status}).`);
  }
  if (method === "PUT" || method === "PATCH" || method === "DELETE" ||
      (method === "POST" && /\/(attach|checkpoint|state-source|approve|presets|resume|connect-folder)$/.test(path))) {
    window.dispatchEvent(new CustomEvent("ags-context-changed", {detail:path}));
  }
  return res;
}

export async function confirmSessionsAbsent(token: string, missing: string[], signal: AbortSignal): Promise<void> {
  for (let i = 0; i < missing.length; i += maxSessionPresenceIds) {
    const ids = missing.slice(i, i + maxSessionPresenceIds);
    const response = await api(token, "/api/sessions/presence", "POST", {ids}, signal);
    const {sessions} = await response.json();
    if (!Array.isArray(sessions) || sessions.length !== ids.length ||
      sessions.some((row, index) => row?.id !== ids[index] || row.exists !== false)) throw new Error();
  }
}

export async function changeSessionSection(token: string, session: Session, sectionId: string | null): Promise<Session> {
  const response = await api(token, `/api/sessions/${session.id}/section`, "PUT", {
    sectionId, previousSectionId: session.sectionId ?? null, sectionRevision: session.sectionRevision,
  });
  return response.json();
}

export async function createSectionChat(token: string, sectionId: string, projectPresetId?: string): Promise<Session> {
  const response = await api(token, "/api/sessions", "POST", { sectionId, projectPresetId });
  return response.json();
}

export async function* chatEvents(res: Response): AsyncGenerator<ChatEvent> {
  if (!res.body) throw new Error("응답 본문이 없습니다.");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = frame.split("\n").find((line) => line.startsWith("data: "));
        if (!data) throw new Error("응답 형식을 읽을 수 없습니다.");
        const event: ChatEvent = JSON.parse(data.slice(6));
        yield event;
        if (event.type !== "delta") return;
        end = buffer.indexOf("\n\n");
      }
    }
    throw new Error("응답 연결이 끊겼습니다.");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
