# AI General Staff (AGS)

여러 AI가 각자의 세션에서 작업하고, 필요할 때 같은 작업공간의 자료와 결과를 주고받는 개인용 로컬 작업환경입니다.

## Windows에서 바로 열기

### 데스크톱 시험판 (Windows x64)

[Verify AGS 실행 목록](https://github.com/HyunnJg/AGS/actions/workflows/ci.yml)에서 성공한 실행의 **AGS-Desktop**을 내려받으세요. ZIP 전체를 풀고 **AGS.exe**를 두 번 클릭하면 내장 Node 서버에 자동으로 연결됩니다. 다시 실행하면 열려 있는 창으로 이동합니다.

같은 작업실을 웹 서버에서 사용 중이면 해당 서버를 먼저 종료하세요. 기본 데이터 폴더는 사용자 홈의 `.ags/private`이며 `AGS_STATE_DIR`로 변경할 수 있습니다. 기본 포트는 자동으로 선택합니다. `AGS_PORT`를 지정한 경우 포트 충돌 안내가 뜨면 값을 비우고 다시 실행하세요.

창을 정상적으로 닫으면 내장 서버도 종료됩니다. 다시 열면 마지막 대화의 현재 섹션으로 돌아가며, **미전송 초안은 각각 작성한 대화에서만** 이어 쓸 수 있습니다. [미디어 작업실](docs/USER_GUIDE.md#미디어-생성)의 이미지와 영상 초안도 따로 복원합니다. 마지막 대화를 보관하거나 삭제했다면 목록에서 다시 선택하세요. 중단된 응답은 자동으로 다시 요청하지 않습니다. 테마와 대화 폭도 유지됩니다.

종료 시 Windows 사용자 계정으로 암호화한 복원 파일을 `%APPDATA%\AGS\<데이터 폴더 경로의 해시>\resume.bin`에 저장합니다. 이 파일은 AGS 백업에 포함되지 않으며 다른 데이터 폴더와 공유하지 않습니다. 저장에 실패하면 **계속 작성**을 선택해 초안을 복사해 두세요. 강제 종료 시에는 직전 정상 종료 이후의 변경이 유실될 수 있습니다.

**설정 → 고급 기능 → 작업실 백업과 복원**에서 [백업 파일을 만들거나 새 폴더로 복원](docs/USER_GUIDE.md#작업실-백업과-복원)할 수 있습니다. 창이 닫히고 백업이 저장되면 **작업실 다시 열기**로 방금 쓰던 대화와 초안을 이어갈 수 있습니다. 대화와 첨부 발췌가 평문으로 담기므로 비공개 폴더를 선택하세요.

복원한 작업실을 다시 쓰려면 같은 화면에서 **다른 작업실 열기**를 누르세요. 최근 목록에서 고르거나 **폴더에서 선택…**으로 지정하면 이미 열린 창으로 이동하고, 닫혀 있으면 새 창을 엽니다. 창 제목과 최근 목록의 **기본 작업실** 또는 **작업실 3A71F2** 같은 표시로 창을 구분하세요. 다음에 `AGS.exe`를 실행할 때의 기본 작업실은 그대로입니다.

소스에서 패키지를 만들려면 Windows x64에서 `.node-version`의 Node.js로 의존성을 설치하고 `pnpm run build`, `pnpm run desktop:package`를 실행하세요. 공식 Electron 배포본을 받아 SHA-256을 확인한 뒤 `dist/AGS-Desktop`을 만듭니다. 다시 빌드할 때는 `pnpm run desktop:package dist/AGS-Desktop-2`처럼 새 출력 폴더를 지정하세요.

### 브라우저로 열기

1. Node.js 24.22.3 이상 24.x를 설치하세요.
2. GitHub Actions의 [Verify AGS 실행 목록](https://github.com/HyunnJg/AGS/actions/workflows/ci.yml)에서 성공한 실행을 열고 **AGS-Windows**를 내려받으세요. ZIP 전체를 푼 뒤 **Start-AGS.cmd**를 두 번 클릭하세요.
3. 브라우저가 열리면 클립보드의 접속 토큰을 붙여 넣고 **작업실 열기 → 첫 대화 시작**을 누르세요. **로컬 mock**을 선택하면 API 키 없이 첫 메시지를 보낼 수 있습니다.

작업을 마치면 서버 콘솔에서 Ctrl+C를 누르세요.

## 설치와 첫 실행

Node.js 24.22.3과 pnpm 11.25.0을 사용합니다. Windows PowerShell과 Linux 셸에서 저장소 루트로 이동한 뒤 실행하세요.

```sh
npm install --global pnpm@11.25.0
pnpm install --frozen-lockfile
pnpm dev "첫 작업 확인"
```

출력은 `[mock] 수신한 메시지: 첫 작업 확인`입니다. 인자를 생략하면 기본 예문으로 실행합니다.

## 웹 작업실 열기

위 설치를 마쳤다면 PowerShell에서 다음을 실행하세요. 로컬 접속용 토큰은 클립보드로 복사됩니다.

```powershell
pnpm build
$env:AGS_LOCAL_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('hex')"
Set-Clipboard -Value $env:AGS_LOCAL_TOKEN
pnpm server:start
```

서버가 표시한 주소(기본 `http://127.0.0.1:4317`)를 열고 토큰을 붙여 넣으세요. **작업실 열기 → 첫 대화 시작**을 누르면 메시지를 보낼 수 있습니다.

## 작업실의 기본 단위

- **대화**마다 모델과 분야 프리셋을 선택합니다. 질문과 답변은 이 PC에 저장됩니다.
- **프로젝트**에 로컬 작업 폴더를 연결하고, **섹션**으로 관련 대화를 모읍니다.
- **[프로젝트 자료](docs/USER_GUIDE.md#자료-모음)**에서 프로젝트 폴더의 저장 권한, GitHub 문서의 고정 커밋과 연결 상태, 섹션별 웹 링크를 함께 확인합니다.
- **작업 패널**에서 파일을 열고 필요한 줄을 대화에 첨부합니다. **독립 검토**에서는 다른 모델에 보낼 내용과 초안에 돌려받을 문장을 고릅니다.

처음에는 [키 없이 예제 폴더에서 근거 찾기](docs/USER_GUIDE.md#mock-대화에서-작업-폴더-조회)를 따라 해 보세요. 모델 연결, 파일 첨부, 호출 로그, 백업 절차는 [사용자 가이드](docs/USER_GUIDE.md)에 있습니다.

## 검증과 빌드

```sh
pnpm run check
pnpm start "빌드 실행 확인"
```

`check`는 린트, 타입 검사, 자동 테스트, 빌드, 빌드한 서버의 실제 HTTP 왕복 테스트를 순서대로 실행합니다. `start`는 빌드된 JavaScript를 실행합니다. GitHub Actions에서도 Windows와 Linux에 같은 절차를 적용합니다.

## 작업을 이어갈 때

- [최초 설계도](docs/DESIGN.md)에는 UX, 공유 데이터와 비공개 상태의 경계, 단계별 완료 조건이 있습니다. 문서 안의 AI Workspace는 AGS의 설계 당시 가칭입니다.
- [개발 로드맵](docs/ROADMAP.md)에는 이번 구현 범위와 다음 PR의 인수 조건이 있습니다.
- [작업 규약](AGENTS.md)에는 개발 명령과 리뷰 기준이 있습니다.
