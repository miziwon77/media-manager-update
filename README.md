# 미디어 폴더 관리자 — 업데이트 서버

이 저장소는 **미디어 폴더 관리자** 프로그램의 자동 업데이트용입니다. 사진이나 개인 정보는 들어 있지 않고 프로그램 파일만 있습니다.

- `latest.json` — 최신 버전 번호, 바뀐 점, 파일 목록과 확인값(sha256)
- `releases/<버전>/ui/index.html` — 화면
- `releases/<버전>/code/app-main.js`, `preload.js` — 기능

프로그램은 실행할 때 `latest.json`을 확인하고, 새 버전이 있으면 버전 표시 위 말풍선으로 업데이트를 물어봅니다.
업데이트를 누르면 파일을 내려받아 확인값을 검사한 뒤 교체하고 다시 시작합니다.

새 버전 올리기: `releases/<버전>/` 에 파일을 넣고 `node tools/publish.js <버전> "바뀐 점" ...` 실행 후 커밋.

## 원격 기능 스위치 (`latest.json`의 `flags`, Ver 1.2.0.5부터)
다른 PC에서 문제가 생기면, 새 버전을 배포하지 않고 아래 값만 `false`로 바꿔 커밋하면 다음 실행부터 그 기능이 꺼집니다.
- `quickShare` — Quick Share 바로 보내기 (끄면 메뉴에서 사라지고 탐색기로 안내)
- `hideTaskbar` — 전체화면에서 Quick Share·탐색기 동안 작업표시줄 숨기기
- `rotateSave` — 회전을 JPG 원본(EXIF 방향)에 저장 (끄면 프로그램 안에서만 기억)

## 2.0 (한눈 / HANNUN) 부터
- 2.x 버전은 **latest-v2.json** 을 씁니다. 1.x(미디어 폴더 관리자)는 latest.json 만 보므로 2.0이 1.x에 잘못 설치되지 않습니다.
- 배포: `releases/<2.x 버전>/` 에 ui/index.html, code/app-main.js, code/preload.js 복사 → `node tools/publish.js <버전> "바뀐 점"...` (2.x면 자동으로 latest-v2.json 생성, flags 이어받음) → 커밋·푸시
- 기능 끄기 스위치도 2.0부터는 latest-v2.json 의 "flags" 를 고치면 됩니다.
