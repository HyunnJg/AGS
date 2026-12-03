/* @ags-plugin
{
  "id": "user-prefix",
  "name": "답변 머리말",
  "version": "1.0",
  "description": "완료된 답변 앞에 내가 정한 머리말을 붙입니다.",
  "slots": ["display"],
  "permissions": ["reply-display:read"],
  "args": [
    {"key":"prefix","label":"머리말","description":"답변 앞에 보일 문구","type":"string","maxLength":40,"default":"작업 노트"}
  ]
}
*/
function display(text, args) {
  return args.prefix + "\n\n" + text;
}
