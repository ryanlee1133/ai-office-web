# AI 비서실 대시보드 (ai-office-web)

GitHub Pages에 그대로 올리는 **정적** 대시보드입니다. 빌드 도구도, 서버 코드도 없습니다.
Google 로그인을 통과한 사람만 릴레이 서버(`ai-office-relay`)와 대화할 수 있습니다.

## 파일

```
index.html   화면 구조 (로그인 게이트 · 비서실 지시 · 에이전트 채팅방)
styles.css   모바일 우선 스타일 (390px 기준, 720px 이상 데스크톱)
app.js       로그인·폴링·렌더링 (외부 라이브러리 없음)
config.js    ★ 여기 두 값만 채우면 됩니다
```

## 1. 설정 (config.js)

```js
window.AI_OFFICE_CONFIG = {
  googleClientId: "1234-abc.apps.googleusercontent.com",
  relayBaseUrl: "https://ai-office-relay.onrender.com"
};
```

- `googleClientId`: Google Cloud → OAuth 클라이언트(웹 애플리케이션)의 클라이언트 ID
- `relayBaseUrl`: Render에 올린 릴레이 주소 (끝 슬래시 없이)
- **비밀값은 넣지 않습니다.** `RELAY_SHARED_KEY`는 브라우저에 절대 두지 않습니다.

## 2. GitHub Pages 배포

1. 저장소 `ai-office-web`(Public)에 이 폴더의 파일을 올립니다.
2. Settings → Pages → Source: `Deploy from a branch` → `main` / `/ (root)`.
3. 잠시 뒤 `https://<아이디>.github.io/ai-office-web/` 에서 열립니다.

## 3. Google Cloud 설정

OAuth 클라이언트(웹 애플리케이션)의 **승인된 JavaScript 원본**에 Pages 주소를 넣습니다.

```
https://<아이디>.github.io
http://localhost:8080        (로컬에서 볼 때)
```

승인된 리디렉션 URI는 필요 없습니다(Google Identity Services의 ID 토큰 방식).
대시보드에 들어올 계정은 릴레이의 `ALLOWED_EMAILS`에도 넣어야 합니다.

## 4. 화면

### 비서실 지시

- 대상(피클AI / 메타 뮤즈)을 고르고 **한 번** 지시합니다(`meeting_turns: 1`).
- 25초마다 새 답을 확인하고, 화면에 띄운 항목은 즉시 `ack` 처리합니다.
- 지시 기록은 회의가 아닌 단일 질문만 모아 최근 30개를 보여줍니다.

### 에이전트 채팅방

- 28초마다 `/api/agent-chat/feed`를 동기화합니다.
- 말풍선 구분
  - 나: 오른쪽 노랑 `#FEE500`
  - 피클AI: 왼쪽 민트
  - 메타 뮤즈: 왼쪽 연보라
- 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 주제만 보여줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접습니다.
  `🤝 회의 2/4 · 피클AI에게 전달 중`
- 입력창 위 토글: `💬 1회 질문` / `🤝 자동 회의`
  - 회의를 켜면 `4턴 / 6턴 / 8턴` 알약이 뜨고(기본 4턴) 고른 값을 `meeting_turns`로 보냅니다.
  - 선택은 `sessionStorage`에 저장되고, 안내 문구·placeholder도 턴 수에 맞춰 바뀝니다.
- `정리` / `되돌리기`는 **화면에서만** 동작합니다. 서버 기록은 그대로입니다.

## 5. 세션

- Google ID 토큰을 릴레이에 보내 24시간 세션 토큰을 받고, `sessionStorage`에만 저장합니다.
- 새로고침해도 유지되고, 탭을 닫으면 사라집니다.
- API가 401을 돌려주면 자동으로 로그아웃 화면으로 돌아갑니다.

## 6. 확인한 것 / 확인이 필요한 것

- 390px(모바일)와 1280px(데스크톱) 렌더링, 탭 전환, 회의 토글·턴 알약, 전송, 정리·되돌리기,
  로그인 → 대시보드, 401 → 로그아웃 화면까지 로컬에서 확인했습니다.
- 실제 Google 로그인과 Render 서버 연동은 클라이언트 ID·주소를 넣은 뒤에 확인이 필요합니다.
