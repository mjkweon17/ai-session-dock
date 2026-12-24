# ![AI Session Dock — Codex와 Claude Code 세션을 한눈에](docs/banner.png)

[Marketplace에서 설치](https://marketplace.visualstudio.com/items?itemName=mjkweon17.ai-session-dock) · [English](README.md) · [시작하기](#시작하기) · [FAQ](#자주-묻는-질문) · [사용법](docs/guide.ko.md) · [개인정보](PRIVACY.ko.md) · [GitHub VSIX](https://github.com/mjkweon17/ai-session-dock/releases/latest)

**어느 탭부터 확인하면 될까요?** VS Code 사이드바에서 Codex와 Claude Code의 로컬 세션을 함께 보세요. 내 답변을 기다리는 대화와 새 응답이 온 대화를 구분하고, 원래 탭에서 바로 이어갈 수 있습니다.

아래 세션 7개 중 **열린 탭**은 4개입니다. **완료**까지 누르면 새 답변이 온 3개만 남습니다.

<p align="center">
  <img src="docs/demo.gif" width="380" alt="열린 탭과 완료를 차례로 선택해 새 답변이 온 탭 3개를 찾고, 필터를 해제해 전체 목록으로 돌아갑니다.">
</p>

[정지 화면으로 보기](docs/sidebar.png) · 화면에 나오는 대화, 계정, 서버는 모두 가상의 예시입니다.

## 시작하기

데스크톱 VS Code 1.100 이상에서 신뢰하는 작업 폴더를 여세요. Windows x64, macOS(Apple Silicon), Ubuntu x64에서 VSIX 설치와 활성화를 확인했습니다. WSL(Linux x64)에서는 로컬 도구 연동도 검증했습니다. [검증 범위 보기](docs/guide.ko.md#자동-검사)

계정과 사용량의 자동 조회를 원치 않으면 **사이드바를 처음 열기 전에** `aiSessionDock.usageMode`를 `manual` 또는 `off`로 설정하세요. 기본값 `auto`에서는 사용량 패널을 접어도 사이드바가 보이면 서비스에 연결할 수 있습니다. MCP 연결을 허용하면 등록된 서버가 실행될 수 있습니다. [데이터 처리와 외부 연결 안내](PRIVACY.ko.md)

1. **작업할 환경을 선택합니다.** WSL 창에서는 해당 배포판 안의 세션을 읽습니다. 그 창에 Codex 또는 Claude Code 확장을 설치하고 사용하는 도구에 로그인하세요. 한 가지만 설치해도 됩니다. GitHub Copilot 구독은 필요하지 않습니다.
2. **<img src="media/icon.png" width="18" alt=""> AI Session Dock을 설치합니다.** 작업할 VS Code 창의 확장 목록에서 `mjkweon17.ai-session-dock`을 검색하고 **설치**를 누르세요. [GitHub에서 VSIX를 받아 설치](#github에서-설치)할 수도 있습니다.
3. **설치 환경을 확인합니다.** `F1`을 누르고 **AI Session Dock: 설치 환경 확인**을 실행하면 감지한 확장, 실행 파일, SDK가 표시됩니다. 로그인 여부는 확인하지 않습니다. 도구나 경로 설정을 바꿨다면 **Developer: Reload Window**를 실행하세요.
4. **사이드바를 엽니다.** **AI Session Dock: 세션 표시**를 실행하세요. 제목을 누르면 대화를 이어갈 수 있고, **새 세션**을 누르면 새 대화를 시작합니다.

### GitHub에서 설치

[최신 GitHub 릴리스](https://github.com/mjkweon17/ai-session-dock/releases/latest)의 **Assets**에서 이름이 `.vsix`로 끝나는 파일을 받으세요. 작업할 VS Code 창에서 `F1`을 누르고 `Extensions: Install from VSIX...`를 실행한 뒤 내려받은 파일을 선택하세요. 설치가 끝나면 위의 3단계부터 진행하세요.

직접 빌드하려면 Node.js 24, npm, Python 3.10 이상을 준비하고 [소스 저장소](https://github.com/mjkweon17/ai-session-dock) 루트에서 `npm test`와 `npm run package`를 차례로 실행하세요. Windows에서 Python 실행 명령이 `py`라면 두 번째 명령 대신 `py -3 scripts/package.py`를 실행하세요.

## 여러 세션에서 작업하기

| 목록 표시 | 의미와 사용법 |
| --- | --- |
| 왼쪽 파란 선 | 현재 창에 열어 둔 세션입니다. 선이 더 진한 항목이 현재 탭입니다. |
| **작업 중** | 답변을 작성하거나 도구를 실행하고 있습니다. 이 필터를 누르면 진행 중인 세션이 모입니다. |
| **답변 필요** | 원래 탭에서 선택형 질문에 답하세요. 이 세션은 **작업 중**에도 포함됩니다. 일반 대화 속 질문이나 권한 승인 창은 감지 대상에서 제외됩니다. |
| **완료** | 읽지 않은 새 답변이 있습니다. 목록에서 해당 세션을 열면 초록색 점이 사라집니다. 필터를 눌러도 읽음 상태는 바뀌지 않습니다. |

- 지난 대화를 찾을 때는 **모든 프로젝트**로 바꾼 다음 제목이나 이슈 번호를 검색하세요. **더 보기**로 펼치지 않은 제목까지 찾습니다. 자주 쓰는 세션은 별을 눌러 맨 위에 두세요.
- 두 세션을 나란히 보려면 방향키로 항목을 선택하고 `Ctrl+Enter`를 누르세요. macOS에서는 `⌘Enter`입니다. 이미 열린 Codex 세션은 기존 탭에서 활성화됩니다.
- 제목을 바꾸려면 편집 가능한 항목에서 `F2`를 누르세요. 원래 도구에 새 제목을 저장합니다. 즐겨찾기와 읽음 기록은 AI Session Dock에서 따로 관리합니다.

## 남은 사용량과 MCP 연결

<p align="center">
  <a href="docs/usage.png"><img src="docs/usage.png" width="47%" alt="두 도구의 남은 사용량과 Claude의 주간 전체 한도 및 모델별 한도를 나눠 표시한 화면"></a>
  <a href="docs/mcp.png"><img src="docs/mcp.png" width="47%" alt="같은 MCP 서버가 Codex에서는 연결되고 Claude Code에서는 인증이 필요한 상태를 비교한 화면"></a>
</p>

**남은 사용량**을 펼치면 로그인한 계정과 기간별 잔여율, 현지 시간 기준 초기화 시각을 볼 수 있습니다. 초기화 시각 위의 전환 버튼을 누르면 남은 시간으로 바뀝니다. Claude가 전체 한도와 모델별 주간 한도를 제공하면 각각 표시합니다.

**MCP 연결**에서는 폴더별 서버 상태와 도구 이름을 비교합니다. 현재 창에서 각 폴더를 처음 확인할 때 동의를 받습니다. 허용하면 서버 프로그램이 실행되거나 외부 서비스에 연결될 수 있습니다. 연결 확인 중에는 도구를 호출하거나 모델에 메시지를 보내지 않습니다. 개별 대화의 연결 상태와는 다를 수 있습니다.

## 자주 묻는 질문

**목록에서 세션이 안 보여요.**

**현재 작업 영역**은 대화의 작업 폴더가 현재 창의 루트 폴더와 일치할 때만 표시합니다. 하위 폴더에서 시작했다면 **모든 프로젝트**로 바꾸고 필터를 해제한 뒤 새로 고침을 누르세요. 로컬, WSL, 원격 창 중 어디에서 대화를 시작했는지도 확인하세요. [도구 감지와 경로 설정](docs/guide.ko.md#도구-감지)

**목록에는 있는데 열거나 제목을 바꿀 수 없어요.**

대화를 열려면 해당 도구의 VS Code 확장이 필요합니다. Claude Code는 첫 번째 작업 폴더나 관련 Git 작업 트리에서 대화를 재개합니다. 안내가 나오면 원래 폴더를 새 창에서 여세요. 호환되는 Claude Agent SDK가 없으면 로컬 기록이 읽기 전용으로 보일 수 있습니다. 화면 공유 모드에서도 제목 변경은 꺼집니다.

**탭에서 답변을 읽었는데 왜 완료 표시가 남나요?**

AI Session Dock 목록에서 열었을 때 읽음으로 처리합니다. 그 세션을 목록에서 다시 선택하세요. 이후 새 답변이 오면 점이 다시 표시됩니다.

**화면을 공유할 때 무엇을 가릴 수 있나요?**

사이드바 제목 옆에서 눈을 가로지르는 빗금 아이콘을 누르세요. 제목은 번호로 바뀌고 폴더명, 이메일, MCP 목록이 숨겨집니다. 다른 탭과 대화 상자는 그대로 보입니다. 이메일만 가리려면 `aiSessionDock.hideEmail`을 켜세요. 두 설정 모두 사용량 조회는 유지합니다.

**대화 기록은 어디에 저장되나요?**

원래 도구가 대화를 저장하고 보관 기간을 정합니다. AI Session Dock은 로컬 세션 정보와 기록 일부를 읽으며 별도 계정, 대화 저장 서버, 이용 통계 수집 서비스를 운영하지 않습니다. `AI Session Dock: 로컬 데이터 초기화…`를 실행하고 확인하면 즐겨찾기, 읽음 기록, 패널 상태 등을 지웁니다. 원래 대화, 제목과 VS Code 설정은 유지됩니다.

[상세 사용법](docs/guide.ko.md) · [문제 신고](https://github.com/mjkweon17/ai-session-dock/issues) · [MIT 라이선스](https://github.com/mjkweon17/ai-session-dock/blob/main/LICENSE)

공개 이슈에 글을 올릴 때는 개인 세션 제목, 경로, 이메일, 서버 이름과 인증 정보를 지워 주세요. AI Session Dock은 OpenAI, Anthropic, Microsoft와 제휴 관계가 없는 독립 프로젝트입니다.
