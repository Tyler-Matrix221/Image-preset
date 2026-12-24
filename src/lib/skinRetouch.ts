export interface SkinRegion { points: [number, number][] }
export interface SkinRetouchPlan {
  strength: number;
  skinRegions: SkinRegion[];
  protectedRegions: SkinRegion[];
}

export function parseSkinRetouchPlan(value: unknown): SkinRetouchPlan {
  const plan = value as Partial<SkinRetouchPlan> | null;
  if (!plan || typeof plan.strength !== 'number' || !Number.isFinite(plan.strength)
    || !Array.isArray(plan.skinRegions) || !Array.isArray(plan.protectedRegions)) {
    throw new Error('AI chưa xác định được vùng da và vùng cần giữ chi tiết. Vui lòng thử lại.');
  }
  const parseRegions = (regions: SkinRegion[]) => {
    if (regions.length > 32) throw new Error('AI trả về quá nhiều vùng xử lý.');
    return regions.map((region) => {
      if (!Array.isArray(region?.points) || region.points.length < 3 || region.points.length > 64
        || region.points.some((point) => !Array.isArray(point) || point.length !== 2
          || point.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1))) {
        throw new Error('Vị trí vùng da AI trả về không hợp lệ. Ảnh gốc được giữ nguyên.');
      }
      return { points: region.points };
    });
  };
  return {
    strength: Math.max(0, Math.min(0.75, plan.strength)),
    skinRegions: parseRegions(plan.skinRegions),
    protectedRegions: parseRegions(plan.protectedRegions),
  };
}

function context(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Không tạo được vùng xử lý da.');
  return ctx;
}

function drawRegions(ctx: CanvasRenderingContext2D, regions: SkinRegion[], padding = 0) {
  ctx.fillStyle = '#fff'; ctx.strokeStyle = '#fff'; ctx.lineWidth = padding * 2;
  ctx.lineJoin = 'round';
  for (const { points } of regions) {
    ctx.beginPath();
    points.forEach(([x, y], index) => {
      if (index === 0) ctx.moveTo(x * ctx.canvas.width, y * ctx.canvas.height);
      else ctx.lineTo(x * ctx.canvas.width, y * ctx.canvas.height);
    });
    ctx.closePath(); ctx.fill();
    if (padding) ctx.stroke();
  }
}

/** Conservative, edge-aware smoothing. No pixel displacement or synthesized detail. */
export async function retouchSkin(source: HTMLCanvasElement, plan: SkinRetouchPlan, signal: AbortSignal) {
  const { width, height } = source;
  const selected = context(width, height);
  drawRegions(selected, plan.skinRegions);
  const protectedMask = context(width, height);
  const feather = Math.max(1, Math.max(width, height) / 500);
  drawRegions(protectedMask, plan.protectedRegions, feather * 2);
  const soft = context(width, height);
  soft.filter = `blur(${feather}px)`;
  soft.drawImage(selected.canvas, 0, 0);
  soft.filter = 'none';
  // Clip feathering to the selected area and remove protected regions entirely.
  soft.globalCompositeOperation = 'destination-in'; soft.drawImage(selected.canvas, 0, 0);
  soft.globalCompositeOperation = 'destination-out'; soft.drawImage(protectedMask.canvas, 0, 0);
  soft.globalCompositeOperation = 'source-over';
  const mask = soft.getImageData(0, 0, width, height).data;
  const input = context(width, height); input.drawImage(source, 0, 0);
  const original = input.getImageData(0, 0, width, height);
  const output = context(width, height);
  const result = output.createImageData(width, height);
  if (!plan.skinRegions.length || plan.strength === 0) {
    return { pixels: output.canvas, mask: soft.canvas, applied: false };
  }
  let working = new Uint8ClampedArray(original.data);
  const radius = Math.max(2, Math.min(8, Math.round(Math.max(width, height) / 350)));
  const spatial = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (radius * radius)));
  const range = Float32Array.from({ length: 195076 }, (_, distance) => Math.exp(-distance / (3 * 22 * 22)));
  // Separable bilateral passes; the original image guides both passes to retain edges.
  for (const vertical of [false, true]) {
    const next = new Uint8ClampedArray(working);
    for (let y = 0; y < height; y++) {
      if (y % 24 === 0) { signal.throwIfAborted(); await new Promise<void>((resolve) => setTimeout(resolve, 0)); }
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4;
        if (mask[at + 3] < 8) continue;
        let total = 0, r = 0, g = 0, b = 0;
        for (let delta = -radius; delta <= radius; delta++) {
          const nx = vertical ? x : Math.max(0, Math.min(width - 1, x + delta));
          const ny = vertical ? Math.max(0, Math.min(height - 1, y + delta)) : y;
          const sample = (ny * width + nx) * 4;
          if (mask[sample + 3] < 8) continue;
          const distance = (original.data[at] - original.data[sample]) ** 2
            + (original.data[at + 1] - original.data[sample + 1]) ** 2
            + (original.data[at + 2] - original.data[sample + 2]) ** 2;
          const weight = spatial[delta + radius] * range[distance];
          r += working[sample] * weight; g += working[sample + 1] * weight; b += working[sample + 2] * weight; total += weight;
        }
        if (total > 0) { next[at] = r / total; next[at + 1] = g / total; next[at + 2] = b / total; }
      }
    }
    working = next;
  }
  let changed = 0;
  for (let at = 0; at < result.data.length; at += 4) {
    const alpha = Math.round(mask[at + 3] * plan.strength);
    if (!alpha) continue;
    // Limit per-channel shifts; retain some original texture even at maximum strength.
    for (let channel = 0; channel < 3; channel++) {
      const delta = Math.max(-18, Math.min(18, working[at + channel] - original.data[at + channel]));
      result.data[at + channel] = original.data[at + channel] + delta;
      if (Math.abs(delta) * alpha / 255 >= 1) changed++;
    }
    result.data[at + 3] = alpha;
  }
  signal.throwIfAborted();
  output.putImageData(result, 0, 0);
  return { pixels: output.canvas, mask: soft.canvas, applied: changed > 0 };
}
