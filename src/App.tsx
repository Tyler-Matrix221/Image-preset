import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  LogIn,
  LogOut,
  Palette,
  Redo2,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Layers,
  Undo2,
} from 'lucide-react';
import SunlightDialog from '@/components/SunlightDialog';
import { detectSubjectMask } from '@/lib/subjectSharpness';
import { buildFaceRetouchMask } from '@/lib/faceRetouch';
import type { SunlightEffect } from '@/lib/sunlight';
import ObjectRemovalDialog from '@/components/ObjectRemovalDialog';
import ColorMatchDialog from '@/components/ColorMatchDialog';
import { fullSizeRemovalSource, previewRemovals, requestMaskedEdit, type RemovalPatch } from '@/lib/objectRemoval';
import CanvasStage from '@/components/CanvasStage';
import { BottomActionBar, IntensityBar } from '@/components/ControlsPanel';
import AdjustPanel from '@/components/AdjustPanel';
import PresetStrip from '@/components/PresetStrip';
import UploadZone from '@/components/UploadZone';
import SettingsModal from '@/components/SettingsModal';
import AiSuggestionPanel from '@/components/AiSuggestionPanel';
import ReferencePhotoEditModal, { type ReferenceEditDraft } from '@/components/ReferencePhotoEditModal';
import { retouchSkin } from '@/lib/skinRetouch';
import ExportModal from '@/components/ExportModal';
import ShootingCoachTab from '@/components/ShootingCoachTab';
import {
  ImageEngine,
  downscaleCanvas,
  exportImage,
  loadImage,
  type ExportOptions,
} from '@/lib/imageEngine';
import {
  DEFAULT_PARAMS,
  clampParams,
  computeEffectiveParams,
  computeEffectiveSplitTone,
  paramsEqual,
  type EditParams,
  type HslChannelKey,
  type SplitTone,
} from '@/rules/params';
import { PRESETS, applyPresetGuards, type Preset } from '@/rules/presets';
import { loadCustomPresets, saveCustomPresets } from '@/rules/customPresets';
import { downloadXmpPreset } from '@/rules/xmpExport';
import {
  DemoLimitReachedError,
  fetchDemoQuota,
  getDemoQuota,
  getStoredApiKey,
  hasAiAccess,
  hasDemoProxy,
  requestReferencePhotoEdit,
  requestAiColorSuggestion,
  type DemoQuota,
  type ReferencePhotoEditResult,
} from '@/lib/geminiApi';
import {
  signInWithGoogle,
  signOutUser,
  subscribeAuth,
  type AuthUser,
} from '@/lib/firebaseAuth';
import { startAutoVersionCheck } from '@/lib/versionCheck';

const PREVIEW_MAX_SIDE = 2048;
const BUILTIN_PRESET_IDS = new Set(PRESETS.map((p) => p.id));

interface HistoryEntry {
  params: EditParams;
  patches: readonly RemovalPatch[];
  sunlight: SunlightEffect | null;
}

interface EditHistory {
  entries: HistoryEntry[];
  index: number;
}

interface ColorState {
  splitTone: SplitTone | null;
  intensity: number;
  activePresetId: string | null;
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ImageEngine | null>(null);
  const fullImageRef = useRef<HTMLImageElement | null>(null);
  const photoRequestRef = useRef(0);

  const [ready, setReady] = useState(false);
  const [activeMode, setActiveMode] = useState<'color' | 'shoot'>('color');
  const [colorToolTab, setColorToolTab] = useState<'preset' | 'ai' | 'adjust'>('preset');
  const [shootDraftFile, setShootDraftFile] = useState<File | null>(null);
  const changePhotoInputRef = useRef<HTMLInputElement>(null);
  const [previewSrc, setPreviewSrc] = useState<HTMLCanvasElement | null>(null);
  const originalPreviewUrl = useMemo(
    () => (previewSrc ? previewSrc.toDataURL('image/jpeg', 0.9) : null),
    [previewSrc],
  );
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  // Danh sách preset (bao gồm mặc định + preset đã lưu trong localStorage)
  const [presets, setPresets] = useState<Preset[]>(() => [
    ...PRESETS,
    ...loadCustomPresets(),
  ]);
  // panel giữ giá trị preset gốc (không scale theo Cường độ)
  const [panel, setPanel] = useState<EditParams>(() => clampParams(DEFAULT_PARAMS));
  const [splitTone, setSplitTone] = useState<SplitTone | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>('original');
  const [intensity, setIntensity] = useState(1);
  const [showOriginal, setShowOriginal] = useState(false);

  const [removalOpen, setRemovalOpen] = useState(false);
  const [colorMatchOpen, setColorMatchOpen] = useState(false);
  const [aiPhotoEdit, setAiPhotoEdit] = useState<'face' | 'subject-restore' | null>(null);
  const aiPhotoRequestRef = useRef<AbortController | null>(null);
  const currentPanelRef = useRef(panel);

  useEffect(() => { currentPanelRef.current = panel; }, [panel]);
  useEffect(() => () => { aiPhotoRequestRef.current?.abort(); }, []);
  const [sunlightOpen, setSunlightOpen] = useState(false);
  const [history, setHistory] = useState<EditHistory>(() => ({
    entries: [{ params: clampParams(DEFAULT_PARAMS), patches: [], sunlight: null }],
    index: 0,
  }));
  const historyRef = useRef(history);
  const matchColorHistoryRef = useRef(new WeakMap<HistoryEntry, ColorState>());
  const historyTimerRef = useRef<number | null>(null);
  const pendingParamsRef = useRef<EditParams | null>(null);
  const { patches, sunlight } = history.entries[history.index];

  const updateHistory = useCallback((next: EditHistory) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const appendHistory = useCallback((next: HistoryEntry, previous?: HistoryEntry, force = false) => {
    const { entries, index } = historyRef.current;
    const last = entries[index];
    if (!force && last.patches === next.patches && last.sunlight === next.sunlight && paramsEqual(last.params, next.params)) return;
    const prefix = entries.slice(0, index + 1);
    if (previous) prefix[index] = previous;
    const updated = [...prefix, next].slice(-30);
    updateHistory({ entries: updated, index: updated.length - 1 });
  }, [updateHistory]);

  const clearPendingHistory = useCallback(() => {
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    historyTimerRef.current = null;
    const pending = pendingParamsRef.current;
    pendingParamsRef.current = null;
    return pending;
  }, []);

  const flushPendingHistory = useCallback(() => {
    const pending = clearPendingHistory();
    if (!pending) return;
    const { entries, index } = historyRef.current;
    appendHistory({ ...entries[index], params: pending });
  }, [appendHistory, clearPendingHistory]);

  const pushHistory = useCallback((nextParams: EditParams, immediate = false) => {
    clearPendingHistory();
    pendingParamsRef.current = nextParams;
    if (immediate) flushPendingHistory();
    else historyTimerRef.current = window.setTimeout(flushPendingHistory, 350);
  }, [clearPendingHistory, flushPendingHistory]);

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const moveHistory = useCallback((direction: -1 | 1) => {
    flushPendingHistory();
    const current = historyRef.current;
    const index = current.index + direction;
    if (!current.entries[index]) return;
    const from = current.entries[current.index];
    const to = current.entries[index];
    updateHistory({ ...current, index });
    if (!paramsEqual(from.params, to.params)) setPanel(to.params);
    const colorState = matchColorHistoryRef.current.get(to);
    if (colorState) {
      setSplitTone(colorState.splitTone);
      setIntensity(colorState.intensity);
      setActivePresetId(colorState.activePresetId);
    }
  }, [flushPendingHistory, updateHistory]);

  function commitPhotoEdit(update: (entry: HistoryEntry) => HistoryEntry) {
    flushPendingHistory();
    const { entries, index } = historyRef.current;
    const previous = { ...entries[index], params: currentPanelRef.current };
    appendHistory(update(previous), previous);
  }

  const applyRemoval = (patch: RemovalPatch) => {
    commitPhotoEdit((entry) => ({ ...entry, patches: [...entry.patches, patch] }));
    setRemovalOpen(false);
    setColorMatchOpen(false);
  };

  const applySunlight = (effect: SunlightEffect | null) => {
    commitPhotoEdit((entry) => ({ ...entry, sunlight: effect }));
    setSunlightOpen(false);
  };

  useEffect(() => { return () => { clearPendingHistory(); }; }, [clearPendingHistory]);

  // Tự động lưu các preset cá nhân vào localStorage
  useEffect(() => {
    saveCustomPresets(presets, BUILTIN_PRESET_IDS);
  }, [presets]);

  // Cài đặt API key, Tài khoản & Trạng thái gọi AI
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [matchModalOpen, setMatchModalOpen] = useState(false);
  const [referenceEditReport, setReferenceEditReport] = useState<(ReferencePhotoEditResult & { presetId: string }) | null>(null);
  const [hasApiKey, setHasApiKey] = useState(() => Boolean(getStoredApiKey()));
  const [demoQuota, setDemoQuota] = useState<DemoQuota | null>(() => getDemoQuota());
  const [limitNotice, setLimitNotice] = useState<string | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  useEffect(() => {
    return subscribeAuth((user) => {
      setAuthUser(user);
    });
  }, []);

  useEffect(() => {
    return startAutoVersionCheck();
  }, []);

  useEffect(() => {
    if (!hasApiKey && hasDemoProxy()) {
      fetchDemoQuota().then((q) => {
        if (q) setDemoQuota(q);
      });
    }
  }, [hasApiKey, authUser?.uid]);

  const handleSignIn = useCallback(async () => {
    if (authLoading) return;
    setAuthLoading(true);
    try {
      await signInWithGoogle();
      setLimitNotice(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Đăng nhập Google thất bại');
    } finally {
      setAuthLoading(false);
    }
  }, [authLoading]);

  const handleSignOut = useCallback(async () => {
    try {
      await signOutUser();
    } catch {
      // ignore
    }
  }, []);

  const activePreset = presets.find((p) => p.id === activePresetId);
  const isLutActive = Boolean(activePreset?.lut);

  // Thanh Cường độ chỉ bị disable khi ở chế độ Gốc nguyên bản (không áp dụng cho LUT)
  const isIntensityDisabled =
    !isLutActive &&
    paramsEqual(panel, DEFAULT_PARAMS) &&
    (!splitTone?.shadow || splitTone.shadow.saturation === 0);

  const renderEditedPhoto = useCallback((engine: ImageEngine, effect: SunlightEffect | null) => {
    if (activePreset?.lut) {
      engine.render(clampParams(DEFAULT_PARAMS), intensity, null, activePreset.lut, effect);
    } else {
      const effective = computeEffectiveParams(panel, intensity);
      const effectiveTone = computeEffectiveSplitTone(splitTone, intensity);
      engine.render(effective, 1, effectiveTone, null, effect);
    }
  }, [activePreset?.lut, intensity, panel, splitTone]);

  const editedPreview = useMemo(() => {
    const image = fullImageRef.current;
    return previewSrc && image ? previewRemovals(previewSrc, image, patches) : null;
  }, [previewSrc, patches]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (activeMode !== 'color' || !ready || !canvas) return;
    try {
      engineRef.current = new ImageEngine(canvas);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không khởi tạo được bộ xử lý ảnh trên thiết bị này');
      setReady(false);
      return;
    }
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [activeMode, ready]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    const source = showOriginal ? previewSrc : editedPreview;
    if (!ready || !canvas || !engine || !source) return;
    if (canvas.width !== source.width) canvas.width = source.width;
    if (canvas.height !== source.height) canvas.height = source.height;
    engine.setSource(source);
    if (showOriginal) engine.render(DEFAULT_PARAMS, 0, null);
    else renderEditedPhoto(engine, sunlight);
  }, [ready, activeMode, editedPreview, previewSrc, showOriginal, renderEditedPhoto, sunlight]);

  async function handleAiPhotoEdit(mode: 'face' | 'subject-restore') {
    const image = fullImageRef.current;
    if (!image || !editedPreview || aiPhotoRequestRef.current) return;
    const sharpening = mode === 'subject-restore';
    const action = sharpening ? 'Làm nét ảnh' : 'Chỉnh gương mặt';
    if (!hasDemoProxy()) {
      setError(`Máy chủ chưa cấu hình tính năng ${action}.`);
      return;
    }
    if (!authUser) {
      setError(`Đăng nhập Google để dùng ${action}.`);
      return;
    }

    const request = new AbortController();
    aiPhotoRequestRef.current = request;
    setAiPhotoEdit(mode);
    setError(null);
    const timeout = window.setTimeout(() => request.abort('timeout'), 300_000);
    try {
      const mask = sharpening
        ? await detectSubjectMask(editedPreview, request.signal)
        : await buildFaceRetouchMask(editedPreview, request.signal);
      const size = sharpening && Math.max(image.naturalWidth, image.naturalHeight) >= 1600 ? 2048 : 1024;
      const patch = await requestMaskedEdit({ image, mask, patches, size, mode, signal: request.signal });
      request.signal.throwIfAborted();
      const current = historyRef.current;
      if (fullImageRef.current !== image || current.entries[current.index].patches !== patches) {
        setError('Ảnh đã thay đổi trong lúc xử lý. Hãy thử lại.');
        return;
      }
      commitPhotoEdit((entry) => ({ ...entry, patches: [...entry.patches, patch] }));
    } catch (cause) {
      if (request.signal.reason === 'timeout') setError(`${action} phản hồi quá lâu. Hãy thử lại.`);
      else if (!request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : `Không thực hiện được ${action.toLowerCase()}.`);
      }
    } finally {
      window.clearTimeout(timeout);
      if (aiPhotoRequestRef.current === request) {
        aiPhotoRequestRef.current = null;
        setAiPhotoEdit(null);
      }
    }
  }

  // Tự động ẩn thông báo lỗi sau 4.5 giây
  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(null), 4500);
      return () => clearTimeout(timer);
    }
  }, [error]);

  const handleFile = useCallback(async (file: File) => {
    const requestId = ++photoRequestRef.current;
    setMatchModalOpen(false);
    setReferenceEditReport(null);
    aiPhotoRequestRef.current?.abort();
    aiPhotoRequestRef.current = null;
    setAiPhotoEdit(null);
    setError(null);
    setRemovalOpen(false);
    setSunlightOpen(false);
    try {
      const img = await loadImage(file);
      if (requestId !== photoRequestRef.current) return;
      const preview = downscaleCanvas(img, PREVIEW_MAX_SIDE);
      setRemovalOpen(false);
      setSunlightOpen(false);
      fullImageRef.current = img;
      setPreviewSrc(preview);
      const params = clampParams(DEFAULT_PARAMS);
      clearPendingHistory();
      updateHistory({ entries: [{ params, patches: [], sunlight: null }], index: 0 });
      setPanel(params);
      setShowOriginal(false);
      setSplitTone(null);
      setActivePresetId('original');
      setIntensity(1);
      setReady(true);
    } catch (e) {
      if (requestId !== photoRequestRef.current) return;
      setError(e instanceof Error ? e.message : 'Không thể mở ảnh này');
      setReady(false);
    }
  }, [clearPendingHistory, updateHistory]);

  const handlePresetSelect = useCallback(
    (presetParams: EditParams, presetSplitTone: SplitTone | null, presetId: string | null) => {
      const guarded = presetId
        ? applyPresetGuards(presetParams, presetId)
        : clampParams(presetParams);
      setPanel(guarded);
      setSplitTone(presetSplitTone);
      setActivePresetId(presetId);
    },
    [],
  );

  const handleImportPreset = useCallback((newPreset: Preset) => {
    setPresets((prev) => [...prev, newPreset]);
    setPanel(newPreset.params);
    setSplitTone(newPreset.splitTone ?? null);
    setActivePresetId(newPreset.id);
    setError(null);
  }, []);

  const handleAiGenerate = useCallback(
    async (stylePrompt: string) => {
      const img = fullImageRef.current;
      if (!img) return;

      const key = getStoredApiKey();
      if (!key && !hasAiAccess()) {
        setError('Vui lòng vào Cài đặt để nhập Gemini API key trước khi sử dụng.');
        setSettingsOpen(true);
        return;
      }

      setIsAiLoading(true);
      setError(null);

      try {
        const suggestedParams = await requestAiColorSuggestion({
          image: img,
          stylePrompt,
          apiKey: key,
        });
        setDemoQuota(getDemoQuota());

        const aiPreset: Preset = {
          id: `ai-${Date.now()}`,
          name: 'AI gợi ý',
          params: suggestedParams,
        };

        setPresets((prev) => {
          const existingIdx = prev.findIndex((p) => p.name === 'AI gợi ý');
          if (existingIdx >= 0) {
            const updated = [...prev];
            updated[existingIdx] = aiPreset;
            return updated;
          }
          return [...prev, aiPreset];
        });

        // Áp thông số đề xuất vào panel và kích hoạt preset
        setPanel(aiPreset.params);
        setSplitTone(null);
        setActivePresetId(aiPreset.id);
        setIntensity(1);
      } catch (err) {
        setDemoQuota(getDemoQuota());
        if (err instanceof DemoLimitReachedError) {
          setLimitNotice(err.message);
          setSettingsOpen(true);
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : 'Đã xảy ra lỗi khi gọi AI gợi ý màu.',
        );
      } finally {
        setIsAiLoading(false);
      }
    },
    [],
  );

  const prepareReferenceEdit = useCallback(
    async (refImg: HTMLImageElement, presetName: string, signal: AbortSignal): Promise<ReferenceEditDraft | null> => {
      const img = fullImageRef.current;
      if (!img || !editedPreview || isAiLoading) return null;
      const requestId = photoRequestRef.current;
      flushPendingHistory();
      const snapshot = historyRef.current;
      const source = editedPreview;
      const key = getStoredApiKey();
      if (!key && !hasAiAccess()) {
        setError('Vui lòng nhập Gemini API key trong Cài đặt.');
        setSettingsOpen(true);
        return null;
      }
      setIsAiLoading(true);
      setError(null);
      try {
        signal.throwIfAborted();
        const result = await requestReferencePhotoEdit({ targetImage: source, referenceImage: refImg, apiKey: key });
        setDemoQuota(getDemoQuota());
        signal.throwIfAborted();
        const skin = await retouchSkin(source, result.skinRetouch, signal);
        const combined = document.createElement('canvas');
        combined.width = source.width; combined.height = source.height;
        const ctx = combined.getContext('2d');
        if (!ctx) throw new Error('Không tạo được bản xem trước.');
        ctx.drawImage(source, 0, 0);
        if (skin.applied) ctx.drawImage(skin.pixels, 0, 0);
        const render = (input: HTMLCanvasElement, original: boolean) => {
          const canvas = document.createElement('canvas');
          canvas.width = source.width; canvas.height = source.height;
          const engine = new ImageEngine(canvas, input);
          try {
            if (original) renderEditedPhoto(engine, sunlight);
            else engine.render(result.params, 1, null, null, sunlight);
            return canvas.toDataURL('image/jpeg', 0.93);
          } finally { engine.dispose(); }
        };
        const before = render(source, true);
        const after = render(combined, false);
        const mask = document.createElement('canvas');
        mask.width = source.width; mask.height = source.height;
        const maskCtx = mask.getContext('2d')!;
        maskCtx.fillStyle = '#06b6d4'; maskCtx.fillRect(0, 0, mask.width, mask.height);
        maskCtx.globalCompositeOperation = 'destination-in'; maskCtx.drawImage(skin.mask, 0, 0);
        const patch: RemovalPatch = { x: 0, y: 0, width: img.naturalWidth, height: img.naturalHeight, pixels: skin.pixels };
        signal.throwIfAborted();
        if (requestId !== photoRequestRef.current) return null;
        return {
          before, after, mask: mask.toDataURL('image/png'), skinApplied: skin.applied,
          summary: result.summary,
          apply: () => {
            if (requestId !== photoRequestRef.current || historyRef.current !== snapshot || signal.aborted) {
              setError('Ảnh đã thay đổi. Hãy phân tích lại trước khi áp dụng.');
              return false;
            }
            const preset: Preset = { id: 'ai-match-' + Date.now(), name: presetName, params: result.params };
            flushPendingHistory();
            const current = historyRef.current;
            const previous = { ...current.entries[current.index], params: panel };
            const next = { ...previous, params: result.params, patches: skin.applied ? [...previous.patches, patch] : previous.patches };
            matchColorHistoryRef.current.set(previous, { splitTone, intensity, activePresetId });
            matchColorHistoryRef.current.set(next, { splitTone: null, intensity: 1, activePresetId: preset.id });
            appendHistory(next, previous, true);
            setReferenceEditReport({ ...result, presetId: preset.id });
            setPresets((prev) => [...prev, preset]);
            setPanel(result.params); setSplitTone(null); setActivePresetId(preset.id); setIntensity(1);
            return true;
          },
        };
      } catch (err) {
        if (signal.aborted || requestId !== photoRequestRef.current) return null;
        setDemoQuota(getDemoQuota());
        if (err instanceof DemoLimitReachedError) { setLimitNotice(err.message); setSettingsOpen(true); }
        else setError(err instanceof Error ? err.message : 'AI chưa thể xử lý ảnh.');
        return null;
      } finally { setIsAiLoading(false); }
    },
    [isAiLoading, editedPreview, panel, splitTone, intensity, activePresetId, sunlight, renderEditedPhoto, flushPendingHistory, appendHistory],
  );

  const handleParamChange = useCallback(
    (key: keyof EditParams, value: number) => {
      if (key === 'hsl') return;
      const next = clampParams({ ...panel, [key]: value });
      setPanel(next);
      pushHistory(next);
    },
    [panel, pushHistory],
  );

  const handleHslChange = useCallback(
    (
      channel: HslChannelKey,
      field: 'hue' | 'saturation' | 'luminance',
      value: number,
    ) => {
      const next = clampParams(panel);
      next.hsl[channel][field] = value;
      const clamped = clampParams(next);
      setPanel(clamped);
      pushHistory(clamped);
    },
    [panel, pushHistory],
  );

  const handleResetAll = useCallback(() => {
    const base = activePreset
      ? (activePreset.id ? applyPresetGuards(activePreset.params, activePreset.id) : clampParams(activePreset.params))
      : clampParams(DEFAULT_PARAMS);
    setPanel(base);
    pushHistory(base, true);
  }, [activePreset, pushHistory]);

  const handleSavePreset = useCallback(() => {
    const customCount = presets.filter((p) => !BUILTIN_PRESET_IDS.has(p.id)).length + 1;
    const nameInput = window.prompt('Đặt tên cho Preset mới:', `Màu của tôi #${customCount}`);
    if (!nameInput || !nameInput.trim()) return;
    const newPreset: Preset = {
      id: `custom-${Date.now()}`,
      name: nameInput.trim().slice(0, 30),
      params: clampParams(panel),
      splitTone: splitTone ?? undefined,
    };
    setPresets((prev) => [...prev, newPreset]);
    setActivePresetId(newPreset.id);
  }, [panel, presets, splitTone]);

  const handleDeletePreset = useCallback((id: string) => {
    setPresets((prev) => prev.filter((p) => p.id !== id));
    if (activePresetId === id) {
      setActivePresetId('original');
      const base = clampParams(DEFAULT_PARAMS);
      setPanel(base);
      setSplitTone(null);
      pushHistory(base, true);
    }
  }, [activePresetId, pushHistory]);

  const handleConfirmExport = useCallback(
    async (options: ExportOptions) => {
      const img = fullImageRef.current;
      if (!img || exporting) return;
      setExporting(true);
      try {
        const source = fullSizeRemovalSource(img, patches);
        const lut = activePreset?.lut;
        if (lut) {
          await exportImage(source, clampParams(DEFAULT_PARAMS), intensity, null, lut, options, sunlight);
        } else {
          const effective = computeEffectiveParams(panel, intensity);
          const effectiveTone = computeEffectiveSplitTone(splitTone, intensity);
          await exportImage(source, effective, 1, effectiveTone, null, options, sunlight);
        }
        setExportModalOpen(false);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Không xuất được ảnh');
      } finally {
        setExporting(false);
      }
    },
    [panel, intensity, splitTone, exporting, activePreset, patches, sunlight],
  );

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-zinc-100 text-zinc-900">
      <header className="flex flex-col gap-1.5 sm:gap-2 border-b border-zinc-200/80 bg-white/85 px-3 py-2 sm:px-4 sm:pb-2.5 sm:pt-3.5 backdrop-blur">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-[16px] sm:text-[17px] font-bold tracking-tight text-zinc-900">
              Studio Màu
            </h1>
            <p className="hidden sm:block text-[11.5px] text-zinc-500">
              {activeMode === 'color'
                ? 'Chỉnh màu ảnh ngay trên máy của bạn'
                : 'Canh góc, thông số & tạo dáng trước khi chụp'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {activeMode === 'color' && ready && (
              <>
                <button
                  type="button"
                  onClick={() => moveHistory(-1)}
                  disabled={!canUndo}
                  className="flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 shadow-2xs hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  title="Hoàn tác"
                  aria-label="Hoàn tác"
                >
                  <Undo2 size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => moveHistory(1)}
                  disabled={!canRedo}
                  className="flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 shadow-2xs hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  title="Làm lại"
                  aria-label="Làm lại"
                >
                  <Redo2 size={15} />
                </button>
                <span className="hidden sm:inline-block rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-[11px] font-medium text-zinc-600">
                  {fullImageRef.current?.naturalWidth}×{fullImageRef.current?.naturalHeight}
                </span>
              </>
            )}
            {authUser ? (
              <div className="flex items-center gap-1 rounded-xl border border-zinc-200 bg-white pl-1.5 pr-1 py-0.5 shadow-2xs">
                {authUser.photoURL ? (
                  <img
                    src={authUser.photoURL}
                    alt={authUser.displayName || 'Avatar'}
                    className="h-6 w-6 rounded-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-100 text-[11px] font-bold text-amber-800">
                    {(authUser.displayName || authUser.email || 'U')[0].toUpperCase()}
                  </span>
                )}
                <span className="hidden sm:inline max-w-[100px] truncate px-1 text-[11.5px] font-medium text-zinc-700">
                  {authUser.displayName?.split(' ')[0] || authUser.email?.split('@')[0]}
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="flex h-6 w-6 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 transition-colors"
                  title={`Đăng xuất (${authUser.email || authUser.displayName || 'Tài khoản'})`}
                  aria-label="Đăng xuất"
                >
                  <LogOut size={13} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                disabled={authLoading}
                className="flex h-8 items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-2.5 text-[12px] font-medium text-zinc-700 shadow-2xs hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50 transition-colors"
                title="Đăng nhập Google để nhận 15 lượt AI/ngày"
              >
                <LogIn size={14} />
                <span className="hidden xs:inline sm:inline">
                  {authLoading ? 'Đang vào...' : 'Đăng nhập'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 shadow-2xs hover:bg-zinc-50 hover:text-zinc-900 transition-colors"
              title="Cài đặt API Key"
              aria-label="Cài đặt"
            >
              <Settings size={16} />
            </button>
          </div>
        </div>

        {/* Thanh chuyển nhanh giữa 2 chế độ: Canh chụp (Tiền kỳ) -> Chỉnh màu (Hậu kỳ) */}
        <div className="flex rounded-xl bg-zinc-200/70 p-0.5 text-[12px] font-medium">
          <button
            type="button"
            onClick={() => setActiveMode('shoot')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 transition-all ${
              activeMode === 'shoot'
                ? 'bg-white font-semibold text-zinc-900 shadow-2xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <Camera size={14} />
            <span>Canh chụp & Tạo dáng</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveMode('color')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 transition-all ${
              activeMode === 'color'
                ? 'bg-white font-semibold text-zinc-900 shadow-2xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <Palette size={14} />
            <span>Chỉnh màu</span>
          </button>
        </div>
      </header>

      {activeMode === 'shoot' ? (
        <ShootingCoachTab
          hasApiKey={hasApiKey}
          demoQuota={demoQuota}
          onQuotaUpdated={setDemoQuota}
          onOpenSettings={(notice) => {
            setLimitNotice(notice || null);
            setSettingsOpen(true);
          }}
          onSendToColorTab={async (file) => {
            await handleFile(file);
            setActiveMode('color');
          }}
          onSceneFileChange={setShootDraftFile}
          onError={setError}
        />
      ) : !ready ? (
        <UploadZone
          onFile={handleFile}
          error={error}
          shootDraftFile={shootDraftFile}
          onUseShootDraft={() => {
            if (shootDraftFile) handleFile(shootDraftFile);
          }}
        />
      ) : (
        <>
          <input
            ref={changePhotoInputRef}
            type="file"
            accept="image/jpeg,image/png"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFile(file);
              e.target.value = '';
            }}
          />
          <CanvasStage
            canvasRef={canvasRef}
            showOriginal={showOriginal}
            originalUrl={originalPreviewUrl}
            onHoldOriginal={setShowOriginal}
            onChangePhoto={() => changePhotoInputRef.current?.click()}
            onSunlight={() => setSunlightOpen(true)}
            onSubjectSharpness={() => handleAiPhotoEdit('subject-restore')}
            onFaceRetouch={() => handleAiPhotoEdit('face')}
            aiPhotoEdit={aiPhotoEdit}
            onColorMatch={() => setColorMatchOpen(true)}
            onRemoveObjects={() => {
              if (hasDemoProxy()) setRemovalOpen(true);
              else setError('Máy chủ chưa cấu hình tính năng Xóa vật thể.');
            }}
          />
          <div className="relative z-10 flex shrink-0 flex-col border-t border-zinc-200/80 bg-white/95 shadow-[0_-4px_24px_rgba(0,0,0,0.05)]">
            {/* Thanh Cường độ % luôn ghim cố định ngay dưới ảnh */}
            <IntensityBar
              intensity={intensity}
              onIntensityChange={setIntensity}
              intensityDisabled={isIntensityDisabled}
            />

            {referenceEditReport && activePresetId === referenceEditReport.presetId && paramsEqual(panel, referenceEditReport.params) && (
              <details className="mx-4 mb-2 rounded-xl bg-emerald-50 px-3 py-2 text-[12px] text-emerald-950">
                <summary className="cursor-pointer font-semibold">Đã chỉnh ảnh theo mẫu · Xem nhận xét của AI</summary>
                <div className="mt-2 max-h-28 space-y-1 overflow-y-auto leading-relaxed">
                  <p><strong>Ảnh mẫu:</strong> {referenceEditReport.referenceStyle}</p>
                  <p><strong>Ảnh của bạn trước khi chỉnh:</strong> {referenceEditReport.targetAssessment}</p>
                  <p><strong>Điều chỉnh AI đề xuất:</strong> {referenceEditReport.summary}</p>
                </div>
              </details>
            )}

            {/* Thanh 3 Tab hành động gọn cho mobile: Preset | AI Màu | Tinh chỉnh */}
            <div className="mx-4 mb-2 flex rounded-xl bg-zinc-100 p-0.5 text-[12px] font-medium">
              <button
                type="button"
                onClick={() => setColorToolTab('preset')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 transition-all ${
                  colorToolTab === 'preset'
                    ? 'bg-white font-semibold text-zinc-900 shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                <Layers size={13} />
                <span>Preset</span>
              </button>
              <button
                type="button"
                onClick={() => setColorToolTab('ai')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 transition-all ${
                  colorToolTab === 'ai'
                    ? 'bg-white font-semibold text-zinc-900 shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                <Sparkles size={13} className="text-amber-500" />
                <span>AI Màu</span>
              </button>
              <button
                type="button"
                onClick={() => setColorToolTab('adjust')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 transition-all ${
                  colorToolTab === 'adjust'
                    ? 'bg-white font-semibold text-zinc-900 shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                <SlidersHorizontal size={13} />
                <span>Tinh chỉnh</span>
              </button>
            </div>

            {/* Nội dung theo từng Tab (không xếp chồng gây scroll dài) */}
            <div className="max-h-[27dvh] sm:max-h-[32dvh] overflow-y-auto overscroll-contain pb-2">
              {colorToolTab === 'preset' && (
                <div className="px-4 pt-1">
                  <PresetStrip
                    presets={presets}
                    builtInIds={BUILTIN_PRESET_IDS}
                    activePresetId={activePresetId}
                    params={panel}
                    onSelect={(p, tone, id) => {
                      handlePresetSelect(p, tone, id);
                      pushHistory(id ? applyPresetGuards(p, id) : clampParams(p), true);
                    }}
                    onImportPreset={handleImportPreset}
                    onOpenMatchModal={() => setMatchModalOpen(true)}
                    matchDisabled={isAiLoading}
                    onSavePreset={handleSavePreset}
                    onDeletePreset={handleDeletePreset}
                    onError={setError}
                  />
                </div>
              )}

              {colorToolTab === 'ai' && (
                <div className="px-4 pt-1">
                  <AiSuggestionPanel
                    onGenerate={handleAiGenerate}
                    onOpenMatchModal={() => setMatchModalOpen(true)}
                    isLoading={isAiLoading}
                    hasApiKey={hasApiKey}
                    demoQuota={demoQuota}
                    onOpenSettings={() => {
                      setLimitNotice(null);
                      setSettingsOpen(true);
                    }}
                  />
                </div>
              )}

              {colorToolTab === 'adjust' && (
                <AdjustPanel
                  params={panel}
                  onParamChange={handleParamChange}
                  onHslChange={handleHslChange}
                  onResetAll={handleResetAll}
                  onExportXmp={() =>
                    downloadXmpPreset(panel, activePreset?.name || 'studio-mau-preset')
                  }
                  resetDisabled={
                    isLutActive || (activePreset ? paramsEqual(panel, activePreset.params) : false)
                  }
                  isLutActive={isLutActive}
                />
              )}
            </div>

            {/* Thanh đáy cố định: Giữ xem gốc & Xuất ảnh */}
            <BottomActionBar
              onExport={() => setExportModalOpen(true)}
              onHoldOriginal={setShowOriginal}
              exporting={exporting}
              showOriginal={showOriginal}
            />
          </div>
        </>
      )}

      {sunlightOpen && activeMode === 'color' && editedPreview && (
        <SunlightDialog
          source={editedPreview}
          effect={sunlight}
          renderPreview={renderEditedPhoto}
          onApply={applySunlight}
          onClose={() => setSunlightOpen(false)}
        />
      )}

      {colorMatchOpen && activeMode === 'color' && previewSrc && fullImageRef.current && (
        <ColorMatchDialog
          image={fullImageRef.current}
          originalPreview={previewSrc}
          patches={patches}
          onApply={applyRemoval}
          onClose={() => setColorMatchOpen(false)}
        />
      )}

      {removalOpen && activeMode === 'color' && previewSrc && fullImageRef.current && (
        <ObjectRemovalDialog
          image={fullImageRef.current}
          originalPreview={previewSrc}
          patches={patches}
          onApply={applyRemoval}
          onClose={() => setRemovalOpen(false)}
          signedIn={Boolean(authUser)}
          onSignIn={signInWithGoogle}
        />
      )}

      {/* Modal Xuất ảnh */}
      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        onConfirmExport={handleConfirmExport}
        exporting={exporting}
        originalSize={
          fullImageRef.current
            ? {
                width: fullImageRef.current.naturalWidth,
                height: fullImageRef.current.naturalHeight,
              }
            : null
        }
      />

      {/* Modal Cài đặt */}
      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
          setLimitNotice(null);
        }}
        onSaved={(hasKey) => {
          setHasApiKey(hasKey);
          if (hasKey) setLimitNotice(null);
        }}
        limitNotice={limitNotice}
      />

      {matchModalOpen && ready && originalPreviewUrl && (
        <ReferencePhotoEditModal
          targetPreview={originalPreviewUrl}
          onClose={() => setMatchModalOpen(false)}
          onPrepare={prepareReferenceEdit}
        />
      )}

      {(ready || activeMode === 'shoot') && error && (
        <div className="fixed bottom-4 left-1/2 z-[70] -translate-x-1/2 rounded-full border border-red-300 bg-red-100/90 px-4 py-2 text-[13px] font-medium text-red-700 shadow-lg backdrop-blur">
          {error}
        </div>
      )}
    </div>
  );
}
