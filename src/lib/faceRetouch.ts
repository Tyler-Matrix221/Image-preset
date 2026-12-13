import type { FaceLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';

const WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
let detectorPromise: Promise<{ detector: FaceLandmarker; outline: number[] }> | undefined;

function loadDetector() {
  detectorPromise ??= (async () => {
    const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks(WASM_ROOT);
    const detector = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL_URL },
      runningMode: 'IMAGE',
      numFaces: 2,
      outputFaceBlendshapes: true,
    });
    return { detector, outline: FaceLandmarker.FACE_LANDMARKS_FACE_OVAL.map(({ start }) => start) };
  })().catch(() => {
    detectorPromise = undefined;
    throw new Error('Không tải được bộ nhận diện gương mặt. Hãy kiểm tra kết nối và thử lại.');
  });
  return detectorPromise;
}

const EYES = [
  {
    corners: [33, 133], lids: [159, 145], side: 'Right',
    opening: [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7],
  },
  {
    corners: [362, 263], lids: [386, 374], side: 'Left',
    opening: [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249],
  },
] as const;

const FACE_SEARCH_WINDOWS = [
  { x: 0.22, y: 0.22, size: 0.56 },
  { x: 0, y: 0, size: 0.62 },
  { x: 0.38, y: 0, size: 0.62 },
  { x: 0, y: 0.38, size: 0.62 },
  { x: 0.38, y: 0.38, size: 0.62 },
];

function faceBounds(face: NormalizedLandmark[], outline: number[]) {
  const xs = outline.map((index) => face[index].x);
  const ys = outline.map((index) => face[index].y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

function detectPortrait(detector: FaceLandmarker, image: HTMLCanvasElement, outline: number[], signal: AbortSignal) {
  const candidates = (source: HTMLCanvasElement, x = 0, y = 0, scaleX = 1, scaleY = 1) => {
    const result = detector.detect(source);
    if (result.faceLandmarks.length > 1) throw new Error('Tự động chỉnh gương mặt hỗ trợ ảnh có một người.');
    const landmarks = result.faceLandmarks[0]?.map((point) => ({
      ...point, x: x + point.x * scaleX, y: y + point.y * scaleY,
    }));
    if (!landmarks) return null;
    const bounds = faceBounds(landmarks, outline);
    return { landmarks, bounds, scores: result.faceBlendshapes?.[0]?.categories ?? [] };
  };

  const full = candidates(image);
  if (full) return full;
  const tile = document.createElement('canvas');
  const ctx = tile.getContext('2d');
  if (!ctx) return null;
  let match: ReturnType<typeof candidates> = null;

  // Search at a larger effective magnification when a wide composition hides a face.
  for (const { x, y, size } of FACE_SEARCH_WINDOWS) {
    signal.throwIfAborted();
    const left = Math.round(x * image.width);
    const top = Math.round(y * image.height);
    tile.width = Math.round(size * image.width);
    tile.height = Math.round(size * image.height);
    ctx.drawImage(image, left, top, tile.width, tile.height, 0, 0, tile.width, tile.height);
    const candidate = candidates(tile, left / image.width, top / image.height,
      tile.width / image.width, tile.height / image.height);
    if (!candidate) continue;

    if (match) {
      const a = match.bounds;
      const b = candidate.bounds;
      const dx = Math.abs(a.left + a.width / 2 - b.left - b.width / 2);
      const dy = Math.abs(a.top + a.height / 2 - b.top - b.height / 2);
      if (dx > 0.35 * Math.min(a.width, b.width) || dy > 0.35 * Math.min(a.height, b.height)) {
        throw new Error('Tự động chỉnh gương mặt hỗ trợ ảnh có một người.');
      }
    } else {
      match = candidate;
    }
  }
  return match;
}

export async function buildFaceRetouchMask(image: HTMLCanvasElement, signal: AbortSignal): Promise<HTMLCanvasElement> {
  const { detector, outline } = await loadDetector();
  signal.throwIfAborted();
  const portrait = detectPortrait(detector, image, outline, signal);
  if (!portrait) throw new Error('Không nhận diện được gương mặt rõ trong ảnh.');
  const { landmarks: face, bounds, scores } = portrait;
  const { width, height } = image;
  const faceWidth = bounds.width * width;
  if (faceWidth < 40 || bounds.height * height < 40) throw new Error('Gương mặt quá nhỏ để chỉnh tự nhiên.');

  const mask = document.createElement('canvas');
  mask.width = width;
  mask.height = height;
  const ctx = mask.getContext('2d');
  if (!ctx) throw new Error('Không tạo được vùng chỉnh gương mặt.');

  const centerX = bounds.left + bounds.width / 2;
  const centerY = bounds.top + bounds.height / 2;
  const point = (index: number) => ({ x: face[index].x * width, y: face[index].y * height });
  ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
  ctx.beginPath();
  for (const index of outline) {
    const vertex = face[index];
    ctx.lineTo((centerX + (vertex.x - centerX) * 0.88) * width,
      (centerY + (vertex.y - centerY) * 0.91) * height);
  }
  ctx.closePath();
  ctx.fill();

  const facialOval = (from: number, to: number, stretchX: number, stretchY: number, yOffset = 0) => {
    const a = point(from);
    const b = point(to);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const span = Math.hypot(dx, dy);
    ctx.beginPath();
    ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2 + yOffset, Math.max(span * stretchX, 1),
      Math.max(span * stretchY, 1), Math.atan2(dy, dx), 0, 2 * Math.PI);
    ctx.fill();
  };

  // Protect facial features from skin retouching and only include eyes with a local expression cue.
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  facialOval(61, 291, 0.61, 0.32);
  facialOval(70, 107, 0.65, 0.24);
  facialOval(336, 300, 0.65, 0.24);
  const expression = (category: string) => scores.find(({ categoryName }) => categoryName === category)?.score ?? 0;
  for (const { corners: [from, to], lids: [upper, lower], side, opening } of EYES) {
    const a = point(from);
    const b = point(to);
    const top = point(upper);
    const bottom = point(lower);
    const span = Math.hypot(b.x - a.x, b.y - a.y);
    const aperture = Math.hypot(bottom.x - top.x, bottom.y - top.y) / Math.max(span, 1);
    const blink = expression(`eyeBlink${side}`);
    const squint = expression(`eyeSquint${side}`);
    const closed = blink >= 0.58 || (blink >= 0.35 && aperture < 0.14);
    // In profile the farther eye looks narrower, so use the expression score rather than span
    // asymmetry to decide whether a visible, partly open eye should be eligible.
    const retouch = span >= Math.max(8, faceWidth * 0.075) && (closed || blink >= 0.23 || squint >= 0.4);

    ctx.globalCompositeOperation = retouch ? 'source-over' : 'destination-out';
    ctx.fillStyle = retouch && !closed ? 'rgba(0, 0, 0, 0.85)' : '#000';
    facialOval(from, to, 0.61, retouch ? 0.27 : 0.23, retouch ? -span * 0.02 : 0);

    if (retouch && !closed) {
      // Keep the visible eye and its corners in the original position.
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = Math.max(1, span * 0.06);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const index of opening) {
        const vertex = point(index);
        ctx.lineTo(vertex.x, vertex.y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  return mask;
}
