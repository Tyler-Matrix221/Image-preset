import type { ImageSegmenter } from '@mediapipe/tasks-vision';

const WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite';
const PERSON_THRESHOLD = 0.8;
let segmenterPromise: Promise<ImageSegmenter> | undefined;

function loadSegmenter() {
  segmenterPromise ??= (async () => {
    const { ImageSegmenter, FilesetResolver } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks(WASM_ROOT);
    return ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL_URL },
      runningMode: 'IMAGE',
      outputConfidenceMasks: true,
    });
  })().catch(() => {
    segmenterPromise = undefined;
    throw new Error('Không tải được bộ nhận diện chủ thể. Hãy kiểm tra kết nối và thử lại.');
  });
  return segmenterPromise;
}

function maskForMainPerson(confidence: Float32Array, width: number, height: number) {
  // Discard smaller disconnected people and stray regions.
  const labels = new Uint32Array(confidence.length);
  const queue = new Uint32Array(confidence.length);
  let largestLabel = 0;
  let largestSize = 0;
  let nextLabel = 0;
  for (let start = 0; start < confidence.length; start++) {
    if (labels[start] || confidence[start] < PERSON_THRESHOLD) continue;
    const label = ++nextLabel;
    let tail = 0;
    const enqueue = (index: number) => {
      if (!labels[index] && confidence[index] >= PERSON_THRESHOLD) {
        labels[index] = label;
        queue[tail++] = index;
      }
    };
    enqueue(start);
    for (let head = 0; head < tail; head++) {
      const index = queue[head];
      const x = index % width;
      if (x > 0) enqueue(index - 1);
      if (x < width - 1) enqueue(index + 1);
      if (index >= width) enqueue(index - width);
      if (index < width * (height - 1)) enqueue(index + width);
    }
    if (tail > largestSize) {
      largestSize = tail;
      largestLabel = label;
    }
  }
  if (largestSize < 0.012 * confidence.length) throw new Error('Không nhận diện được người mẫu rõ trong ảnh.');

  const mask = document.createElement('canvas');
  mask.width = width;
  mask.height = height;
  const context = mask.getContext('2d');
  if (!context) throw new Error('Không tạo được vùng lấy nét.');
  const pixels = context.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    const rowAbove = Math.max(0, y - 2) * width;
    const rowBelow = Math.min(height - 1, y + 2) * width;
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (labels[index] !== largestLabel) continue;
      // Keep the blend slightly inside hair, shoulders and clothing edges.
      const left = Math.max(0, x - 2);
      const right = Math.min(width - 1, x + 2);
      if (labels[rowAbove + left] !== largestLabel || labels[rowAbove + right] !== largestLabel
        || labels[rowBelow + left] !== largestLabel || labels[rowBelow + right] !== largestLabel) continue;
      const edgeConfidence = Math.min(confidence[index], confidence[rowAbove + left],
        confidence[rowAbove + right], confidence[rowBelow + left], confidence[rowBelow + right]);
      const blend = Math.min(1, (edgeConfidence - PERSON_THRESHOLD) / (0.96 - PERSON_THRESHOLD));
      pixels.data[index * 4 + 3] = Math.round(255 * blend * blend * (3 - 2 * blend));
    }
  }
  context.putImageData(pixels, 0, 0);
  return mask;
}

export async function detectSubjectMask(image: HTMLCanvasElement, signal: AbortSignal): Promise<HTMLCanvasElement> {
  const segmenter = await loadSegmenter();
  signal.throwIfAborted();
  const input = document.createElement('canvas');
  const scale = Math.min(1, 672 / Math.max(image.width, image.height));
  input.width = Math.max(1, Math.round(image.width * scale));
  input.height = Math.max(1, Math.round(image.height * scale));
  const context = input.getContext('2d');
  if (!context) throw new Error('Không chuẩn bị được ảnh để nhận diện chủ thể.');
  context.drawImage(image, 0, 0, input.width, input.height);

  const result = segmenter.segment(input);
  try {
    // This model exposes a single confidence channel labeled "selfie".
    const person = result.confidenceMasks?.[0];
    if (!person) throw new Error('Không nhận diện được người mẫu rõ trong ảnh.');
    return maskForMainPerson(person.getAsFloat32Array(), person.width, person.height);
  } finally {
    result.close();
  }
}
