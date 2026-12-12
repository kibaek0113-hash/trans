# VN Only Trans — 베트남어만 안경에 (Even G2)

Even Realities G2 안경용 웹앱(Even Hub 플러그인)입니다.
**베트남어로 들린 말만** 한국어로 번역해 안경 렌즈에 자막으로 띄웁니다.
내가 한 한국어, 영어, 태국어, 주변 소음은 렌즈에 올라가지 않습니다.

- **기본 모드 — 베트남어만 안경에**: 베트남어 발화만 `vi`로 분류되어 한국어 번역이 렌즈에 표시됩니다. 나머지는 폰 로그에만 흐리게 남습니다.
- **선택 모드 — 한국어도 폰에 표시**: 내가 한국어로 말하면 베트남어로 번역해 폰 화면에 크게 보여주고( 🔊 읽어주기 포함 ), 안경에는 여전히 베트남어 → 한국어만 올라갑니다.

번역은 무료로 발급하는 **Google Gemini API 키** 하나로 동작합니다.

## 설치 (컴퓨터 필요 없음)

1. 구글 계정으로 <https://aistudio.google.com/apikey> 에 들어가 **API 키 만들기** → 키 복사(무료).
2. 폰의 Even 앱 → **개발자 모드(Developer Mode) → Scan**.
3. 아래 QR을 스캔합니다.

   <img src="docs/install-qr.png" width="220" alt="설치 QR">

   주소: `https://kibaek0113-hash.github.io/even-g2-vi-ko-translator/`
4. 앱이 열리면 **설정 · Gemini API 키**에 키를 붙여넣고 **키 확인** → **저장하고 다시 연결**.

## 사용법

| 조작 | 동작 |
|---|---|
| 안경(템플/링) 한 번 탭 | 일시정지 / 다시 시작 (일시정지하면 마이크도 꺼짐) |
| 안경 두 번 탭 | 앱 종료 |
| 폰 모드 버튼 | "베트남어만 안경에" ⇄ "한국어도 폰에 표시" (즉시 적용) |
| 폰 "다시 읽기" | 내 마지막 한국어의 베트남어 번역을 소리로 읽음 |
| 폰 "크게 보기" | 베트남어 번역을 화면 가득 표시 (상대에게 보여주기) |

설정 항목: Gemini API 키, Gemini 모델, 마이크(안경/폰), 자동 읽어주기, 읽기 속도, (고급) 렌즈에 내가 한 말도 표시.

## 왜 렌즈에 베트남어가 안 나오나요

렌즈는 576×288 픽셀에 한 줄에 한글 40자 남짓이 들어갑니다. 상대의 베트남어 원문까지 같이 올리면 자막이 두 배로 밀려 읽기 어려워지고, G2 글꼴에서 베트남어 발음 기호(ế, ạ, ử …)가 제대로 그려지는지도 아직 안경에서 확인되지 않았습니다.
그래서 렌즈에는 **한국어 번역만** 올리고, 베트남어 원문은 폰 화면·음성으로만 보여줍니다.
번역문에 베트남어가 섞여 들어와도 렌즈에 보내기 전에 걸러냅니다(`src/lens.ts`).

## 동작 구조

```
안경 마이크 (PCM 16kHz) → Even 앱 WebView (이 앱)
        │                  ├─ VAD: 말이 끝난 구간만 잘라 WAV로 감쌈
        │                  └─ Gemini generateContent (gemini-flash-lite-latest)
        │                        └ { language: vi|ko|other, original, translation }
        ├── language === "vi"  → 렌즈: 한국어 번역 (textContainerUpgrade)
        └── language === "ko"  → 폰: 베트남어 큰 글씨 + 읽어주기 (선택 모드)
```

| 파일 | 역할 |
|---|---|
| `src/gemini.ts` | 프롬프트·요청·응답 파싱, 키 확인 |
| `src/gemini-stream.ts` | 문장 단위 요청을 말한 순서대로 처리 |
| `src/vad.ts` | 소리 크기로 발화 시작/끝 검출, 16kHz PCM |
| `src/lens.ts` | 렌즈에 올릴 텍스트 선별(베트남어 발화만)·줄바꿈·글자 거르기 |
| `src/transcript.ts` | 발화 목록(`vi`/`ko`/`other`) |
| `src/glasses.ts` | Even Hub SDK 연결, 브라우저 미리보기 대체 구현 |
| `src/ui.ts`, `index.html`, `src/styles.css` | 폰 화면 |
| `src/settings.ts` | 설정 저장(localStorage / Even 앱 저장소) |

## 개발

```bash
npm install
npm run dev        # http://localhost:5173 (브라우저 미리보기 가능)
npm test           # 46개 단위 테스트
npm run build      # dist/ (상대 경로 base './')
```

`npm run dev` 후 컴퓨터 브라우저에서 열면 안경 없이도 “렌즈 미리보기”와 PC 마이크로 시험할 수 있습니다.
실제 안경에서 개발 모드로 띄우려면 같은 Wi-Fi에서 `npx evenhub qr --url http://<PC IP>:5173`.

`dist/`는 `gh-pages` 브랜치로 배포됩니다 (`.github/workflows/pages.yml`은 `main` 푸시 시 자동 빌드·배포용).

## 알아둘 점

- 한 문장이 끝나고 **1~3초 뒤** 번역이 표시됩니다(문장 단위 요청). 말하는 도중 자막은 지원하지 않습니다.
- Gemini 무료 한도에는 **분당 요청 수 제한**이 있습니다. 걸리면 폰 화면에 안내가 뜨고 잠시 뒤 자동으로 다시 됩니다.
- Gemini 무료 등급으로 보낸 음성은 구글 서비스 개선에 쓰일 수 있습니다. 민감한 대화에는 유료 등급 사용을 권장합니다.
- API 키는 이 기기(Even 앱 저장소 + WebView localStorage)에만 저장됩니다. 키가 든 폰을 남에게 넘기지 마세요.
- 실제 안경에서 번역 품질·분류 정확도는 아직 현장 검증 전입니다. 오분류가 잦으면 설정에서 모델 이름을 `gemini-2.5-flash` 등으로 바꿔 보세요.
