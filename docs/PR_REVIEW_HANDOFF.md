# GitHub PR 검토 결과를 같은 섹션에서 이어가기

다음 작업을 이어가는 데 결론만 필요하면 구간 요약 초안에 PR 링크와 결론 한 줄을 적고 승인하세요. 나중에 **어느 커밋에서 어떤 검사가 끝났는지** 다시 확인해야 한다면 조회 결과도 작업 폴더에 보관할 수 있습니다.

## 검토 요청과 결과 파일

1. 승인형 저장으로 연결한 프로젝트의 섹션에서 대화 응답이 끝나면 **구간 요약 → 요약 초안 만들기 → 외부 작업 인계**를 선택하세요.
2. 인계문에 대상과 기대 결과를 적으세요. 예를 들어 “HyunnJg/AGS #105의 리뷰가 현재 커밋을 대상으로 하는지, 보류 의견이 있는지, CI가 끝났는지 확인해 주세요. 결과 파일과 결론 한 줄을 돌려주세요.”라고 요청할 수 있습니다. 검토자에게 파일로 전달하려면 **인계문 Markdown 다운로드**를 눌러 받은 `.md` 파일을 건네세요. 대화 입력창에 붙여넣으려면 **인계문 복사**를 사용하세요.
3. 검토자는 PR에서 의견 본문과 검토 대상 커밋을 확인합니다. GitHub CLI를 사용한다면 아래 PowerShell 예시로 확인 시점의 PR 상태와 GitHub 검사를 Markdown에 저장할 수 있습니다. **AGS에 연결한 작업 폴더**에서 실행하고 저장소와 PR 번호를 인계문에 맞게 바꾸세요.

```powershell
$repo = 'HyunnJg/AGS'
$pr = 105
$template = @'
# PR {{.number}}
{{.url}}

PR state: {{.state}}
Head: {{.headRefOid}}

## Checks
{{range .statusCheckRollup}}{{if .name}}- {{.name}}: {{.status}} {{.conclusion}}
{{else}}- {{.context}}: {{.state}}
{{end}}{{else}}- No checks reported
{{end}}
'@
$report = gh pr view $pr --repo $repo --json number,url,state,headRefOid,statusCheckRollup --template $template
if ($LASTEXITCODE -ne 0) { throw 'PR 조회에 실패했습니다. 저장소, PR 번호와 GitHub 로그인 상태를 확인하세요.' }
$file = 'pr-{0}-{1}.md' -f $pr, (Get-Date -Format 'yyyyMMdd-HHmmss')
New-Item -ItemType File -Path $file -Value ($report -join "`n") -ErrorAction Stop
```

## 섹션 재개

**프로젝트 · 파일 → 폴더 목록 새로고침**에서 결과 파일을 열고 커밋과 각 검사 결과를 읽으세요. 리뷰에서 지목한 커밋이 다르거나 검사가 진행 중이면 무엇을 다시 확인해야 하는지 결론에 적으세요. 조회에 실패했다면 예전 결과 파일을 재사용하지 말고 실패 이유를 남기세요.

결과 파일을 연 상태에서 **상대 경로 복사**를 누르세요. 원래 대화의 **구간 요약 초안**에 복사한 경로를 붙여 넣고, 검토 의견 링크와 채택한 결론을 적어 **승인하고 요약 저장**을 누르세요. 같은 섹션의 **섹션에서 새 대화**를 열면 승인한 요약을 이어받습니다. 파일의 검사 결과는 조회 당시 기록이므로 이후 커밋의 상태는 PR에서 확인하세요.

몇 차례 반복한 뒤 결론만 남겼을 때 PR을 다시 열어야 했는지, 파일까지 남길 때 파일명·경로를 옮기는 일이 얼마나 반복됐는지 비교하면 팀에 맞는 방식을 고를 수 있습니다.
