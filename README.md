# 겹빛 (Gyeopbit) 프로토타입

> 함께 겹쳐야 완성되는 캔버스. 관객의 스마트폰이 펜이 되고, 프로젝터로 비춘 벽이 캔버스가 됩니다.

설계와 일정은 [`docs/개발계획서.md`](docs/개발계획서.md)를 보세요.

## 빠른 시작

Node.js 20 이상이 필요합니다.

```bash
npm install
```

```bash
npm start
```

| 화면 | 주소 | 누가 |
|---|---|---|
| 관객 폰 웹앱 | `/` | QR로 접속한 관객 |
| 표시 화면 | `/display?token=…` | 프로젝터에 연결한 노트북 (전체화면) |
| 운영자 | `/admin` | 운영자 (기본 비밀번호 `gyeopbit`) |

표시 화면은 **토큰이 있어야** 열립니다. 서버를 켜면 콘솔에 `표시 화면: http://localhost:3000/display?token=...` 주소가 나옵니다. 그 주소로 한 번 열면 토큰이 그 브라우저에 저장되고 주소창에서는 지워지므로, 다음부터는 `/display`만 열어도 됩니다. `DISPLAY_TOKEN`을 주지 않으면 처음 켤 때 토큰을 만들어 `data/.display-token`에 저장하고 다음 실행부터 다시 씁니다 (운영 모드에서는 `DISPLAY_TOKEN` 필수).

노트북 한 대에서 확인만 하려면 콘솔에 나온 표시 화면 주소와 `http://localhost:3000/?input=touch`를 브라우저 창 두 개로 띄우면 됩니다. PC는 카메라·방향 센서가 없으니 `얼굴 인식 없이 참여`를 누르면 됩니다.

## 표시 화면 구조

![표시 화면](docs/screenshots/display-layout.png)

표시 화면(무대)은 1920×1080이고, 세 부분으로 나뉩니다.

| 영역 | 위치 | 내용 |
|---|---|---|
| 위 띠 | 위 140px | 로고, 카메라 표식 자리 8개 |
| **그림 영역** | 가운데 1920×800 | 캔버스. 선 좌표·명도 측정·스냅샷은 모두 이 영역 기준 |
| 아래 띠 | 아래 140px | 왼쪽 안내와 참여 인원, 가운데 표식 자리 6개, 오른쪽 QR |

- 폰의 터치 패드는 그림 영역과 같은 비율(2.4:1)입니다. 패드의 네 모서리가 그림 영역의 네 모서리입니다.
- 카메라 표식(ArUco)은 아직 그리지 않습니다 (입력 정확도 계획 P2). 자리만 보려면 `/display?slots=1`로 엽니다. 점선 사각형과 id가 나옵니다.
- 투사 보정(`C`)은 띠까지 포함한 무대 전체에 걸립니다.
- 크기와 표식 배치는 `server/config.js`의 `stage`, `paint`, `band`, `markers`에 있습니다.

## 폰으로 접속하기 (로컬 + 터널)

카메라와 방향 센서는 **HTTPS에서만** 동작합니다. 노트북에서 서버를 켜고 터널로 HTTPS 주소를 만듭니다.

```bash
npm start
```

다른 터미널에서 (cloudflared 설치 필요: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/):

```bash
cloudflared tunnel --url http://localhost:3000
```

출력된 `https://xxxx.trycloudflare.com` 주소로 **표시 화면도 열어야** QR이 그 주소를 가리킵니다 (`https://xxxx.trycloudflare.com/display?token=<콘솔에 나온 토큰>`). 고정하려면 서버를 켤 때 `PUBLIC_URL`을 줍니다.

```bash
PUBLIC_URL=https://xxxx.trycloudflare.com ADMIN_PASSWORD=바꾸세요 DISPLAY_TOKEN=바꾸세요 npm start
```

전시 운영 때는 `NODE_ENV=production`으로 켭니다. 이때 `ADMIN_PASSWORD`가 비었거나 기본값(`gyeopbit`)이면, 또는 `DISPLAY_TOKEN`이 비었으면 서버가 이유를 출력하고 시작하지 않습니다.

ngrok을 쓴다면 `ngrok http 3000`도 같습니다.

## 표시 화면 단축키

| 키 | 기능 |
|---|---|
| `F` | 전체화면 |
| `C` | 투사 보정 (모서리 4개를 끌어 벽면에 맞춤, `R` 초기화) |
| `H` | 상태 정보 (모드, 명도, 참여 인원) |
| `Q` | QR과 안내 문구 보이기/숨기기 |

혼색 튜닝: `/display?glaze=0.22&mixT=0.5`, 카메라 표식 자리 보기: `/display?slots=1`

## 관객 폰 테스트용 주소 옵션

| 옵션 | 뜻 |
|---|---|
| `?input=touch` / `?input=aim` | 입력 방식 고정 |
| `?debug=<토큰>&reset` | 이 기기에 저장된 색·아이디 초기화 (디버그 토큰 필요) |
| `?debug=<토큰>&hue=200` | 얼굴 인식을 건너뛰고 색상각 지정 (시연·테스트용, 디버그 토큰 필요) |

`?reset`과 `?hue`는 서버를 켤 때 준 `DEBUG_TOKEN`과 `?debug=` 값이 같을 때만 동작합니다. 토큰 확인은 IP별로 1분에 10회까지만 받습니다. 토큰이 없거나 틀리면 두 옵션은 무시되고 주소에서 지워집니다. 한 사람(기기)의 색은 처음 참여할 때 서버에 저장되며, 그 뒤에는 폰이 다른 색을 보내도 바뀌지 않습니다.

## 측정 도구 (지연·과녁 테스트)

### 지연

운영자 화면 위쪽에 두 값이 나옵니다 (단위 ms, `p50 / p95`, 센서 처리 시간 제외).

- **손 → 서버**: 폰이 좌표를 보낸 시각부터 서버가 받은 시각까지. 지금 참여 중인 사람들 기준이며, 참여자 표에는 사람별 값이 나옵니다.
- **손 → 화면**: 폰이 보낸 시각부터 표시 화면이 그 선을 그린 프레임까지. 표시 화면이 5초마다 보고합니다.

폰과 표시 화면은 접속할 때마다 서버와 시계를 맞춥니다 (5번 왕복 중 가장 빠른 왕복 기준). 참여가 끝날 때마다 입력 방식·좌표 수·지연 요약이 `data/inputlog/`에 한 줄씩 남습니다.

### 과녁 테스트

겨누기 정확도를 잽니다. 시작하기 전에 **투사면의 실제 가로 길이**를 `PHYSICAL_WIDTH_M`(m, 기본 3.0)으로 줘야 과녁이 실제 지름 20cm가 됩니다.

```bash
PHYSICAL_WIDTH_M=2.4 npm start
```

1. 운영자 화면 '과녁 테스트'에서 **과녁 테스트 시작**을 누릅니다. 표시 화면의 그림 영역에 과녁(원 + 중심점)이 나옵니다.
2. 관객(또는 시험자)이 과녁을 겨누고 **0.3초 이상** 누른 채 짧게 긋습니다. 이 한 획이 시도 1회입니다.
   - 획 점들의 가로·세로 중앙값이 원 안이면 성공입니다.
   - 시도가 끝나면 과녁이 다른 자리로 옮겨 갑니다.
   - 시험 중에 그은 선은 손을 떼고 0.5초 뒤에 지워지며, 캔버스에 남지 않습니다.
3. 운영자 표에서 입력 방식(겨누기·터치)별 시도, 성공, 성공률, 평균 거리(cm)를 봅니다.
   - **CSV 내려받기**로 시도 기록을 받습니다.
   - **결과 초기화**는 화면의 표만 비웁니다. 파일 `data/targettest/`는 그대로 남습니다.
4. 끝나면 **과녁 테스트 끝내기**를 누릅니다.

## 설정 (환경변수)

| 변수 | 기본값 | 설명 |
|---|---|---|
| `PORT` | 3000 | |
| `PUBLIC_URL` | (요청 주소) | QR에 넣을 공개 주소 |
| `ADMIN_PASSWORD` | `gyeopbit` | 운영자 화면 비밀번호 |
| `DISPLAY_TOKEN` | (`data/.display-token`) | 표시 화면 접속·스냅샷 업로드 토큰. 운영 모드에선 필수 |
| `DEBUG_TOKEN` | (없음) | 폰의 `?reset`·`?hue` 테스트 옵션을 여는 토큰. 비워 두면 아무도 못 씀 |
| `MAX_ACTIVE` | 10 | 동시에 그리는 최대 인원 |
| `SESSION_MS` | 600000 | 1인 참여 시간 (10분) |
| `GRACE_MS` | 60000 | 연결이 끊겨도 자리를 지키는 시간 |
| `BRIGHTNESS_STAT` | `mean` | 명도 기준: `mean`(평균) 또는 `median`(중앙값) |
| `RECOVERY_ENTER` / `RECOVERY_EXIT` | 45 / 60 | 회복 모드 진입/복귀 명도 |
| `AUTOSAVE_MS` | 60000 | 자동 저장 주기 |
| `SNAPSHOT_MS` | 10000 | 타임랩스 스냅샷 주기 |
| `PHYSICAL_WIDTH_M` | 3.0 | 투사면의 실제 가로 길이(m). 과녁 크기(지름 20cm)를 px로 바꿀 때 씀 |
| `DATA_DIR` | `./data` | 저장 위치 |
| `TZ_NAME` | `Asia/Seoul` | 날짜별 파일(daily, snapshots, inputlog, targettest)의 기준 시간대 |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | (없음) | 넣으면 소셜 로그인으로 색 저장 기능이 켜짐 |

## 저장과 기록

캔버스는 날짜가 바뀌어도 지워지지 않고 끝까지 쌓입니다. 운영자 화면의 '캔버스 비우기 (보관 후 새로 시작)'를 누르고 두 번 확인했을 때만 비워집니다.

- `data/canvas/current.json`: 지금 캔버스의 모든 선과 관객별 색. 1분마다(그리고 서버를 끌 때) 저장하며, 서버를 다시 켜면 날짜와 상관없이 이 파일을 복구합니다.
- `data/canvas/daily/YYYY-MM-DD.json`: 날짜별 백업. 저장할 때마다 같은 내용을 덮어써서 그날의 마지막 상태가 남습니다. `current.json`이 깨지면 가장 최근 백업으로 대신 복구합니다.
- `data/canvas/archive/<시각>.json`: 운영자가 캔버스를 비우기 직전의 캔버스.
- `data/canvas/archive/<시각>_layout-v1.json`: 화면 구조가 바뀌기 전(1920×1080 좌표) 캔버스의 원본. 이런 파일이 있으면 서버를 켤 때 **한 번만** 여기에 보관하고 빈 캔버스로 시작합니다 (관객별 색은 유지).
- 이전 버전의 `data/canvas/YYYY-MM-DD.json`만 있으면, 처음 켤 때 가장 늦은 날짜 파일을 읽어 `current.json`으로 옮겨 갑니다.
- `data/snapshots/YYYY-MM-DD/*.jpg`: 그림 영역(1920×800) 스냅샷 (바뀐 경우에만 저장).
- `data/inputlog/YYYY-MM-DD.jsonl`: 참여 1회마다 한 줄 (끝난 이유, 참여 시간, 선·좌표 수, 입력 방식, 지연 p50/p95, 브라우저, 언어). 사진·영상·얼굴 정보는 넣지 않습니다.
- `data/targettest/YYYY-MM-DD.jsonl`: 과녁 테스트 시도마다 한 줄 (성공 여부, 거리 px·cm, 점 수).
- 타임랩스 영상 만들기 (ffmpeg 필요). 결과는 `data/timelapse/`에 생깁니다.
  - 하루치: `npm run timelapse -- 2027-06-01` → `gyeopbit-2027-06-01.mp4`
  - 전체 기간: `npm run timelapse -- all` → 모든 날짜를 날짜순으로 이어 `gyeopbit-all.mp4`
  - 뒤에 fps를 붙일 수 있습니다 (기본 24): `npm run timelapse -- all 30`
  - 예전 1920×1080 스냅샷과 지금 1920×800 스냅샷이 섞여 있어도, 비율을 지킨 채 1920×1080 영상 가운데에 놓습니다 (위아래 검은 여백).

## 테스트

```bash
npm test
```

## 라이선스 주의

물감 혼색에 쓰는 [Mixbox](https://github.com/scrtwpns/mixbox)는 **CC BY-NC 4.0(비상업)** 라이선스입니다. 교내·비영리 전시는 괜찮지만, 유료 운영이나 상업적 활용에는 별도 라이선스가 필요합니다.
