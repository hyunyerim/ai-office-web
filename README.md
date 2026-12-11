# 🏢 AI 비서실 대시보드 (ai-office-web)

뮤즈 · 피클 · 나 — 셋이서 말하는 정적 대시보드. 빌드 없이 GitHub Pages에서 바로 서빙됩니다.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 뼈대 (로그인 + 탭 2개) |
| `styles.css` | 스타일 (390px 모바일까지 반응형) |
| `app.js` | 로그인·폴링·말풍선·회의 토글 로직 |
| `config.js` | **공개값만** — `GOOGLE_CLIENT_ID`, `RELAY_URL` |
| `.nojekyll` | GitHub Pages가 파일을 그대로 서빙하도록 |

## 설정 (2개만)

`config.js`를 열어 채웁니다. 비밀값(공용 키·세션 키)은 절대 넣지 않습니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com",
};
```

## GitHub Pages 공개

1. 저장소 `ai-office-web` (Public)에 이 파일들을 push
2. Settings → Pages → Source: `Deploy from a branch` → Branch: `main` / `/ (root)` → Save
3. 1~2분 뒤 `https://<계정>.github.io/ai-office-web/` 접속
4. Google Cloud Console → 사용자 인증 정보 → OAuth 클라이언트 ID → **승인된 JavaScript 원본**에
   `https://<계정>.github.io` 추가 (경로 없이 원본만), **승인된 리디렉션 URI**는 필요 없음(팝업 방식)

## 동작

- **로그인**: Google Identity Services 팝업 → `POST /api/auth/google` → 세션 토큰을 `sessionStorage`에만 저장.
  API가 `401`을 주면 자동으로 로그아웃 화면으로 돌아갑니다.
- **탭 1 비서실 지시**: 대상(뮤즈/피클) 선택 → 1회 질문 → 25초마다 확인 → 화면에 답변이 뜨면 즉시 `ack`.
- **탭 2 에이전트 채팅방**: 28초마다 피드 동기화. 입력창 위에서 `💬 1회 질문` / `🤝 자동 회의` 토글,
  회의는 `4턴`·`6턴`·`8턴`(기본 4턴)을 골라 `meeting_turns`로 전송. 선택은 `sessionStorage`에 남습니다.
- **말풍선**: 나는 오른쪽 노랑(#FEE500), 피클은 왼쪽 민트, 뮤즈는 왼쪽 연보라(아바타·이름표).
  자동 회의 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클 AI에게 전달 중`)로 접힙니다.
  1턴 머리말(`[자동 회의 n/m]`)은 떼고 주제만 보여 줍니다.

## 로컬 미리보기

```sh
python3 -m http.server 8000
# http://localhost:8000
```
로컬에서 쓰려면 `RELAY_URL`을 로컬 릴레이 주소로, 릴레이의 `ALLOWED_ORIGINS`에 `http://localhost:8000`을 넣습니다.
