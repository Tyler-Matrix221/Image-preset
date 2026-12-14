import { getFirebaseIdToken } from '@/lib/firebaseAuth';
import { DEMO_PROXY_URL } from '@/lib/geminiApi';
import { loadImage } from '@/lib/imageEngine';

interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RemovalPatch extends Crop {
  pixels: HTMLCanvasElement;
}

export type MaskedEditMode = 'objects' | 'face' | 'subject-restore';

function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không tạo được vùng xử lý ảnh.');
  return ctx;
}

export function drawRemovalPatches(ctx: CanvasRenderingContext2D, patches: readonly RemovalPatch[]) {
  for (const { pixels, x, y, width, height } of patches) {
    ctx.drawImage(pixels, x, y, width, height);
  }
}

export function previewRemovals(
  original: HTMLCanvasElement,
  image: HTMLImageElement,
  patches: readonly RemovalPatch[],
) {
  if (!patches.length) return original;
  const ctx = canvasContext(original.width, original.height);
  ctx.drawImage(original, 0, 0);
  ctx.scale(original.width / image.naturalWidth, original.height / image.naturalHeight);
  drawRemovalPatches(ctx, patches);
  return ctx.canvas;
}

export function fullSizeRemovalSource(image: HTMLImageElement, patches: readonly RemovalPatch[]) {
  if (!patches.length) return image;
  const ctx = canvasContext(image.naturalWidth, image.naturalHeight);
  ctx.drawImage(image, 0, 0);
  drawRemovalPatches(ctx, patches);
  return ctx.canvas;
}

function selectionCrop(image: HTMLImageElement, mask: HTMLCanvasElement): Crop {
  const ctx = mask.getContext('2d');
  if (!ctx) throw new Error('Không đọc được vùng đã tô.');
  const { width, height } = mask;
  const { data } = ctx.getImageData(0, 0, width, height);
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 32) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (left >= right || top >= bottom) throw new Error('Hãy tô vùng cần chỉnh trên ảnh.');
  const scaleX = image.naturalWidth / width;
  const scaleY = image.naturalHeight / height;
  const longSide = Math.max((right - left) * scaleX, (bottom - top) * scaleY);
  const context = Math.max(longSide * 0.3, 32);
  const side = Math.ceil(longSide + 2 * context);
  const cropWidth = Math.min(side, image.naturalWidth);
  const cropHeight = Math.min(side, image.naturalHeight);
  return {
    x: Math.max(0, Math.min(image.naturalWidth - cropWidth, Math.round((left + right) * scaleX / 2 - cropWidth / 2))),
    y: Math.max(0, Math.min(image.naturalHeight - cropHeight, Math.round((top + bottom) * scaleY / 2 - cropHeight / 2))),
    width: cropWidth,
    height: cropHeight,
  };
}

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Không tạo được ảnh PNG để xử lý.'));
    }, 'image/png');
  });
}

function distanceFromSelection({ data, width, height }: ImageData, maxDistance: number, fromUnselected: boolean) {
  const distances = new Uint16Array(width * height);
  let selected = false;
  for (let i = 0; i < distances.length; i++) {
    const inside = data[i * 4 + 3] >= 16;
    distances[i] = inside === fromUnselected ? maxDistance : 0;
    selected ||= inside;
  }
  if (!selected) throw new Error('Vùng tô quá nhỏ. Hãy tô rộng hơn rồi thử lại.');

  // Two passes approximate Euclidean distance with weights 3 and 4.
  for (const step of [1, -1]) {
    const firstRow = step === 1 ? 0 : height - 1;
    const firstColumn = step === 1 ? 0 : width - 1;
    for (let y = firstRow; y >= 0 && y < height; y += step) {
      const row = y * width;
      const previousRow = row - step * width;
      for (let x = firstColumn; x >= 0 && x < width; x += step) {
        const i = row + x;
        let distance = distances[i];
        if (!distance) continue;
        if (x !== firstColumn) distance = Math.min(distance, distances[i - step] + 3);
        if (y !== firstRow) {
          distance = Math.min(distance, distances[previousRow + x] + 3);
          if (x > 0) distance = Math.min(distance, distances[previousRow + x - 1] + 4);
          if (x + 1 < width) distance = Math.min(distance, distances[previousRow + x + 1] + 4);
        }
        distances[i] = distance;
      }
    }
  }
  return distances;
}

function buildEditMasks(selection: CanvasRenderingContext2D, size: number, left: number, top: number, crop: Crop, mode: MaskedEditMode) {
  const { width, height } = selection.canvas;
  const cropSide = Math.max(crop.width, crop.height);
  const protectFeatures = mode !== 'objects';
  const featherLimit = protectFeatures ? 3 : 24;
  const feather = Math.round(Math.max(2, Math.min(cropSide * 0.018, featherLimit) * size / cropSide) * 3);
  const editRadius = Math.round(feather * 1.75);
  const selectionPixels = selection.getImageData(0, 0, width, height);
  const distances = distanceFromSelection(selectionPixels, editRadius + 1, protectFeatures);
  const apiMask = canvasContext(size, size);
  apiMask.fillRect(0, 0, size, size);
  const apiPixels = apiMask.createImageData(width, height);
  const blendPixels = selection.createImageData(width, height);

  // Blend inwards on faces so protected details stay outside both masks.
  // Extend object removal outwards to give the model context across the seam.
  for (let i = 0; i < distances.length; i++) {
    const distance = distances[i];
    const offset = i * 4 + 3;
    const opacity = protectFeatures ? selectionPixels.data[offset] : 255;
    const editable = protectFeatures ? opacity >= 16 : distance <= editRadius;
    apiPixels.data[offset] = editable ? 0 : 255;
    const strength = protectFeatures ? Math.min(1, distance / feather) : Math.max(0, 1 - distance / feather);
    blendPixels.data[offset] = opacity * strength * strength * (3 - 2 * strength);
  }
  apiMask.putImageData(apiPixels, left, top);
  selection.putImageData(blendPixels, 0, 0);
  return apiMask.canvas;
}

function restoreOriginalDetail(
  image: HTMLImageElement, patches: readonly RemovalPatch[], crop: Crop,
  submitted: HTMLCanvasElement, edited: HTMLImageElement, region: Crop, mask: HTMLCanvasElement,
) {
  const { x, y, width, height } = crop;
  const output = canvasContext(width, height);
  const luma = (pixels: Uint8ClampedArray, at: number) => (
    pixels[at] * 0.2126 + pixels[at + 1] * 0.7152 + pixels[at + 2] * 0.0722
  );
  const radius = Math.max(2, Math.round(Math.max(width, height) / 500));
  const dx = radius * 4;
  const dy = dx * width;
  const contextRadius = radius * 2;
  const wideX = 2 * dx;
  const wideY = 2 * dy;
  const outputScale = edited.naturalWidth / submitted.width;
  let selectedPixels = 0;
  let sharpenedPixels = 0;

  // Read strips at native resolution with enough overlap for the detail filter.
  const stripHeight = 192;
  const scratch = canvasContext(width, Math.min(height, stripHeight + 2 * contextRadius));
  for (let start = 0; start < height; start += stripHeight) {
    const limit = Math.min(start + stripHeight, height);
    const top = Math.max(0, start - contextRadius);
    const readHeight = Math.min(height, limit + contextRadius) - top;
    scratch.clearRect(0, 0, width, readHeight);
    scratch.save();
    scratch.translate(-x, -y - top);
    scratch.drawImage(image, 0, 0);
    drawRemovalPatches(scratch, patches);
    scratch.restore();
    const source = scratch.getImageData(0, 0, width, readHeight).data;
    scratch.clearRect(0, 0, width, readHeight);
    scratch.drawImage(submitted, region.x, region.y, region.width, region.height, 0, -top, width, height);
    const aiInput = scratch.getImageData(0, 0, width, readHeight).data;
    scratch.clearRect(0, 0, width, readHeight);
    scratch.drawImage(edited, region.x * outputScale, region.y * outputScale, region.width * outputScale,
      region.height * outputScale, 0, -top, width, height);
    const generated = scratch.getImageData(0, 0, width, readHeight).data;
    scratch.clearRect(0, 0, width, readHeight);
    scratch.drawImage(mask, 0, -top, width, height);
    const result = scratch.getImageData(0, 0, width, readHeight);
    for (let row = start; row < limit; row++) {
      for (let col = 0; col < width; col++) {
        const at = ((row - top) * width + col) * 4;
        const opacity = result.data[at + 3];
        result.data[at + 3] = 0;
        if (!opacity || row < contextRadius || row >= height - contextRadius
          || col < contextRadius || col >= width - contextRadius) continue;
        selectedPixels++;

        const a = luma(source, at - wideX), b = luma(source, at + wideX);
        const c = luma(source, at - wideY), d = luma(source, at + wideY);
        const ga = luma(generated, at - wideX), gb = luma(generated, at + wideX);
        const gc = luma(generated, at - wideY), gd = luma(generated, at + wideY);
        const mean = (a + b + c + d) * 0.25;
        const generatedMean = (ga + gb + gc + gd) * 0.25;
        const toneMatch = Math.max(0, Math.min(1, (36 - Math.abs(mean - generatedMean)) / 27));
        if (!toneMatch) continue;

        const gx = b - a, gy = d - c, aiX = gb - ga, aiY = gd - gc;
        const originalEdge = Math.hypot(gx, gy);
        const aiEdge = Math.hypot(aiX, aiY);
        const direction = (gx * aiX + gy * aiY) / Math.max(12, originalEdge * aiEdge);
        const edgeMatch = Math.max(0, Math.min(1, (direction - 0.35) / 0.5));
        if (!edgeMatch || Math.min(originalEdge, aiEdge) < 4) continue;

        const fineDetail = luma(source, at) - 0.25 * (luma(source, at - dx) + luma(source, at + dx)
          + luma(source, at - dy) + luma(source, at + dy));
        const aiDetail = luma(generated, at) - 0.25 * (luma(generated, at - dx) + luma(generated, at + dx)
          + luma(generated, at - dy) + luma(generated, at + dy));
        const polarity = Math.sign(aiDetail);
        // Use the wide edge to validate the AI detail even if the original fine edge is soft.
        if (polarity * fineDetail < -1.5 || polarity * (luma(source, at) - mean) < -2) continue;
        const inputDetail = luma(aiInput, at) - 0.25 * (luma(aiInput, at - dx) + luma(aiInput, at + dx)
          + luma(aiInput, at - dy) + luma(aiInput, at + dy));
        // Compare equally resampled inputs so resizing alone cannot count as AI sharpening.
        const addedDetail = Math.max(0, Math.abs(aiDetail) - Math.max(0, polarity * fineDetail, polarity * inputDetail));
        const edgeStrength = Math.min(1, originalEdge / 22);
        const delta = Math.round(polarity * Math.min(26, 1.5 * addedDetail * toneMatch * edgeMatch * edgeStrength) * opacity / 255);
        const r = source[at], g = source[at + 1], bChannel = source[at + 2];
        const shift = Math.max(-Math.min(r, g, bChannel), Math.min(255 - Math.max(r, g, bChannel), delta));
        if (!shift) continue;
        result.data[at] = r + shift;
        result.data[at + 1] = g + shift;
        result.data[at + 2] = bChannel + shift;
        result.data[at + 3] = 255;
        if (Math.abs(shift) >= 3) sharpenedPixels++;
      }
    }
    output.putImageData(result, 0, top, 0, start - top, width, limit - start);
  }
  if (sharpenedPixels < Math.max(12, Math.ceil(selectedPixels * 0.001))) {
    throw new Error('Kết quả Gemini chưa có đủ chi tiết khớp với ảnh gốc để làm nét. Ảnh gốc được giữ nguyên.');
  }
  return output.canvas;
}

export async function requestMaskedEdit({
  image, mask, patches, size, signal, mode,
}: {
  image: HTMLImageElement;
  mask: HTMLCanvasElement;
  patches: readonly RemovalPatch[];
  size: 1024 | 2048;
  signal: AbortSignal;
  mode: MaskedEditMode;
}): Promise<RemovalPatch> {
  if (!DEMO_PROXY_URL) throw new Error('Máy chủ chưa cấu hình dịch vụ chỉnh ảnh.');
  const token = await getFirebaseIdToken();
  if (!token) throw new Error('Phiên đăng nhập đã hết hạn. Hãy đăng nhập Google lại.');
  if (signal.aborted) throw signal.reason;
  const crop = selectionCrop(image, mask);
  const scale = size / Math.max(crop.width, crop.height);
  const width = Math.max(1, Math.round(crop.width * scale));
  const height = Math.max(1, Math.round(crop.height * scale));
  const left = Math.floor((size - width) / 2);
  const top = Math.floor((size - height) / 2);
  const base = canvasContext(size, size);
  base.fillStyle = '#fff';
  base.fillRect(0, 0, size, size);
  base.save();
  base.beginPath();
  base.rect(left, top, width, height);
  base.clip();
  base.translate(left, top);
  base.scale(width / crop.width, height / crop.height);
  base.translate(-crop.x, -crop.y);
  base.drawImage(image, 0, 0);
  drawRemovalPatches(base, patches);
  base.restore();

  const blendMask = canvasContext(width, height);
  const maskScaleX = mask.width / image.naturalWidth;
  const maskScaleY = mask.height / image.naturalHeight;
  blendMask.drawImage(mask, crop.x * maskScaleX, crop.y * maskScaleY,
    crop.width * maskScaleX, crop.height * maskScaleY, 0, 0, width, height);
  const apiMask = buildEditMasks(blendMask, size, left, top, crop, mode);

  const [imageBlob, maskBlob] = await Promise.all([pngBlob(base.canvas), pngBlob(apiMask)]);
  const form = new FormData();
  form.set('image', imageBlob, 'region.png');
  form.set('mask', maskBlob, 'mask.png');
  const route = mode === 'objects' ? 'object-removal' : mode === 'face' ? 'face-retouch' : 'subject-restore-gemini';
  signal.throwIfAborted();
  const response = await fetch(`${DEMO_PROXY_URL}/${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal,
  });

  const data: { image?: string; mimeType?: string; error?: string } | null = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) throw new Error('Phiên đăng nhập đã hết hạn. Hãy đăng nhập Google lại.');
    if ((response.status === 400 && data?.error === 'Invalid JSON body')
      || (mode === 'subject-restore' && response.status === 404)) {
      throw new Error('Worker đang chạy phiên bản cũ. Cần cập nhật Worker để xử lý ảnh và mặt nạ.');
    }
    throw new Error(data?.error || `Không xử lý được yêu cầu chỉnh ảnh (HTTP ${response.status}).`);
  }
  if (!data?.image) throw new Error(mode === 'subject-restore' ? 'Gemini chưa trả về ảnh đã xử lý.'
    : 'OpenAI chưa trả về ảnh đã xử lý. Hãy thử điều chỉnh vùng tô.');

  const bytes = Uint8Array.from(atob(data.image), (character) => character.charCodeAt(0));
  const mimeType = data.mimeType === 'image/jpeg' || data.mimeType === 'image/webp' ? data.mimeType : 'image/png';
  const edited = await loadImage(new File([bytes], 'edited-image', { type: mimeType }));
  signal.throwIfAborted();
  const supportedSize = mode === 'subject-restore' ? [1024, 2048].includes(edited.naturalWidth) : edited.naturalWidth === size;
  if (!supportedSize || edited.naturalWidth !== edited.naturalHeight) {
    throw new Error('Kích thước ảnh kết quả không khớp với vùng xử lý.');
  }
  if (mode === 'subject-restore') {
    const pixels = restoreOriginalDetail(image, patches, crop, base.canvas, edited, { x: left, y: top, width, height }, blendMask.canvas);
    return { ...crop, pixels };
  }

  const patch = canvasContext(width, height);
  patch.drawImage(edited, left, top, width, height, 0, 0, width, height);
  patch.globalCompositeOperation = 'destination-in';
  patch.drawImage(blendMask.canvas, 0, 0);
  return { ...crop, pixels: patch.canvas };
}
