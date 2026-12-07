/* @ags-plugin
{
  "id": "user-prompt-helper",
  "name": "프롬프트 도우미",
  "version": "1.0",
  "description": "주제를 입력하면 검토에 쓸 질문을 만들어 대화 초안에 추가합니다.",
  "slots": ["panel"],
  "permissions": ["draft:insert"],
  "args": [{"key":"focus","label":"검토 관점","description":"질문에 포함할 검토 관점입니다.","type":"string","default":"근거와 남은 과제","maxLength":80}]
}
*/
function panel(input, args) {
  return input.trim() + "\n\n위 주제를 검토하고 " + args.focus + "를 정리해 주세요.";
}
