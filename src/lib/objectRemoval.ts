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

export type MaskedEditMode = 'objects' | 'face';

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
  const protectFeatures = mode === 'face';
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
  const isObjectRemoval = mode === 'objects';
  const route = isObjectRemoval ? 'object-removal' : 'face-retouch';
  const response = await fetch(`${DEMO_PROXY_URL}/${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal,
  });

  const data: { image?: string; error?: string } | null = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) throw new Error('Phiên đăng nhập đã hết hạn. Hãy đăng nhập Google lại.');
    if (response.status === 400 && data?.error === 'Invalid JSON body') {
      throw new Error('Worker đang chạy phiên bản cũ. Cần cập nhật Worker để xử lý ảnh và mặt nạ.');
    }
    throw new Error(data?.error || `Không xử lý được yêu cầu chỉnh ảnh (HTTP ${response.status}).`);
  }
  if (!data?.image) throw new Error('OpenAI chưa trả về ảnh đã xử lý. Hãy thử điều chỉnh vùng tô.');

  const bytes = Uint8Array.from(atob(data.image), (character) => character.charCodeAt(0));
  const edited = await loadImage(new File([bytes], 'removal.png', { type: 'image/png' }));
  if (edited.naturalWidth !== size || edited.naturalHeight !== size) {
    throw new Error('Kích thước ảnh kết quả không khớp với vùng xử lý.');
  }

  const patch = canvasContext(width, height);
  patch.drawImage(edited, left, top, width, height, 0, 0, width, height);
  patch.globalCompositeOperation = 'destination-in';
  patch.drawImage(blendMask.canvas, 0, 0);
  return { ...crop, pixels: patch.canvas };
}
