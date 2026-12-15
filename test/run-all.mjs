// npm test: test/*.test.js를 한 프로세스에서 차례로 불러 실행한다 (P3 AD-3).
//
// 왜 `node --test test/*.test.js`가 아닌가:
//   node --test는 시험 파일마다 자식 프로세스를 띄우고, 결과를 자식 stdout에 v8 직렬화 프레임
//   ([FF 0F][길이 4바이트][본문])으로 보낸다. 부모(Node 24.15 internal/test_runner/runner의
//   parseMessage/#processRawBuffer)는 이 프레임을 파이프에서 읽어 다시 조립하는데, 두 경우에
//   조립이 깨져 'Unable to deserialize cloned data'로 실패한다 (Windows 파이프에서 가끔).
//   1. 자식이 프레임이 아닌 글자를 stdout에 쓰고(console.log), 그 글자가 앞 프레임과 같은 덩어리로
//      도착하며, 글자의 3번째 바이트가 0x80 이상일 때 (예: '겹빛 서버 실행 중', '  관객 폰').
//      부모가 그 글자를 다음 프레임의 길이로 읽어 음수가 되고, 그대로 역직렬화한다.
//   2. 프레임 길이의 끝 바이트가 0xFF이고 파이프 읽기가 그 프레임의 앞 6바이트 바로 뒤에서 끊길 때.
//      parseMessage가 덩어리 끝의 0xFF를 '다음 머리말의 앞 반쪽'으로 보고 떼어 뒤에 붙이는데,
//      앞 조각이 6바이트보다 짧으면 다음 덩어리가 그 앞 조각에 먼저 붙어 0xFF의 순서가 바뀐다.
//      우리 코드와 무관한 Node 쪽 문제라 시험 파일에서는 피할 수 없다.
//   두 경우 모두 자식 프로세스와 파이프가 있어야 생긴다. 한 프로세스에서 실행하면 프레임이 없다.
//   (Node 22.14+의 --test-isolation=none과 같은 효과. README가 Node 20 이상을 약속하므로 이 방식을 쓴다.)
//
// 파일 하나만 볼 때는 전처럼 `node --test test/<파일>.test.js`를 써도 된다.
import fs from 'node:fs';

const dir = new URL('./', import.meta.url);
const files = fs.readdirSync(dir).filter((n) => n.endsWith('.test.js')).sort();
for (const f of files) await import(new URL(f, dir));
