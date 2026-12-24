import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Crop,
  Eye,
  EyeOff,
  Grid3x3,
  ImagePlus,
  Loader2,
  MapPin,
  MoreHorizontal,
  Palette,
  RefreshCw,
  Smartphone,
  Sparkles,
  Upload,
  Users,
  X,
  ZoomIn,
} from 'lucide-react';
import { readBasicExif, type PhotoExif } from '@/lib/exifReader';
import {
  analyzeShootingScene,
  generatePosePreviewImage,
  hasImageGenerationAccess,
  DemoLimitReachedError,
  getDemoQuota,
  hasAiAccess,
  hasDemoProxy,
  type DemoQuota,
  type ModelGender,
  type PoseSuggestion,
  type ShootingDevice,
  type ShootingGuideResult,
} from '@/lib/geminiApi';
import { loadImage } from '@/lib/imageEngine';
import { POSE_TEMPLATES, getPoseById, type PoseTemplate } from '@/rules/poseTemplates';

interface ShootingCoachTabProps {
  hasApiKey: boolean;
  demoQuota: DemoQuota | null;
  onQuotaUpdated: (q: DemoQuota | null) => void;
  onOpenSettings: (limitNotice?: string) => void;
  onSendToColorTab: (file: File) => void;
  onSceneFileChange?: (file: File | null) => void;
  onError: (msg: string) => void;
}

export default function ShootingCoachTab({
  hasApiKey,
  demoQuota,
  onQuotaUpdated,
  onOpenSettings,
  onSendToColorTab,
  onSceneFileChange,
  onError,
}: ShootingCoachTabProps) {
  const [sceneFile, setSceneFile] = useState<File | null>(null);
  const [sceneUrl, setSceneUrl] = useState<string | null>(null);
  const [sceneExif, setSceneExif] = useState<PhotoExif | null>(null);

  const [refUrl, setRefUrl] = useState<string | null>(null);
  const [zoomedRefOpen, setZoomedRefOpen] = useState(false);
  const [modelGender, setModelGender] = useState<ModelGender>('female');
  const [analyzedGender, setAnalyzedGender] = useState<ModelGender | null>(null);
  const [guide, setGuide] = useState<ShootingGuideResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [generatedPreview, setGeneratedPreview] = useState<{ context: string; url: string } | null>(null);
  const generationContextRef = useRef('');

  // Ảnh mẫu đã crop & cân thẳng theo gợi ý AI
  const [croppedUrl, setCroppedUrl] = useState<string | null>(null);
  const [croppedFile, setCroppedFile] = useState<File | null>(null);
  const [cropPreviewActive, setCropPreviewActive] = useState(false);

  // Gợi ý dáng đang chọn (hiển thị câu hướng dẫn & ảnh mẫu)
  const [selectedPoseId, setSelectedPoseId] = useState<string>(POSE_TEMPLATES[0].id);
  const [selectedAiPoseIndex, setSelectedAiPoseIndex] = useState<number>(0);
  const [showOverlay, setShowOverlay] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [showAllPoses, setShowAllPoses] = useState(false);
  const [deviceType, setDeviceType] = useState<ShootingDevice>('phone');
  const [targetPoint, setTargetPoint] = useState<{ xPercent: number; yPercent: number } | null>(null);
  const [analyzedTargetPoint, setAnalyzedTargetPoint] = useState<{ xPercent: number; yPercent: number } | null>(null);
  const [poseIntent, setPoseIntent] = useState<'auto' | 'sitting' | 'standing' | 'leaning' | 'walking'>('auto');
  const [userNote, setUserNote] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const refInputRef = useRef<HTMLInputElement>(null);
  const outerStageRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [imgBoxSize, setImgBoxSize] = useState<{ width: number; height: number } | null>(null);

  // Đồng bộ kích thước stageRef khớp chính xác 100% với khung ảnh thật (không tính viền đen)
  useEffect(() => {
    const updateBox = () => {
      const outer = outerStageRef.current;
      const img = imgRef.current;
      if (!outer || !img || !img.naturalWidth || !img.naturalHeight) return;
      const padX = 24;
      const padY = 16;
      const availW = Math.max(100, outer.clientWidth - padX);
      const availH = Math.max(100, outer.clientHeight - padY);
      const ratio = img.naturalWidth / img.naturalHeight;
      let w = availW;
      let h = w / ratio;
      if (h > availH) {
        h = availH;
        w = h * ratio;
      }
      setImgBoxSize({ width: Math.round(w), height: Math.round(h) });
    };

    updateBox();
    const ro = new ResizeObserver(updateBox);
    if (outerStageRef.current) ro.observe(outerStageRef.current);
    return () => ro.disconnect();
  }, [sceneUrl]);

  useEffect(() => {
    onSceneFileChange?.(cropPreviewActive && croppedFile ? croppedFile : sceneFile);
  }, [sceneFile, croppedFile, cropPreviewActive, onSceneFileChange]);

  const handleSelectScene = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      onError('Vui lòng chọn file ảnh hợp lệ (.jpg, .png, .webp).');
      return;
    }
    if (sceneUrl) URL.revokeObjectURL(sceneUrl);
    if (croppedUrl) URL.revokeObjectURL(croppedUrl);
    const url = URL.createObjectURL(file);
    setSceneFile(file);
    setSceneUrl(url);
    setCroppedUrl(null);
    setCroppedFile(null);
    setCropPreviewActive(false);
    setShowOverlay(false);
    setGuide(null);
    setAnalyzedGender(null);
    setTargetPoint(null);
    setAnalyzedTargetPoint(null);
    setMoreMenuOpen(false);

    const exif = await readBasicExif(file);
    setSceneExif(exif);
    if (exif?.cameraModel) {
      const m = exif.cameraModel.toLowerCase();
      if (/(canon|sony|ilce|nikon|fujifilm|leica|lumix|olympus|eos|pentax)/.test(m)) {
        setDeviceType('camera');
      } else if (/(iphone|samsung|sm-|pixel|xiaomi|oppo|vivo|redmi|realme|huawei)/.test(m)) {
        setDeviceType('phone');
      }
    }
  };

  const handleSelectRef = async (file: File) => {
    if (!file.type.startsWith('image/')) return;
    if (refUrl) URL.revokeObjectURL(refUrl);
    const url = URL.createObjectURL(file);
    setRefUrl(url);
    setShowOverlay(true);
  };

  const handleClearRef = () => {
    if (refUrl) URL.revokeObjectURL(refUrl);
    setRefUrl(null);
    if (refInputRef.current) refInputRef.current.value = '';
  };

  const handleAnalyze = async () => {
    if (!sceneFile) return;
    if (!hasApiKey && !hasAiAccess()) {
      onOpenSettings();
      return;
    }

    setIsAnalyzing(true);
    const workflowId = hasDemoProxy() ? crypto.randomUUID() : undefined;
    try {
      const sceneImg = await loadImage(sceneFile);
      let refImg: HTMLImageElement | null = null;
      if (refUrl) {
        refImg = new Image();
        await new Promise((res, rej) => {
          refImg!.onload = () => res(refImg);
          refImg!.onerror = () => rej(new Error('Không tải được ảnh mẫu tham khảo'));
          refImg!.src = refUrl;
        });
      }

      const previousPoseTitles = guide?.poses
        ?.map((p) => p.poseTitle || getPoseById(p.poseId).name)
        .filter(Boolean);

      const intentText =
        poseIntent === 'sitting'
          ? 'Ngồi'
          : poseIntent === 'standing'
          ? 'Đứng'
          : poseIntent === 'leaning'
          ? 'Tựa'
          : poseIntent === 'walking'
          ? 'Bước đi'
          : '';
      const combinedNote = [intentText, userNote.trim()].filter(Boolean).join(', ');

      const result = await analyzeShootingScene({
        sceneImage: sceneImg,
        referenceImage: refImg,
        exif: sceneExif,
        modelGender,
        deviceType,
        targetPoint,
        userNote: combinedNote,
        previousPoseTitles,
        workflowId,
      });

      onQuotaUpdated(getDemoQuota());
      setGuide(result);
      setAnalyzedGender(modelGender);
      setAnalyzedTargetPoint(targetPoint ? { ...targetPoint } : null);
      setShowOverlay(true);
      setShowGrid(true);
      setShowAllPoses(false);
      setCropPreviewActive(false);

      // Tạo sẵn ảnh mẫu đã crop & cân thẳng nếu AI có đề xuất khung crop
      if (croppedUrl) URL.revokeObjectURL(croppedUrl);
      setCroppedUrl(null);
      setCroppedFile(null);

      if (result.suggestedCrop) {
        const sc = result.suggestedCrop;
        const sx = (sc.xPercent / 100) * sceneImg.naturalWidth;
        const sy = (sc.yPercent / 100) * sceneImg.naturalHeight;
        const sw = Math.max(1, (sc.widthPercent / 100) * sceneImg.naturalWidth);
        const sh = Math.max(1, (sc.heightPercent / 100) * sceneImg.naturalHeight);

        const c = document.createElement('canvas');
        c.width = Math.round(sw);
        c.height = Math.round(sh);
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.save();
          if (Math.abs(sc.rotateDeg) >= 0.2) {
            const rad = (sc.rotateDeg * Math.PI) / 180;
            const zoomFix = 1 + Math.abs(Math.sin(rad)) * 0.25;
            ctx.translate(c.width / 2, c.height / 2);
            ctx.rotate(rad);
            ctx.scale(zoomFix, zoomFix);
            ctx.drawImage(sceneImg, sx, sy, sw, sh, -c.width / 2, -c.height / 2, c.width, c.height);
          } else {
            ctx.drawImage(sceneImg, sx, sy, sw, sh, 0, 0, c.width, c.height);
          }
          ctx.restore();

          const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
          if (blob) {
            const cFile = new File([blob], `goc-mau-${Date.now()}.jpg`, { type: 'image/jpeg' });
            setCroppedFile(cFile);
            setCroppedUrl(URL.createObjectURL(blob));
          }
        }
      }

      if (result.poses.length > 0) {
        const first = result.poses[0];
        setSelectedPoseId(first.poseId);
        setSelectedAiPoseIndex(0);
        setShowOverlay(true);
        const imageCreated = await handleGenerateImage(sceneImg, first.tip, result.sceneVisualPrompt, workflowId);
        if (!imageCreated && hasImageGenerationAccess()) {
          onError('Đã có gợi ý dáng và thông số. Ảnh minh họa chưa tạo được; bạn có thể xem gợi ý và thử lại sau.');
        }
      }
    } catch (err) {
      onQuotaUpdated(getDemoQuota());
      if (err instanceof DemoLimitReachedError) {
        onOpenSettings(err.message);
        return;
      }
      onError(err instanceof Error ? err.message : 'Lỗi khi phân tích góc chụp');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleToggleCropPreview = () => {
    if (!guide?.suggestedCrop || !croppedUrl) return;
    setCropPreviewActive((prev) => !prev);
  };

  const handleSelectAiPose = (p: PoseSuggestion, idx: number) => {
    setSelectedPoseId(p.poseId);
    setSelectedAiPoseIndex(idx);
    setShowOverlay(true);
  };

  const sortedLibraryPoses = useMemo(() => {
    const note = userNote.toLowerCase();
    const score = (tpl: PoseTemplate): number => {
      let s = 0;
      if (modelGender === 'couple' && tpl.category === '2 người') s += 10;
      if ((poseIntent === 'sitting' || note.includes('ngồi')) && tpl.category === 'Ngồi') s += 8;
      if ((poseIntent === 'standing' || note.includes('đứng')) && tpl.category === 'Đứng') s += 8;
      if (
        (poseIntent === 'leaning' || note.includes('tựa')) &&
        (tpl.id.includes('lean') || tpl.category === 'Bán thân')
      ) {
        s += 8;
      }
      if (poseIntent === 'walking' && tpl.category === 'Chuyển động') s += 8;
      return s;
    };
    return [...POSE_TEMPLATES].sort((a, b) => score(b) - score(a));
  }, [modelGender, poseIntent, userNote]);

  const handleSelectLibraryPose = (p: PoseTemplate) => {
    setSelectedPoseId(p.id);
    setShowOverlay(true);
  };

  const activeTemplate = getPoseById(selectedPoseId);
  const activeAiPose =
    !showAllPoses && guide?.poses
      ? guide.poses[selectedAiPoseIndex] || guide.poses.find((p) => p.poseId === selectedPoseId)
      : undefined;
  const activeTipText = activeAiPose?.tip || activeTemplate.defaultTip;
  const generationContext = JSON.stringify([sceneUrl, modelGender, activeTipText, guide?.sceneVisualPrompt]);
  generationContextRef.current = generationContext;
  const generatedUrl = generatedPreview?.context === generationContext ? generatedPreview.url : null;
  const activeRefPhotoUrl = generatedUrl || refUrl || null;

  const handleGenerateImage = async (
    sceneImage: HTMLImageElement,
    tip: string,
    scenePrompt?: string,
    workflowId?: string,
  ) => {
    if (isGeneratingImage || !hasImageGenerationAccess()) return false;
    const context = JSON.stringify([sceneUrl, modelGender, tip, scenePrompt]);
    setIsGeneratingImage(true);
    try {
      const url = await generatePosePreviewImage({
        sceneImage,
        sceneVisualPrompt: scenePrompt,
        tip,
        modelGender,
        workflowId,
      });
      if (generationContextRef.current === context) {
        setGeneratedPreview({ context, url });
        setZoomedRefOpen(true);
      }
      if (hasDemoProxy()) onQuotaUpdated(await getDemoQuota());
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Không thể tạo ảnh minh họa.');
      return false;
    } finally {
      setIsGeneratingImage(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleSelectScene(f);
          e.target.value = '';
        }}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleSelectScene(f);
          e.target.value = '';
        }}
      />
      <input
        ref={refInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleSelectRef(f);
          e.target.value = '';
        }}
      />

      {!sceneUrl ? (
        /* Trạng thái chưa chọn ảnh bối cảnh */
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-400/20 text-amber-600">
            <Camera size={30} />
          </div>
          <h2 className="text-[17px] font-bold text-zinc-900">
            Trợ lý Canh góc & Tạo dáng
          </h2>
          <p className="mt-1.5 max-w-xs text-[13px] leading-relaxed text-zinc-500">
            Chụp thử 1 tấm hoặc chọn ảnh bối cảnh từ máy ảnh. AI sẽ gợi ý thông số chụp và vẽ khung dáng cho người mẫu làm theo.
          </p>

          <div className="mt-6 flex w-full max-w-xs flex-col gap-2.5">
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 text-[14px] font-bold text-zinc-950 shadow-xs hover:bg-amber-300 active:scale-[0.98] transition-all"
            >
              <Camera size={18} />
              <span>Chụp ảnh bối cảnh ngay</span>
            </button>
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white text-[13.5px] font-semibold text-zinc-700 shadow-2xs hover:bg-zinc-50 active:scale-[0.98] transition-all"
            >
              <Upload size={16} />
              <span>Chọn ảnh từ máy / thẻ nhớ</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Khung hiển thị ảnh bối cảnh + Overlay khung dáng SVG nét trắng */}
          <div
            ref={outerStageRef}
            className="relative flex min-h-[190px] w-full flex-1 items-center justify-center overflow-hidden bg-zinc-900 px-3 py-2"
          >
            <div
              ref={stageRef}
              style={imgBoxSize ? { width: imgBoxSize.width, height: imgBoxSize.height } : undefined}
              onClick={(e) => {
                setMoreMenuOpen(false);
                const el = stageRef.current;
                if (!el) return;
                const rect = el.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const xPercent = Math.min(92, Math.max(8, ((e.clientX - rect.left) / rect.width) * 100));
                const yPercent = Math.min(92, Math.max(8, ((e.clientY - rect.top) / rect.height) * 100));
                setTargetPoint({ xPercent, yPercent });
              }}
              className={`relative flex items-center justify-center overflow-hidden rounded-xl select-none cursor-crosshair ${
                imgBoxSize ? '' : 'max-h-full max-w-full'
              }`}
            >
              <img
                ref={imgRef}
                src={cropPreviewActive && croppedUrl ? croppedUrl : sceneUrl}
                alt="Bối cảnh chụp"
                draggable={false}
                onLoad={() => {
                  const outer = outerStageRef.current;
                  const img = imgRef.current;
                  if (!outer || !img || !img.naturalWidth || !img.naturalHeight) return;
                  const availW = Math.max(100, outer.clientWidth - 24);
                  const availH = Math.max(100, outer.clientHeight - 16);
                  const ratio = img.naturalWidth / img.naturalHeight;
                  let w = availW;
                  let h = w / ratio;
                  if (h > availH) {
                    h = availH;
                    w = h * ratio;
                  }
                  setImgBoxSize({ width: Math.round(w), height: Math.round(h) });
                }}
                className="h-full w-full rounded-xl object-contain"
              />

              {/* Lưới bố cục (1/3, Đường dẫn, Đối xứng, Đường chéo, Khung trong khung) */}
              {showGrid && (
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  {(!guide?.gridOverlay ||
                    guide.gridOverlay === 'rule-of-thirds' ||
                    guide.gridOverlay === 'leading-line') && (
                    <g stroke="rgba(255,255,255,0.42)" strokeWidth="0.35">
                      <line x1="33.33" y1="0" x2="33.33" y2="100" />
                      <line x1="66.66" y1="0" x2="66.66" y2="100" />
                      <line x1="0" y1="33.33" x2="100" y2="33.33" />
                      <line x1="0" y1="66.66" x2="100" y2="66.66" />
                    </g>
                  )}
                  {guide?.gridOverlay === 'diagonal' && (
                    <g stroke="rgba(255,255,255,0.45)" strokeWidth="0.35" strokeDasharray="1.5 1.5">
                      <line x1="0" y1="0" x2="100" y2="100" />
                      <line x1="100" y1="0" x2="0" y2="100" />
                    </g>
                  )}
                  {guide?.gridOverlay === 'symmetry' && (
                    <g stroke="rgba(255,255,255,0.45)" strokeWidth="0.35" strokeDasharray="1.5 1.5">
                      <line x1="50" y1="0" x2="50" y2="100" />
                      <line x1="0" y1="50" x2="100" y2="50" />
                    </g>
                  )}
                  {guide?.gridOverlay === 'frame-in-frame' && (
                    <rect
                      x="12"
                      y="10"
                      width="76"
                      height="80"
                      fill="none"
                      stroke="rgba(253,224,71,0.55)"
                      strokeWidth="0.45"
                      strokeDasharray="2 1.5"
                    />
                  )}
                </svg>
              )}

              {/* Khung lưới 1/3 đề xuất crop góc chụp (ẩn nếu người dùng vừa ghim điểm mới ngoài vùng crop cũ) */}
              {!cropPreviewActive &&
                guide?.suggestedCrop &&
                (!targetPoint ||
                  (targetPoint.xPercent >= guide.suggestedCrop.xPercent &&
                    targetPoint.xPercent <=
                      guide.suggestedCrop.xPercent + guide.suggestedCrop.widthPercent &&
                    targetPoint.yPercent >= guide.suggestedCrop.yPercent &&
                    targetPoint.yPercent <=
                      guide.suggestedCrop.yPercent + guide.suggestedCrop.heightPercent)) && (
                <div
                  className="pointer-events-none absolute border-2 border-dashed border-amber-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
                  style={{
                    left: `${guide.suggestedCrop.xPercent}%`,
                    top: `${guide.suggestedCrop.yPercent}%`,
                    width: `${guide.suggestedCrop.widthPercent}%`,
                    height: `${guide.suggestedCrop.heightPercent}%`,
                  }}
                >
                  <div className="absolute inset-x-0 top-1/3 h-px bg-amber-300/40" />
                  <div className="absolute inset-x-0 top-2/3 h-px bg-amber-300/40" />
                  <div className="absolute inset-y-0 left-1/3 w-px bg-amber-300/40" />
                  <div className="absolute inset-y-0 left-2/3 w-px bg-amber-300/40" />
                  <span className="absolute left-1.5 top-1 rounded bg-amber-400 px-1.5 py-0.5 text-[9.5px] font-bold text-zinc-950">
                    Góc đề xuất
                  </span>
                </div>
              )}

              {/* Ghim điểm vị trí muốn chụp (do user chạm) hoặc điểm AI gợi ý trên ảnh */}
              {(targetPoint || (showOverlay && activeAiPose)) && (
                <div
                  className="pointer-events-auto absolute z-20 -translate-x-1/2 -translate-y-full transition-all duration-200"
                  style={{
                    left: `${(targetPoint || activeAiPose!).xPercent}%`,
                    top: `${(targetPoint || activeAiPose!).yPercent}%`,
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div
                    className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold shadow-lg backdrop-blur-xs ${
                      targetPoint
                        ? 'border-amber-300 bg-zinc-950/85 text-amber-300'
                        : 'border-sky-300/90 bg-zinc-950/80 text-sky-200'
                    }`}
                  >
                    <MapPin
                      size={11}
                      className={`shrink-0 ${targetPoint ? 'text-amber-400' : 'text-sky-400'}`}
                    />
                    <span>{targetPoint ? 'Vị trí chụp' : 'Vị trí gợi ý'}</span>
                    {targetPoint && (
                      <button
                        type="button"
                        onClick={() => setTargetPoint(null)}
                        className="ml-0.5 rounded-full p-0.5 text-zinc-400 hover:bg-white/15 hover:text-white"
                        title="Xóa điểm vị trí"
                        aria-label="Xóa điểm vị trí"
                      >
                        <X size={10} />
                      </button>
                    )}
                  </div>
                  <div className={`mx-auto h-2 w-0.5 ${targetPoint ? 'bg-amber-400' : 'bg-sky-400'}`} />
                  <div
                    className={`mx-auto h-2.5 w-2.5 rounded-full border border-white shadow ${
                      targetPoint ? 'bg-amber-400' : 'bg-sky-400'
                    }`}
                  />
                </div>
              )}

              {/* Dòng hướng dẫn tạo dáng cho model đọc */}
              {showOverlay && (
                <div className="pointer-events-none absolute left-3 right-3 top-2 flex justify-center">
                  <div className="max-w-md rounded-xl bg-zinc-950/75 px-3 py-1.5 text-center text-[12px] font-medium leading-snug text-white shadow-md backdrop-blur-xs">
                    {activeTipText}
                  </div>
                </div>
              )}
            </div>

            {/* Thẻ ảnh người thật minh họa ở góc trái (PiP) — bấm để phóng to */}
            {(showOverlay || refUrl || generatedUrl) && activeRefPhotoUrl && (
              <button
                type="button"
                onClick={() => setZoomedRefOpen(true)}
                className="group absolute bottom-3 left-3 z-10 overflow-hidden rounded-xl border-2 border-white/85 bg-zinc-900 shadow-lg transition-transform hover:scale-105 active:scale-95"
                title="Bấm để phóng to ảnh người thật minh họa"
              >
                <img
                  src={activeRefPhotoUrl}
                  alt="Ảnh mẫu minh họa"
                  className="h-24 w-16 sm:h-28 sm:w-20 object-cover"
                />
                <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-0.5 bg-zinc-950/75 py-0.5 text-[9.5px] font-semibold text-white backdrop-blur-xs">
                  <ZoomIn size={10} />
                  <span>{generatedUrl ? 'Ảnh AI' : 'Ảnh mẫu'}</span>
                </span>
              </button>
            )}

            {/* Gợi ý chạm ảnh chọn vị trí (khi chưa ghim và chưa có PiP) */}
            {!targetPoint && !guide && !refUrl && (
              <div className="pointer-events-none absolute bottom-3 left-3 z-10 rounded-full bg-zinc-950/65 px-2.5 py-1 text-[10.5px] font-medium text-white/90 backdrop-blur-xs">
                📍 Chạm vào ảnh để chọn vị trí chụp
              </div>
            )}

            {/* Nút điều khiển tối giản góc dưới phải ảnh */}
            <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5">
              {(guide || showAllPoses) && (
                <button
                  type="button"
                  onClick={() => setShowOverlay((s) => !s)}
                  className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-zinc-950/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-zinc-900"
                >
                  {showOverlay ? <EyeOff size={12} /> : <Eye size={12} />}
                  <span>{showOverlay ? 'Ẩn gợi ý' : 'Hiện gợi ý'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-zinc-950/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-zinc-900"
                title="Đổi ảnh bối cảnh khác"
              >
                <RefreshCw size={12} />
                <span>Đổi ảnh</span>
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((o) => !o)}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full border backdrop-blur-xs transition-colors ${
                    moreMenuOpen
                      ? 'border-amber-400 bg-amber-400 text-zinc-950'
                      : 'border-white/20 bg-zinc-950/75 text-white hover:bg-zinc-900'
                  }`}
                  title="Tùy chọn hiển thị trên ảnh (Lưới, Lật hướng, Crop)"
                  aria-label="Tùy chọn hiển thị"
                >
                  <MoreHorizontal size={14} />
                </button>
                {moreMenuOpen && (
                  <div className="absolute bottom-9 right-0 z-30 w-40 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 text-[12px] font-medium text-zinc-800 shadow-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setShowGrid((g) => !g);
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between px-3 py-2 text-left hover:bg-zinc-50"
                    >
                      <span className="flex items-center gap-2">
                        <Grid3x3 size={13} className="text-zinc-500" />
                        Lưới bố cục
                      </span>
                      {showGrid && <span className="text-[10px] font-bold text-amber-600">Bật</span>}
                    </button>
                    {croppedUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          handleToggleCropPreview();
                          setMoreMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between px-3 py-2 text-left hover:bg-zinc-50"
                      >
                        <span className="flex items-center gap-2">
                          <Crop size={13} className="text-zinc-500" />
                          {cropPreviewActive ? 'Về ảnh gốc' : 'Xem góc crop'}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Khu vực điều khiển bên dưới */}
          <div className="relative z-10 max-h-[52dvh] shrink-0 space-y-2 sm:space-y-3 overflow-y-auto overscroll-contain border-t border-zinc-200 bg-white px-3 py-2.5 sm:px-4 sm:py-3 shadow-[0_-4px_24px_rgba(0,0,0,0.06)]">
            {/* Dải chọn dáng AI hoặc Dropdown thư viện dáng mẫu (0 token) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-semibold text-zinc-700">
                  {guide && !showAllPoses
                    ? 'Dáng AI gợi ý (chạm ảnh để đổi vị trí 📍)'
                    : 'Thư viện dáng mẫu (Miễn phí)'}
                </span>
                {guide && (
                  <button
                    type="button"
                    onClick={() => setShowAllPoses((s) => !s)}
                    className="font-medium text-amber-700 hover:underline"
                  >
                    {showAllPoses ? 'Xem dáng AI' : 'Chọn từ thư viện'}
                  </button>
                )}
              </div>

              {guide && !showAllPoses ? (
                <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                  {guide.poses.map((p, idx) => {
                    const tpl = getPoseById(p.poseId);
                    const active = selectedAiPoseIndex === idx && showOverlay;
                    return (
                      <button
                        key={`${p.poseId}-${idx}`}
                        type="button"
                        onClick={() => handleSelectAiPose(p, idx)}
                        className={`flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[12px] transition-all ${
                          active
                            ? 'border-amber-500 bg-amber-50 font-semibold text-amber-950'
                            : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'
                        }`}
                      >
                        <span className="rounded bg-rose-500/15 px-1 text-[9px] font-bold text-rose-700">
                          AI
                        </span>
                        <span>{p.poseTitle || tpl.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="relative">
                  <select
                    value={showOverlay ? selectedPoseId : ''}
                    onChange={(e) => {
                      const tpl = POSE_TEMPLATES.find((p) => p.id === e.target.value);
                      if (tpl) handleSelectLibraryPose(tpl);
                    }}
                    className="h-9 w-full appearance-none rounded-xl border border-zinc-300 bg-white pl-3 pr-8 text-[12.5px] font-semibold text-zinc-800 shadow-2xs transition-colors hover:border-amber-400 focus:border-amber-500 focus:outline-none"
                    aria-label="Chọn dáng mẫu từ thư viện"
                  >
                    <option value="" disabled>
                      Chọn dáng mẫu miễn phí ({POSE_TEMPLATES.length} dáng)...
                    </option>
                    {sortedLibraryPoses.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        [{tpl.category}] {tpl.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    size={14}
                    className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400"
                  />
                </div>
              )}
            </div>

            {/* 3 Bước tuần tự dạng Dropdown (1. Thiết bị -> 2. Đối tượng -> 3. Dáng chụp) + Ghi chú */}
            <div className="space-y-2">
              <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                <label className="block">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                    1. Thiết bị
                  </span>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-zinc-500 hidden sm:inline">
                      {deviceType === 'phone' ? <Smartphone size={13} /> : <Camera size={13} />}
                    </span>
                    <select
                      value={deviceType}
                      onChange={(e) => setDeviceType(e.target.value as ShootingDevice)}
                      className="h-9 w-full appearance-none rounded-xl border border-zinc-300 bg-white pl-2.5 sm:pl-7 pr-6 text-[12px] font-semibold text-zinc-800 shadow-2xs transition-colors hover:border-amber-400 focus:border-amber-500 focus:outline-none"
                      aria-label="Chọn thiết bị chụp"
                    >
                      <option value="phone">Điện thoại</option>
                      <option value="camera">Máy ảnh</option>
                    </select>
                    <ChevronDown
                      size={13}
                      className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400"
                    />
                  </div>
                </label>

                <label className="block">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                    2. Đối tượng
                  </span>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-zinc-500 hidden sm:inline">
                      <Users size={13} />
                    </span>
                    <select
                      value={modelGender}
                      onChange={(e) => setModelGender(e.target.value as ModelGender)}
                      className="h-9 w-full appearance-none rounded-xl border border-zinc-300 bg-white pl-2.5 sm:pl-7 pr-6 text-[12px] font-semibold text-zinc-800 shadow-2xs transition-colors hover:border-amber-400 focus:border-amber-500 focus:outline-none"
                      aria-label="Chọn đối tượng mẫu"
                    >
                      <option value="female">Nữ</option>
                      <option value="male">Nam</option>
                      <option value="couple">Cặp đôi</option>
                      <option value="child">Trẻ em</option>
                      <option value="elderly">Cao tuổi</option>
                    </select>
                    <ChevronDown
                      size={13}
                      className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400"
                    />
                  </div>
                </label>

                <label className="block">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                    3. Dáng chụp
                  </span>
                  <div className="relative">
                    <select
                      value={poseIntent}
                      onChange={(e) =>
                        setPoseIntent(
                          e.target.value as 'auto' | 'sitting' | 'standing' | 'leaning' | 'walking',
                        )
                      }
                      className="h-9 w-full appearance-none rounded-xl border border-zinc-300 bg-white pl-2.5 pr-6 text-[12px] font-semibold text-zinc-800 shadow-2xs transition-colors hover:border-amber-400 focus:border-amber-500 focus:outline-none"
                      aria-label="Chọn dáng chụp"
                    >
                      <option value="auto">Tự do</option>
                      <option value="sitting">Ngồi</option>
                      <option value="standing">Đứng</option>
                      <option value="leaning">Tựa</option>
                      <option value="walking">Bước đi</option>
                    </select>
                    <ChevronDown
                      size={13}
                      className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400"
                    />
                  </div>
                </label>
              </div>

              {/* Ghi chú thêm (tùy chọn) */}
              <input
                type="text"
                value={userNote}
                maxLength={80}
                onChange={(e) => setUserNote(e.target.value)}
                placeholder={
                  targetPoint
                    ? 'Đã ghim 📍 trên ảnh · ghi chú thêm nếu muốn (vd: cầm ly cafe)...'
                    : 'Chạm lên ảnh chọn vị trí 📍 hoặc ghi chú ngắn (tùy chọn)...'
                }
                className="h-8 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 text-[12px] text-zinc-800 placeholder:text-zinc-400 focus:border-amber-400 focus:bg-white focus:outline-none"
              />
            </div>

            {/* Nhắc tạo lại tư thế khi đổi đối tượng mẫu hoặc vừa ghim vị trí mới trên ảnh */}
            {guide &&
              ((analyzedGender && analyzedGender !== modelGender) ||
                (targetPoint &&
                  (!analyzedTargetPoint ||
                    Math.hypot(
                      targetPoint.xPercent - analyzedTargetPoint.xPercent,
                      targetPoint.yPercent - analyzedTargetPoint.yPercent,
                    ) > 6))) && (
                <button
                  type="button"
                  onClick={handleAnalyze}
                  disabled={isAnalyzing}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-amber-950 hover:bg-amber-100 transition-colors"
                >
                  <RefreshCw size={13} className={isAnalyzing ? 'animate-spin' : ''} />
                  <span>
                    {analyzedGender && analyzedGender !== modelGender
                      ? `Đã đổi sang ${
                          modelGender === 'male'
                            ? 'Nam'
                            : modelGender === 'couple'
                            ? 'Cặp đôi'
                            : modelGender === 'child'
                            ? 'Trẻ em'
                            : modelGender === 'elderly'
                            ? 'Người cao tuổi'
                            : 'Nữ'
                        } — Bấm để tạo lại tư thế phù hợp`
                      : '📍 Đã chọn vị trí chụp mới — Bấm để AI tạo lại dáng tại điểm này'}
                  </span>
                </button>
              )}

            {/* Nút AI phân tích góc & thông số + Tùy chọn ảnh mẫu */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAnalyze}
                disabled={isAnalyzing || isGeneratingImage}
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-3 text-[13px] font-bold text-zinc-950 shadow-xs hover:bg-amber-300 active:scale-[0.98] disabled:opacity-50 transition-all"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>{isGeneratingImage ? 'Đang tạo ảnh minh họa…' : 'AI đang phân tích cảnh, dáng và thông số...'}</span>
                  </>
                ) : (
                  <>
                    <Sparkles size={15} />
                    <span>
                      AI Phân tích góc & Thông số
                      {!hasApiKey && hasDemoProxy() && demoQuota
                        ? demoQuota.unlimited ? ' (Không giới hạn)' : ` (${demoQuota.remaining}/${demoQuota.limit})`
                        : ''}
                    </span>
                  </>
                )}
              </button>

              {refUrl ? (
                <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-amber-400">
                  <img src={refUrl} alt="Ảnh mẫu góc" className="h-full w-full object-cover" />
                  <button
                    type="button"
                    onClick={handleClearRef}
                    className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 hover:opacity-100 transition-opacity"
                    title="Xóa ảnh mẫu góc"
                  >
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => refInputRef.current?.click()}
                  className="flex h-10 shrink-0 items-center gap-1 rounded-xl border border-dashed border-zinc-300 bg-zinc-50 px-2.5 text-[11.5px] font-medium text-zinc-700 hover:border-amber-500 hover:bg-amber-50/40"
                  title="Thêm ảnh mẫu để AI học góc chụp"
                >
                  <ImagePlus size={14} className="text-amber-600" />
                  <span>Ảnh mẫu</span>
                </button>
              )}
            </div>

            {/* Hiển thị EXIF hiện tại (nếu đọc được) */}
            {sceneExif && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                <span className="font-medium text-zinc-600">EXIF ảnh nháp:</span>
                {sceneExif.cameraModel && (
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5">{sceneExif.cameraModel}</span>
                )}
                {sceneExif.fNumber && (
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5">f/{sceneExif.fNumber}</span>
                )}
                {sceneExif.exposureTime && (
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5">{sceneExif.exposureTime}</span>
                )}
                {sceneExif.iso && (
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5">ISO {sceneExif.iso}</span>
                )}
                {sceneExif.focalLength && (
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5">{sceneExif.focalLength}mm</span>
                )}
              </div>
            )}

            {/* Kết quả gợi ý thông số thiết bị & góc chụp từ AI */}
            {guide && (
              <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/80 p-2.5 sm:p-3 text-[11.5px] sm:text-[12px]">
                {deviceType === 'phone' && guide.phoneSettings ? (
                  <div className="grid grid-cols-4 gap-1 sm:gap-1.5 text-center">
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">Zoom</div>
                      <div className="font-bold text-amber-700">{guide.phoneSettings.zoom}</div>
                    </div>
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">Chế độ</div>
                      <div className="font-bold text-zinc-900 truncate">{guide.phoneSettings.mode}</div>
                    </div>
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">Bù sáng</div>
                      <div className="font-bold text-zinc-900">{guide.phoneSettings.ev}</div>
                    </div>
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">Bố cục</div>
                      <div className="font-bold text-zinc-900 truncate">{guide.phoneSettings.composition}</div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-5 gap-1 sm:gap-1.5 text-center">
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">Khẩu</div>
                      <div className="font-bold text-zinc-900">{guide.cameraSettings.aperture}</div>
                    </div>
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">Tốc</div>
                      <div className="font-bold text-zinc-900">{guide.cameraSettings.shutterSpeed}</div>
                    </div>
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">ISO</div>
                      <div className="font-bold text-zinc-900">{guide.cameraSettings.iso}</div>
                    </div>
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">WB</div>
                      <div className="font-bold text-zinc-900">{guide.cameraSettings.whiteBalance}</div>
                    </div>
                    <div className="rounded-lg bg-white p-1 sm:p-1.5 border border-zinc-200/70">
                      <div className="text-[9.5px] sm:text-[10px] text-zinc-400">EV</div>
                      <div className="font-bold text-zinc-900">{guide.cameraSettings.ev}</div>
                    </div>
                  </div>
                )}

                <div className="space-y-1 leading-snug text-zinc-700">
                  {guide.dontDo && (
                    <p className="rounded-lg bg-rose-50 px-2 py-1 text-rose-900">
                      <span className="font-semibold">Tránh lỗi:</span> {guide.dontDo}
                    </p>
                  )}
                  <p>
                    <span className="font-semibold text-zinc-900">Chỉnh góc:</span>{' '}
                    {guide.angleAdvice}
                  </p>
                  <p>
                    <span className="font-semibold text-zinc-900">Ánh sáng:</span>{' '}
                    {guide.lightingSummary}
                  </p>
                </div>
              </div>
            )}

            {/* Nút chuyển nhanh sang Tab Chỉnh màu */}
            {sceneFile && (
              <button
                type="button"
                onClick={() =>
                  onSendToColorTab(cropPreviewActive && croppedFile ? croppedFile : sceneFile)
                }
                className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white text-[13px] font-semibold text-zinc-800 shadow-2xs hover:bg-zinc-50 active:scale-[0.98] transition-all"
              >
                <Palette size={15} className="text-amber-600" />
                <span>
                  {cropPreviewActive && croppedFile
                    ? 'Đưa ảnh đã crop sang Chỉnh màu'
                    : 'Đưa ảnh này sang Chỉnh màu'}
                </span>
              </button>
            )}
          </div>
        </>
      )}

      {/* Lightbox phóng to Ảnh người thật minh họa cho Model xem */}
      {zoomedRefOpen && activeRefPhotoUrl && (
        <div
          onClick={() => setZoomedRefOpen(false)}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-zinc-950/85 p-4 backdrop-blur-xs animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-sm w-full overflow-hidden rounded-2xl border border-white/15 bg-zinc-900 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setZoomedRefOpen(false)}
              className="absolute right-2.5 top-2.5 z-10 rounded-full bg-zinc-950/70 p-1.5 text-white hover:bg-zinc-900"
              aria-label="Đóng"
            >
              <X size={18} />
            </button>
            <img
              src={activeRefPhotoUrl}
              alt="Ảnh người thật minh họa tư thế"
              className="max-h-[65dvh] w-full object-contain bg-black"
            />
            <div className="p-3.5 text-center text-[13px] text-white/95">
              <p className="font-semibold text-amber-300 mb-1">
                {generatedUrl ? `Ảnh AI minh họa: ${activeTemplate.name}` : 'Ảnh mẫu bạn đã chọn'}
              </p>
              <p className="text-[12px] leading-relaxed text-zinc-300">{activeTipText}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
