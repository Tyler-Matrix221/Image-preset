import type { RemovalPatch } from '@/lib/objectRemoval';

export interface LabStats {
  meanL: number;
  meanA: number;
  meanB: number;
  stdL: number;
  stdA: number;
  stdB: number;
  hex: string;
  count: number;
}

export interface ColorSample {
  x: number;
  y: number;
  radius: number;
  stats: LabStats;
}

export interface ColorMatchOptions {
  /** 0..1 overall blend strength */
  strength: number;
  /** 0..1 how strongly luminance (L*) matches the reference vs keeping original shading */
  luminanceMatch: number;
  /** feather radius in preview pixels */
  feather: number;
}

// --- sRGB <-> CIELAB (D65) ---

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const clamped = v < 0 ? 0 : v > 1 ? 1 : v;
  const s = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

function labF(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

function labFInv(t: number): number {
  const t3 = t * t * t;
  return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
}

export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.0;
  const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const x = 0.95047 * labFInv(fx);
  const y = 1.0 * labFInv(fy);
  const z = 1.08883 * labFInv(fz);

  const rl = x * 3.2404542 + y * -1.5371385 + z * -0.4985314;
  const gl = x * -0.9692660 + y * 1.8760108 + z * 0.0415560;
  const bl = x * 0.0556434 + y * -0.2040259 + z * 1.0572252;

  return [linearToSrgb(rl), linearToSrgb(gl), linearToSrgb(bl)];
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Magic Wand flood-fill in CIELAB space starting from (startX, startY).
 * Writes 255 into `targetMask` (Uint8Array of length width*height) for matched pixels
 * (or 0 if `subtract` is true). Returns count of pixels modified.
 */
export function magicWandSelect(
  imageData: ImageData,
  targetMask: Uint8Array,
  startX: number,
  startY: number,
  tolerance: number,
  subtract = false,
): number {
  const { width, height, data } = imageData;
  const sx = clamp(Math.round(startX), 0, width - 1);
  const sy = clamp(Math.round(startY), 0, height - 1);

  // Average a 3x3 neighborhood around seed to reduce single-pixel noise
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let sc = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const ny = sy + dy;
    if (ny < 0 || ny >= height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = sx + dx;
      if (nx < 0 || nx >= width) continue;
      const off = (ny * width + nx) * 4;
      sr += data[off];
      sg += data[off + 1];
      sb += data[off + 2];
      sc++;
    }
  }
  const [seedL, seedA, seedB] = rgbToLab(sr / sc, sg / sc, sb / sc);

  // Perceptual threshold in Lab units; tolerance 0..60 maps to ~3..52 DeltaE
  const maxDistSq = Math.pow(Math.max(2, tolerance * 0.85), 2);
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const startIdx = sy * width + sx;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  const fillVal = subtract ? 0 : 255;
  let count = 0;

  while (head < tail) {
    const idx = queue[head++];
    targetMask[idx] = fillVal;
    count++;

    const x = idx % width;
    const y = (idx - x) / width;

    // 4-connected neighbors
    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < width ? idx + 1 : -1,
      y > 0 ? idx - width : -1,
      y + 1 < height ? idx + width : -1,
    ];

    for (let i = 0; i < 4; i++) {
      const nIdx = neighbors[i];
      if (nIdx < 0 || visited[nIdx]) continue;
      visited[nIdx] = 1;

      const off = nIdx * 4;
      const [nL, nA, nB] = rgbToLab(data[off], data[off + 1], data[off + 2]);
      // Slightly relax L* weight so shaded skin on the same hand is still selected
      const dL = (nL - seedL) * 0.65;
      const dA = nA - seedA;
      const dB = nB - seedB;
      if (dL * dL + dA * dA + dB * dB <= maxDistSq) {
        queue[tail++] = nIdx;
      }
    }
  }

  return count;
}

/**
 * Sample circular reference region around (centerX, centerY) with given radius.
 */
export function sampleColorRegion(
  imageData: ImageData,
  centerX: number,
  centerY: number,
  radius: number,
): ColorSample {
  const { width, height, data } = imageData;
  const cx = clamp(centerX, 0, width - 1);
  const cy = clamp(centerY, 0, height - 1);
  const r = Math.max(4, radius);
  const rSq = r * r;

  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(height - 1, Math.ceil(cy + r));

  let sumL = 0, sumA = 0, sumB = 0;
  let sumL2 = 0, sumA2 = 0, sumB2 = 0;
  let sumR = 0, sumG = 0, sumBl = 0;
  let count = 0;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy > rSq) continue;
      const off = (y * width + x) * 4;
      const rv = data[off];
      const gv = data[off + 1];
      const bv = data[off + 2];
      const [L, a, b] = rgbToLab(rv, gv, bv);
      sumL += L; sumA += a; sumB += b;
      sumL2 += L * L; sumA2 += a * a; sumB2 += b * b;
      sumR += rv; sumG += gv; sumBl += bv;
      count++;
    }
  }

  if (count === 0) {
    const off = (Math.round(cy) * width + Math.round(cx)) * 4;
    const [L, a, b] = rgbToLab(data[off], data[off + 1], data[off + 2]);
    return {
      x: cx,
      y: cy,
      radius: r,
      stats: {
        meanL: L, meanA: a, meanB: b,
        stdL: 1, stdA: 1, stdB: 1,
        hex: rgbToHex(data[off], data[off + 1], data[off + 2]),
        count: 1,
      },
    };
  }

  const meanL = sumL / count;
  const meanA = sumA / count;
  const meanB = sumB / count;
  const stdL = Math.sqrt(Math.max(0, sumL2 / count - meanL * meanL));
  const stdA = Math.sqrt(Math.max(0, sumA2 / count - meanA * meanA));
  const stdB = Math.sqrt(Math.max(0, sumB2 / count - meanB * meanB));

  return {
    x: cx,
    y: cy,
    radius: r,
    stats: {
      meanL, meanA, meanB,
      stdL, stdA, stdB,
      hex: rgbToHex(sumR / count, sumG / count, sumBl / count),
      count,
    },
  };
}

/**
 * Fast separable box blur on a single-channel Float32Array (used for mask feathering).
 */
function boxBlurChannel(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.round(radius);
  if (r <= 0) return src;
  const tmp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);
  const windowSize = 2 * r + 1;

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let dx = -r; dx <= r; dx++) {
      sum += src[row + clamp(dx, 0, width - 1)];
    }
    tmp[row] = sum / windowSize;
    for (let x = 1; x < width; x++) {
      const addX = clamp(x + r, 0, width - 1);
      const remX = clamp(x - r - 1, 0, width - 1);
      sum += src[row + addX] - src[row + remX];
      tmp[row + x] = sum / windowSize;
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let dy = -r; dy <= r; dy++) {
      sum += tmp[clamp(dy, 0, height - 1) * width + x];
    }
    dst[x] = sum / windowSize;
    for (let y = 1; y < height; y++) {
      const addY = clamp(y + r, 0, height - 1);
      const remY = clamp(y - r - 1, 0, height - 1);
      sum += tmp[addY * width + x] - tmp[remY * width + x];
      dst[y * width + x] = sum / windowSize;
    }
  }

  return dst;
}

/**
 * Compute a color-matched RemovalPatch for the selected mask matched to `sample`.
 * Coordinates of the returned patch are in `fullWidth x fullHeight` (natural image space).
 */
export function buildColorMatchPatch(
  sourceData: ImageData,
  mask: Uint8Array,
  sample: ColorSample,
  fullWidth: number,
  fullHeight: number,
  options: ColorMatchOptions,
): RemovalPatch | null {
  const { width, height, data } = sourceData;

  // 1. Find bounding box & Lab stats of selected region
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  let sumL = 0, sumA = 0, sumB = 0;
  let sumL2 = 0, sumA2 = 0, sumB2 = 0;
  let selCount = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] < 32) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const off = (row + x) * 4;
      const [L, a, b] = rgbToLab(data[off], data[off + 1], data[off + 2]);
      sumL += L; sumA += a; sumB += b;
      sumL2 += L * L; sumA2 += a * a; sumB2 += b * b;
      selCount++;
    }
  }

  if (selCount === 0 || maxX < minX || maxY < minY) return null;

  const selMeanL = sumL / selCount;
  const selMeanA = sumA / selCount;
  const selMeanB = sumB / selCount;
  const selStdL = Math.sqrt(Math.max(0, sumL2 / selCount - selMeanL * selMeanL));
  const selStdA = Math.sqrt(Math.max(0, sumA2 / selCount - selMeanA * selMeanA));
  const selStdB = Math.sqrt(Math.max(0, sumB2 / selCount - selMeanB * selMeanB));

  const ref = sample.stats;
  const scaleL = clamp(ref.stdL / Math.max(selStdL, 4), 0.82, 1.18);
  const scaleA = clamp(ref.stdA / Math.max(selStdA, 2.5), 0.72, 1.35);
  const scaleB = clamp(ref.stdB / Math.max(selStdB, 2.5), 0.72, 1.35);

  const feather = clamp(Math.round(options.feather), 0, 40);
  const pad = feather * 2 + 2;
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(width - 1, maxX + pad);
  const y1 = Math.min(height - 1, maxY + pad);
  const cropW = x1 - x0 + 1;
  const cropH = y1 - y0 + 1;

  // 2. Extract and feather mask in crop space (2-pass box blur approximates Gaussian)
  let alpha = new Float32Array(cropW * cropH);
  for (let cy = 0; cy < cropH; cy++) {
    const srcRow = (y0 + cy) * width + x0;
    const dstRow = cy * cropW;
    for (let cx = 0; cx < cropW; cx++) {
      alpha[dstRow + cx] = mask[srcRow + cx] / 255;
    }
  }
  if (feather > 0) {
    const r = Math.max(1, Math.round(feather * 0.6));
    alpha = boxBlurChannel(alpha, cropW, cropH, r);
    alpha = boxBlurChannel(alpha, cropW, cropH, r);
  }

  // 3. Render color-matched pixels into patch canvas
  const canvas = document.createElement('canvas');
  canvas.width = cropW;
  canvas.height = cropH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const out = ctx.createImageData(cropW, cropH);
  const outData = out.data;
  const strength = clamp(options.strength, 0, 1);
  const lumMatch = clamp(options.luminanceMatch, 0, 1);

  for (let cy = 0; cy < cropH; cy++) {
    const sy = y0 + cy;
    const dstRow = cy * cropW;
    for (let cx = 0; cx < cropW; cx++) {
      const aMask = alpha[dstRow + cx];
      if (aMask < 0.004) continue;

      const srcOff = (sy * width + (x0 + cx)) * 4;
      const r0 = data[srcOff];
      const g0 = data[srcOff + 1];
      const b0 = data[srcOff + 2];

      const [L, a, b] = rgbToLab(r0, g0, b0);

      const targetL = ref.meanL + (L - selMeanL) * scaleL;
      const targetA = ref.meanA + (a - selMeanA) * scaleA;
      const targetB = ref.meanB + (b - selMeanB) * scaleB;

      const newL = L + (targetL - L) * lumMatch * strength;
      const newA = a + (targetA - a) * strength;
      const newB = b + (targetB - b) * strength;

      const [nr, ng, nb] = labToRgb(clamp(newL, 0, 100), clamp(newA, -128, 127), clamp(newB, -128, 127));
      const dstOff = (dstRow + cx) * 4;
      outData[dstOff] = nr;
      outData[dstOff + 1] = ng;
      outData[dstOff + 2] = nb;
      outData[dstOff + 3] = Math.round(clamp(aMask, 0, 1) * 255);
    }
  }

  ctx.putImageData(out, 0, 0);

  return {
    x: (x0 / width) * fullWidth,
    y: (y0 / height) * fullHeight,
    width: (cropW / width) * fullWidth,
    height: (cropH / height) * fullHeight,
    pixels: canvas,
  };
}
