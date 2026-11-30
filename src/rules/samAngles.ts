import type { ModelGender } from '@/lib/geminiApi';

export type GridOverlayType =
  | 'rule-of-thirds'
  | 'leading-line'
  | 'symmetry'
  | 'diagonal'
  | 'frame-in-frame';

export interface SamAngleEntry {
  id: string;
  title: string;
  sceneTags: string[];
  compositionRule: string;
  gridOverlay: GridOverlayType;
  cameraSpec: {
    zoomOrFocal: string;
    cameraAngle: string;
    subjectPlacement: string;
  };
  dontDo: string;
  doInstead: string;
  pose: {
    poseTitle: string;
    tip: string;
    modelGender: ModelGender;
    xPercent: number;
    yPercent: number;
    flipHorizontal: boolean;
  };
}

let cachedEntries: SamAngleEntry[] | null = null;
let loadPromise: Promise<SamAngleEntry[]> | null = null;

/**
 * Tải lười (lazy-load) bộ 717 bí kíp canh góc Sam Nguyễn từ public/sam-angles.json
 * để không làm phình kích thước bundle JS ban đầu.
 */
export async function loadSamAngles(): Promise<SamAngleEntry[]> {
  if (cachedEntries) return cachedEntries;
  if (!loadPromise) {
    const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
    loadPromise = fetch(`${base}sam-angles.json`)
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        cachedEntries = Array.isArray(data) ? (data as SamAngleEntry[]) : [];
        return cachedEntries;
      })
      .catch(() => {
        cachedEntries = [];
        return [];
      });
  }
  return loadPromise;
}

/**
 * Chọn ra một tập mẫu đa dạng theo giới tính & loại bố cục từ 717 bí kíp
 * để AI tham khảo phong cách canh góc thực chiến (điện thoại 1x/3x/5x, tiền cảnh, 1/3, tránh nền rối).
 */
export async function buildSamStyleReferencePrompt(
  gender: ModelGender,
  maxSamples = 14,
): Promise<string> {
  const entries = await loadSamAngles();
  if (entries.length === 0) return '';

  const matchingGender = entries.filter((e) => e.pose?.modelGender === gender);
  const pool = matchingGender.length >= maxSamples ? matchingGender : entries;

  const gridBuckets = new Map<string, SamAngleEntry[]>();
  for (const item of pool) {
    const key = item.gridOverlay || 'rule-of-thirds';
    const arr = gridBuckets.get(key) || [];
    arr.push(item);
    gridBuckets.set(key, arr);
  }

  const picked: SamAngleEntry[] = [];
  const bucketKeys = Array.from(gridBuckets.keys());
  let round = 0;
  while (picked.length < maxSamples && bucketKeys.length > 0) {
    let addedInRound = false;
    for (const k of bucketKeys) {
      const list = gridBuckets.get(k)!;
      if (list.length > 0) {
        const idx = (round * 7 + picked.length * 13) % list.length;
        picked.push(list.splice(idx, 1)[0]);
        addedInRound = true;
        if (picked.length >= maxSamples) break;
      }
    }
    if (!addedInRound) break;
    round += 1;
  }

  return picked
    .map(
      (e) =>
        `- [${e.sceneTags.slice(0, 3).join(', ')}] ${e.title} | Zoom: ${e.cameraSpec.zoomOrFocal} | Lưới: ${e.gridOverlay} | Tránh: ${e.dontDo} | Nên: ${e.doInstead}`,
    )
    .join('\n');
}
