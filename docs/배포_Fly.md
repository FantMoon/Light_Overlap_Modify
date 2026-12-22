# Fly.io 배포 (P6)

겹빛 서버를 도쿄(nrt) 리전의 Fly 머신 **1대 + 볼륨 1개**에 올려 두는 방법이다. 관객 폰 시험, 표시 화면 시험, 운영자 화면을 노트북 서버 없이 같은 주소로 쓴다.

앱 이름 `light-overlap-modify` · 설정 파일 `fly.toml` · 이미지 `Dockerfile`(+ `deploy/entrypoint.sh`) · 도구 `scripts/fly.mjs`.

> **이 fork(개선안)는 팀 원본과 다른 앱이다.** 팀 원본 앱 `light-overlap`(`https://light-overlap.fly.dev`)은 원본 저장소에서 그대로 운영하고, 이 저장소는 `light-overlap-modify`로 따로 올린다. 주소·볼륨·비밀값(`config/fly.secrets.local`)이 모두 따로라서 한쪽을 배포해도 다른 쪽 캔버스는 바뀌지 않는다.
> 앱 이름은 `fly.toml`의 `app`과 `PUBLIC_URL` 두 곳만 바꾸면 된다(`npm run fly:*` 도구는 `fly.toml`에서 이름을 읽는다). 이름이 이미 쓰이고 있으면 §3의 `fly apps create`가 실패하므로 그때 다른 이름으로 두 곳을 바꾼다.

---

## 1. 주소

| 쓰는 사람 | 주소 |
|---|---|
| 관객 폰 (QR이 가리킴) | `https://light-overlap-modify.fly.dev/` |
| 표시 화면 (프로젝터 노트북) | `https://light-overlap-modify.fly.dev/display?token=<DISPLAY_TOKEN>` |
| 운영자 | `https://light-overlap-modify.fly.dev/admin` (비밀번호 = `ADMIN_PASSWORD`) |
| 상태 확인 (인증 없음) | `https://light-overlap-modify.fly.dev/healthz` → `{ok, uptimeS, strokes, rssMB, heapMB, displays, phones}` |

비밀번호·토큰 값은 **`config/fly.secrets.local`** 에만 있다 (`.gitignore`에 들어 있어 커밋되지 않는다). 채팅·문서·로그에 붙여 넣지 않는다.
표시 화면 소켓은 토큰이 틀리면 거부된다 (페이지 HTML 자체는 토큰 없이도 열리지만 아무것도 그리지 못한다).

## 2. 평소 명령 (프로젝트 폴더, PowerShell)

| 하고 싶은 것 | 명령 |
|---|---|
| **처음 한 번** (앱·볼륨·비밀값·시험·배포·확인을 차례로, 된 단계는 건너뜀) | `npm run fly:setup` (이름이 쓰이는 중이면 `-- --name 다른이름`) |
| 배포 (시험 `npm test`가 통과해야만 올라감) | `npm run fly:deploy` |
| 표시 화면을 브라우저로 열기 (토큰은 화면에 안 나옴) | `npm run fly:display` |
| 상태 (앱·머신·볼륨) | `npm run fly:status` |
| 로그 (실시간 / 최근만) | `npm run fly:logs` / `npm run fly:logs -- --no-tail` |
| 배포 주소 점검 | `npm run fly:smoke` (healthz·publicUrl·`/`·`/display`·소켓·가짜 폰 선 5개) |
| 백업 내려받기 | `npm run fly:backup` → `backups/fly-날짜-시각/` |
| 비밀값 만들기·바꾸기 | `npm run fly:secrets` / `npm run fly:secrets -- --rotate`, 그 뒤 `npm run fly:deploy` |

`fly` 명령이 안 잡히면 `iwr https://fly.io/install.ps1 -useb | iex` 로 설치하고 `fly auth login`. 도구는 `%USERPROFILE%\.fly\bin\fly.exe`도 찾는다.

## 3. 처음 올리는 순서 (이 fork는 아직 안 했다. 처음 한 번만)

`fly auth login`으로 본인 Fly 계정에 로그인한 뒤 **`npm run fly:setup`** 한 줄이면 아래를 차례로 한다 (처음부터 따라 하기: [`배포_따라하기.md`](배포_따라하기.md)). 손으로 할 때의 순서:

```powershell
fly apps create light-overlap-modify   # 앱 이름 확보 (이미 쓰이는 이름이면 실패 → fly.toml의 app·PUBLIC_URL을 다른 이름으로)
fly volumes create gyeopbit_data --region nrt --size 1 --yes -a light-overlap-modify   # 이미 있으면 건너뜀
npm run fly:secrets        # 비밀값 생성 → config/fly.secrets.local + Fly 비밀값(staged)
npm run fly:deploy         # npm test → fly deploy --ha=false (머신 1대)
fly scale count 1 --yes -a light-overlap-modify
fly ips list -a light-overlap-modify   # 전용 IPv4가 없어야 함 (shared v4 + 전용 v6는 무료)
npm run fly:smoke
```

## 4. 비밀값 교체

1. `npm run fly:secrets -- --rotate` (새 값 20자 비밀번호·24자 토큰을 파일에 쓰고 Fly에 올림. 화면에는 "생성됨"만)
2. `npm run fly:deploy` (재시작되며 적용)
3. 표시 화면을 새 토큰 주소로 다시 열고, 운영자 비밀번호를 새 값으로.

서버는 운영 모드(`NODE_ENV=production`)에서 `ADMIN_PASSWORD`가 없거나 기본값이거나 12자 미만이면, `DISPLAY_TOKEN`이 없거나 16자 미만이면 **시작을 거부**한다 (로그에 `[운영 모드] 서버를 시작할 수 없습니다`, 종료 코드 1).
이번 "응답 시간 초과"의 원인이 이것이었다: 비밀값 없이 배포되어 머신이 시작하자마자 종료 → 재시작 10번 뒤 포기.

## 5. 왜 머신은 반드시 1대인가

서버 프로세스 하나가 **캔버스·그리는 중인 획·소켓·대기열을 메모리에 들고** `/data`(볼륨)에 기록한다.
머신이 둘이면 관객 폰과 표시 화면이 서로 다른 머신에 붙어 같은 캔버스를 보지 못하고, 볼륨은 머신마다 따로라 기록이 갈라진다.
그래서 `fly.toml`에 `auto_stop_machines="off"`, `min_machines_running=1`, 리전 `nrt` 하나, `[mounts]` 하나이고, 배포는 `--ha=false`다.
**금지:** `fly scale count 2`, `fly machine clone`, autoscale, 다른 리전 추가, `fly deploy`에 `--ha` 붙이기.
`fly machine list`에 머신이 1대인지 가끔 확인한다.

볼륨은 **볼륨이 붙은 머신 하나**에만 쓸 수 있다. 머신을 지우면(`fly machine destroy`) 볼륨(`gyeopbit_data`)은 남아 다음 배포에 다시 붙는다. 볼륨을 지우면(`fly volumes destroy`) 캔버스가 사라진다 — 지우기 전에 `npm run fly:backup`.

## 6. 백업·복구

- 서버가 `BACKUP_DIR=/data/backups`에 3시간마다 바뀐 파일만 복사한다 (운영자 화면 '현장 점검'에 마지막 백업 시각).
- `npm run fly:backup`: 머신 안에서 지금 한 번 더 백업하고 `/data/backups` 전체를 `backups/fly-날짜-시각/`에 내려받는다. 마지막에 되살리기 명령이 한 줄 나온다.
- 로컬에서 되살려 보기 (서버를 끈 상태, 빈 폴더에): `node scripts/restore.mjs backups/fly-…/backups/<백업 폴더> --data <빈 폴더> --dry-run`
- Fly 볼륨은 하루 1번 자동 스냅샷(5일 보관)도 한다 (`fly volumes snapshots list <볼륨 ID>`). 이것은 보조 수단이고, 중요한 날 전후로는 `fly:backup`을 직접 한다.
- Fly 쪽 되살리기: 내려받은 백업 폴더를 머신으로 올려 `node scripts/restore.mjs`를 `fly ssh console`에서 실행 (서버를 멈춘 뒤: `fly machine stop` → 복원은 서버가 꺼진 상태에서만 안전하므로, 급하면 `fly volumes create --snapshot-id <ID>`로 스냅샷에서 새 볼륨을 만들어 쓴다).

## 7. 장애가 났을 때 (이 순서로)

1. `npm run fly:status` — 머신이 `started`, 체크 `1/1`인가
2. `npm run fly:logs -- --no-tail` — 마지막 줄들. `[운영 모드] 서버를 시작할 수 없습니다`면 비밀값 문제(§4)
3. `fly machine restart <머신 ID> -a light-overlap-modify` — 재시작해도 캔버스는 `/data`에서 되살아난다 (선 개수는 `/healthz`의 `strokes`로 확인)
4. `npm run fly:smoke` — 어디가 안 되는지 항목별로
5. 그래도 안 되면 직전에 잘 되던 코드로 `git checkout` 후 `npm run fly:deploy`, 또는 §9의 노트북 로컬 서버

## 8. 비용 (대략, 2026-12 기준 Fly 공개 요금)

| 항목 | 월 |
|---|---|
| 머신 shared-cpu-1x 1GB, 상시 켜 둠 | 약 $5.9 |
| 볼륨 1GB | $0.15 |
| IPv4 shared + IPv6 | 무료 (전용 IPv4는 월 $2 — **만들지 않는다**) |
| 스냅샷 | 볼륨 크기의 일정 용량까지 무료 수준 |
| 합계 | **약 $6/월** (행사 기간만 켜 두면 일할 계산) |

행사가 끝나면 `fly machine stop`(볼륨 유지)으로 멈추면 머신 요금은 멈춘다. 실제 청구액은 Fly 대시보드 Billing에서 확인한다.

## 9. 도쿄 현장에서 인터넷이 안 될 때 (노트북 로컬 서버로 전환)

배포 서버는 인터넷이 있어야 폰·표시 화면이 닿는다. 현장 인터넷이 끊기거나 불안하면 노트북에서 서버를 직접 켠다 (자세한 설치는 `docs/현장설치.md`, 증상별 대처는 `docs/현장대처.md`).

1. 마지막 백업을 내려받아 둔다 (인터넷이 될 때): `npm run fly:backup`
2. 노트북에서 `config/tokyo.env`(`ADMIN_PASSWORD`, `DISPLAY_TOKEN`, `PUBLIC_URL`)를 채우고 `npm run start:tokyo`
3. 캔버스를 이어 가려면 `npm run restore -- backups/fly-…/backups/<백업 폴더>` (서버를 켜기 전에)
4. 폰이 열 HTTPS 주소는 현장 인터넷(핫스폿 포함)이 있을 때는 `npm run dev:phone`의 터널, 없을 때는 `docs/현장_HTTPS.md`의 도메인 인증서 + 로컬 Wi-Fi 방식
5. QR 주소(PUBLIC_URL)가 바뀌었으니 `docs/현장설치.md` §5의 포스터를 새 주소로 다시 인쇄/교체
6. 돌아와서 인터넷이 되면 다시 Fly를 쓴다 (로컬에서 쌓인 캔버스를 Fly로 옮기려면 `/data/backups`에 복사 후 `scripts/restore.mjs`, 서버를 멈춘 상태에서)

## 10. GitHub와 배포

- 배포는 **`npm run fly:deploy`로만** 한다 (시험을 통과한 코드만 올라간다).
- Fly 대시보드의 GitHub 연동(푸시할 때마다 자동 배포)은 **끄기를 권한다.** 자동 배포는 시험 없이 올라가고, Fly가 만든 `Dockerfile`·`fly.toml`로 되돌아갈 수 있다. 위치: 대시보드 → light-overlap-modify → Settings(또는 Deployments)의 GitHub 연결.
- Fly가 만든 `flyio-new-files` 브랜치는 이 저장소의 `Dockerfile`·`fly.toml`로 대체된다. PR을 병합한 뒤 지우면 된다.

## 11. 운영 모드에서 달라지는 것

| 환경변수 | 값 | 효과 |
|---|---|---|
| `NODE_ENV` | production | 비밀값 검사, `trust proxy`, 클라이언트 IP는 `Fly-Client-IP`, 로그에 토큰 앞 2글자만, 터널 스크립트 거부 |
| `HOST` | (운영 기본 0.0.0.0) | 서버가 여는 주소. 개발은 비워 둬 Node 기본(`::`)이라 localhost가 어느 쪽으로 풀려도 열림 |
| `PORT` | 3000 | `fly.toml`의 `internal_port`와 같아야 함 |
| `DATA_DIR` | /data | 모든 기록(canvas·settings·inputlog·measure·backup 등)의 뿌리 |
| `PUBLIC_URL` | https://light-overlap-modify.fly.dev | QR이 가리키는 주소 |
| `NODE_OPTIONS` | `--max-old-space-size=700` | 1GB 머신에서 힙 상한 |

종료 신호(SIGTERM·SIGINT): 새 접속 차단 → 캔버스·기록 저장 → 소켓 닫기, 20초를 넘기면 강제 종료 (`fly.toml` `kill_timeout=30`보다 짧다).
