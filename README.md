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
| 표시 화면 | `/display` | 프로젝터에 연결한 노트북 (전체화면) |
| 운영자 | `/admin` | 운영자 (기본 비밀번호 `gyeopbit`) |

노트북 한 대에서 확인만 하려면 `http://localhost:3000/display`와 `http://localhost:3000/?input=touch`를 브라우저 창 두 개로 띄우면 됩니다. PC는 카메라·방향 센서가 없으니 `얼굴 인식 없이 참여`를 누르면 됩니다.

## 폰으로 접속하기 (로컬 + 터널)

카메라와 방향 센서는 **HTTPS에서만** 동작합니다. 노트북에서 서버를 켜고 터널로 HTTPS 주소를 만듭니다.

```bash
npm start
```

다른 터미널에서 (cloudflared 설치 필요: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/):

```bash
cloudflared tunnel --url http://localhost:3000
```

출력된 `https://xxxx.trycloudflare.com` 주소로 **표시 화면도 열어야** QR이 그 주소를 가리킵니다. 고정하려면 서버를 켤 때 `PUBLIC_URL`을 줍니다.

```bash
PUBLIC_URL=https://xxxx.trycloudflare.com ADMIN_PASSWORD=바꾸세요 npm start
```

ngrok을 쓴다면 `ngrok http 3000`도 같습니다.

## 표시 화면 단축키

| 키 | 기능 |
|---|---|
| `F` | 전체화면 |
| `C` | 투사 보정 (모서리 4개를 끌어 벽면에 맞춤, `R` 초기화) |
| `H` | 상태 정보 (모드, 명도, 참여 인원) |
| `Q` | QR 안내 보이기/숨기기 |

혼색 튜닝: `/display?glaze=0.22&mixT=0.5`

## 관객 폰 테스트용 주소 옵션

| 옵션 | 뜻 |
|---|---|
| `?input=touch` / `?input=aim` | 입력 방식 고정 |
| `?debug=<토큰>&reset` | 이 기기에 저장된 색·아이디 초기화 (디버그 토큰 필요) |
| `?debug=<토큰>&hue=200` | 얼굴 인식을 건너뛰고 색상각 지정 (시연·테스트용, 디버그 토큰 필요) |

`?reset`과 `?hue`는 서버를 켤 때 준 `DEBUG_TOKEN`과 `?debug=` 값이 같을 때만 동작합니다. 토큰이 없거나 틀리면 두 옵션은 무시되고 주소에서 지워집니다. 한 사람(기기)의 색은 처음 참여할 때 서버에 저장되며, 그 뒤에는 폰이 다른 색을 보내도 바뀌지 않습니다.

## 설정 (환경변수)

| 변수 | 기본값 | 설명 |
|---|---|---|
| `PORT` | 3000 | |
| `PUBLIC_URL` | (요청 주소) | QR에 넣을 공개 주소 |
| `ADMIN_PASSWORD` | `gyeopbit` | 운영자 화면 비밀번호 |
| `DEBUG_TOKEN` | (없음) | 폰의 `?reset`·`?hue` 테스트 옵션을 여는 토큰. 비워 두면 아무도 못 씀 |
| `MAX_ACTIVE` | 10 | 동시에 그리는 최대 인원 |
| `SESSION_MS` | 600000 | 1인 참여 시간 (10분) |
| `GRACE_MS` | 60000 | 연결이 끊겨도 자리를 지키는 시간 |
| `BRIGHTNESS_STAT` | `mean` | 명도 기준: `mean`(평균) 또는 `median`(중앙값) |
| `RECOVERY_ENTER` / `RECOVERY_EXIT` | 45 / 60 | 회복 모드 진입/복귀 명도 |
| `AUTOSAVE_MS` | 60000 | 자동 저장 주기 |
| `SNAPSHOT_MS` | 10000 | 타임랩스 스냅샷 주기 |
| `DATA_DIR` | `./data` | 저장 위치 |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | (없음) | 넣으면 소셜 로그인으로 색 저장 기능이 켜짐 |

## 저장과 기록

- `data/canvas/YYYY-MM-DD.json`: 오늘의 모든 선. 1분마다 저장하며, 서버를 다시 켜면 자동으로 복구합니다.
- `data/snapshots/YYYY-MM-DD/*.jpg`: 캔버스 스냅샷 (바뀐 경우에만 저장).
- 타임랩스 영상 만들기 (ffmpeg 필요): `npm run timelapse -- 2027-06-01`. 결과는 `data/timelapse/`에 생깁니다.

## 테스트

```bash
npm test
```

## 라이선스 주의

물감 혼색에 쓰는 [Mixbox](https://github.com/scrtwpns/mixbox)는 **CC BY-NC 4.0(비상업)** 라이선스입니다. 교내·비영리 전시는 괜찮지만, 유료 운영이나 상업적 활용에는 별도 라이선스가 필요합니다.
