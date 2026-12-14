export function pullRequest(url:string) {
  const match = /^https:\/\/github\.com\/([a-z0-9][\w-]{0,38}\/[\w.-]{1,100})\/pull\/([1-9]\d{0,9})\/?$/i.exec(url);
  if (match?.[1] && match[2] && !/\/\.{1,2}$/.test(match[1])) return {repo:match[1],number:match[2]};
}

export const verdicts = {no_findings:"지적 사항 없음",changes_requested:"수정 권고",inconclusive:"판단 보류"};
export const prStates = {
  connecting:"Codex 연결 중", reviewing:"변경분 검토 중", writing:"검토 의견 작성 중",
  stopping:"중단 요청 중", checking:"검토 결과 확인 중",
  completed:"검토 완료", interrupted:"중단됨", failed:"검토 실패", unknown:"결과 미확인", changed:"대상 변경됨",
};
export type PrState = keyof typeof prStates;
export type PrResult = {head:string;verdict:keyof typeof verdicts;summary:string;findings:string[];limitations:string};
export type PrTarget = {url:string;base:string;head:string;digest:string;version:string};
export type PrPreview = PrTarget & {ticket:string;diff:string};
export const prScopeLabels={
  command:"명령 실행",terminal:"터미널 입력",fileChange:"파일 변경",
  network:"네트워크 접근",read:"파일 읽기",write:"파일 쓰기",
};
export type PrApproval={id:string;number:number;scopes:(keyof typeof prScopeLabels)[]};
export type PrTask = PrTarget & {
  taskId:string; attemptNumber:number;
  id:string; section:string; label:string; project:string; link:string; session:string|null; created:number; status:PrState;
  requestCount?:number;
};
export type PrRemote = "active"|"idle"|"unavailable";
export type PrRecord = PrTask & {result?:PrResult;requests?:PrApproval[];remote?:PrRemote|"unchecked"};

export function canInterrupt(status:PrState) {
  return status==="connecting" || status==="reviewing" || status==="writing";
}
export function reviewing(status:PrState) {
  return canInterrupt(status) || status==="stopping" || status==="checking";
}
