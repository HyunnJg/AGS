# 로컬 채팅 HTTP 계약

서버는 IPv4 loopback에 바인딩한다. 클라이언트는 서버와 같은 포트의 `127.0.0.1` 또는 `localhost`를 사용한다. 작업실 관리와 대화 API는 `Authorization: Bearer <AGS_LOCAL_TOKEN>`으로 인증한다. 권장 토큰은 난수 32바이트의 16진수 문자열이다. 서버는 환경 변수로 받은 토큰을 시작 시 검사한다. 외부 앱용 발췌 읽기 API는 사용자가 발급한 개발자 키로 인증한다.

브라우저 요청에 Origin이 있으면 요청의 HTTP 스킴·호스트·포트가 정확히 일치해야 한다. CLI처럼 Origin이 없는 요청은 유효한 토큰과 로컬 Host로 인증한다. 작업실은 Vite 빌드 후 Node 서버의 같은 포트에서 열며 브라우저가 상대 경로로 API를 호출한다. Host의 도메인은 대소문자를 구분하지 않는다.

## 외부 앱용 개발자 API

**이 대화 설정 → 외부 앱 공유**에서 공유할 발췌를 선택하고 읽기를 승인하면 앱 전용 키가 한 번 표시된다. 요청 주소는 **외부 앱 연결 방법**에서 확인한다. **설정 → 기능·확장 → 개발자 API**에서 발급한 키의 읽기 범위를 확인하거나 키를 회수할 수 있다. 같은 PC의 앱은 `GET /api/developer/v1/excerpts`에 `Authorization: Bearer <개발자 키>`를 보내면 된다. 응답은 다음과 같은 JSON이다.

```json
{"excerpts":[{"id":"example-excerpt-id","text":"개막은 일요일로 확정했다."}]}
```

키마다 한 대화에서 선택한 첨부 당시의 저장본만 읽는다. 각 항목은 발췌 ID와 본문으로 구성된다. 첨부를 제거한 다음 같은 줄을 다시 첨부하면 새로운 ID로 관리한다. 지식 참조를 끄면 해당 지식 발췌를 응답에서 제외한다. 사용 가능한 발췌가 모두 빠지면 빈 배열을 반환한다.

작업실 로컬 토큰으로 사용하는 키 관리 경로는 다음과 같다.

| 요청 | 결과 |
|---|---|
| GET /api/settings/developer-keys | 앱 이름, 발급 시각, 대화 이름과 현재 읽기 범위 |
| POST /api/settings/developer-keys | `{name,session,ids,approved:true}`로 현재 대화의 활성 발췌 1~8개를 승인한다. 201 응답의 `{id,secret}`에 키 원문이 한 번 들어 있다. |
| DELETE /api/settings/developer-keys/{id} | 키를 즉시 회수한다. 회수한 키로 요청하면 401이다. |

개발자 키의 검증용 SHA-256과 허용한 발췌 ID를 로컬 DB에 저장한다. 서버를 재시작하면 키를 계속 쓸 수 있다. 작업실 백업을 새로 복원하면 키를 다시 발급해야 한다. 대화를 삭제하면 연결된 키도 회수된다.

## 문서형 작업 절차

로컬 인증을 사용하는 `/api/settings/skills` 아래의 요청이다. `source`는 사용자가 직접 선택한 UTF-8 문서 한 개다. 파일 경로는 받지 않는다. 동봉 예제는 서버가 고정된 파일을 읽는다.

| 요청 | 본문과 동작 |
| --- | --- |
| `GET /api/settings/skills` | 설정 목록이다. `?enabled=1`이면 명령 검색에 쓸 켜진 절차만 반환한다. 항목은 `{id,enabled,name,title,description,origin,digest}`이며 원문과 단계는 제외한다. |
| `POST /preview` | `{file:"SKILL.md",source}` 또는 `{example:true}`를 받는다. `{name,title,description,origin,digest,steps}`를 반환한다. 출처는 `local` 또는 `example`이며 지문은 UTF-8 원문 바이트의 SHA-256이다. 단계 항목은 `{title,input,output,permission,destination?}`이다. |
| `POST /api/settings/skills` | 미리보기 본문에 `reviewed:true,digest`를 더한다. 다시 읽은 원문과 지문이 맞으면 꺼진 상태로 설치하고 201과 설정 목록을 반환한다. 이름 중복과 32개 한도 초과는 409다. |
| `GET /{id}` | 켜져 있는 현재 ID만 미리보기와 같은 형태로 반환한다. 비활성화·삭제·이전 ID는 409다. |
| `PUT /{id}` | `{enabled:boolean}`으로 사용 상태와 ID를 갱신하고 설정 목록을 반환한다. |
| `DELETE /{id}` | `{confirmed:true}`일 때 해당 설치만 삭제하고 설정 목록을 반환한다. |
| `GET /api/settings/skills?enabled=1&session={session}` | 현재 대화가 속한 섹션에서 저장한 위치가 있으면 해당 소개에 `resumeStep`을 더한다. 미소속이면 해당 대화만 조회한다. 단계 본문과 다른 위치는 제외한다. |
| `GET /{id}?session={session}` | 활성 절차와 현재 범위의 `resumeStep`을 반환한다. 저장 위치가 없으면 이 필드를 생략한다. |
| `PUT /{id}/position` | `{session,sectionId,digest,previous,step}`을 받는다. 이전 위치와 새 위치는 0부터 시작하는 단계 번호이며 위치가 없으면 null이다. 성공하면 `{resumeStep}`, 지우면 `{}`다. |

위치 저장 요청에서 `session`은 현재 대화 UUID, `sectionId`는 해당 섹션 UUID 또는 미소속을 뜻하는 null이다. 서버는 저장 직전에 실제 소속, 활성 설치 ID, 문서 지문과 이전 위치를 대조한다. 다른 탭에서 위치를 바꾸거나 대화를 옮긴 경우 409를 반환한다. 없는 단계 번호나 추가 필드는 400이다. 저장된 위치는 절차를 끄거나 삭제할 때 지운다.

[예제](../examples/skills/exhibition-promo/SKILL.md)와 같은 제한된 문서 형식만 허용한다. 16 KiB 이하의 UTF-8로 작성한다. 첫 `---`와 다음 `---` 사이에 `name`과 `description`을 각 한 줄로 쓴다. 이름은 소문자 영숫자 단어를 하이픈으로 잇고 64자 이내로 제한한다. 설명은 한 줄의 일반 텍스트로 1,024자 이내다. 본문은 제목 하나와 서로 다른 이름의 1~20개 단계로 구성한다. 제목은 100자, 단계마다 입력 400자, 결과 400자, 권한 240자 이내다. 추가 선언·파일 경로 인자·잘못된 문서 구조는 400이다. 권한은 화면 안내 문구로만 표시한다.

단계별로 `- **권한**` 다음에 `- **화면** image`, `- **화면** video`, `- **화면** review`, `- **화면** record` 중 한 줄을 넣을 수 있다. `destination`은 각각 `image`, `video`, `review`, `record`다. 생략하면 해당 필드가 없다. 중복 선언, URL, 경로, 인자가 붙은 값은 400이다. 클라이언트는 화면을 열기 직전에 `GET /{id}`로 활성 상태를 다시 확인하고 지문과 선택한 단계의 대상이 일치할 때만 이동한다. `record`는 채택한 미디어 결과를 고르는 화면을 열며 대화 발췌를 받지 않는다.

발췌 선택에는 현재 대화의 `GET /api/sessions/{id}/references`를 사용한다. 이동할 때 같은 목록에서 선택한 ID가 모두 남아 있고 `paused`가 거짓인지 확인한다. 작업 절차 API로는 발췌를 보내지 않는다. 사용자가 대상 화면에서 전송을 승인하면 기존 미디어 요청의 `references` 또는 검토 요청의 `referenceIds`로 최종 선택을 전달한다.

서버는 비공개 상태 폴더의 `document-skills.json`에 `{version:1,items:[{id,enabled,origin,digest,source}]}`로 보관한다. 저장 전 전체 문서를 검증하고 임시 파일에서 교체한다. 읽을 때 구조나 지문이 다르면 목록을 덮어쓰지 않고 503으로 중단한다.

## 동봉 확장과 전역 설정

### 작업 인수인계 노트

작업실 로컬 토큰과 동봉 확장 `handoff`의 활성 승인이 필요하다. `AGS` 실행 방식은 작업실에 포함된 전용 편집 화면을 연다.

| 요청 | 입력과 결과 |
|---|---|
| `GET /api/sessions/{id}/handoff` | 대화별 `{revision,items}`. 첫 노트는 버전 0과 빈 배열이다. |
| `PUT /api/sessions/{id}/handoff` | 읽은 `revision`과 편집한 `items`를 보내면 다음 버전이 돌아온다. 항목은 `{id,kind,text,source}`이며 분류는 결정·근거·남은 일이다. 최대 24개, 항목당 8,000자다. 답변 출처는 `{type:"reply",id:turnId}`, 요약 출처는 기억 검색 응답의 `{type:"summary",id,scope}`다. |
| `POST /api/sessions/{id}/handoff/transfer` | 저장한 버전과 선택한 항목의 `ids`를 보낸다. 출처가 유효하면 분류와 편집 문구만 담은 `{text}`를 반환한다. 전달 범위를 확인한 뒤 클라이언트가 기존 요청 작성 화면에 넣는다. |

모든 쓰기는 버전을 비교한다. 다른 창의 저장은 409, 비활성 확장 접근은 403이다. 요약의 등록 폴더·섹션·기억 참조와 파일 버전을 다시 확인한다. 노트는 작업실 DB와 백업에 들어가며 원래 대화를 삭제하면 함께 지워진다.

### 작업실 패키지

[조사 노트 예제](../examples/extensions/research-notes.ags.json)처럼 UTF-8 `.ags.json` 한 파일(최대 32 KiB)에 `format: 1`, `id`, `name`, `version`, `description`, `slots: ["workspace"]`, `permissions: ["plugin-storage:readwrite"]`, `fields`를 선언한다. ID는 기존 사용자 JS와 같은 `user-` 네임스페이스를 쓴다. `fields`는 1~8개의 `{key,label}`로, key는 소문자로 시작하는 32자 이내의 영숫자이며 중복을 허용하지 않는다. 첫 항목은 목록 제목(필수, 120자), 나머지는 줄바꿈 가능한 본문(각 4,000자)이다. AGS가 메뉴와 폼을 렌더링한다. 패키지에는 실행 코드가 필요 없다.

미리보기·등록·켜기·끄기·삭제는 아래 사용자 JS 관리 API를 공유한다. 활성 카탈로그 항목의 `workspaceRecords`는 해당 패키지 전용 기록 URL이다. 호스트 UI는 로컬 인증 헤더와 이 URL로 접근하며 서버는 요청마다 설치 파일 지문, 승인, 슬롯과 티켓을 확인한다. 끄기·삭제·재시작으로 이전 URL이 만료된다.

| 요청 | 본문 | 응답 |
| --- | --- | --- |
| GET workspaceRecords | 없음 | 최근 저장순 기록 배열 |
| PUT workspaceRecords | `{id: UUID, values: {필드키: 문자열, ...}}` | 저장 후 목록. 같은 ID·내용을 재시도해도 한 번만 저장한다. 다른 내용이면 409. |
| DELETE workspaceRecords | `{id: UUID}` | 해당 기록을 지운 목록 |

작업실당 100건·직렬화된 JSON 1 MiB까지 보관한다. 비활성화·서버 재시작 후에도 같은 설치의 기록은 보존되고, 제거하면 해당 작업실의 로컬 기록도 지워진다. 작업실 백업 명령의 내보내기 대상에는 포함되지 않는다.

#### 작업실 바로가기

`workspace` 패키지는 최상위 선택 항목 `shortcut`으로 표시 기본값을 제안할 수 있다. 예를 들어 모델 비교 작업실은 다음 값을 선언한다.

```json
{ "shortcut": { "placement": "both", "label": "모델 비교", "order": 10 } }
```

| 필드 | 허용 값 |
| --- | --- |
| `placement` | `hidden` 왼쪽 목록만, `composer` ＋ 메뉴에도 표시, `rail` 오른쪽에도 표시, `both` 양쪽에 표시 |
| `label` | 공백만으로 구성되지 않은 1~64자. 제어 문자, 서식 문자, 줄·문단 구분자는 제외한다. |
| `order` | 0~99 정수. 작은 값부터 정렬하고 동률이면 표시 이름, 패키지 ID 순으로 정렬한다. |

선언할 경우 세 필드가 모두 필요하며 주소·코드 등 다른 필드는 허용하지 않는다. 생략하면 `hidden`, 작업실 이름, 50이 기본값이다. 호스트가 세 값을 `args`로 제공한다. 변경은 기존 `PUT /api/settings/extensions/{id}/args`에 `{digest,revision,values:{placement,label,order}}`를 보낸다. 권한과 활성 상태는 바뀌지 않는다. 이전 버전에서 저장한 빈 설정은 기본값을 사용한다.

화면은 사용 가능하고 승인된 작업실의 `workspaceRecords`가 있을 때만 해당 위치에 바로가기를 표시한다. 메뉴를 펼칠 때는 기록이나 모델 목록을 요청하지 않는다. 작업실을 열면 기존의 패키지 전용 경로를 사용한다.

#### 등록 모델 호출

[질문 검토 노트 예제](../examples/extensions/question-check.ags.json)는 기록 권한에 `models:invoke`를 추가하고 `modelCall: {inputField, outputField}`로 서로 다른 두 필드를 지정한다. 결과를 받을 필드는 본문 항목이어야 한다. 활성 카탈로그의 `workspaceModels`는 이 권한을 승인한 작업실의 인증된 호스트 UI에서 사용한다.

| 요청 | 본문 | 응답 |
| --- | --- | --- |
| GET workspaceModels | 없음 | 사용 가능한 연결의 기본·등록 모델과 로컬 mock. 각 항목은 `{provider,model}`이다. |
| POST workspaceModels/preview | `{target:{provider,model},input}` | `{approval,target,input,destination}`. 입력은 공백만으로 구성할 수 없으며 최대 4,000자다. 사용자 지정 연결이면 목적지 origin을 함께 표시한다. |
| POST workspaceModels/invoke | `{approved:true,approval}` | 성공 시 `{ok:true,answer,limited}`, 호출 중 실패 시 `{ok:false,error}`. 로그 기록이 켜져 있으면 해당 호출의 `logId`를 포함한다. |

목록 조회와 미리보기는 로컬에서 처리한다. 서버는 해당 작업실의 2분짜리 일회용 승인을 소비하고 등록 모델·연결 버전·목적지를 재확인한 뒤 표시한 입력을 사용자 메시지로 보낸다. 만료·재사용·대상 변경은 409다. 호출 시 입력이나 모델을 다시 지정하면 400이다. 출력 요청 한도는 1,024토큰이다. 사용자가 결과 반영과 기록 저장을 각각 선택한다.

취소할 때는 같은 `invoke` 경로에 동일한 승인 ID와 `approved:false`를 보낸다. 서버는 호출 없이 승인을 폐기하고 `{cancelled:true}`를 반환한다. 비교도 두 ID를 함께 보낸다. 취소 요청이 도달하지 못한 미리보기는 기한이 지나면 만료된다. 전송 중 작업실을 닫으면 응답 수신을 중단한다. 이미 공급자에 도착한 입력과 비용은 취소를 보장할 수 없다.

#### 두 모델의 결과를 한 기록으로 보관

작업실은 `modelCall.targetCount: 2`를 선언해 같은 입력에 대한 결과 두 개를 나란히 표시할 수 있다. 이 옵션을 생략하면 단일 호출 계약을 사용한다. [설치형 모델 비교 작업실](../examples/extensions/model-comparison.ags.json)에서 제목·질문·채택한 답변·선택 이유의 필드 이름은 패키지가 정한다.

비교 작업실은 `POST workspaceModels/preview`에 `{targets:[모델1,모델2],input}`을 한 번 보낸다. 서로 다른 두 등록 모델을 지정하며 응답은 선택 순서대로 단일 미리보기 두 개를 담은 배열이다. 기존에 두 번 나눠 요청하던 클라이언트도 이 형식으로 전환해야 한다.

사용자가 두 모델과 공통 질문을 확인하면 `POST workspaceModels/invoke`에 `{approved:true,approvals:[승인1,승인2]}`를 보낸다. 한 미리보기의 순서 그대로만 승인할 수 있다. 단독 호출·다른 미리보기와의 조합·순서 변경은 허용하지 않는다. 두 모델 중 하나라도 현재 알려진 컨텍스트 한도에 입력과 출력 예산이 들어가지 않으면 422 `workspace_call_budget`을 반환하고 양쪽 모두 호출하지 않는다. 검사를 통과하면 같은 중단 신호 아래 각 모델을 한 번씩 호출한다. 응답은 요청 순서대로 두 호출 결과를 담은 배열이다. 전송 후 한쪽에서 발생한 공급자 오류는 해당 모델의 결과에 담긴다.

이 모드의 기록은 기존 `id`, `values`와 함께 `comparison: {outcomes:[{target,result},{target,result}], selected}`를 보관한다. `selected`는 성공한 결과의 인덱스(0 또는 1) 또는 미채택을 뜻하는 `null`이다. 출력 필드는 채택한 답변 원문(최대 16,000자) 또는 미채택 시 빈 문자열이어야 한다. 저장한 기록에서는 두 결과와 선택 이유를 다시 읽고, 채택 결정을 보존하면서 초안에 전달할 답변을 따로 고를 수 있다.

#### 채택한 답변을 대화 초안에 추가

모델 호출 작업실은 기존 `draft:insert` 권한을 선택적으로 선언할 수 있다. 호스트는 등록 미리보기에 권한을 표시하고 사용자가 켜야 적용한다. 이전 버전으로 설치한 작업실의 권한은 설치 당시 선언을 따른다.

호스트는 편집 중인 값 또는 저장된 기록의 `modelCall.outputField`에서 사용자가 채택한 답변을 가져온다. 현재 대화가 있고 응답 생성이 끝나면 대상 대화와 전체 문구를 미리 볼 수 있다. 사용자가 확인하면 호스트가 인증된 `GET /api/settings/extensions`로 활성 작업실 티켓과 `draft:insert` 권한을 다시 확인한다. 통과하면 기존 초안 뒤에 빈 줄 하나를 두고 문구를 추가한다. 빈 초안에는 문구만 들어간다. 삽입은 브라우저 안에서 이루어지며 대화 전송과 작업실 기록 저장은 각각 사용자가 선택한다.

### 사용자 JS 등록

아래 관리 요청은 작업실 로컬 토큰을 사용한다. 등록 대상은 UTF-8 단일 JS 파일(최대 32 KiB)이다. 첫 주석 `/* @ags-plugin { ... } */`에 `user-`로 시작하는 ID, 이름, 설명, 버전, 슬롯, 권한과 `args`를 선언한다. 한 파일은 슬롯과 권한을 하나씩 선언한다. 지원 조합은 `display` + `reply-display:read`, `panel` + `draft:insert`다. 전역 설정은 동봉 확장과 같은 네 가지 자료형을 사용한다. [단일 파일 예제](../examples/extensions/user-prefix.js)

| 요청 | 입력과 결과 |
|---|---|
| `POST /api/settings/plugins/preview` | `{source}`를 데이터로 읽어 `{manifest,digest}`를 반환한다. 등록·실행 전 단계다. 지문은 BOM을 제거하고 CRLF를 LF로 정규화한 파일 전체를 기준으로 한다. |
| `POST /api/settings/plugins` | `{source,digest,reviewed:true}`를 다시 검증해 꺼진 상태로 저장한다. 201 응답은 확장 목록이다. 같은 ID를 다시 등록하거나 등록 한도 16개를 넘기면 409다. |
| `DELETE /api/settings/plugins/{id}` | 현재 `{digest}`를 보내면 해당 등록 사본·설정·실행 승인을 삭제하고 갱신된 목록을 반환한다. 다시 등록하면 기본 설정과 꺼진 상태에서 시작한다. |

순차 처리 패키지의 예시는 `examples/extensions/review-workflow.ags.json`에 있다.
형식 1의 `slots: ["workflow"]` 패키지는 미리보기에서 순서대로 1~4개의 단계를 반환한다.
첫 단계의 `input`은 예약어 `input`이고 이후에는 바로 앞 단계의 고유 ID를 가리킨다.
`trim-text`는 앞뒤 공백을 정리하고 `model-call` 한 단계는 최대 한 번의 모델 호출을 뜻한다.
`timeoutSeconds`는 전체 실행에 대한 1~120초 정수다.
권한은 `input:read`와 모델 단계가 있을 때의 `models:invoke`로 한정한다.
모델 단계에는 선택적으로 한 줄짜리 `instruction`(1~320자)을 선언한다. 지시문이 있으면 지시문, 빈 줄, 단계 입력을 하나의 사용자 메시지로 보낸다.
등록·활성 승인 이후 확장 목록의 `workflowPath`에서 아래 요청을 사용한다. 비활성화, 삭제, 서버 재시작 시 이전 주소는 만료된다.

| 요청 | 계약 |
|---|---|
| `GET {workflowPath}` | 등록된 모델 목록과 현재 실행 상태 `{models,run}`. 실행 내역이 없으면 `run:null`. |
| `GET /api/tasks/approvals` | 지금 전송 승인을 기다리는 순차 처리 단계 목록. 각 항목은 `{title,workflowPath,runId,stepId,index,stepCount}`이며 `index`는 0부터 센다. 현재 실행 메모리에서 조회하며 전송 문구는 포함하지 않는다. 단계 열기는 기존 `GET {workflowPath}`, 실제 승인은 아래 `invoke`를 사용한다. |
| `GET /api/tasks` | 작업실의 `{approvals,reviews,recoveries}`. `approvals`는 위와 같은 목록이다. `reviews`는 도착 후 확인 대기 중인 독립 검토이며 요청 ID `id`, 요청 대화 ID `requester`, 대화 이름 `sessionTitle`, 요청 첫 줄의 최대 48자 `title`을 반환한다. `recoveries`는 현재 승인된 순차 처리의 복원 가능한 이력을 최근 갱신순으로 반환한다. 항목은 승인 목록과 같은 필드에 `status` (`failed | paused | interrupted`)와 `updated` (Unix 밀리초)를 더한다. 단계 문구와 목적지는 `GET {workflowPath}/history/{runId}`로 열고, `POST {workflowPath}/restore`로 새 승인 대기 실행을 만든다. 실제 전송에는 새 실행 ID로 별도 `invoke` 승인이 필요하다. |
| `GET /api/tasks?include=media` | 확장 목록의 `workflowResults`에는 현재 승인된 동일 지문 플러그인의 완료 시도를 최근순 최대 5건 반환한다. 승인 목록 필드에 `status:"completed"`와 `updated` (Unix 밀리초)를 더한다. `index`와 `stepId`는 마지막으로 완료된 모델 호출을 가리키고 `stepCount`에는 후속 로컬 단계도 포함된다. 모델 호출 기록이 없는 시도는 제외한다. 본문과 호출 내역은 `GET {workflowPath}/history/{runId}`로 따로 읽는다. 배지용 `GET /api/tasks`에서는 이 목록을 생략한다. |
| `POST {workflowPath}/start` | `{approved:true,input,target?}`. 최대 4,000자 입력으로 시작한다. 모델 단계가 있으면 등록된 대상이 필요하다. 로컬 단계를 처리한 뒤 다음 모델 호출 직전 멈춰 실제 전송 문구와 대상을 반환한다. |
| `POST {workflowPath}/invoke` | `{approved:true,run,step}`. 현재 실행 ID와 승인 대기 중인 단계 ID가 일치할 때 한 번만 전송한다. 실행과 재개 모두 추가 필드는 400이다. 서버가 보관한 입력·모델을 사용하며 승인 기록 저장 중 기한이 지나면 전송 없이 `timeout`으로 끝난다. 연결이 바뀌거나 중복 승인하면 409다. |
| `POST {workflowPath}/resume` | `{approved:true,run,step}`. 실패 후 2분 안에 실패한 실행·단계 ID를 지정한다. 기존 모델과 연결 버전·목적지를 다시 확인하고 서버에 남은 실제 전송 문구를 한 번 호출한다. 새 시도는 새 실행 ID와 전체 시간 한도를 받는다. 후속 모델 단계는 각각 승인을 기다린다. 오래된 ID, 다른 단계, 만료·중단된 실행은 409다. |
| `GET {workflowPath}/history` | 현재 패키지 지문에 속한 최근 100회 시도 목록. 최신순으로 `{id,taskId,parent,started,updated,status,index}`를 반환한다. 이전의 문구 발췌 `excerpt`는 목록에서 제외한다. |
| `GET {workflowPath}/history/{id}` | `{run,canRestore,trace?}`. 해당 시도의 단계 문구 또는 완료 결과와 승인한 모델 호출을 확인한다. |
| `POST {workflowPath}/restore` | `{approved:true,run}`. 실패 또는 서버 종료로 멈춘 시도의 입력·대상을 새 ID의 승인 화면에 복원한다. 권한·패키지 지문·모델·목적지·연결 버전을 확인한다. 복원만으로는 전송하지 않으며 이어받은 시도는 중복 복원할 수 없다. |
| `POST {workflowPath}/stop` | `{run}`. 승인 대기 또는 진행 중인 실행을 중단한다. 실패한 실행에서는 재개를 취소한다. 전송된 요청은 공급자 과금이 발생할 수 있다. |

`trace`는 `{taskId,calls}`다. 처음 시작한 실행의 ID가 `taskId`이고 `run.id`는 이번 시도, 목록의 `parent`는 직전 시도의 ID다. 예전 기록에는 목록의 `taskId`가 null이고 상세의 `trace`가 없다. 예전 기록에서 복원하면 해당 기록의 ID부터 연결한다.

`calls`에는 이번 시도에서 승인한 모델 단계만 승인순으로 담는다. 각 항목은 `{index,stepId,approvedAt,status,logId?}`다. 단계 위치는 0부터 세며 승인 시각은 Unix 밀리초다. 상태는 `running | completed | failed | cancelled | timeout | interrupted` 중 하나다. 공급자 응답 시간 초과는 호출에 `timeout`으로 표시하며 기존 재개가 가능하도록 실행은 `failed`로 유지한다. 승인 기록만으로 공급자의 접수나 과금을 확정할 수 없다. 조회 시 보관 중인 순차 처리 로그만 `logId`를 반환하며 사용자가 펼칠 때 `GET /api/call-logs/{logId}`로 읽는다.

전체 제한 시간에는 승인 대기도 포함하며 서버의 총 시간 제한을 함께 적용한다. 현재 실행은 종료 후 2분 동안 메모리에 남는다. 별도로 비공개 SQLite에 패키지별 최근 100회 시도의 단계 위치·문구·결과를 보관한다. 모델 전송 직전 상태를 먼저 기록한다. 서버가 종료되면 승인 대기 상태는 `paused`, 전송 후 응답 저장 전 상태는 `interrupted`로 복구한다. 과거 실행은 이력에서 열어 새 실행 시간으로 복원할 수 있다. 패키지 권한을 끄면 기존 이력은 열람만 가능하고, 패키지를 삭제하면 이력도 삭제된다. 실행 이력은 사용자 플러그인 설정과 같이 작업실 백업에서 제외한다. 대화 기록과 초안은 수정하지 않는다. 호출 로그가 켜져 있으면 실제 모델 호출에 `kind:"workflow"`와 완료·중단·실패·시간 초과 상태를 기록한다.

켜기·끄기와 설정 저장은 아래 표의 기존 관리 경로를 사용한다. 승인된 사용자 표시 확장에 `displayScript`가 있다. 작업실은 전용 티켓 URL에서 소스를 JSON 문자열로 받고 별도 브라우저 워커의 QuickJS 안에서 동기 함수 `display(text, args)`를 실행한다. 함수에는 표시문과 자신의 전역 설정만 전달되며 브라우저·파일·네트워크 API, 모듈 로더는 제공하지 않는다. 게스트 힙은 8 MiB, 실행 한도는 1.5초, 작업 전체 대기는 최대 5초다. 결과는 기존 표시 길이 제한과 Markdown 처리 규칙을 따른다. 사용자 플러그인 사본·설정·승인은 작업실 백업 대상에서 제외한다.

### 표시와 실행 계약

사용자 `panel` 확장은 활성 승인 후 `panelFrame`과 `panelScript`를 받는다. `GET /panel-frame/{id}/{ticket}`은 AGS가 제공하는 입력 폼이다. 별도 출처로 격리된 iframe에서 호스트와 연결한 MessagePort로 `{type:"ready"}`, 이어서 `{type:"draft:insert",input}`을 보낸다. 사용자 JS는 iframe 문서에 들어가지 않는다. 호스트는 권한과 입력을 확인하고 `GET /panel-script/{id}/{ticket}`에서 받은 소스를 QuickJS의 `panel(input, args)`로 호출한다. 입력과 반환 문구는 각각 최대 2,000 UTF-16 코드 단위이며 공백만 있는 값은 거절한다. 현재 대화·기존 초안·인증 정보는 게스트에 전달하지 않는다. 적용 버튼을 눌렀을 때 호스트에서 서버의 승인을 다시 확인하고 기존 초안 끝에 문구를 추가한다. 끄기·삭제·서버 재시작은 이전 티켓을 무효화한다. 소스나 권한 변경 시 삭제 후 새로 등록하고 켜야 한다. [패널 예제](../examples/extensions/user-prompt-helper.js)

`display` 슬롯은 확장을 켤 때 `reply-display:read`를 승인한다. 작업실은 열린 대화의 완료된 답변에 기존 표시 규칙을 먼저 적용한 뒤 표시문과 확장 설정을 브라우저 워커에 전달한다. 워커가 반환한 문자열은 작업실의 Markdown 표시기를 거친다. 확장 실행을 위해 답변을 서버로 보내는 요청은 없다. 오류나 시간 초과가 발생하면 저장된 원문을 표시한다.

인증된 확장 목록은 사용 가능한 표시 확장을 승인한 경우에만 `displayFrame`을 포함한다. 브라우저는 이 상대 주소(`GET /display-frame/{id}/{ticket}`)에서 실행 문서를 읽는다. 이 요청의 인증 정보는 해당 문서 전용 티켓이다. 확장을 끄거나 서버를 재시작하면 이전 티켓은 무효가 된다. 서버는 요청마다 승인을 확인하고 동봉된 스크립트의 지문을 검사한다. 실행 문서는 별도 출처에서 워커를 시작하고 네트워크 연결을 차단한다. 입력과 출력은 각각 UTF-16 코드 단위 65,536개까지다. 워커는 최대 2초, 화면은 문서 로딩을 포함해 한 번에 최대 5초 동안 기다린다.

검색 비교 화면은 활성 매니페스트의 `ranker` 슬롯과 읽기 권한을 확인한다. 첨부 발췌와 구간 요약은 별도 권한이다. 구간 요약 권한이 추가된 낱말 순위 v1.2는 확장 관리에서 다시 켜야 한다. 매니페스트가 `compatibleSettingsDigests`에 지정한 버전의 전역 설정은 현재 스키마로 검증한 뒤 이어받는다. 실행 승인은 항상 현재 지문에만 유효하다.

아래 표의 경로는 작업실 로컬 토큰으로 인증한다. 활성화 승인은 특정 배포본에 묶인다. 수동 검증과 순위 계산은 실행할 때 쓸 자료를 다시 승인한다.

| 요청 | 본문과 응답 |
|---|---|
| `GET /api/settings/extensions` | 동봉 확장과 등록된 사용자 플러그인 목록. 각 항목에 `id, name, title, description, inputLabel, version, runtime, slots, permissions, args, sourceDigest`, 승인용 매니페스트 지문 `digest`, 실행 환경 상태 `available`, 승인 상태 `enabled`, 전역 설정 `values`와 설정 수정용 `revision`이 있다. `title`은 기존 클라이언트용 이름이다. |
| `PUT /api/settings/extensions/mcp-quote/connection` | `{connected:true,digest}`로 동봉 도구를 조회한다. 연결에 성공하면 목록에 `connection`이 생기고 도구는 꺼진 상태다. `{connected:false}`로 해제하면 실행과 권한도 회수된다. 임의 주소·실행 명령을 받지 않는다. |
| `PUT /api/settings/extensions/{id}` | 켜려면 `{enabled:true, approved:true, digest}`, MCP는 현재 `connection`도 필요하다. 끄려면 `{enabled:false}`를 보낸다. 끄기는 실행 중인 작업도 중단한다. 응답은 갱신된 목록이다. |
| `PUT /api/settings/extensions/{id}/args` | `{digest, revision, values}`로 그 확장의 설정 전체를 저장한다. 예를 들어 인용 검증기의 `values`는 `{"caseSensitive":false,"occurrence":"last"}`이다. 응답은 갱신된 목록이다. 설정 저장과 실행 승인은 독립적이다. |
| `POST /api/sessions/{sessionId}/extensions/{id}/prepare` | 목록에서 실행 가능한 수동 도구에만 있는 `activation`으로 `{activation,digest,input,ids}`를 보낸다. 요약은 `/{id}/memory-rank/prepare`에 `scope`를 추가한다. 도구를 실행하지 않고 `{ticket}`을 반환한다. |
| `POST /api/sessions/{sessionId}/extensions/{id}/memory-rank` | 준비 요청과 같은 본문에 `approved:true`와 `ticket`을 추가한다. `scope`와 1~8개의 요약 ID는 같은 세션의 `GET /api/sessions/{sessionId}/memory-comparison`에서 받는다. 서버가 실행 전후에 섹션·폴더 등록·기억 참조 상태·선택한 요약 파일의 버전을 확인한다. 확장은 이번 요청의 임시 ID와 요약 본문을 받고, 클라이언트에는 원래 요약 ID와 0~1 점수의 `rows`, `protocol:1`, 빈 `sources`가 돌아온다. 슬롯 또는 요약 권한이 없으면 403, 기억 범위·버전이 바뀌면 409다. |
| `POST /api/sessions/{sessionId}/extensions/{id}` | `{approved:true,ticket,activation,digest,input,ids}`. 문구는 공백 제외 내용이 있는 최대 2,000자, 발췌 ID는 중복 없이 1~8개다. 응답은 `{protocol:1, rows:[{id,value}],sources}`다. 인용 결과는 선택한 발췌 안에서 0부터 센 줄 위치, 순위 결과는 0~1 사이의 낱말 일치 비율이다. |

수동 도구의 기존 단일 POST 호출은 준비와 실행 두 요청으로 바뀐다. 대화·도구·설정 버전·자료 유형·입력·선택 순서를 결합한 일회용 승인은 60초간 유효하며 서버당 최대 64개다. 실행 요청에 사용한 티켓은 거절되거나 대상이 달라도 소비한다. 누락·재사용·만료는 409 `extension_approval`, 이전 연결의 활성화 요청은 409 `extension_connection`이다. 설정을 저장하거나 껐다 켰다면 목록에서 새 `activation`을 받는다.

`args`의 각 항목에는 키, 라벨, 설명, 자료형과 기본값이 들어 있다. `number`는 `min`~`max` 사이 정수, `string`은 `maxLength` 이하 문자열, `select`는 선언한 선택지의 값, `boolean`은 JSON 참·거짓을 받는다. 서버는 현재 확장에 저장된 값만 실행 입력으로 사용한다. 실행이 끝나면 선택한 발췌가 여전히 유효한지 확인한다.

잘못된 설정은 400 `extension_args`, 저장 시 지문 또는 설정 버전이 달라졌으면 409 `extension_settings_changed`다. 목록을 다시 읽고 수정한다. 비활성 실행은 403 `extension_disabled`, 배포 파일 지문 불일치는 409 `extension_integrity`, 이미 실행 중이면 409 `extension_busy`다. 발췌 개수·중복 오류는 400, 사라지거나 일시 중지된 발췌는 409 `extension_selection`이다. 실행 입력 한도 초과는 413, 응답 형식 오류는 502, 중단·시간 초과·출력 크기 초과는 503이다.

동봉한 Python·JavaScript 도구의 503 `extension_stopped` 응답에는 선택적 `reason`이 있다. `start_failed`는 실행 파일 시작 실패, `exit_failed`는 비정상 종료, `timeout`은 5초 제한 도달, `output_limit`은 표준 출력 8 KiB 초과다. 먼저 취소된 실행 등 원인이 없거나 모르는 값이면 기존 중단 안내를 사용한다. 재실행은 사용자가 다시 요청할 때 새 티켓으로 진행한다.

서버는 매니페스트 지문과 스크립트 지문을 순서대로 검증한다. 설정과 승인은 로컬 상태 폴더에서 별도로 보관하며 새 작업실로 백업을 복원하면 기본값과 비활성 상태로 시작한다. 이전 배포본의 실행 승인도 새 지문에는 적용되지 않는다.

세션 확장 실행 응답에는 서버가 붙인 `sources`도 있다. 결과에 포함된 발췌 ID를 키로, 현재 연결된 프로젝트의 `{project, rootKey}`를 제공한다. 원문 열기는 이 값과 첨부 당시의 상대 경로·버전, 일치한 줄 범위를 사용한다. 발췌가 결과에 있어도 폴더가 연결되지 않았으면 해당 ID의 원문 링크는 없다. 확장 프로세스에서 사용하는 표준 입출력 규약은 그대로다.

## 요청과 응답

`POST /api/chat`에 `application/json`으로 `{"message":"안녕하세요"}`를 보낸다. 본문 한도는 UTF-8 기준 64 KiB다. 성공하면 HTTP 200, `Content-Type: text/event-stream`, `X-Request-ID`가 도착한다. 클라이언트는 fetch의 응답 본문을 읽고 빈 줄을 기준으로 SSE 프레임을 분리한다. 네트워크 청크 하나에는 프레임 일부 또는 여러 프레임이 들어갈 수 있다. 각 프레임의 data는 JSON이고 event 이름은 JSON의 type과 같다.

| 이벤트 | data 예 | 처리 |
|---|---|---|
| delta | `{"type":"delta","text":"안녕"}` | 현재 턴에 텍스트를 붙인다. |
| done | `{"type":"done"}` | 완료로 기록한다. |
| cancelled | `{"type":"cancelled"}` | 부분 텍스트를 보존하고 중단으로 기록한다. |
| error | `{"type":"error","code":"provider_failed"}` | 부분 텍스트와 실패 상태를 보존한다. 유휴 제한(기본 60초)이나 전체 제한(기본 10분)을 넘기면 코드는 `timeout`이다. |

살아 있는 연결에는 종료 이벤트 하나가 도착한다. 클라이언트가 먼저 연결을 닫으면 종료 이벤트를 전달할 수 없다. 사용자가 로컬에서 중단했으면 UI가 중단 상태를 기록하고, 예기치 않은 EOF는 통신 실패로 처리한다.

## 두 가지 중단 경로

- 스트림 연결을 유지하면서 `POST /api/chat/<X-Request-ID>/cancel`에 같은 인증을 보낸다. 서버는 진행 중인 요청에 중단 신호를 보내고 HTTP 204를 반환한다. 종료된 ID나 알 수 없는 ID는 HTTP 404다. 기존 스트림에는 cancelled가 도착한다.
- 원래 fetch의 AbortController를 중단하면 서버도 연결 종료를 감지해 해당 공급자를 중단한다. 다른 요청은 계속 진행한다. 공급자 어댑터는 전달받은 AbortSignal을 대기와 I/O에 연결하고 종료 시 자원을 정리해야 한다.

스트림 시작 전 오류는 JSON `{"error":"코드"}` 형태다. 본문·메시지 오류는 400, 토큰 오류는 401, Host·Origin 오류는 403, 미등록 경로는 404, 메서드 오류는 405, 본문 크기 초과는 413, 미지원 미디어 형식은 415를 반환한다.

## 세션 API

아래 경로는 모두 같은 Bearer 인증을 사용한다. `GET /`은 대화 내용이 없는 정적 앱 화면을 연다.

| 요청 | 결과 |
|---|---|
| GET /api/sessions | 보관한 세션을 포함한 최신 생성순 목록. `archived`는 보관 여부. 세션의 `projectId`, `projectName`, `sectionId`, `sectionName`은 프로젝트·섹션별 목록에 쓰며 미소속이면 null이다. `sectionLabel`은 표시용 전체 이름이다. |
| POST /api/sessions | 기본 설정 또는 선택한 프로젝트 작업 템플릿으로 빈 세션 생성 (201) |
| POST /api/sessions/search | `{query}`로 저장된 질문·답변을 검색한다. `{results,truncated}`를 반환한다. |
| POST /api/sessions/presence | 로컬 인증 후 `{ids: string[]}`으로 중복 없는 대화 UUID 1~128개를 조회한다. 응답은 요청 순서대로 `{sessions: [{id, exists}]}`이며 보관 대화도 `exists: true`다. 제목·본문·초안을 주고받지 않는다. 잘못된 ID, 개수, 중복, 추가 필드는 400 `invalid_session_ids`로 거부한다. |
| GET /api/sessions/{id} | 세션 설정과 시간순 턴 기록 |
| PATCH /api/sessions/{id} | JSON의 preset 값 변경. 다음 턴부터 적용 |
| POST /api/sessions/{id}/delete-preview | 일반 대화와 보관된 대화 모두 제목, 턴 수, 섹션 기억에서 빠질 저장 요약 수와 연결된 완료 기록 수(`completions`), 삭제 확인값(`confirmation`)을 반환한다. 응답·검토·요약 중이면 409. |
| DELETE /api/sessions/{id} | `{confirmation}`으로 미리 확인한 대화를 영구 삭제한다. 확인값이 유효하지 않거나 미리보기 이후 제목·턴 수·보관 상태 등이 달라졌으면 409. 응답·검토·요약 중에도 409. 이미 삭제한 대상은 404. |
| PUT /api/sessions/{id}/section | 미소속에서 연결할 때는 `{sectionId, sectionRevision}`을 보내며 최초 연결은 버전을 생략할 수 있다. 연결된 대화를 이동하거나 해제할 때는 현재 `previousSectionId`와 `sectionRevision`, 새 `sectionId`(해제 시 null)를 함께 보낸다. 한 번의 갱신으로 소속을 바꾸고 버전을 1 올린 세션을 반환한다. 없는 대상·기존과 동일한 대상은 400, 소속·버전 충돌이나 응답 중에는 409, 구간 요약 처리 중 이동·해제는 409 `checkpoint_busy` |
| PUT /api/sessions/{id}/archive | `{archived: boolean}`으로 보관·복원. 이미 요청한 상태이거나 응답 중이면 409 |
| PUT /api/sessions/{id}/title | 이전 이름과 새 이름을 받아 대화 이름 변경 |
| POST /api/sessions/{id}/chat | 기존 채팅 SSE 형식으로 응답하며 DB에 턴 저장. 같은 세션에서 응답 진행 중이면 409 |

본문 검색은 앞뒤 공백을 제거하고 NFC로 정규화한 문구를 대소문자까지 일치하는 부분 문자열로 찾는다. 질문과 답변을 각각 검색해 필드마다 첫 일치 주변의 발췌를 한 건씩 반환한다. 각 결과는 `sessionId`, `title`, `turnId`, 1부터 시작하는 `turnNumber`, `field`(`message` 또는 `reply`), `snippet`을 담는다. 최신 턴부터 최대 30건을 반환하며 더 있으면 `truncated`가 true다.

`PUT /api/sessions/{id}/title`에 `{previous,title}`을 보내면 저장한 `{title}`을 돌려준다. 새 이름은 앞뒤 공백을 제외한 한 줄(최대 80 UTF-16 코드 단위)이다. 현재 이름이 이미 목표와 같으면 재시도도 성공하며, 다른 이름으로 변경됐다면 HTTP 409와 최신 이름을 반환한다. 첫 메시지 전에 직접 저장한 이름은 첫 전송 뒤에도 유지된다.

세션 채팅의 X-Request-ID는 저장된 턴 ID와 같고, 중단은 기존 취소 경로를 사용한다. done은 completed, cancelled는 cancelled, error는 failed 상태로 저장한다. 비정상 종료 후에도 streaming으로 남은 턴은 다음 시작 시 interrupted로 복구한다. 개별 요청만 검증하는 기존 POST /api/chat은 기록 없이 사용할 수 있다.

## 공급자와 모델

인증된 GET /api/providers는 공급자 ID, 설정 여부와 기본 모델 ID를 반환한다. 세션 경로에 PATCH로 `{"provider":"custom","model":"my-model"}`을 보내면 다음 턴의 공급자와 모델을 바꾼다. 각 턴에는 시작 시 선택한 공급자와 모델이 기록된다. 기존 세션과 이력은 mock으로 복원한다.

외부 공급자는 고정 규약·공용 지침·프리셋, 해당 세션의 예산 안에 들어오는 최근 완료 턴(기본 최대 12개), 현재 메시지를 받는다. 진행 중이거나 취소·실패한 턴은 제외한다. 동일 세션의 중복 요청은 409다. 401/403과 429는 각각 고정된 provider_auth와 provider_limit 스트림 오류로 변환한다. 로컬 접속 인증 실패는 기존 HTTP 401로 구분한다. 브라우저에서 주소와 API 키를 지정하는 경로는 없다.

SQLite는 WAL과 synchronous=NORMAL을 사용한다. 스트림은 즉시 전송하며, DB에는 150ms 또는 8KiB마다 모아 저장하고 모든 정상 종료·취소·오류 처리 시 남은 텍스트를 저장한다. 프로세스가 강제 종료되면 마지막 체크포인트 이후의 텍스트가 유실될 수 있다.

### 설정 센터

인증된 `GET /api/providers/:id/models`는 설정된 공급자의 모델 ID, 이름, 제공된 경우 컨텍스트 길이를 반환한다. 정상 응답은 공급자별로 5분간 캐시한다. 조회 실패는 502이며 직접 모델 ID 적용은 계속 가능하다. `GET /api/settings/favorites`는 작업실의 고정 목록을 읽는다. `PUT`에 `{provider,model,pinned}`를 보내면 해당 항목만 변경한다. `GET /api/settings/runtime`은 유휴·전체 제한(ms)과 로컬 저장 폴더를 반환한다. 새 세션 생성 요청에 선택적으로 `{provider,model}`을 보내 첫 세션의 모델도 지정할 수 있다. 쓰기 실패 시 SSE 오류 코드는 `storage_failed`이다.

### 컨텍스트와 공용 지침

- `GET /api/sessions/{id}/context`와 `PUT`은 대화별 `{turns,inputBudget,outputBudget,logKeepTurns?}`를 읽고 저장한다. 기존 대화의 기본값은 `{turns:12,inputBudget:null,outputBudget:null}`이다. 예산은 양의 정수이며 빈 한도는 null로 보낸다. `logKeepTurns`를 생략하면 자동 정리를 끄고, 1·2·4 중 하나를 지정하면 최근 해당 수의 완료 턴을 로그 정리에서 보호한다. 다른 값은 400이다. DB v33의 `context_limits.logKeepTurns`가 null이면 응답에서 생략한다. 이전 DB와 v32 이하의 지원 백업은 기존 예산을 유지하고 정리를 끈 상태로 연다.
- `POST /api/sessions/{id}/context-preview`는 `{message,limits?,summaryOnly?}`를 받아 실제 전송과 동일한 조립 코드로 메시지를 생성한다. 입력창의 **이번 전송 구성**은 저장된 세션 예산을 사용한다. `limits`를 지정하면 설정 화면에서 그 예산을 시험한다. `summaryOnly: true`는 원문 없이 `blockUsage`, `estimatedInput`, `includedTurns`, `fits`를 반환한다. 실제 접은 줄이 있을 때만 합계 `foldedLogLines`를 더한다. 블록 이름은 고정 지침(system), 기억(memory, 섹션 기억과 대화 메모), 직전 대화(history), 자료(retrieval), 현재 입력(input)다. 폴더 읽기 도구와 후속 결과는 별도다. 공급자 호출이나 대화 기록 쓰기는 없다. `blockUsage`는 고정 지침과 주입 순서의 각 블록에 대해 `estimatedTokens`, `includedMessages`, `omittedMessages`를 반환한다. 제외 수는 턴 수 설정과 참조 토글을 적용한 뒤 입력 예산으로 빠진 메시지만 센다. `inputCeiling`은 모델 출력 공간과 입력 예산을 반영한 입력 한도(최소 0)이며, 한도를 알 수 없고 별도 입력 예산도 없으면 null이다. 이전 턴은 사용자·응답 쌍 단위로 포함한다. 입력량은 메시지별 UTF-8 바이트 수 + 8로 추정하며 공급자 사용량과 다를 수 있다. 모델 목록에서 해당 모델의 컨텍스트 길이를 알고 있으면 그 범위에서 지정 출력량을 예약한다. 필수 입력이 예산을 넘으면 미리보기의 `fits`는 false이며 전송은 422로 거절한다. Anthropic은 미지정 일반 채팅에 4,096토큰을 예약해 미리보기와 전송에 적용한다. 다른 공급자는 출력 한도가 설정된 경우에만 전달한다. OpenAI 일반 대화는 `max_completion_tokens`, OpenAI 폴더 공유는 `max_output_tokens`, Gemini는 `generationConfig.maxOutputTokens`, 나머지 호환 공급자는 `max_tokens`를 쓴다.
- 로그 정리를 켜면 질문과 답변 각각에서 연속 일치하는 로그의 첫 줄과 끝 줄을 유지하고 가운데를 `[동일 로그 N줄 생략]`으로 바꿨을 때 바이트 수가 줄어드는 경우만 반영한다. 대상 접두어는 `TRACE`, `DEBUG`, `INFO`, `WARN`, `WARNING`, `ERROR`, `FATAL`, `stdout`, `stderr` 뒤에 공백이나 콜론이 붙은 형식, 해당 이름을 대괄호로 감싼 형식과 `[로그]`다. 완료한 최근 턴 설정 안에서만 처리한다. 정리 전 구성의 기억·자료를 유지하고 남은 공간에 이전 턴을 추가할 수 있다. 전체 미리보기의 `logFolds`는 실제 접힌 턴이 있을 때만 `{fromLatest,hiddenLines,savedTokens}` 배열로 반환한다. 최신 완료 턴부터 1로 센 위치, 가린 원문 줄 수, 표시문을 반영한 순절감량이다. 예산으로 빠진 턴은 제외한다.
- 전체 미리보기의 `referenceUsage`는 대화에 저장한 파일·지식 발췌 수(`saved`)를 이번 입력에 포함한 수(`included`), 참조 중지 수(`paused`), 입력 예산으로 제외한 수(`omitted`)로 나눈다. 직접 입력한 자료는 자료 블록 사용량에만 반영한다. `summaryOnly: true`에는 첨부별 집계가 없다.
- 전체 미리보기의 `historyPlan`은 현재 대화의 완료 턴만 집계한다. `totalTurns`는 전체 완료 수, `latestId`는 마지막 완료 턴 ID(없으면 null), `turnLimit`은 적용한 최근 턴 수 설정이다. `originalTokens`는 완료된 질문·답변 원문 전체, `outsideTokens`는 턴 수 설정 밖의 원문, `budgetTokens`는 그 설정 안에서 입력 예산으로 빠진 원문의 추정 토큰 수다. 세 값 모두 안내문으로 대체하기 전 기준이다. 실제 포함분은 `blockUsage`의 `history.estimatedTokens`를 사용한다.
- `historyPlan.toolReplies`는 로컬 폴더 조회 답변이 있는 완료 턴 수, `includedToolReplies`는 이번 구성에서 답변을 안내문으로 대체한 턴 수다. 해당 답변이 있으면 `largestToolReply:{turn,estimatedTokens}`로 가장 큰 원본 답변 하나의 완료 순번(1부터 시작)과 추정량을 반환한다. 이 수치는 전체 원문 추정량에 이미 포함돼 있다. 제외한 대화 본문, 폴더 원문과 경로는 집계에 넣지 않는다. `summaryOnly: true`와 실제 전송에서는 이 집계를 수행하지 않는다.
- `GET /api/settings/prompt`는 `{prompt,order}`를 반환한다. `PUT`에 `{prompt,previous}`를 보내면 최대 4,000자의 전역 지침을 저장한다. 다른 창이 먼저 수정해 기존 값이 달라지면 409를 반환한다. 순서도 변경할 때는 기존 previous와 함께 order 및 previousOrder를 보낸다. memory, history, retrieval, input을 각각 한 번 포함해야 하며 지침과 순서는 함께 저장한다. 인증·접근 권한은 서버 측에서 별도로 검증한다.
- `GET /api/sessions/{id}/sources`와 `PUT`은 세션별 대화 메모와 직접 입력 자료 `{memory,retrieval,revision}`를 읽고 저장한다. 저장할 때 읽은 revision이 달라지면 409다. 각 자료는 최대 6,000자이다. 참고 자료는 user 역할로 전달하고, 완료 턴은 원래 역할로 전달한다.
- `GET /api/settings/presets`는 등록한 분야 지침의 `[{id,name}]`을 반환한다. `POST`는 `{name,instructions}`(이름 최대 80, 본문 최대 8,000 UTF-16 코드 단위)를 받고 저장한 정의를 반환한다. 새 본문은 CRLF와 CR을 LF로 바꾼 뒤 길이를 검사하고 저장한다. 기존 본문은 등록 당시 형식을 보존한다. 줄바꿈 형식만 다른 재등록을 포함해 같은 이름과 본문의 재요청은 같은 ID, 같은 이름과 다른 본문은 409다. `GET /api/settings/presets/{id}`는 해당 본문을 포함한다. 모두 로컬 인증이 필요하다.
- 기본 목록에는 보관 처리한 프리셋이 빠진다. `GET /api/settings/presets?includeArchived=1`은 보관된 항목도 포함해 `[{id,name,archived}]`를 반환한다. `PUT /api/settings/presets/{id}/archive`에 `{archived:true|false}`를 보내면 선택 목록의 표시 상태만 바뀐다. 보관된 지침의 재등록은 같은 ID와 `archived:true`를 반환한다. v8 백업은 보관 상태를 보존하고 v7 백업의 프리셋은 모두 선택 가능한 상태로 복원된다.
- 대화의 기존 `PATCH {preset}`에 등록된 ID를 전달하면 해당 세션의 다음 채팅부터 사용한다. 가져온 파일의 본문은 고정 지침 안의 분야 문구 자리에 들어간다. 독립 검토는 전용 지침을 사용한다. v5·v6 백업을 복원하면 등록 목록이 비어 있고 기존 대화의 기본 프리셋은 보존된다.
- 인증된 `GET /api/settings/response-language`는 작업실 공통 기본 응답 언어 `{language}`를 반환한다. `PUT`은 `{language,previous}`를 받으며 허용 코드는 `auto`, `ko`, `en`, `ja`, `zh-Hans`, `zh-Hant`다. 저장값 충돌은 409, 잘못된 코드는 400이다. `GET /api/settings/prompt`에도 `responseLanguage`가 포함된다. 기존 공용 지침·배치 저장 요청은 언어를 보존한다.
- 자동 모드에서는 기존 지침을 그대로 사용한다. 언어를 선택하면 일반 채팅과 독립 검토의 시스템 메시지 끝에 개별 요청의 언어 지정이 우선한다는 기본 지침을 추가하고 입력 예산에 반영한다. 구간 요약의 형식 지침은 별도로 관리한다.
- 미리보기의 blocks는 messages와 같은 순서의 출처 목록이다. 고정 지침과 현재 입력의 예산을 먼저 확보하고 남은 예산을 설정 순서대로 사용한다. 빈 블록은 생략하며, excluded는 예산 때문에 일부 또는 전부 생략된 블록이다.
- 모델 목록 GET에 `?refresh=1`을 붙이면 캐시 만료 전에도 공급자 목록을 다시 조회한다. 같은 공급자에 대한 동시 갱신은 하나의 요청을 공유한다.

### 답변 표시 규칙

인증된 `GET /api/settings/display-rules`는 작업실 공통 설정 `{revision,rules}`를 반환한다. 기본 규칙은 빈 배열이다. `PUT`으로 읽은 revision과 규칙 배열을 보내면 순서대로 저장하고 새 revision을 반환한다. 각 규칙은 `{id,name,enabled,pattern,flags,replacement}`로 구성한다. 문법 오류·중복 ID·개수 초과는 400, 동시 편집 충돌은 409다. 브라우저는 응답이 끝난 뒤 표시할 때만 치환한다.

### 섹션의 공개 PR 검토

로컬 작업실 인증이 필요한 `/api/projects/{id}/sections/{section}/web-links/{link}/codex`에서 처리한다. 외부 앱용 개발자 키에 실행 권한을 추가하지 않는다.

- `GET`은 링크별 최근 10건의 진행 상태와 저장된 결과를 반환한다. 완료 판정은 `result`의 `head,verdict,summary,findings,limitations`로 구성한다. 링크 변경·삭제로 이전 주소의 검토 기록을 분리한다.
- 링크별 기록과 작업 목록의 `prReviews`에서 `id`는 승인 한 건의 실행 ID다. 같은 링크에서 `base`·`head`·`digest`가 모두 같은 첫 실행의 ID를 `taskId`로 쓰고, 전체 승인 접수 순서로 `attemptNumber`를 1부터 센다. 전송 전에 중단된 실행도 포함한다. `session`은 요청한 대화가 같은 섹션에 남아 있을 때만 해당 ID이고 그 외에는 `null`이다.
- `POST`에 `{preview:true,revision,session,sectionRevision}`을 보내면 공개 GitHub PR의 `{url,base,head,diff,digest,version,ticket}`을 반환한다. 두 커밋으로 고정한 텍스트 변경분의 상한은 256 KiB이며 digest는 SHA-256이다. 저장된 연결 키를 사용하지 않는다.
- 같은 주소에 `{approved:true,ticket}`만 보내면 승인 한 건을 소비하고 202와 `{id}`를 반환한다. 승인은 5분 뒤 만료되며 같은 링크의 새 미리보기가 이전 승인을 대체한다. 재사용·소속 변경은 409다. 링크당 1건, 서버당 2건까지 동시 실행한다.
- 같은 주소에 `POST`로 `{interrupt:true,run}`을 보낸다. `run`은 AGS가 이 링크의 실행에 발급한 `id`다. 수락하면 202와 `{id}`를 반환한다. 다른 링크의 실행, 이미 종료됐거나 중단 요청·확인 중인 실행은 409다. CLI 스레드·턴 ID 등 추가 필드는 400이다.
- `connecting`에서 취소하면 변경분을 전송하지 않고 `interrupted`로 끝난다. `reviewing`과 `writing`에서는 `stopping`으로 바꾼 뒤 해당 턴에 중단을 요청한다. 스레드가 유휴 상태이거나 완료 판정을 검증할 때는 `checking`으로 표시한다. 두 상태 모두 진행 중으로 간주한다.
- 실제 종료 상태는 같은 주소의 `GET`에서 확인한다. `completed`, `interrupted`, `failed`, `unknown`, `changed` 중 검증된 `completed`에만 판정이 있다. 전송 후 중단 요청에서 12초 안에 종료를 확인하지 못하거나 도중에 연결이 끊기면 `unknown`으로 남기고 재전송하지 않는다.
- 추가 권한 요청이 있을 때만 링크별 `GET`의 해당 기록에 `requests: [{id,number,scopes}]`가 붙는다. `id`는 AGS가 발급한 일회용 요청 ID이고 `number`는 해당 실행 안에서의 표시 순번이다. 범위는 `command`, `terminal`, `fileChange`, `network`, `read`, `write` 중 하나 이상이다. 원격 ID·명령·경로·사유는 반환하지 않는다.
- 같은 주소에 `POST`로 `{run,decline}`을 보내면 해당 요청 한 건을 거절하고 202와 `{id}`를 반환한다. `run`은 실행 ID이고 `decline`은 요청 ID다. 다른 링크·실행, 이미 처리됐거나 종료된 요청은 409다. 권한 부여나 임의 응답을 지정하는 필드는 400이다. 검토 전체를 중단하려면 기존 `interrupt`를 사용한다.
- 같은 주소에 `POST`로 `{refresh:true,run}`만 보내면 해당 실행의 현재 상태를 확인한 뒤 링크별 `GET`과 같은 형식으로 기록을 반환한다. 다른 링크의 실행은 409, 원격 ID나 추가 필드는 400이다. 이미 끝났거나 서버 재시작으로 연결을 잃은 실행은 저장된 기록만 읽는다. 새 검토나 GitHub 조회를 시작하지 않는다.
- 살아 있는 턴에만 `remote`가 붙는다. 값은 `unchecked`(조회 전), `active`(진행 중), `idle`(유휴), `unavailable`(응답 오류·불일치 또는 3초 내 미응답) 중 하나다. 이 값은 마지막 상태 조회 결과다. 검토 판정은 기존 `status`와 `result`로만 확인한다. 원격 응답 원문은 보내지 않는다.
- `GET /api/tasks?include=media`는 검토 본문 없이 `prReviews`에 진행 중 우선 최근 10건을 함께 반환한다. 대기 요청이 있으면 해당 실행에 `requestCount`를 붙인다. 일반 `GET /api/tasks`는 검토 목록을 생략한다. 두 응답 모두 대기 중인 권한 요청이 있을 때만 `prApprovalCount`를 반환한다. 배지에는 이 건수만 더한다.

### 프로젝트와 읽기 전용 파일

모든 경로는 로컬 토큰을 요구한다. 프로젝트와 섹션 ID는 서버가 발급한다.

| 요청 | 동작 |
|---|---|
| `GET /api/projects` | 프로젝트와 섹션 목록. 프로젝트에는 연결한 서버 폴더의 절대 경로 또는 null을 포함한다. 연결된 프로젝트에는 물리적 폴더 식별값 `rootKey`도 포함한다. Windows 데스크톱 실행 시 `folderPicker: true`를 포함한다. |
| `GET /api/projects/recent-folders` | 현재 연결 중인 작업 폴더를 마지막 목록 조회 성공순으로 최대 5개 반환한다. 각 항목은 `{name,root}`이며 전체 경로가 같은 항목은 한 번만 표시한다. 선택 후에는 기존 폴더 미리보기와 승인 절차를 거친다. |
| `GET /api/projects/{id}/shortcuts` | `{rootKey,favorites:[{kind,path}],recentFolders:string[]}`를 반환한다. 즐겨찾기는 최근 등록순이고 최근 하위 폴더는 성공한 탐색순으로 중복과 즐겨찾기를 제외해 최대 5개까지 반환한다. 목록을 읽을 때 파일을 열지 않는다. |
| `GET /api/projects/{id}/materials` | `shortcuts` 응답에 `recent`와 `directory`를 더한다. recent는 최근 성공한 첨부 위치 `{path,start,end}`를 중복 없이 최대 5개, directory는 최상위의 첫 페이지 `{entries:[{kind,name}],next}`를 담는다. 본문·절대 경로·활동 상세는 반환하지 않는다. 방문과 활동 기록을 남기지 않는다. 연결이 없거나 조회 도중 바뀌면 409다. |
| `POST /api/projects/{id}/materials` | 같은 응답의 `directory`에 이전 목록을 다시 읽어 담는다. `{rootKey,path,offset}`이 필요하다. 등록 폴더 기준 상대 경로와 0 이상의 정수 위치에서 최대 100개를 조회한다. 빈 경로는 최상위다. 연결 식별값 누락·불일치는 409다. `entries`와 같은 경로 검사를 적용하며 복원 조회는 최근 폴더 순서와 활동 기록을 바꾸지 않는다. |
| `PUT /api/projects/{id}/shortcuts` | `{rootKey,kind,path,pinned}`로 등록 또는 해제하고 갱신된 목록을 반환한다. kind는 `folder` 또는 `file`, path는 비어 있지 않은 상대 경로, pinned는 불리언이다. 추가 시 경로 범위와 종류를 확인한다. 숨김 항목·제외 폴더는 등록하지 않는다. 사라진 항목도 해제할 수 있다. 연결 불일치 또는 프로젝트당 20개 초과 시 409다. |
| `POST /api/projects/example` | 빈 작업공간에서 `{}`를 보내면 동봉된 전시 예제 문서를 작업실 데이터 폴더 옆의 새 `ags-example-*` 폴더에 복사한다. 읽기 전용 프로젝트와 일반 섹션을 함께 생성하고 201과 `{id}`를 반환한다. 이미 프로젝트가 있으면 409, 복사할 수 없으면 503이다. |
| `POST /api/projects/pick-folder` | Windows 데스크톱에서 폴더 선택 창을 열고 `{path}`를 반환한다. 취소하면 path는 null이다. 폴더를 등록하지 않는다. |
| `POST /api/projects/folder-preview` | `{path}`로 서버의 폴더를 확인하고 정규화한 경로, 폴더 식별값, 제안 이름, 기존 연결을 `{path,key,name,matches:[{sectionId,label,writable}]}`로 반환한다. 프로젝트와 대화는 변경하지 않는다. |
| `POST /api/projects/connect-folder` | 미소속 대화에서 `{sessionId,sectionRevision,path,key,writable,approved:true}`와 함께 새 프로젝트의 `name` 또는 기존 연결의 `sectionId` 중 하나만 보낸다. 기존 연결은 저장 권한이 일치해야 한다. 폴더 식별값, 중복, 대화 소속과 버전을 다시 확인하고 프로젝트·일반 섹션 생성과 대화 연결을 한 트랜잭션으로 처리한다. 성공 시 갱신된 대화를 반환한다. 폴더·권한이나 소속 충돌은 409다. 모델의 자동 조회를 허용하지 않는다. |
| `POST /api/projects`, `POST /api/projects/{id}/sections` | `{name}`으로 생성하고 `{id}`를 반환한다. 프로젝트와 기본 ‘일반’ 섹션은 함께 생성한다. |
| `PUT /api/projects/{id}/sections/{section}/name` | `{previous,name}`으로 이전 이름을 대조하고 앞뒤 공백을 제거한 이름을 저장해 `{name}`을 반환한다. 새 이름이 공백뿐이거나 100자를 넘으면 400, 해당 프로젝트의 섹션이 아니면 404다. 이전 이름이 다르면 409와 `{error:"section_name_changed",name}`으로 현재 이름을 알린다. 대화 소속과 `sectionRevision`은 그대로 유지한다. |
| `GET /api/projects/{id}/sections/{section}/web-links` | 해당 섹션의 등록 링크를 등록순으로 반환한다. 각 항목은 `{id,name,url,revision,github?,githubAccount?}`이다. 자료 모음은 이 목록을 GitHub 고정 문서와 일반 웹 링크로 나눠 표시한다. 프로젝트와 섹션이 맞지 않으면 404다. |
| `POST /api/projects/{id}/sections/{section}/web-links` | `{name,url}`로 등록한다. 이름은 최대 80자, HTTPS 주소는 정규화 후 최대 2,048자다. 사용자 정보와 주요 토큰·서명 매개변수는 거부한다. 잘못된 입력은 400, 성공하면 201과 버전 1의 항목을 반환한다. |
| `PUT /api/projects/{id}/sections/{section}/web-links/{link}` | `{name,url,revision}`으로 수정하고 버전을 1 올린 항목을 반환한다. 수정·삭제 모두 섹션 안에서 해당 ID와 버전이 일치하지 않으면 409 `web_link_changed`다. |
| `DELETE /api/projects/{id}/sections/{section}/web-links/{link}` | `{revision}`을 보내면 해당 링크를 삭제하고 `{removed:true}`를 반환한다. 외부 페이지를 조회하거나 원문을 바꾸지 않는다. |
| `GET /api/projects/{id}/sections/{section}/web-links/{link}/github` | 비공개 연결 화면에서 등록된 GitHub 문서에 대해 CLI 활성 계정 `{id,login}`만 확인한다. 저장소와 문서 조회는 하지 않는다. |
| `PUT /api/projects/{id}/sections/{section}/web-links/{link}/github` | `{revision,approved:true,cli:{id,login}}` 또는 `{revision,approved:true,key}`로 연결한다. 두 인증 방식을 섞으면 400이다. 계정과 최신 커밋을 확인하고 링크 버전이 일치할 때만 교체한다. |
| `DELETE /api/projects/{id}/sections/{section}/web-links/{link}/github` | `{revision,approved:true}`로 로컬 연결을 해제한다. 등록·교체·해제 모두 버전을 올리고 갱신한 링크를 반환한다. 키 원문과 암호문은 반환하지 않는다. |
| `POST /api/projects/{id}/sections/{section}/web-links/{link}/compare` | 사용자가 대조를 누를 때 `{revision,approved:true}`를 보낸다. 서버가 해당 섹션에 저장한 GitHub 문서 링크만 읽는다. 응답은 `{pinned,latest}`이며 각각 `{commit,blob,text}`다. 조회 전후 링크 버전이 다르면 409로 거부한다. |
| `PUT /api/projects/{id}/root` | `{path,previous,writable?}`로 로컬 폴더를 연결한다. writable의 기본값은 false이고 매 연결마다 기존 수정안은 만료된다. path가 null이면 연결을 해제하고, 기존 경로가 previous와 다르면 409를 반환한다. |
| `POST /api/projects/{id}/entries` | `{path,offset?,root?,rootKey?}`로 목록을 최대 100개와 다음 offset으로 반환한다. path는 등록 폴더 기준이며 빈 문자열은 최상위다. 요청에 포함한 root 또는 rootKey가 현재 연결과 다르면 409다. |
| `POST /api/projects/{id}/attach` | `{session,root,rootKey?,path,version,start,end}`로 사용자가 확인한 줄 범위를 대화에 첨부한다. 선택적으로 보낸 rootKey가 현재 폴더 식별값과 다르거나 file 응답의 version이 현재 텍스트와 다르면 409다. 최대 80줄·6,000자이고 화면에서 잘린 줄은 제외해야 한다. 같은 대화·프로젝트·경로·버전·범위의 재요청은 같은 id를 반환한다. |
| `GET /api/sessions/{id}/references` | 해당 대화에 저장한 발췌 목록과 본문을 반환한다. 대화마다 8개까지 저장한다. |
| `DELETE /api/sessions/{id}/references/{refId}` | 해당 대화에서 발췌를 빼고 남은 목록을 반환한다. |
| `POST /api/projects/{id}/edit` | 승인형 연결에서 `{root,path,version}`으로 원본 전체 텍스트를 연다. version은 file 응답 값이다. |
| `POST /api/projects/{id}/propose` | `{root,path,version,text}`로 승인 대기안을 만든다. 새 파일은 version이 null이다. 변경 시작 줄(first), removed, added와 수정안 id를 반환한다. |
| `POST /api/projects/{id}/approve` | `{root,path,id,approved:true}`로 미리 본 변경을 저장한다. `approved:false`는 대기 중인 수정안을 폐기하고 `{cancelled:true}`를 반환한다. 반영 직전까지 15분 기한·쓰기 권한·원본을 확인한다. 만료·취소·원본 변경·저장 중 중복 요청은 409다. 미반영 실패·서버 재시작·폴더 재연결 후에는 다시 비교한다. 이미 반영된 요청은 유효 기간 안에 같은 승인으로 재확인해도 파일을 다시 쓰지 않는다. |
| `GET /api/projects/{id}/activity` | 프로젝트의 조회·생성·수정 활동 최대 100건을 `id` 내림차순으로 반환한다. 각 행의 `projectId`는 요청한 프로젝트 ID다. time은 Unix 밀리초다. 완료한 요청에는 action·상대 path·해당 시 start/end 줄, 실패한 요청에는 action·오류 코드가 남는다. 승인된 수정은 backup 필드에 직전 원본의 백업 파일명을 남긴다. 연결을 해제하거나 경로·식별값이 바뀌면 `root_changed`가 기록된다. 그 전의 위치는 최근 첨부와 최근 저장 폴더에서 제외한다. 검색어·발췌·본문은 저장하지 않는다. |
| `POST /api/projects/{id}/search` | `{path,query,root?,rootKey?,caseSensitive?}`로 하위 UTF-8 파일에서 1~120자의 한 줄 문구를 찾는다. root 또는 rootKey를 보내면 현재 연결과 대조한다. hits에는 상대 경로·줄 번호·일치 주변 발췌·텍스트 버전이 포함된다. 기존 호출과의 호환을 위해 API는 caseSensitive 생략 시 true이며, 화면은 기본 false를 보낸다. files는 검색한 파일 수, skipped는 읽지 못해 건너뛴 항목 수다. |
| `POST /api/projects/{id}/file-names` | 현재 연결 경로 `root`와 함께 `query` 또는 `droppedPath` 중 하나를 보낸다. `query`는 빈 문자열부터 255자까지 허용하고 상대 경로의 일부를 대소문자 구분 없이 찾는다. `exact:true`는 파일명 전체가 일치해야 한다. `droppedPath`는 연결 폴더 내부의 단일 파일 절대 경로를 확인한다. 숨김 항목과 `node_modules`, `dist` 폴더를 제외한다. 최대 96개 폴더와 1,500개 항목을 살펴보고 상대 경로 최대 12개를 `{paths,limited,rootKey}`로 반환한다. 파일 본문은 읽지 않는다. 연결이 달라지면 409다. 선택 후 `file` 요청에 같은 `root`와 `rootKey`를 넣는다. |
| `POST /api/projects/{id}/file` | `{path,start?,count?,rootKey?,version?,context?}`로 1부터 시작하는 UTF-8 줄 범위를 읽는다. count는 기준 범위 1~80줄(기본 80)이다. version과 `context:true`를 함께 보내면 기준 범위 앞뒤로 최대 3줄씩 더 읽고 응답의 start와 end에 실제 범위를 반환한다. rootKey가 현재 물리적 폴더와 다르거나 version이 바뀌면 409다. 파일은 최대 1 MiB이며 한 줄이 2,048자를 넘으면 clipped가 true다. |
| `POST /api/sessions` | 기존 형식에 sectionId를 추가할 수 있다. sectionId만 전달하면 일반 새 대화와 같은 공급자 기본값을 쓴다. |
| `GET/POST /api/projects/{id}/chat-presets` | 프로젝트의 작업 템플릿 목록을 조회하거나 `{name,provider,model,preset}`으로 등록한다. 이름은 프로젝트 안에서 고유하다. |
| `DELETE /api/projects/{id}/chat-presets/{presetId}` | 해당 프로젝트의 작업 템플릿을 삭제한다. 이미 만든 대화는 그대로 사용할 수 있다. |
| `POST /api/sessions` + `{sectionId,projectPresetId}` | 같은 프로젝트의 작업 템플릿에서 모델·분야 지침을 가져와 해당 섹션에 새 대화를 만든다. 템플릿이 없으면 404, 공급자가 비활성화됐거나 지침이 보관됐으면 409다. |

문서 대조는 [기본 브랜치 최신 커밋](https://docs.github.com/en/rest/commits/commits#list-commits)을 한 번 정한 뒤 [같은 경로의 파일](https://docs.github.com/en/rest/repos/contents#get-repository-content)을 양쪽 커밋 SHA로 읽는다. 같은 SHA는 한 번만 읽는다. 공개·토큰 요청은 `api.github.com`으로 보내는 GET으로 한정하며 리디렉션을 따라가지 않는다. 15초 안에 각 문서의 경로·바이트 수·Git blob 해시와 UTF-8을 검사한다. 문서당 512 KiB, JSON 응답당 1 MiB까지 허용한다.

`github:"cli"`이면 링크에 `githubAccount:{id,login}`이 포함된다. 서버는 [gh api](https://cli.github.com/manual/gh_api)를 셸 없이 실행해 github.com의 현재 사용자, 최신 커밋, 고정 SHA의 파일만 GET으로 요청한다. 저장소 응답 URL을 검사하고 조회 전·중·후의 계정이 다르면 409 `github_cli_changed`로 결과를 버린다. CLI 미설치는 503 `github_cli_missing`, 로그인 필요는 403 `github_cli_login`이다. 저장한 CLI 연결에서 로그인 거부를 감지하면 재인증 상태로 바꾼다. 비공개 상태 DB 26의 계정 연결은 백업에서 제외한다.

`github`가 없으면 익명으로 읽는다. `connected`(Windows DPAPI)와 `temporary`(서버 메모리)일 때만 해당 링크의 Bearer 토큰을 사용한다. 주소 변경·해제·백업 복원 뒤에는 `disconnected`(409)로, 저장된 토큰으로 GitHub 401을 받으면 키를 지우고 버전을 올려 `rejected`(403 `github_auth_invalid`)로 전환한다. 두 상태 모두 재연결 전까지 조회하지 않는다. AGS 자체의 401과 구별한다. 토큰 교체가 실패하면 기존 연결을 유지한다.

인증 요청의 GitHub 403은 `github_access_denied`, 최신 커밋 조회의 404는 `github_repository_unavailable`, 파일 조회의 404는 `github_document_missing`이다. 한도가 소진됐거나 Retry-After가 있는 403은 429로 처리한다. Windows 복호화 실패는 409 `github_unlock_failed`다.

승인 누락 및 지원하지 않는 링크는 400, 공개 읽기 거부는 403, 문서가 없거나 비공개인 경우는 404, 형식·크기·무결성 검사 실패는 422, 요청 한도는 429, 연결 오류·시간 초과는 503이다. 외부 응답 오류 본문은 전달하지 않는다.

목록과 파일 읽기 요청에도 화면에서 확인한 root를 함께 보낼 수 있다. 연결이 바뀌면 409를 반환한다. 링크, 장치 파일, 운영체제의 최상위 폴더, 서버 비공개 상태 폴더와 겹치는 루트는 파일 도구의 범위에서 제외한다. 단순 조회는 모델 입력을 바꾸지 않는다. 사용자가 첨부한 발췌는 대화의 로컬 DB에 보관하고, 다음 요청 조립 시 retrieval 위치에서 직접 입력 자료 뒤에 각각 user 역할로 포함한다. 입력 예산에 들어가지 않는 발췌는 통째로 제외한다. 활동 기록에는 본문이 저장되지 않는다.

검색은 요청당 최대 1,500개 디렉터리 항목, 파일 읽기 시도 200개, 파일 본문 합계 8 MiB, 일치한 줄 50개로 제한한다. 한도 때문에 탐색이 일찍 끝나면 limited가 true다. `.git`, `node_modules`, `dist` 디렉터리와 링크는 탐색에서 제외한다.

프로젝트 파일 검색(`POST /api/projects/{id}/search`)에서 Markdown 제목 줄이 일치하면 선택적 `following: {line, excerpt}`에 다음 본문 줄 번호와 짧은 미리보기를 담는다. 제목 뒤 빈 줄은 하나까지 건너뛰며 본문 전에 다른 제목을 만나면 생략한다. 둘은 같은 파일 버전에 속한다.

### mock 대화의 한 턴 폴더 조회

작업 폴더 읽기 범위는 프로젝트의 현재 폴더 연결과 서버 실행 기간에 속한다. 같은 경로라도 연결 설정을 다시 저장하거나 서버를 재시작하면 읽기를 다시 허용해야 한다. 진행 중인 조회도 다음 파일 작업이나 결과 전송 전에 연결을 다시 확인한다.

`GET /api/sessions/{id}/workspace-read`는 현재 mock 대화에 연결된 작업 폴더와 범위 식별자 `{folder,scope}`를 반환한다. 사용자가 폴더를 확인하고 허용한 전송에만 `POST /api/sessions/{id}/chat`의 본문에 `workspaceScope: scope`를 추가한다. 모델·대화 소속·폴더가 일치하지 않으면 409, 사용할 검색어가 유효하지 않으면 400이다.

모든 연결에서 이 GET 요청이 읽기 범위를 발급할 수 없으면 HTTP 409와 `{"error":"workspace_read_unavailable","reason":"..."}`를 반환한다. `unsupported_provider`는 해당 어댑터가 자동 조회를 지원하지 않을 때, `section_required`는 대화에 소속 섹션이 필요할 때, `folder_required`는 프로젝트에 작업 폴더를 연결해야 할 때 사용한다. 채팅 POST에서 이전 범위를 거부할 때는 기존대로 같은 오류 코드만 반환한다.

mock에서 메시지 `폴더 목록`은 루트를, `폴더 목록 “자료/전시”`는 해당 상대 경로의 직계 항목을 조회한다. 이 경로에서는 `list_entries` 한 번만 실행한다. 최대 1,500개 항목을 검사해 점으로 시작하는 항목과 제외 폴더(`node_modules`, `dist`), 대상 외 형식을 거르고 이름순으로 최대 30개, JSON 결과 8 KiB까지 반환한다. 일부만 반환하면 답변과 조회 내역에 표시한다. 턴과 호출 로그에는 경로·반환 건수·제한 여부, 프로젝트 활동에는 `tool_list`와 경로가 남는다.

검색은 숨김 항목을 제외한 Markdown·텍스트 파일에서 첫 일치 위치를 선택하고 같은 파일 버전에서 한 줄을 읽는다. 중단과 시간 제한은 채팅 스트림과 공유한다. 읽기 실패는 `workspace_read_failed` SSE 오류로 종료한다. 세션의 턴과 활성화된 호출 로그 상세에는 선택적 `workspaceReads` 배열에 검색어·성공 여부 또는 상대 경로·줄 범위·버전이 남는다. 프로젝트 활동에서는 `tool_search`와 `tool_read`로 구분한다. 원문은 대화와 활성화된 답변 로그에서 확인할 수 있으며 이후 모델 대화·구간 요약에 들어가는 이전 답변은 로컬 조회 안내문으로 대체한다.

### OpenAI 직접 연결의 한 턴 최상위 목록 공유

같은 `GET /api/sessions/{id}/workspace-read` 응답에 `provider`, `model`, `sectionId`, `sectionRevision`이 포함된다. 클라이언트는 현재 화면과 일치하는지 확인한다. OpenAI로 폴더 이름을 공유하려면 해당 턴의 POST 본문에 `workspaceScope`와 `workspaceShare: "openai_root_names"`가 모두 필요하다. 서버는 모델·소속·등록 폴더·OpenAI 연결 리비전에 범위를 결부한다. 공유 표시와 범위가 일치하지 않으면 409다.

공유를 허용한 OpenAI 직접 연결은 두 단계 모두 `POST /v1/responses`와 `store: false`를 사용한다. 첫 요청은 인자 없는 `list_entries`만 제공한다. 모델이 직접 답하면 종료한다. 완료된 단일 함수 호출과 빈 객체 인자를 확인하면 기존 mock과 같은 한도로 최상위 목록을 조회한다. 결과에는 항목 이름·폴더 여부·제한 표시만 포함한다.

두 번째 요청은 원래 입력에 첫 응답의 출력 항목(암호화한 추론 포함)과 같은 `call_id`의 `function_call_output`을 붙여 도구 없이 스트리밍한다. 각 HTTP 응답을 따로 기록한다. 후속 입력 한도에는 재전송하는 모든 출력 항목과 도구 결과를 반영하고 출력 한도(`max_output_tokens`)에서 첫 응답의 `usage.output_tokens`를 차감한다. 이 수치에는 추론 토큰이 이미 포함된다. Responses 출력 한도가 지정된 경우 각 요청에 최소 16토큰이 필요하다. 후속 요청의 예산이 부족하면 `workspace_tool_budget`으로 종료한다. 두 요청은 하나의 취소 신호와 전체 마감 시간을 공유한다. 이후의 자동 대화 이력·구간 요약에는 폴더를 조회했던 턴의 답변 대신 조회 안내문이 들어간다.

### OpenAI·Claude·Gemini 직접 연결의 문서 검색 위치 공유

현재 세션의 `workspaceScope`와 공급자별 `workspaceShare` 값을 함께 전달하면 해당 턴에서 `search_workspace` 하나를 제공한다.

| 직접 연결 | `workspaceShare` |
| --- | --- |
| OpenAI | `openai_search_location` |
| Anthropic (Claude) | `anthropic_search_location` |
| Google Gemini | `gemini_search_location` |

최상위 이름 공유와 별도 동의이며, 서버는 공급자와 범위를 재확인한다. 모델이 요청할 수 있는 인자는 1~120자의 리터럴 `query` 한 개다. 연결 루트 아래의 Markdown·텍스트 문서에서 대소문자를 구분하지 않고 첫 일치를 찾는다. 숨김 항목과 제외 폴더, 링크는 기존 로컬 도구의 탐색 제한을 따른다.

Claude가 검색을 요청하면 두 번째 Messages 요청에 원래의 서명된 사고 블록과 도구 호출을 보존하고 같은 호출 ID로 검색 결과를 전달한다. 이 요청은 같은 검색 도구 정의에 `tool_choice: {type: "none"}`을 적용하며 첫 호출에서 사용한 출력 토큰을 차감한다.

Gemini가 검색을 요청하면 후속 `streamGenerateContent` 요청에 원래 모델 파트와 사고 서명을 보존하고, 호출 ID가 있으면 같은 ID로 `search_workspace`의 결과를 전달한다. 같은 함수 정의에 호출 모드 `NONE`을 적용하고 첫 응답의 후보 토큰과 사고 토큰을 출력 한도에서 차감한다.

도구 결과는 `{hit: {path, line, version} | null, limited, skipped}`이며 경로는 루트 기준, 줄 번호는 1부터 시작한다. 파일 본문·발췌·절대 경로는 전송하지 않는다. 결과는 8 KiB 이내이고 도구 실행은 최대 1회다. 모델의 직접 답변, 합산 예산, 취소, 다음 턴의 이력 격리는 최상위 목록 공유와 같다. 채팅 턴과 활성화된 호출 로그의 `workspaceReads`에서 검색어와 일치 위치를 확인할 수 있다.

mock과 직접 연결 모두 완료한 검색의 `workspaceReads`에 `limited`와 `skipped`를 기록한다. `limited`는 탐색 한도에 도달했음을, `skipped`는 검색 대상 중 읽지 못하고 건너뛴 항목이 있었음을 뜻한다. 일치 위치를 찾은 경우에도 두 상태는 남는다. 이전 기록에서 `skipped`가 생략된 경우 당시 건너뛴 항목이 있었는지는 알 수 없다.

여러 문서의 위치를 찾으려면 같은 턴의 `workspaceScope`와 `openai_search_candidates`, `anthropic_search_candidates`, `gemini_search_candidates` 중 해당 공급자의 `workspaceShare`를 보낸다. 도구 결과는 `{hits: [{path,line,version}], limited, skipped}`다. 탐색 순서대로 서로 다른 문서 최대 3개의 첫 일치 위치를 보내고, 검색 범위나 건수·8 KiB 한도로 일부를 생략하면 `limited`가 true다. 일치가 없으면 배열은 비어 있다. 이 모드는 검색 한 번과 최대 두 번의 모델 요청으로 끝나며 일치한 문서 본문은 공유하지 않는다. 턴·호출 로그에는 실제 반환한 위치 배열, 프로젝트 활동에는 각 위치의 줄 번호를 기록한다.

주변 원문 대조는 `openai_search_context`, `anthropic_search_context`, `gemini_search_context` 중 현재 공급자에 해당하는 값으로 별도 허용한다. 같은 후보 목록을 검색하고 모델이 `read_search_context({candidates:[2,1]})`처럼 1부터 세는 서로 다른 후보 번호를 최대 2개 지정할 수 있다. 서버는 해당 검색 버전을 확인하고 일치 줄과 앞뒤 최대 두 줄을 반환한다. 결과는 `{excerpts:[{path,version,line,start,end,totalLines,truncated,nextStart,text}]}`다. `truncated`는 파일에서 생략된 앞뒤 줄이 있는지 나타내며, `nextStart`는 읽은 범위 다음의 줄 번호(파일 끝이면 null)다. 조회 기록에는 각 문서의 버전과 실제 줄 범위를 남긴다. 버전 변경이나 줄 길이·검색 결과 포함 합계 8 KiB 초과 시 선택한 원문 전체의 전송을 중단한다. 한 턴은 검색 한 번, 선택한 구간 읽기 한 번과 최대 세 번의 모델 요청으로 끝난다.

### OpenAI·Claude·Gemini 직접 연결의 검색 결과 원문 한 줄 공유

첫 일치 위치와 해당 버전의 원문 한 줄을 이 턴에 공유하려면 세션의 `workspaceScope`와 함께 공급자별 `workspaceShare` 값(`openai_search_line`, `anthropic_search_line`, `gemini_search_line`)을 전송한다. 검색이 일치하면 두 번째 요청에서 인자 없는 `read_file`만 제공한다. 서버는 첫 검색 결과의 경로·버전·줄 번호를 보관하고, 모델이 읽기를 요청하면 같은 버전을 다시 확인한 뒤 `{path, line, text}`를 도구 결과로 보낸다. 일치가 없거나 모델이 먼저 답하면 읽기를 생략한다.

OpenAI는 최종 Responses 요청에서 도구 정의를 생략한다. Claude는 Messages 요청마다 앞선 assistant 블록과 대응하는 `tool_result`를 순서대로 재전송한다. 두 번째 호출의 도구 ID는 검색 호출의 ID와 달라야 한다. 최종 요청은 줄 읽기 정의에 `tool_choice: {type: "none"}`을 적용해 추가 호출을 막는다.

Gemini는 두 번째 `generateContent`에서 검색 호출과 결과를 재전송한다. 줄 읽기를 요청하면 최종 `streamGenerateContent`에 두 호출의 원래 모델 파트(사고 서명 포함)와 각 함수 응답을 순서대로 넣고 함수 호출 모드를 `NONE`으로 설정한다. 함수 호출에 ID가 있으면 같은 ID로 응답하며 검색 ID를 줄 읽기에 재사용하면 거절한다. 각 단계에서 앞선 응답의 후보·사고 토큰을 출력 예산에서 차감한다.

합산 도구 결과는 8 KiB까지이며 한 줄이 2,048 UTF-16 코드 단위를 초과하거나 버전이 바뀌면 원문 전송 전에 실패한다. 각 HTTP 요청의 입력 예산에 재전송 항목과 해당 도구 정의를 반영하고 출력 예산에서 앞선 호출의 사용량을 차감한다. HTTP 호출은 최대 3회이며 검색과 줄 읽기를 각각 턴과 활동에 기록한다. 원문을 담은 답변도 다음 턴 이력과 구간 요약에서 제외한다.

### Anthropic (Claude) 직접 연결의 최상위 목록 공유

Claude 대화는 해당 대화에서 받은 `workspaceScope`와 `workspaceShare: "anthropic_root_names"`를 함께 보낸다. 동의는 해당 공급자·모델·섹션·연결 리비전·폴더에 묶인다. 최상위 이름의 필터와 한도, 취소·예산·로그·후속 이력 처리는 OpenAI 경로와 같다.

첫 Messages 요청은 인자 없는 `list_entries`를 제시하고 `tool_choice: {type: "auto", disable_parallel_tool_use: true}`를 사용한다. 직접 답하면 종료하고, 단일 유효한 `tool_use`를 받으면 이전 assistant 블록(서명된 사고 블록 포함)을 보존하고 user의 첫 블록에 같은 ID의 `tool_result`를 넣는다. 2차 요청은 도구 목록을 유지하고 `tool_choice: {type: "none"}`으로 스트리밍한다. 도구 정의·결과 메시지의 비용을 입력 한도에 반영하고, 첫 호출의 `usage.output_tokens`만큼 출력 한도를 차감한다.

### Google Gemini 직접 연결의 최상위 목록 공유

Gemini 대화에서 받은 `workspaceScope`와 `workspaceShare: "gemini_root_names"`를 함께 보낸다. 첫 `generateContent` 호출에서 모델이 직접 답하면 종료한다. 인자 없는 `list_entries` 하나를 요청하면 모델의 원래 파트와 사고 서명을 보존하고 다음 user 파트에 `functionResponse`로 최상위 목록을 넣는다. 호출 ID가 있으면 같은 ID를 돌려준다.

후속 `streamGenerateContent`는 함수 호출 모드를 `NONE`으로 설정한다. 설정한 출력 한도에서 첫 호출의 후보 토큰과 사고 토큰을 차감하며, 사용량을 확인할 수 없거나 남은 한도가 없으면 후속 호출을 중단한다. 각 HTTP 응답은 별도로 기록한다. 공유 범위·이력 격리와 조회 제한은 다른 직접 연결과 같다.

세 공급자의 폴더 공유에서 모델이 출력 한도 도달을 보고하고 표시할 답변이 없으면 채팅 SSE 오류 코드는 `provider_output_budget`이다. 첫 응답에서 이 오류가 발생하면 폴더 조회 없이 턴을 끝낸다. 목록을 보낸 뒤에도 같은 기준으로 판정한다. 유효한 부분 답변은 보존한다. 앱이 공급자 호출 전에 도구 요청 예산이 부족하다고 판정한 경우에는 `workspace_tool_budget`을 사용한다.

### 섹션 현재 상태

프로젝트 목록의 각 섹션에는 `stateKey`, `statePath`, `stateVersion`이 있다. 빈 지정은 null이다. `POST /api/projects/{id}/state-source`에 `{section, root, path, version, previous}`를 보낸다. version은 파일 조회의 SHA-256, previous는 현재 stateKey다. version이 null이면 지정을 해제한다. 프로젝트의 연결 폴더가 바뀌면 지정도 해제된다.

`GET /api/settings/section-memory`는 `{enabled}`를 반환하며 PUT으로 같은 형식을 저장한다. 기본값은 true다. 매 전송 시 지정한 파일의 버전을 검사한다. 버전 일치 시 미리보기와 공급자 요청에서 대화 메모 뒤에 독립된 user 메시지로 배치한다. 예산이 부족하면 상태 문서를 통째로 제외한다. 파일 변경·삭제 등으로 원본을 검증할 수 없는 경우 미리보기의 stateStale이 true이고 실제 전송 응답에는 `x-ags-section-state: stale`가 포함된다.

### 구간 요약

#### 새 대화의 작업 재개

`GET /api/sessions/{id}/resume`은 현재 섹션의 마지막 승인 요약 `checkpoint: {version,summary}`, 연결 폴더 식별자 `source: {project,rootKey}`, 지정된 상태 원문 `state: {path,version} | null`, 해당 승인 뒤 기록한 `completed` 목록을 반환한다. 섹션·연결 폴더·승인 요약이 없거나 섹션 기억 참조가 꺼져 있으면 응답은 `null`이다. 마지막 요약 파일이 변경됐으면 `summary`가 null이고 그보다 오래된 기록으로 대체하지 않는다.

새 대화 첫 화면은 `GET /api/sessions/{id}/resume?include=state`를 사용한다. 승인 요약이 있으면 기존 응답을 사용한다. 요약이 없고 해당 섹션에 상태 파일이 지정된 경우 `{stateFile:{path,version,text}}`를 반환한다. 승인한 버전의 파일을 읽을 수 없으면 text는 null이다. 섹션 기억이 꺼져 있거나 지정한 파일이 없으면 null을 반환한다.

`POST /api/sessions/{id}/resume`은 `{checkpoint,root,rootKey,revision,text,path,version,start,end}`를 받는다. checkpoint는 확인한 마지막 요약 버전, revision은 대화의 sectionRevision이다. 사용자가 작성한 완료 내용(최대 240자)과 선택한 파일의 검증된 줄 범위·버전·발췌(최대 240자)를 저장한다. 같은 입력의 재시도는 한 건으로 유지한다. 새 요약을 승인하거나 작업 범위가 바뀐 뒤 이전 화면으로 저장하면 409다. 완료 기록은 로컬 재개 화면에서만 사용한다.

`POST /api/sessions/{id}/resume/source`는 `{checkpoint,rootKey,path,version,start,end?,context?}`로 그 목록에 있는 원문 범위를 읽는다. 완료 기록에 문맥을 요청할 때도 저장된 start와 end를 그대로 보내고 `context:true`를 추가한다. 서버가 해당 기록을 확인한 뒤 같은 파일 버전의 앞뒤 최대 3줄씩을 포함한다. 상태 파일은 start 1, end 생략으로 전체를 읽는다. 응답 형식은 프로젝트 file과 같다. 현재 섹션과 기준 요약, 폴더와 파일 버전을 확인하고, 변경된 파일은 409로 알린다.

#### 승인 요약과 출처

각 출처의 `question`과 `reply`는 각각 최대 3,000 유니코드 코드 포인트다. 한도를 넘으면 앞뒤를 절반씩 담고 두 구간 사이에 줄바꿈으로 구분한 `[중간 생략]`을 넣는다. 표시는 한도에 포함한다. 외부 모델에 전달하는 질문·답변과 초안의 출처 발췌는 동일하다.

`GET /api/sessions/{id}/checkpoint`는 마지막 승인 구간 뒤의 완료 턴 수 `pending`, 이번 구간의 턴 수 `count`, 구간 선택값 `selection`, 상태 `state`, 진행 여부 `busy`를 반환한다. 일치하는 이전 시도가 있으면 `previous:{provider,model}`도 포함한다. 상태 조회는 대화나 초안 본문을 반환하지 않고 공급자를 호출하지 않는다. `selection`은 대화·연결·대상 턴·시도·상태를 묶은 값이다. 진행 중에는 새 요청을 보내지 않는다.

`uncertain` 또는 `changed` 상태에서 이전 시도가 외부 모델이면 `previousMayCost:true`를 반환한다. 현재 모델과 무관하며 실제 청구 여부를 의미하지 않는다. `changed`에서는 이전 연결의 `previous`를 생략한다.

전송 미리보기의 `checkpointSources`는 포함된 구간 요약마다 메시지 위치(`messageIndex`, 0부터), 승인 파일의 SHA-256(`version`), 섹션 내 최신순 순위(`recentRank`, 1부터)를 제공한다. 예산으로 빠진 유효한 승인 요약은 `omittedCheckpoints`에 `{version,recentRank}`만 반환한다. 참조 중지·버전 불일치·다른 섹션의 요약은 제외한다. `GET /api/sessions/{id}/checkpoint-source/{version}`은 현재 섹션의 기억 참조 설정, 저장 기록, 요약 파일 버전을 확인하고 승인한 요약 본문과 해당 범위의 완료된 질문·답변을 `{summary,turns: [{id,message,reply}]}`로 반환한다. 원본 대화는 사용자가 열 때 로컬에서 조회한다.

`GET /api/sessions/{id}/memory-comparison`은 현재 섹션의 최근 승인 요약 최대 8건에서 파일 버전이 일치하는 항목을 `{scope,candidates:[{id,version,summary,savedAt}]}`로 반환한다. 후보 ID는 첫 턴과 파일 버전을 함께 식별한다. 저장 시각은 Unix 밀리초다. DB와 백업의 이전 기록은 남아 있는 파일 생성 로그에서 시각을 복원하고 확인할 수 없으면 null로 둔다.

같은 경로에 `{approved:true,scope,ids,query,provider,model,revision,baseUrl}`을 POST하면 질문과 선택한 요약 본문으로만 임베딩을 구한다. 공급자 호출 전과 결과 반환 전에 섹션, 폴더 연결, 기억 참조, 모델과 파일 버전을 확인한다. 응답의 `semantic`은 코사인 유사도순, `recent`는 같은 점수에 `0.2 × 2^(-경과일/7)`을 더한 순위이며 각 항목의 `bonus`도 반환한다. 저장 시각 미상은 가산점 0, 점수가 같으면 의미 순위의 순서를 유지한다. 두 순위는 비교 화면에서만 사용한다.

`POST /api/sessions/{id}/checkpoint`는 대화의 섹션, 기억 갱신과 폴더 저장 권한을 확인한다. 최초 구간은 오래된 순서로 미기록 완료 턴 최대 8개다. 이미 요청한 구간에는 뒤늦게 추가된 턴을 합치지 않는다.

| 상태 | 요청 | 동작 |
| --- | --- | --- |
| `new` | `{action:"draft",selection,provider,model}` | 현재 선택 모델로 생성한다. 외부 호출 전 예산 초과는 422이며 시도를 시작하지 않는다. |
| `ready` | `{action:"recover",selection}` | 보관한 미승인 초안을 반환한다. 모델 호출은 없다. |
| `uncertain` 또는 `changed` | `{action:"retry",selection,provider,model,approved:true}` | 미완료·실패 또는 연결 변경 후 명시적 재요청이다. 시도 식별값을 교체하므로 같은 동의를 재사용할 수 없다. |
| 미기록 턴이 있는 경우 | `{action:"manual",selection}` | 비어 있는 요약과 같은 구간의 출처 발췌를 반환한다. 모델 호출과 파일 쓰기는 없다. |

응답의 `summary,sources,path,first,last,binding,selection`으로 초안과 원본 범위를 확인한다. 폴더 조회가 있는 턴의 답변은 요약 입력과 `sources`에서 안내문으로 대체한다. 해당 턴이 하나 이상이면 초안 응답에 `omittedFolderReplies`로 그 개수를 표시한다. 한 턴에서 여러 번 조회해도 한 건이다. 개수는 모델에 보내지 않는다.

승인하려면 **초안 응답에서 받은** 선택값으로 `{action:"save",approved:true,first,last,binding,selection,summary}`를 보낸다. 생성 파일과 일치하는 승인 기록이 있어야 해당 구간을 처리한 것으로 본다. 동일 승인 재전송은 같은 경로를 반환한다. 기존 클라이언트의 `draft`와 `save`는 선택값 생략을 허용한다. 같은 모델의 완성 초안이 있으면 `draft`는 이를 재사용한다.

같은 대화에서 동시 요청, 바뀐 선택값, 확인 없는 재요청은 각각 409 `checkpoint_busy`, `checkpoint_changed`, `checkpoint_retry_required`다. 출력 한도로 중간에 잘린 요약은 422 `checkpoint_incomplete`다. DB v34의 `checkpoint_attempts`는 새 시도 전에 갱신되고 완성된 요약만 복구용으로 보관한다. 승인 완료 또는 대화 삭제 시 지운다. v33 이하 백업에는 이 기록이 없다. 복원 후 저장 권한을 다시 부여하면 새 연결로 처리한다.

`GET/PUT /api/settings/memory-update`는 독립적인 전역 갱신 토글이며 `{enabled}`를 사용한다. 참조가 켜지면 최근 승인된 요약 파일 최대 3개의 버전을 확인한다. 입력 예산에는 최신 요약부터 들어갈 자리를 확보한 뒤, 선택된 요약을 오래된 승인부터 각각 독립된 memory 메시지로 전달한다. 미리보기의 memoryUse와 섹션 채팅 응답 헤더 x-ags-memory-use에는 상태 파일 포함 여부와 포함·원본 변경·예산 제외 건수가 있다. 각 요약 원본을 수정하거나 삭제하면 해당 버전은 입력에서 빠진다.

### 공급자 연결 설정

인증된 `GET /api/settings/connections/{openrouter|openai|gemini|anthropic|voyage|custom}`은 `revision`, `baseUrl`, `defaultModel`, 키 등록 여부(`hasKey`), 재입력 필요 여부(`needsKey`), 입력 키의 재시작 후 유지 여부(`persistentKeys`)를 반환한다. `PUT` 본문에는 읽은 revision과 새 baseUrl, defaultModel을 보낸다. OpenRouter, OpenAI, Gemini, Anthropic, Voyage AI는 공급자별 고정 주소를 사용한다. 임베딩 전용 Voyage 연결의 defaultModel은 빈 문자열이며 채팅용 공급자 options에서 제외한다. OpenAI는 `https://api.openai.com/v1/` 아래의 `models`와 `chat/completions`를 호출한다. 선택 필드 key를 생략하면 기존 키를 유지하고, 문자열로 교체하거나 null로 제거한다. 기존 키가 있을 때 사용자 지정 주소를 바꾸려면 키 교체 또는 제거를 명시해야 한다. 성공 응답은 갱신된 view와 공급자 options이며 오래된 revision은 409다. 공급자 키 원문은 응답에 포함하지 않는다.

Windows 키 암호화가 실패하거나 30초를 넘기면 저장 요청은 503(`key_storage_failed`)을 반환한다. 암호화 도중 같은 공급자의 다른 변경이 먼저 저장되면 409(`settings_changed`)다.

Gemini는 전용 키를 `x-goog-api-key` 헤더로 보내며 `v1beta/models`에서 `generateContent` 지원 모델을 페이지별로 조회한다. 각 HTTP 응답은 별도 호출 로그로 기록한다. 텍스트 호출은 `models/{id}:streamGenerateContent?alt=sse`를 사용한다. 요청 요약의 메시지 수는 AGS의 입력 메시지(시스템 지침 포함) 기준이다. 같은 역할의 연속 메시지는 Google 요청에서 순서대로 한 턴의 여러 텍스트 파트가 된다. 최종 답변에는 첫 후보의 일반 텍스트만 들어가며, 공급자가 반환한 사용량 등은 원본 SSE에 남는다.

Anthropic은 워크스페이스 전용 키를 Bearer 헤더로 전송한다. `anthropic-version: 2026-10-21`을 사용하며 `GET /v1/models`의 `has_more` 및 `last_id`로 다음 페이지를 읽는다. `POST /v1/messages`는 상위 `system`, 순서대로 나열한 사용자·어시스턴트 메시지, 명시적 `max_tokens`와 스트리밍 옵션을 보낸다. 텍스트 블록의 내용을 표시하고 원본 이벤트·사용량은 호출 로그에 남긴다.

### 외부 지식 발췌

`GET /api/settings/knowledge`로 전역 참조 상태를 확인하고 `PUT`으로 `{"enabled":false}` 또는 `true` 값을 저장한다. 초기값은 켜짐이다. 프로젝트의 기존 `attach` 요청에 `kind: "knowledge"`를 지정하면 지식 발췌로 저장한다. 생략 시 일반 파일 첨부로 처리한다. 원본 버전·줄 범위 검증과 대화당 8개 한도는 두 종류에 공통으로 적용된다. 같은 발췌를 다른 종류로 다시 등록하면 409를 반환한다. 대화의 `references`는 종류, 원본 버전, 참조 일시 중지 여부(`paused`)를 포함한다. 참조를 끄면 새 지식 첨부를 거부하고 미리보기와 전송에서 저장된 지식 발췌만 제외한다. 발췌는 첨부 당시의 스냅샷이다.


`POST /api/sessions/{sessionId}/references/{id}/check`는 해당 대화의 일반 첨부 또는 지식 발췌에 기록된 파일 버전을 현재 연결된 프로젝트의 같은 상대 경로에서 확인한다. 응답은 `{status, checkedAt}`이다. `current`는 전체 텍스트 버전 일치, `changed`는 버전 차이, `unavailable`은 연결 해제·파일 삭제·권한 제한 등으로 비교할 수 없음을 뜻한다. changed 응답에는 저장된 줄 번호의 전체 내용이 발췌와 일치하는지 나타내는 `linesMatch` 불리언도 포함한다. 원래 범위가 파일 끝을 넘으면 false다. 줄 위치를 다시 찾거나 현재 원문을 반환하지 않는다. checkedAt은 확인 시각(Unix 밀리초)이다. 다른 대화의 첨부나 삭제된 첨부는 404를 반환한다. 화면에서 일반 첨부는 사용자가 원본 확인을 누를 때 조회하고, 지식 발췌는 목록을 펼칠 때도 조회한다. 비교는 저장된 발췌 및 전송 내용을 변경하지 않는다.


### 독립 모델 검토

`GET/PUT /api/settings/collaboration`은 독립 검토 요청 허용 여부(`enabled`, 기본 false)를 조회·변경한다. 끄면 새 검토 호출을 막는다. `POST /api/sessions/{id}/review`는 클라이언트가 생성한 UUID `id`, `target: {provider, model}`, `message`(1–8,000자), `approved: true`를 받는다. 승인된 본문과 고정 검토 지침으로 별도 세션에서 한 번 호출하며 외부 모델의 최대 출력은 4,096토큰이다. 추론 모델에서는 사고 토큰도 이 예산을 사용한다. 모델의 컨텍스트 창을 확인할 때 같은 출력 예산을 예약하며 호출 로그의 `request.maxTokens`에 실제 요청 한도를 기록한다. Gemini의 `MAX_TOKENS`, OpenAI 호환의 `length`, Claude의 `max_tokens`로 정상 종료됐지만 표시할 답변이 없으면 HTTP 502와 `provider_output_budget`을 반환한다. 같은 ID로 같은 요청을 재전송하면 기존 상태를 반환한다. 본문이 있는 출력 한도 종료는 검토와 이력에 `status: "completed"`, `finishReason: "output_limit"`으로 저장한다. 해당 검토 대화의 턴에도 같은 값이 포함된다. 일반 종료와 종료 사유가 기록되지 않은 과거 턴은 `finishReason`이 null이다. 동일 원본 대화에서 서로 다른 검토를 동시에 요청하면 409다. HTTP 연결 중단 또는 서버의 전체 시간 제한은 진행 중인 호출을 중지한다.

`PUT /api/sessions/{id}/review/{reviewId}/acknowledge`는 해당 요청 대화에 속한 완료 결과를 확인 처리하고 `{acknowledged:true}`를 반환한다. 반복해도 같은 상태다. 없는 요청, 다른 대화의 요청, 미완료 결과는 404다. 검토 조회의 `acknowledged`는 확인 여부이며 DB v22까지의 기존 결과는 확인된 상태로 이관한다.

`GET /api/sessions/{id}/review`는 최근 검토 또는 null을 반환한다. 결과에는 요청 ID, 독립 세션 ID(`reviewer`), 선택한 모델, 보낸 본문, 응답, 상태가 포함된다. `GET /api/sessions/{id}/review/{reviewId}`는 해당 대화가 요청한 검토 한 건을 같은 형식으로 반환한다. 요청 ID가 없거나 다른 대화에 속하면 404다. 조회에는 모델 호출이 발생하지 않는다. 재시작 시 실행 중이던 검토는 interrupted로 복구한다. 결과의 작업 폴더 저장은 일반 파일 생성과 같은 제안·승인 경로를 사용한다.

`POST /api/sessions/{id}/review`에 선택 필드 `referenceIds`(최대 8개)를 보낼 수 있다. 서버는 요청한 대화의 참조 가능한 저장 스냅샷만 지정한 순서로 조립한다. 다른 대화의 자료·삭제한 자료·중지된 지식 발췌는 409이며, 발췌를 포함한 본문은 8,000자를 넘으면 422다. 동일 ID와 동일한 승인 요청은 발췌를 제거한 뒤에도 저장된 결과를 돌려준다. `GET /api/sessions/{id}/review/history`는 해당 대화에서 요청한 검토의 ID·독립 세션 ID·요청 앞부분·공급자·모델·상태를 최신순으로 반환한다.


### 호출 기록

실패 또는 시간 초과로 끝난 세션 채팅 호출의 로그 요약에는 `failedTurnId`가 포함될 수 있다. `GET /api/sessions/{id}`의 실패 턴은 해당 로그가 보관되어 있을 때만 `failedCallId`를 반환한다. 도구를 거쳐 여러 모델 호출이 발생한 턴에서는 실패한 호출 한 건을 연결한다. 기존 로그와 기록을 끈 상태에서 발생한 실패는 이 필드를 생략한다.

인증된 `GET /api/call-logs`는 종료 순서가 최신인 호출부터 최대 100건의 요약을 반환한다. `GET /api/call-logs?usage=1`은 같은 요약에 공급자가 보고한 `usage` 필드만 추가한다. 사용량 기록이 없는 호출은 필드를 생략한다.

`GET /api/usage/monthly?month=YYYY-MM`은 UTC 종료 월의 모델 호출을 시작 당시 프로젝트, 공급자, 모델, 호출 종류로 묶어 반환한다. 미소속은 `projectId: ""`, `projectName: null`이다. 각 행의 `calls`는 호출 횟수, `tokens`의 각 보고 항목은 정밀도를 보존하는 10진 문자열 `total`과 보고 횟수 `reports`를 담는다. 한 번도 보고되지 않은 항목은 생략한다. 형식이 잘못된 월은 400이다. v13부터 새로 기록하는 호출이 대상이며 `DELETE /api/call-logs`는 월간 집계도 비운다.

`GET /api/call-logs/{id}`는 단건 상세, `GET /api/call-logs/export`는 같은 상세 형식의 전체 배열이다. `GET/PUT /api/settings/call-logs`는 새 호출 기록 설정(`enabled`)을 읽고 변경한다. 요청자는 로컬 토큰을 제공해야 한다.

새 호출 로그의 작업 폴더 조회 기록은 검색어와 경로(검색 결과의 `hit.path` 포함)에 보호 대상 키·토큰이 들어 있으면 해당 부분을 `[가림]`으로 저장한다. 이전 로그도 상세 조회와 전체·선택 내보내기 시점에 현재 등록된 키·토큰으로 조회 기록을 다시 가린다. 이 처리는 기존 DB를 다시 쓰지 않으며, 이미 교체된 키나 이전에 내보낸 파일에는 소급되지 않는다.

상세에는 호출 종류·세션·모델·시작 시각·소요 시간·종료 상태·HTTP 상태, 응답 헤더, 수신한 본문과 조립한 답변이 들어간다. 본문은 fetch가 디코딩한 HTTP 스트림에서 실제 읽은 UTF-8 텍스트이며 SSE 주석·usage·종료 프레임도 포함한다. 응답 헤더는 콘텐츠 형식·요청 ID·속도 제한 등 진단용 값만 표시한다. 응답이 없는 경우 HTTP 상태는 null이다. 목록 캐시 적중은 새 호출을 만들지 않는다. 완료·실패·중단·시간 초과 시 저장하며 프로세스 강제 종료 전 끝나지 않은 호출은 기록되지 않는다. `bodyLimited` 및 `answerLimited`는 수집 상한 도달 등으로 일부만 보존되었음을 뜻한다.

공급자 채팅 요청을 시도한 호출의 상세와 JSON 내보내기에는 `request`가 포함된다. `messageCount`는 전송 메시지 수, `contentBytes`는 각 메시지 `content`의 UTF-8 바이트 수 합계, `maxTokens`는 OpenAI 일반 대화의 `max_completion_tokens`, OpenAI 폴더 공유의 `max_output_tokens`, Gemini의 `generationConfig.maxOutputTokens`, 호환 공급자의 `max_tokens` 값이며 미지정 시 null이다. 로컬 mock·모델 목록 조회 및 이전 버전에서 저장한 기록에서는 이 필드를 생략한다.

새 공급자 일반 채팅의 상세 및 내보내기에는 조립 당시의 `contextBudget`이 포함된다. `estimatedInput`, `inputCeiling`, `blockUsage`는 미리보기와 같은 의미이며 AGS의 추정치다. 입력 원문은 이 필드에 저장하지 않는다. 로컬 mock, 독립 검토, 구간 요약, 모델 목록 조회 및 이전 기록은 이 필드를 생략한다.

채팅·독립 검토·구간 요약의 상세 및 JSON 내보내기에서 `usage`는 공급자 스트림이 보고한 토큰 수다. 같은 항목이 여러 번 오면 마지막 유효값을 보관한다. 0은 보고된 값이며 누락·음수·소수·문자열은 생략한다. 이전 로그 및 유효한 사용량이 없는 호출에는 이 필드가 없다. 실패·취소·시간 초과 호출에는 수신한 일부 수치만 남을 수 있다.

| 응답 형식 | 저장하는 항목 |
|---|---|
| OpenAI 호환 | `inputTokens`, `outputTokens`, `totalTokens`, 세부 항목의 `cachedInputTokens`, `cacheWriteTokens`, `reasoningTokens` |
| Gemini | `inputTokens`, `cachedInputTokens`, `candidateTokens`, `reasoningTokens`, `toolPromptTokens`, `totalTokens` |
| Anthropic | `uncachedInputTokens`, `cachedInputTokens`, `cacheWriteTokens`, `outputTokens` |

캐시와 추론의 포함 관계는 공급자마다 다르므로 AGS는 항목을 더해 합계나 비용을 만들지 않는다.

`POST /api/call-logs/export`는 필터 결과의 `{ids: string[]}`를 받아 해당 호출 상세만 종료 최신순으로 반환한다. 1~100개의 서로 다른 호출 UUID가 필요하며 형식 오류는 400이다. 선택한 항목이 하나라도 사라졌으면 409(`call_selection_changed`)이며 부분 배열은 반환하지 않는다. 화면을 연 뒤 추가된 호출은 ID 목록에 들어 있지 않으므로 제외된다.

`GET /api/call-logs?usage=1`은 호출 요약과 모든 월의 집계를 같은 시점에 읽어 응답 헤더 `ETag`에 버전을 담는다. 화면은 `DELETE /api/call-logs?usage=1`에 이 값을 `If-Match`로 전달한다. 헤더가 없으면 428(`call_selection_required`), 현재 버전과 정확히 일치하지 않으면 412(`call_selection_changed`)이며 어떤 기록도 삭제하지 않는다. 와일드카드·약한 태그·복수 태그는 일치로 처리하지 않는다.

일치하면 호출 상세와 모든 월의 집계를 한 트랜잭션에서 삭제하고 `{ deleted: 건수 }`에 삭제한 호출 로그 수를 반환한다. 0건도 유효하다. 진행 중인 호출은 시작 당시의 기록 설정에 따라 종료 시 저장된다. 기존 `DELETE /api/call-logs`는 `If-Match`가 있으면 같은 조건을 검사하며, 생략하면 기존처럼 전체를 삭제한다.

### 이미지와 영상 생성

- `GET /api/tasks?include=media`는 기존 작업 목록에 `media: {kind,id,sessionId,status,title,created}[]`를 추가한다. 이미지·영상별 최근 5건을 진행 중 우선, 접수 시각 내림차순으로 반환한다. 대화가 없으면 sessionId는 null이다. 목록에는 생성 설정이나 파일을 넣지 않는다. 배지 조회용 `GET /api/tasks` 응답은 유지한다.

- `GET /api/videos`와 `POST /api/videos`는 아래 이미지 작업과 같은 목록·승인 요청 구조를 사용한다. 영상 모델은 `gemini-omni-1.2-flash`, revision은 Gemini 연결 버전이다. 서버가 문구와 선택한 참조 이미지를 Interactions API에 전송하고 파일 활성화 후 64 MiB 이내의 MP4를 비공개 상태 폴더에 저장한다. [Google 영상 생성 계약](https://aistudio.google.com/docs/omni#image-to-video-generation)
- `POST /api/{images|videos}/{id}/stop`은 실행 중인 해당 작업의 로컬 수신을 중단한다. 이미 끝났거나 실행 중인 ID와 다르면 409다. 공급자 취소와 환불은 보장되지 않는다. `GET /api/videos/{id}/result`는 인증 후 완료된 `video/mp4` 파일을 스트리밍한다. 복원 시 완료 기록과 영상 파일을 함께 검증한다.
- `GET /api/images`는 최신순 작업 목록 `{id,model,title,created,status,sessionId,sectionId,projectId,favorite,adopted,hasSettings,aspectRatio?,options?}[]`를 반환한다. 상태는 `running | completed | failed | interrupted`다. 세 소속 ID는 요청 접수 당시 서버가 확인한 값이다. 대화를 옮겨도 기록의 프로젝트와 섹션은 유지된다. 없는 ID는 null이고 대화를 삭제하면 sessionId가 null이 된다. DB 28 이전 작업이나 대화 없이 만든 작업의 소속은 모두 null이다. title은 프롬프트 앞 120자 이내다. favorite, adopted, hasSettings는 즐겨찾기·최종 채택·저장된 설정 유무다. 저장 설정에서 확인된 비율과 생성 옵션을 aspectRatio와 options로 반환한다. 파일과 발췌 본문, 설정 전문은 목록에 포함하지 않는다.
- `POST /api/images`는 `{id,model,revision,prompt,session,references,preview,aspectRatio?,options?,approvedImage?}`를 받는다. id는 요청별 UUID이고 revision은 OpenAI 연결 버전이다. 참조할 발췌가 없으면 빈 목록을 보낸다. 서버는 현재 대화의 활성 발췌 본문을 순서대로 프롬프트에 붙여 8,000자 이내의 preview와 대조한다. `gpt-image-2.6-flare`와 `gpt-image-2`를 지원한다. 문구만 보내면 generations, 원본을 함께 보내면 [edits](https://developers.openai.com/api/reference/resources/images/methods/edit/)로 요청한다. 응답은 202와 `{id}`다. 동일 요청 재전송은 기존 작업을 반환한다. 종류별 한 번에 한 건을 생성하며 중복 ID의 다른 입력, 진행 중인 별도 요청, 변경된 발췌나 연결은 409다.
- 생성의 선택 필드 `aspectRatio`는 이미지에서 `1:1`(기본 1024x1024), `3:2`(1536x1024), `2:3`(1024x1536), `16:9`(1536x864), `9:16`(864x1536)을 [OpenAI의 이미지 크기](https://developers.openai.com/api/docs/guides/image-generation/)로 변환한다. 영상은 `16:9`(기본), `9:16`을 [Omni의 aspect_ratio](https://aistudio.google.com/docs/omni#control-aspect-ratio)로 보낸다. 참조 PNG를 함께 승인해도 같은 규격을 사용한다.
- 이미지의 `options`는 `{"quality":"high"}` 또는 `{"quality":"high","size":"2048x3072"}` 형태다. [OpenAI 이미지 품질](https://developers.openai.com/api/docs/guides/image-generation/#size-and-quality-options)은 `auto`(기본)·`low`·`medium`·`high`를 허용하며 `gpt-image-2.6-flare`만 `xhigh`·`max`도 허용한다. 자동은 기존처럼 공급자 요청에서 quality를 생략한다.
- 두 이미지 모델에서 `options.size`는 프리셋과 직접 입력을 모두 지원한다. 큰 크기는 `1:1`이면 `2048x2048`, `3:2`이면 `3072x2048`, `2:3`이면 `2048x3072`, `16:9`이면 `3072x1728`, `9:16`이면 `1728x3072`다.
- 직접 입력은 `"aspectRatio":"4:3","options":{"quality":"high","size":"1280x960"}`처럼 보낸다. `size`는 앞에 0이 없는 십진 정수 두 개를 소문자 x로 연결한다. 프리셋 이외의 크기에는 실제 가로·세로를 약분한 `aspectRatio`가 필수다. 비율 불일치, 미지원 모델·규격, 최상위 `width`·`height`는 400이다. 두 모델 모두 각 변이 16의 배수이고 최대 3840px, 비율이 1:3~3:1, 면적이 655,360~8,294,400픽셀이어야 한다. [OpenAI 이미지 규격](https://developers.openai.com/api/docs/guides/image-generation#size-and-quality-options)과 [생성 API](https://developers.openai.com/api/reference/resources/images/methods/generate)를 따른다.
- 기본 크기는 명시해도 저장 설정과 요청 해시에서 생략한다. 다른 크기는 품질과 함께 기록하고 재실행 시 원래 크기와 대조한다. 생성과 편집 모두 공급자의 Base64 포함 JSON 응답을 1,572,864픽셀까지 24 MiB, 6,291,456픽셀까지 36 MiB, 그보다 큰 규격은 48 MiB까지 받는다.
- 영상의 `options`는 `{"durationSeconds":15,"resolution":"1080p"}`처럼 두 값을 함께 보낸다. [길이](https://aistudio.google.com/docs/omni#control-video-duration)는 3~15 사이의 정수로 받아 초 단위 문자열로 변환한다. [해상도](https://aistudio.google.com/docs/omni#output-resolution)는 `360p`·`720p`·`1080p`·`4k`를 지원하며 뒤의 두 값은 확대 출력이다. AGS 기본값은 4초·720p다.
- 비율·옵션 생략과 기본값 지정은 구버전과 같은 요청 해시를 사용한다. 지원하지 않는 조합, options의 누락된 키나 추가 키, 최상위 size·quality·duration·durationSeconds·resolution·aspect_ratio 또는 규격과 다른 format은 400이다. 같은 ID로 다른 규격을 보내거나 재실행하면서 규격을 바꾸면 409다. 변경하려면 새 초안을 승인한다.
- 이미지·영상의 `approvedImage`는 선택한 PNG 1장의 `{id,sha256}`이다. 생성 작업 UUID와 사용자가 미리 본 파일의 SHA-256 소문자 64자리만 허용한다. 서버는 완료한 12 MiB 이하의 PNG를 생성 당시 섹션 또는 같은 무소속 대화에서 다시 확인한다. 승인된 파일은 OpenAI에 multipart 이미지 한 장으로, Google에 `image/png` 데이터와 문구 순서로 보낸다. 원래 제작 문구와 검토 기록은 자동 첨부하지 않는다. 잘못된 형식·미지원 모델·빈 대화 ID는 400, 다른 범위·원본 누락·해시 불일치는 409다. 참조 ID와 해시는 재전송 비교에 포함한다. 이전 텍스트 요청의 비교 방식은 유지한다.
- `GET /api/images/{id}/result`는 완료된 작업의 인증된 `image/png` 결과다. 작업실 닫기는 요청을 취소하지 않는다. 서버 재시작 시 미완료 작업은 중단 상태로 남으며 자동 재전송하지 않는다.
- `PATCH /api/{images|videos}/{id}/selection`은 완료된 결과 하나에 `{"favorite":true}` 또는 `{"adopted":true}`처럼 한 항목만 지정한다. false로 해제한다. 두 표시를 독립적으로 저장하고 `{favorite,adopted}`를 반환한다. 형식 오류는 400, 완료 기록이 없으면 404다. 비교 후보는 저장하지 않는다.
- `GET /api/{images|videos}/{id}/settings`는 완료·실패·중단된 작업의 `{model,format,aspectRatio?,options?,prompt,references,referenceImage?}`를 반환한다. DB 29의 설정 필드를 사용해 새 요청부터 접수 시점에 저장한다. 발췌는 ID, 참조 이미지는 작업 ID와 해시만 포함한다. 키, 승인과 연결 버전은 포함하지 않는다. 저장된 `referenceImage`를 생성 요청에 그대로 보내면 400이다. 진행 중이거나 과거 기록 등 설정이 없으면 404다. 사본 저장에는 기존 인증된 결과 조회를 사용한다. 서버에 저장 대상 경로를 보내지 않는다.
- 재실행을 확인한 경우 생성 POST에 새 요청 ID와 `approvedRetryOf`(실패·중단된 같은 종류의 원래 작업 UUID)를 지정한다. 같은 ID나 형식 오류, 서버 전용 `retryOf`·`attempt`·`originUnavailable`을 직접 지정한 요청은 400이다. 서버는 원래 대화·섹션·프로젝트, 모델·형식·비율·생성 옵션·문구·발췌 순서·참조 PNG의 일치를 확인한다. 소속 없이 생성한 작업은 빈 session으로만 재실행한다. 원래 대화가 삭제·이동됐거나 입력 구성이 바뀌면 409다. 활성 발췌와 최종 문구, PNG, 현재 연결 버전도 일반 생성과 같이 검증한다. 동일한 승인 요청의 중복 전송은 같은 작업 ID를 반환하며 원래 기록은 수정하지 않는다.
- `GET /api/images`와 `GET /api/videos`는 연결된 시도에만 `attempt:{taskId,parent}`를 덧붙인다. `taskId`는 최초 요청 ID, `parent`는 재실행할 때 고른 요청 ID이며 최초 요청의 parent는 null이다. 각 시도의 `id`와 접수 시각 `created`는 그대로 유지한다. 재실행 연결이 없는 과거 기록은 그대로 둔다. 소속이 바뀌거나 대화가 삭제되면 `originUnavailable:true`를 표시하고 연결은 생략한다. 재사용 설정과 작업 목록 요약에는 이력 필드를 포함하지 않는다.
- 모델 일치 조건의 유일한 예외는 `gpt-image-1-mini`의 이미지 재실행이다. 사용자가 직접 교체를 승인하면 `approvedRetryOf`와 함께 `"replacesModel":"gpt-image-1-mini"`를 지정하고 `model`에 새 이미지 모델을 보낸다. 일반 생성과 영상 요청에 이 필드를 붙이거나 다른 교체 대상 값을 지정하면 400이다. 교체 대상이 원래 작업 및 저장 설정과 다르거나 교체 표시 없이 모델을 바꾸면 409다. 다른 입력과 규격은 그대로 유지한다. 교체 대상은 요청 해시에 포함하고 공급자와 새 작업 설정에는 새 모델만 전달한다.
- `POST /api/sessions/{id}/review`에 선택적으로 `media: {kind, id, sha256}`를 지정한다. 종류는 `image` 또는 `video`, 작업 ID는 UUID, 해시는 미리 본 원본의 SHA-256 소문자 64자리다. Gemini의 등록 모델 또는 현재 대화 모델 중 `gemini-3.5-flash`, `gemini-3-flash-preview`만 허용한다. 완료한 PNG 또는 MP4 한 개(최대 12 MiB)를 서버에서 읽어 승인한 문구와 함께 inlineData로 보낸다. 형식·대상 오류는 400, 다른 섹션·원본 누락·크기 초과·해시 불일치는 409다. 섹션이 없으면 원래 무소속 대화만 허용한다. 재시도 비교에 종류·ID·해시를 포함하고 검토 조회에 같은 media를 반환한다. 호출 로그의 요청 본문에 파일 데이터는 남기지 않는다.
- `GET /api/{images|videos}/{id}/reviews`는 완료된 근거를 최신순으로 반환한다. 각 항목은 `{id,provider,model,message,reply,finishReason,sha256}`이며 연결된 검토가 없으면 빈 배열이다. DB 30의 media_reviews에서 검토 삭제 시 연결을 해제한다.

### 미디어 채택 기록

- `GET /api/{images|videos}/{id}/adoptions`는 결과별로 `{id,skill,digest,step,sha256,reviewId,reason,remaining,created}` 배열을 최신순으로 반환한다. `skill`은 절차의 영문 이름, `digest`는 절차 지문, `sha256`은 결과 원본 지문이다. 기록이 없으면 빈 배열이다.
- 같은 주소의 `POST`는 16 KiB 이하의 `{session,skillId,digest,step,sha256,reviewId,reason,remaining,approved:true}`를 받는다. 대화와 설치 ID는 UUID, 지문은 소문자 16진수 64자리, 단계 번호는 0부터 시작한다. 선택 이유와 남은 일은 각각 1,000자 이내이고 양끝 공백을 제거한다. 선택 이유는 필수이고 남은 일은 빈 문자열, 검토 ID는 null로 생략할 수 있다. 요청 형식이 잘못되면 400이다.
- 활성 설치와 지문, 해당 단계의 `record` 선언을 확인한다. 같은 섹션에서 완료하고 채택한 원본만 받는다. 섹션이 없으면 생성한 대화에서만 기록한다. 검토 UUID가 있으면 같은 종류·결과 ID·지문의 완료된 검토여야 한다. 절차나 결과, 연결할 검토가 바뀌면 409다. 동일한 기록은 중복 저장하지 않으며 성공 시 조회와 같은 배열을 반환한다. 외부 전송은 없다.

### 음성 합성

- `GET /api/settings/speech`는 OpenAI 음성 설정 `{revision,hasKey,model,voice}`를 반환한다. `PUT`은 `{revision,model,voice}`를 받으며 OpenAI 연결과 revision을 공유한다. 초기값은 `gpt-realtime-2.1-mini`, `marin`이다. 백업에는 음성 모델과 목소리를 포함한다.
- `POST /api/sessions/{session}/turns/{turn}/speech`는 명시적 재생 동작에서 `{revision,text}`를 받는다. 같은 대화의 완료된 답변에 포함된 연속 구간(1~2,000 UTF-16 코드 단위)만 OpenAI Realtime에 전달한다. 성공하면 `audio/wav`(24 kHz, mono PCM16), 재생성 없는 다시 듣기는 열린 창의 메모리를 사용한다. 원문 오류는 400, 연결 변경 또는 키 누락은 409, 공급자 오류나 제한 시간 초과는 502다.

### 임베딩 모델과 발췌 검색 비교

- `GET /api/providers/{openai|gemini}/embedding-models`는 연결된 공급자의 임베딩 후보를 채팅 모델 목록과 별도로 조회한다. 응답 형식과 5분 캐시, `?refresh=1`은 기존 모델 목록과 같다. OpenAI는 모델 목록에 기능 정보가 없어 ID가 `text-embedding-`으로 시작하는 항목을 임베딩 목록에 표시하고 대화 카탈로그에서 제외한다. Gemini는 전체 페이지에서 `embedContent` 또는 `batchEmbedContents`를 지원하는 모델을 표시한다. 직접 입력도 가능하다.
- `GET /api/settings/embeddings`는 지원 공급자별 `{provider,model,revision,baseUrl,enabled,hasKey}`를 반환한다. `hasKey`는 해당 공급자 키의 등록 상태이고, `enabled`는 연결 사용 가능 여부다. 키 없는 로컬 서버는 `hasKey: false`, `enabled: true`일 수 있다. `PUT`의 `{provider,model,revision}`으로 해당 공급자의 임베딩 전용 모델 하나를 저장한다. 빈 모델 ID로 해제한다. revision은 기존 API 연결과 공유하고 충돌 시 409를 반환한다. 공개 설정 백업에 모델 ID를 포함한다.
- `POST /api/sessions/{id}/search-comparison`은 `{approved:true,provider,model,revision,baseUrl,query,ids}`를 받는다. query는 최대 120자의 한 줄이며 ids는 그 대화에 첨부한 서로 다른 발췌 1~8개다. 일시 중지된 지식 참조, 원본 파일 버전 변경, 모델 연결 변경 시 결과를 거부한다.
- 문구 검색과 의미 검색은 같은 발췌 집합을 사용한다. 경로와 대화 이력은 전송하지 않는다. OpenAI 호환 API와 Gemini에는 질문과 승인한 발췌를 한 배치로 보낸다. OpenAI 호환 API는 `embeddings`, Gemini는 `models/{model}:batchEmbedContents`를 사용한다. 응답은 `{literal:[발췌 ID],semantic:[{id,score}],sources:{[발췌 ID]:{project,rootKey}}}`다. score는 코사인 유사도이며 정답 확률이 아니다. 결과에서 원문을 열 때 비교 당시 프로젝트 ID·폴더 식별자와 발췌의 경로·버전·줄 범위로 로컬 파일을 확인한다.
- Voyage 후보는 AGS에 포함된 기본 목록이며 직접 입력도 지원한다. `https://api.voyageai.com/v1/embeddings`에 Bearer 키와 `output_dtype: "float"`, `truncation: false`를 사용한다. 질문은 `input_type: "query"`, 선택한 발췌는 `input_type: "document"`로 순서대로 호출한다. 질문 응답 뒤 연결과 원문을 재검사하며, 두 응답의 벡터 차원이 다르거나 어느 요청이 실패하면 비교 결과를 반환하지 않는다. 기록을 켰으면 실제 요청마다 호출과 보고된 사용량을 남긴다. [Voyage API](https://docs.voyageai.com/reference/embeddings-api)
- 벡터는 비교 요청 안에서만 사용한다. 서버는 전송 전과 결과 반환 전에 파일·첨부·연결을 재확인한다. 호출 기록이 켜져 있으면 `embedding` 종류로 메타데이터와 공급자가 보고한 사용량을 기록하고 원문과 벡터는 로그에서 제외한다.
- 발췌와 구간 요약 비교에서 임베딩 호출이 실패하면 AGS는 HTTP 502와 `{error,stage}`를 반환한다. 공급자 401·403과 Gemini 400의 `API_KEY_INVALID`는 `provider_auth`, 429는 `provider_limit`, 그 밖의 HTTP 오류는 `provider_failed`, 연결 실패나 잘못된 벡터 응답은 `embedding_request_failed`다. AGS의 로컬 인증은 유지한다. Voyage의 `stage`는 질문 `query` 또는 자료 `document`이며 다른 공급자는 `batch`다. 두 호출이 끝난 뒤 차원이 서로 다르면 502 `embedding_dimension_mismatch`를 반환한다. 원본·설정 충돌은 기존 409를 유지한다.
- 임베딩 실패 로그의 `body`에는 AGS가 작성한 진단 JSON 문자열 `{stage,code,reason?}`만 남긴다. `code`는 위의 오류 분류이며 `reason`은 공급자 오류에서 식별한 허용 목록의 코드다. 응답에서 최대 64 KiB를 750ms 이내에 읽되 임의의 메시지·입력·벡터를 저장하지 않는다. 임베딩 응답 헤더에는 숫자로 된 `content-length`, `retry-after`만 보존한다. 성공·취소·시간 초과에서는 `body`를 비워 둔다.
