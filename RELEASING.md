# Releasing AI Session Dock

[한국어](#한국어) · [Release workflow](https://github.com/mjkweon17/ai-session-dock/actions/workflows/release.yml) · [Marketplace](https://marketplace.visualstudio.com/items?itemName=mjkweon17.ai-session-dock) · [GitHub Releases](https://github.com/mjkweon17/ai-session-dock/releases)

**Increasing the version on `main` requests a public release.** Regular pushes and pull requests run checks only. Use a normal push or merge so the workflow can compare the previous and current commits.

1. Review the changes and run `npm test` and `python3 -B -m unittest discover -s test -p "*_test.py"`.
2. Run `npm run bump -- patch --dry-run` to see the next version. Choose `patch` for fixes, `minor` for compatible features or `major` for breaking changes. To prepare it, run `npm run bump -- patch` with the chosen part. On Windows you can use `py -3 scripts/version.py patch`. The command changes three files locally without committing, tagging or publishing.
3. Review `package.json`, `PRIVACY.md` and `PRIVACY.ko.md` together. The bump updates the version headers only. If data handling changed, update the content and dates separately. Commit the three files with the changes to ship.
4. When that version reaches `main`, Linux, macOS and Windows checks run. The workflow uploads the tested Ubuntu VSIX to Marketplace, waits for validation and compares the published SHA-256. Only then does it tag the tested commit and attach the same VSIX and `SHA256SUMS` to the GitHub release.

### Manual actions and recovery

On **Actions → Release → Run workflow**, choose `main`.

| Operation | Result |
| --- | --- |
| `preview` (default) | Simulates a patch bump on disposable checkouts. Runs the matrix and checks the next version against both services. The test file is an Actions artifact for 14 days. No commit, tag or publication. |
| `verify-auth` | Exchanges a GitHub OIDC token for a short-lived Marketplace credential, then discards it without uploading. |
| `publish` | Tests and publishes the current commit. Enter the exact version in `package.json` without a leading `v`. |

If a release stops, check the [publisher portal](https://marketplace.visualstudio.com/manage) and GitHub for a pending validation, error or partial draft. **Re-run the failed jobs on the original commit** after resolving the issue. If its artifact expired, re-run all jobs on that run. The workflow can resume a pending submission or reuse a validated identical package. It stops on conflicting tags, different checksums and downgrades. Resolve any partial draft before retrying. Never move a published tag or reuse a version for different bytes.

### Authentication

The `marketplace` GitHub environment permits only the `main` branch. Its [Trusted Publishing policy](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing) belongs to publisher `mjkweon17` and names owner `mjkweon17`, repository `ai-session-dock`, workflow `release.yml` and environment `marketplace`. Only the Marketplace job gets OIDC permission, and only the GitHub release job gets repository write permission. No long-lived Marketplace token is required. When updating the pinned CLI in `.github/vsce`, test both manual checks because the authentication check uses an internal vsce module.

## 한국어

**`main`에 버전을 올리면 공개 배포가 시작됩니다.** 같은 버전의 일반 변경과 풀 리퀘스트는 검사만 실행합니다.

1. `npm test`와 `python3 -B -m unittest discover -s test -p "*_test.py"`로 변경 사항을 검사합니다.
2. `npm run bump -- patch --dry-run`으로 다음 버전을 확인합니다. 버그 수정은 `patch`, 호환되는 새 기능은 `minor`, 호환성이 깨지는 변경은 `major`를 선택하세요.
3. `npm run bump -- patch`를 실행하면 `package.json`, `PRIVACY.md`, `PRIVACY.ko.md`의 버전만 바뀝니다. Windows에서는 `py -3 scripts/version.py patch`도 사용할 수 있습니다. 개인정보 처리 방식이 바뀌었다면 안내문과 날짜도 검토하세요. 세 파일과 배포할 변경을 함께 커밋합니다.
4. 변경을 `main`에 반영하면 Windows, macOS, Linux 검사를 거칩니다. Ubuntu에서 설치를 확인한 VSIX를 Marketplace에 제출합니다. 검증을 통과하고 SHA-256이 일치하면 같은 파일과 `SHA256SUMS`를 GitHub에 올리고 검사한 커밋에 태그를 붙입니다.

[Actions → Release](https://github.com/mjkweon17/ai-session-dock/actions/workflows/release.yml)의 **Run workflow**에서 `main`을 선택할 수 있습니다. 기본값 `preview`는 임시 작업 폴더에서 다음 패치 버전을 시험합니다. 설치 파일은 14일간 실행 결과에 보관하며 배포하지 않습니다. `verify-auth`는 파일을 올리지 않고 인증만 확인합니다. `publish`는 현재 커밋을 실제로 배포하므로 버전을 `v` 없이 정확히 입력하세요.

오류가 발생하면 [게시자 관리](https://marketplace.visualstudio.com/manage)의 검증 상태와 GitHub의 미완성 릴리스 초안을 확인하세요. 원인을 해결한 뒤 **실패한 원래 실행에서 Re-run failed jobs**를 선택합니다. 파일 보관 기간이 지났다면 원래 실행에서 전체 작업을 다시 실행하세요. 검증 중이면 기다리고, 이미 검증된 동일 파일은 다시 올리지 않습니다. 태그가 가리키는 커밋이나 파일이 다르면 중단합니다. 이미 공개한 파일에 수정이 필요하면 새 버전으로 배포하세요.
