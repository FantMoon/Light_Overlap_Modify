# 카메라 녹화 파일 두는 곳

`?debug=cam`의 "10초 녹화"로 받은 파일을 여기에 넣는다. **저장소에는 올리지 않는다** (`.gitignore`, P2 Q3).

- 한 녹화 = `<이름>.gray.gz`(또는 `.gray`) + `<이름>.json` 두 파일
- 이름: `<기종>_<거리m>_<각도>_<조명>_<프로젝터>` 예) `iphone12_4m_30deg_dark_epson`
- 녹화 방법과 조건 표: [docs/카메라_녹화_방법.md](../../../docs/카메라_녹화_방법.md)

파일이 있으면 `npm test`의 `camtrack.fixture.test.js`가 보정 점 9개로 정확도를 재고, 없으면 이유를 적고 건너뛴다.
하나씩 자세히 보려면 `node scripts/cam-eval.mjs test/fixtures/cam`.

녹화에는 벽(그림·표식)만 찍히게 한다. 사람 얼굴이 들어간 녹화는 지운다.
