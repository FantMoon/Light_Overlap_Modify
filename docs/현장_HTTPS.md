# 현장 HTTPS 고르기 (P4 AM)

폰의 **카메라와 움직임 센서는 HTTPS 주소에서만 열린다.** `http://192.168…` 같은 주소로 들어온 폰은 터치로만 그린다 (표시 화면 QR 옆에 "이 주소에서는 카메라·움직임 센서를 쓸 수 없어요 (HTTPS 아님)."가 뜬다).
이 문서는 전시장에서 HTTPS를 만드는 세 방법과 고르는 기준을 정리한다. 어느 방법이든 **현장에서는 코드를 고치지 않고** 환경변수와 운영자 화면만 바꾼다 (계획 P5-1).

| 방법 | 한 줄 요약 | 관객 폰이 붙는 곳 | 현장 인터넷 |
|---|---|---|---|
| (가) 터널 | Cloudflare가 https 주소를 만들어 노트북까지 이어 준다 | 아무 곳 (모바일 데이터도 됨) | **필요** |
| (나) 도메인 인증서 + 내부 IP | 우리 도메인 인증서로 노트북이 직접 https를 연다 | **현장 Wi-Fi만** | 발급·갱신 때만 필요 (현장은 DNS 조건 있음) |
| (다) 자체 서명 | 우리가 만든 인증서. 폰마다 경고가 뜬다 | 현장 Wi-Fi만 | 필요 없음 |

---

## 고르는 표 (현장 인터넷 기준)

| 현장 인터넷 | 추천 | 왜 | 꼭 미리 확인할 것 |
|---|---|---|---|
| 안정적 (업로드도 충분) | **(가) 터널** | 관객이 현장 Wi-Fi에 붙지 않아도 된다. 준비가 가장 적다 | 측정 시험의 '손 → 서버 p95 ≤ 120ms'를 터널 주소로 통과하는지. 전시 기간 내내 쓰려면 고정 주소(아래 (가)-2) |
| 있지만 느리거나 끊김 | **(나)**, 터널은 예비 | 노트북과 폰이 같은 Wi-Fi 안에서만 오가므로 바깥 회선 품질과 상관없다 | 관객이 현장 Wi-Fi에 붙는 안내(QR 옆 Wi-Fi 이름·암호), Wi-Fi '기기끼리 막기' 꺼짐, DNS 답 |
| 없음 | **(나) + 공유기에 이름 직접 등록** | 바깥 DNS가 없으니 공유기가 '도메인 → 노트북 IP'를 대신 답해야 한다 | 공유기에 로컬 DNS 항목을 넣을 수 있는지 (현장 공유기가 우리 것이 아니면 우리 공유기를 가져감). 안드로이드가 '인터넷 없음' Wi-Fi를 버리지 않는지 |
| 무엇도 안 됨 | 카메라·센서 없이 http 터치만 | 운영자 화면에서 카메라 표식 `off` | 표시 화면 QR 옆 'HTTPS 아님' 경고는 정상 |
| (팀 내부 시험만) | (다) 자체 서명 | 경고를 넘길 수 있는 팀원 폰만 | **관객용으로 쓰지 않는다** |

---

## (가) 터널

### (가)-1. 개발·기기 시험: 임시 터널

```
npm run dev:phone
```

- 서버와 `cloudflared`를 함께 켜고, 터미널에 폰 주소 QR·표시 화면 주소(토큰 포함)·운영자 주소·같은 Wi-Fi 주소를 찍는다. 표시 화면 QR도 같은 주소로 바로 바뀐다.
- 서버가 이미 켜져 있으면 `npm run tunnel` (서버의 `ADMIN_PASSWORD`를 같은 환경변수로 준다).
- 처음 한 번 설치: Windows `winget install --id Cloudflare.cloudflared` (설치 후 새 터미널), macOS `brew install cloudflared`.
- 임시 터널은 **켤 때마다 주소가 바뀌고, 가동을 보장하지 않는다.** 끊기면 스크립트가 5번까지 다시 열고 QR을 새 주소로 바꾼다. 이미 들어와 있던 폰은 새 QR로 다시 들어와야 한다.
- 서버가 직접 HTTPS(아래 (나))로 켜져 있으면 터널이 `https://localhost:<포트>`로 붙는다 (인증서 검사 생략, 같은 PC 안).

### (가)-2. 전시 기간: 고정 주소 터널 (이번 작업에서 설정하지 않음)

Cloudflare 계정에 우리 도메인을 넣고 '이름 있는 터널'을 만들면 주소가 고정된다 (예: `https://gb.<도메인>`). 이 경우 서버는 `PUBLIC_URL=https://gb.<도메인>`으로 켠다. 도메인 구입·계정 설정은 팀이 정한 뒤 한다.

**터널의 약점**: 현장 인터넷이 끊기면 모두 멈춘다. 폰 → Cloudflare → 노트북으로 한 번 더 돌아가므로 지연이 늘 수 있다 (측정 시험으로 확인).

---

## (나) 도메인 인증서 + 내부 IP

노트북이 우리 도메인 인증서로 직접 https를 연다. 도메인의 A 레코드가 **노트북의 내부 IP**(예: `192.168.0.10`)를 가리키게 해서, 같은 Wi-Fi의 폰이 `https://gb.<도메인>`으로 들어오면 노트북에 바로 닿는다.

### 준비 (출국 전, 인터넷 되는 곳에서)

1. **도메인**: 팀 도메인 하나 (예: `gb.<도메인>` 하위 이름을 쓴다). 이번 작업에서는 사지 않았다.
2. **노트북 고정 IP 정하기**: 현장 공유기의 DHCP 예약(노트북 MAC → IP) 또는 노트북에 수동 IP. 현장 공유기 대역을 모르면 우리 공유기를 가져가는 편이 확실하다.
3. **A 레코드**: DNS 관리 화면에서 `gb.<도메인>` → `192.168.0.10` (고정 IP). TTL은 짧게(예: 300초).
4. **인증서 발급 (DNS-01)**: 노트북이 인터넷에서 보이지 않으므로 HTTP 확인 대신 **DNS 확인**을 쓴다. 도구가 `_acme-challenge.gb.<도메인>` TXT 레코드를 넣거나(DNS 업체 API), 안내대로 손으로 넣는다.
   - 도구 예: certbot + DNS 플러그인, acme.sh, lego, Windows는 win-acme. Let's Encrypt 같은 무료 발급처면 된다.
   - 결과 중 **`fullchain.pem`(인증서 + 중간 인증서)** 과 **`privkey.pem`** 을 쓴다. 인증서만 있는 파일(`cert.pem`)을 쓰면 일부 안드로이드에서 '신뢰할 수 없음'이 뜬다.
5. **만료일 확인**: 무료 인증서는 유효 기간이 짧다 (90일 이하이고 점점 짧아지는 중). 전시 마지막 날까지 남는지 본다. 갱신도 DNS-01이라 인터넷이 필요하므로 **출국 전에 갱신**한다.
   ```
   node -e "console.log(new (require('node:crypto').X509Certificate)(require('node:fs').readFileSync('fullchain.pem')).validTo)"
   ```

### 서버 켜기

PowerShell (Windows):
```
$env:HTTPS_CERT="C:\gyeopbit\cert\fullchain.pem"; $env:HTTPS_KEY="C:\gyeopbit\cert\privkey.pem"
$env:PORT="443"; $env:HTTP_REDIRECT_PORT="80"; $env:PUBLIC_URL="https://gb.<도메인>"
npm start
```
macOS·Linux:
```
HTTPS_CERT=~/gyeopbit/cert/fullchain.pem HTTPS_KEY=~/gyeopbit/cert/privkey.pem PORT=443 HTTP_REDIRECT_PORT=80 PUBLIC_URL=https://gb.<도메인> npm start
```

- `HTTPS_CERT`와 `HTTPS_KEY`는 **둘 다** 있어야 한다. 하나만 있거나 파일을 못 읽으면 서버가 이유를 찍고 켜지지 않는다.
- `HTTP_REDIRECT_PORT`를 주면 그 포트로 http 접속이 오면 https로 넘긴다 (주소창에 `gb.<도메인>`만 친 경우). 안 주면 넘기지 않는다.
- 443·80을 못 쓰는 환경(Linux는 1024 아래 포트에 권한 필요 등)이면 `PORT=3443`으로 두고 `PUBLIC_URL=https://gb.<도메인>:3443`.
- 운영자 화면 '공개 주소 (QR)'에 지금 QR 주소와 출처(환경변수·운영자·터널·요청 주소)가 보인다.

### 현장에서 확인 (설치 날)

| 확인 | 방법 | 막히면 |
|---|---|---|
| DNS 답 | 현장 Wi-Fi에 붙은 PC에서 `nslookup gb.<도메인>` → 노트북 IP가 나와야 함 | 공유기의 **DNS rebinding 보호**가 '사설 IP를 답하는 공용 도메인'을 버리는 경우가 있다. 공유기 설정에서 이 도메인을 예외로 두거나, 공유기가 나눠 주는 DNS를 공용 DNS로 바꾼다 |
| 인터넷 없는 현장 | 같은 `nslookup` | 바깥 DNS가 없으니 **공유기에 로컬 DNS 항목**(`gb.<도메인>` → 노트북 IP)을 넣는다 |
| 폰 → 노트북 | 현장 Wi-Fi의 폰에서 `https://gb.<도메인>` | 공용·손님 Wi-Fi의 **기기끼리 막기(AP isolation)** 가 켜져 있으면 폰이 노트북에 못 닿는다 → 끄거나 우리 공유기 |
| 방화벽 | 위와 같음 | Windows: 처음 켤 때 뜨는 방화벽 창에서 Node.js를 '개인 네트워크' 허용. 현장 Wi-Fi가 '공용 네트워크'로 잡히면 노트북의 네트워크 프로필을 '개인'으로 |
| 안드로이드 | 인터넷 없는 Wi-Fi에서 접속 | 안드로이드는 인터넷이 없는 Wi-Fi를 두고 모바일 데이터로 나갈 수 있다. 'Wi-Fi 연결 유지'를 눌러야 할 수 있음 (기기 시험에서 확인) |
| 인증서 | 폰 주소창 자물쇠 | 경고가 뜨면 `fullchain.pem`인지, 주소가 인증서 이름과 같은지(IP로 열면 경고), 노트북 시계가 맞는지 |

**(나)의 약점**: 관객이 **현장 Wi-Fi에 붙어야 한다** (모바일 데이터로는 내부 IP에 닿지 않는다). QR 옆에 Wi-Fi 이름·암호 안내가 필요하다 (안내 문구는 팀이 정한다).

---

## (다) 자체 서명 (팀 내부 시험만)

인증서를 직접 만들어 (나)와 같은 방식으로 켠다. 폰마다 '안전하지 않음' 경고가 뜨므로 **관객용으로는 쓰지 않는다.**

```
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -keyout key.pem -out cert.pem -subj "/CN=gyeopbit-test" -addext "subjectAltName=IP:192.168.0.10,DNS:localhost"
```
(`192.168.0.10`은 노트북 IP로 바꾼다. Windows는 Git for Windows에 들어 있는 `openssl`을 Git Bash에서 쓴다.)

- 서버: `HTTPS_CERT=cert.pem HTTPS_KEY=key.pem` (위와 같은 방법).
- 폰: 안드로이드 Chrome은 경고 화면의 '고급 → 계속'으로 넘긴다. 아이폰은 '이 웹 사이트 방문'으로 넘긴다.
- 경고를 넘긴 뒤 카메라·움직임 센서가 열리는지는 기종·버전마다 다를 수 있다 → 기기 시험(`?test=device`)에서 확인하고 `docs/기기시험.md`에 적는다.
- 자동 시험(`npm test`)은 같은 종류의 인증서를 시험 안에서 만들어 https·Socket.io·넘기기를 확인한다 (`test/p4-https.test.js`).

---

## 정리: 환경변수

| 이름 | 예 | 뜻 |
|---|---|---|
| `HTTPS_CERT` | `C:\gyeopbit\cert\fullchain.pem` | 인증서(PEM, 중간 인증서 포함). `HTTPS_KEY`와 함께 주면 https로 연다 |
| `HTTPS_KEY` | `C:\gyeopbit\cert\privkey.pem` | 개인 키(PEM) |
| `HTTP_REDIRECT_PORT` | `80` | 주면 이 포트의 http 접속을 https로 넘긴다. 없으면 넘기지 않음 |
| `PORT` | `443` | 서버 포트 |
| `PUBLIC_URL` | `https://gb.<도메인>` | QR 주소. 없으면 운영자 화면에서 넣은 값 → 표시 화면을 연 주소 |
