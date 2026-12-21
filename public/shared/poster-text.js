// 참여 포스터 글 (P5 AX-3, /admin/poster). 일본어가 크게, 영어·한국어가 작게.
// 모두 초안 — docs/번역검토.md에서 검토. DOM 없음 (Node 시험이 세 언어가 다 있는지 센다).
// 3단계의 3번과 자세 그림 설명은 쥐는 자세(gyro-core.js postureFor: camMode auto → 'back', off → 'top')에 따라 다르다.

export const POSTER_TEXT = {
  lead: {
    ja: 'スマホで、みんなの色を重ねて描こう',
    en: 'Paint together with your phone — colors mix where they overlap',
    ko: '폰으로 함께 그려요 — 겹친 자리에서 색이 섞여요',
  },
  cam: {
    ja: 'スマホの標準カメラで読み取ってください',
    en: "Please scan with your phone's built-in camera app",
    ko: '폰 기본 카메라 앱으로 찍어 주세요',
  },
  steps: [
    {
      ja: 'QRコードをスマホのカメラで読み取る',
      en: "Scan the QR code with your phone's camera",
      ko: '폰 카메라로 QR 코드를 찍어요',
    },
    {
      ja: '顔からあなただけの色が決まります',
      en: 'Your face gives you a color of your own',
      ko: '얼굴로 나만의 색이 정해져요',
    },
    {
      back: {
        ja: 'スマホの背面を壁に向けて、ボタンを押している間だけ描けます',
        en: 'Point the back of your phone at the wall and hold the button to paint',
        ko: '폰 뒷면을 벽으로 향하고, 버튼을 누르는 동안 그려요',
      },
      top: {
        ja: 'スマホの上の部分で壁を指して、ボタンを押している間だけ描けます',
        en: 'Point the top of your phone at the wall and hold the button to paint',
        ko: '폰 윗부분으로 벽을 가리키고, 버튼을 누르는 동안 그려요',
      },
    },
  ],
  posture: {
    back: {
      ja: '写真を撮るように持つ',
      en: 'Hold it like taking a photo',
      ko: '사진 찍듯이 들어요',
    },
    top: {
      ja: 'スマホの上の部分で壁を指す',
      en: 'Point with the top of the phone',
      ko: '폰 윗부분으로 가리켜요',
    },
  },
  privacy: {
    ja: '顔の色の計算はスマホの中だけで行い、カメラの映像は保存も送信もしません。',
    en: 'Your color is computed only on your phone. Camera images are never stored or sent.',
    ko: '얼굴 색 계산은 폰 안에서만 하고, 카메라 영상은 저장·전송하지 않아요.',
  },
  film: {
    ja: '作品の記録のため、キャンバスをタイムラプスで撮影・記録しています。',
    en: 'The canvas is recorded as a timelapse to document the artwork.',
    ko: '작품 기록을 위해 캔버스를 타임랩스로 촬영·기록해요.',
  },
  // 개선안 (교수님 피드백: 사진 촬영 동의 안내). 포스터에서는 film 바로 뒤에 이어 붙인다 (A4 한 장에 들어가게 짧게)
  photo: {
    ja: '会場の写真・動画も撮ることがあります。写りたくない方はスタッフへ。',
    en: 'We may also photograph the venue — tell our staff if you prefer not to appear.',
    ko: '현장 사진·영상도 찍을 수 있어요. 원치 않으면 스태프에게 알려 주세요.',
  },
};

/** 자세에 맞는 3단계 [{ ja, en, ko }×3]. 'top'이면 윗변 글, 그 밖('back')은 사진 자세 글 */
export function posterSteps(posture) {
  const p = posture === 'top' ? 'top' : 'back';
  return POSTER_TEXT.steps.map((s) => (s.ja ? s : s[p]));
}
