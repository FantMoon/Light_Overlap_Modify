// 카메라 + MediaPipe Face Landmarker (브라우저 안에서만 실행)
// 영상 프레임과 랜드마크는 메모리에서만 쓰고, 색을 계산하면 카메라를 끄고 버린다.
import { FilesetResolver, FaceLandmarker } from '/vendor/tasks-vision/vision_bundle.mjs';
import { LM, faceRatios, colorFromSamples } from './face-color.js';

const TARGET_SAMPLES = 24;
let landmarkerPromise = null;

async function getLandmarker() {
  landmarkerPromise ??= (async () => {
    const fileset = await FilesetResolver.forVisionTasks('/vendor/tasks-vision/wasm');
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: '/vendor/face_landmarker.task', delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
    });
    try {
      return await FaceLandmarker.createFromOptions(fileset, opts('GPU'));
    } catch {
      return FaceLandmarker.createFromOptions(fileset, opts('CPU'));
    }
  })();
  return landmarkerPromise;
}

/** 미리 받아 두기 (첫 화면에서 호출) */
export const preloadFace = () => getLandmarker().catch(() => null);

/**
 * @param video <video> 요소
 * @param onUpdate ({ progress 0~1, hint }) 콜백
 * @param signal AbortSignal
 * @returns {Promise<{hue, family, fine, skinHue}>}
 */
export async function captureFaceColor(video, onUpdate, signal) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
    audio: false,
  });
  const stop = () => stream.getTracks().forEach((t) => t.stop());
  signal?.addEventListener('abort', stop);
  try {
    video.srcObject = stream;
    await video.play();
    onUpdate({ progress: 0, hint: 'faceLoading' });
    const landmarker = await getLandmarker();

    const sampler = document.createElement('canvas');
    const ctx = sampler.getContext('2d', { willReadFrequently: true });
    const samples = [];
    let lastTs = -1;

    while (samples.length < TARGET_SAMPLES) {
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      await new Promise((r) => requestAnimationFrame(r));
      const ts = performance.now();
      if (video.readyState < 2 || ts === lastTs) continue;
      lastTs = ts;
      const res = landmarker.detectForVideo(video, ts);
      const face = res.faceLandmarks?.[0];
      if (!face) { onUpdate({ progress: samples.length / TARGET_SAMPLES, hint: 'faceNoFace' }); continue; }

      const vw = video.videoWidth, vh = video.videoHeight;
      const lm = face.map((p) => [p.x * vw, p.y * vh]);
      const ratios = faceRatios(lm);
      if (ratios.faceW < vw * 0.28) { onUpdate({ progress: samples.length / TARGET_SAMPLES, hint: 'faceCloser' }); continue; }
      if (ratios.yawBalance > 0.18) { onUpdate({ progress: samples.length / TARGET_SAMPLES, hint: 'faceTurn' }); continue; }

      // 볼·이마의 작은 영역 평균색
      const scale = 200 / vw;
      sampler.width = 200; sampler.height = Math.round(vh * scale);
      ctx.drawImage(video, 0, 0, sampler.width, sampler.height);
      const acc = [0, 0, 0];
      let n = 0;
      for (const idx of [...LM.cheeks, ...LM.forehead]) {
        const x = Math.round(lm[idx][0] * scale) - 2, y = Math.round(lm[idx][1] * scale) - 2;
        const d = ctx.getImageData(Math.max(0, x), Math.max(0, y), 5, 5).data;
        for (let i = 0; i < d.length; i += 4) { acc[0] += d[i]; acc[1] += d[i + 1]; acc[2] += d[i + 2]; n++; }
      }
      samples.push({ skin: acc.map((v) => v / n), ratios });
      onUpdate({ progress: samples.length / TARGET_SAMPLES, hint: 'faceKeep' });
      sampler.width = 1; // 버퍼 비우기
    }
    const result = colorFromSamples(samples);
    samples.length = 0; // 특징값도 버린다
    return result;
  } finally {
    stop();
    video.srcObject = null;
  }
}
