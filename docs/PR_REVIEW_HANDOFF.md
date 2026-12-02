# GitHub PR 검토 결과를 같은 섹션에서 이어가기

다음 작업을 이어가는 데 결론만 필요하면 구간 요약 초안에 PR 링크와 결론 한 줄을 적고 승인하세요. 나중에 **어느 커밋에서 어떤 검사가 끝났는지** 다시 확인해야 한다면 조회 결과도 작업 폴더에 보관할 수 있습니다.

## 검토 요청과 결과 파일

1. 승인형 저장으로 연결한 프로젝트의 섹션에서 대화 응답이 끝나면 **구간 요약 → 요약 초안 만들기 → 외부 작업 인계**를 선택하세요.
2. 인계문에 대상과 기대 결과를 적으세요. 예를 들어 “HyunnJg/AGS #105의 리뷰가 현재 커밋을 대상으로 하는지, 보류 의견이 있는지, CI가 끝났는지 확인해 주세요. 결과 파일과 결론 한 줄을 돌려주세요.”라고 요청할 수 있습니다. 검토자에게 파일로 전달하려면 **인계문 Markdown 다운로드**를 눌러 받은 `.md` 파일을 건네세요. 대화 입력창에 붙여넣으려면 **인계문 복사**를 사용하세요.
3. 검토자는 PR에서 의견 본문과 검토 대상 커밋을 확인합니다. 아래 PowerShell 예시는 GitHub CLI로 PR 상태, 검사 결과, PR 대화 댓글과 제출된 리뷰의 원문 링크를 Markdown에 저장합니다. **AGS에 연결한 작업 폴더**에서 실행하고 저장소와 PR 번호를 인계문에 맞게 바꾸세요.

```powershell
$repo = 'HyunnJg/AGS'
$pr = 105
$template = @'
# PR {{.number}}
{{.url}}

PR state: {{.state}}
Head: {{.headRefOid}}

## Checks
{{range .statusCheckRollup}}{{if .name}}- {{.name}}: {{.status}} {{.conclusion}}{{with .detailsUrl}} · {{.}}{{end}}
{{else}}- {{.context}}: {{.state}}{{with .targetUrl}} · {{.}}{{end}}
{{end}}{{else}}- No checks reported
{{end}}
'@
$report = gh pr view $pr --repo $repo --json number,url,state,headRefOid,statusCheckRollup --template $template
if ($LASTEXITCODE -ne 0) { throw 'PR 조회에 실패했습니다. 저장소, PR 번호와 GitHub 로그인 상태를 확인하세요.' }
$comments = gh api --paginate "repos/$repo/issues/$pr/comments?per_page=100" --template '{{range .}}- {{.created_at}} · {{.html_url}}{{println}}{{end}}'
if ($LASTEXITCODE -ne 0) { throw 'PR 대화 댓글을 조회하지 못했습니다.' }
$reviews = gh api --paginate "repos/$repo/pulls/$pr/reviews?per_page=100" --template '{{range .}}{{if .submitted_at}}- {{.submitted_at}} · {{.state}}{{with .commit_id}} · {{.}}{{end}} · {{.html_url}}{{println}}{{end}}{{end}}'
if ($LASTEXITCODE -ne 0) { throw '제출된 리뷰를 조회하지 못했습니다.' }
$report = @(
    $report
    ''
    '## PR 대화 댓글'
    if ($comments) { $comments } else { '조회된 댓글 없음' }
    ''
    '## 제출된 리뷰'
    if ($reviews) { $reviews } else { '조회된 리뷰 없음' }
)
$file = 'pr-{0}-{1}.md' -f $pr, (Get-Date -Format 'yyyyMMdd-HHmmss')
New-Item -ItemType File -Path $file -Value ($report -join "`n") -ErrorAction Stop
```

## 섹션 재개

**프로젝트 · 파일 → 폴더 목록 새로고침**에서 결과 파일을 열고 커밋과 각 검사 결과를 읽으세요. 리뷰에서 지목한 커밋이 다르거나 검사가 진행 중이면 무엇을 다시 확인해야 하는지 결론에 적으세요. 조회에 실패했다면 예전 결과 파일을 재사용하지 말고 실패 이유를 남기세요.

같은 이름의 검사가 여러 번 표시되면 각 줄 끝의 URL로 해당 실행을 확인하세요. 예를 들어 브랜치에 올린 커밋과 PR에서 모두 Windows 검사를 실행하면 둘 다 `verify (windows-latest)`로 표시될 수 있습니다. 검사 서비스가 상세 URL을 제공한 항목에만 주소가 기록됩니다.

Gemini 의견이 **PR 대화 댓글**에 올라왔다면 링크를 열어 본문에 명시된 커밋을 결과 파일의 `Head`와 대조하세요. GitHub의 **제출된 리뷰**에는 제출 시각, 리뷰 상태, GitHub가 기록한 대상 커밋이 함께 표시됩니다. 두 목록에서 검토자가 남긴 변경 요청과 그 뒤의 답변을 읽고 결론에 사용할 링크를 고르세요.

결과 파일을 연 상태에서 **상대 경로 복사**를 누르세요. 원래 대화의 **구간 요약 초안**에 복사한 경로를 붙여 넣고, 검토 의견 링크와 채택한 결론을 적어 **승인하고 요약 저장**을 누르세요. 같은 섹션의 **섹션에서 새 대화**를 열면 승인한 요약을 이어받습니다. 파일의 검사 결과는 조회 당시 기록이므로 이후 커밋의 상태는 PR에서 확인하세요.

### 실제 인계에서 확인한 범위

[PR #115](https://github.com/HyunnJg/AGS/pull/115)의 `c5eb1fe`를 대상으로 AGS에서 인계문을 내려받고, GitHub CLI로 검사 결과 파일을 만들었습니다. 네 검사 모두 성공했습니다. 그중 이름이 같은 Windows 검사 두 건도 결과 파일에서 각각의 로그로 이어졌습니다. [브랜치 검사](https://github.com/HyunnJg/AGS/actions/runs/46677080755/job/142747798465) · [PR 검사](https://github.com/HyunnJg/AGS/actions/runs/46677158440/job/142748085104)

AGS에서 결과 파일을 다시 열고 상대 경로·검토 의견 링크·결론을 요약으로 승인했습니다. 같은 섹션의 새 대화에서 이전 턴을 제외한 전송 미리보기에도 이 세 항목이 들어왔습니다. 결론을 이어갈 때는 승인한 요약만으로 충분했고, 개별 검사 로그를 찾을 때는 요약에 적힌 결과 파일을 사용했습니다.

#120에서는 Gemini 의견이 PR 대화 댓글 한 건으로 등록됐습니다. 위 명령으로 만든 결과 파일을 AGS에서 열어 댓글 원문 링크, `b3c32dc` 커밋과 검사 링크 네 개를 확인했습니다. 제출된 리뷰는 0건이었습니다. 정식 리뷰가 있는 GitHub CLI 프로젝트의 PR에서도 명령을 실행해 결과 파일의 리뷰 링크와 대상 커밋 `0a8c297`을 GitHub 기록과 대조했습니다. [AGS #120 댓글](https://github.com/HyunnJg/AGS/pull/120#issuecomment-7335880933) · [GitHub CLI #15205 리뷰](https://github.com/cli/cli/pull/15205#pullrequestreview-6133382309)
