import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Crop,
  Eye,
  EyeOff,
  FlipHorizontal2,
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
  DemoLimitReachedError,
  getDemoQuota,
  hasAiAccess,
  hasDemoProxy,
  type DemoQuota,
  type DynamicSkeleton,
  type ModelGender,
  type PoseSuggestion,
  type ShootingDevice,
  type ShootingGuideResult,
  type SuggestedCrop,
} from '@/lib/geminiApi';
import { loadImage } from '@/lib/imageEngine';
import { extractSkeletonFromImage } from '@/lib/poseDetector';
import { POSE_TEMPLATES, getPoseById, type PoseTemplate } from '@/rules/poseTemplates';
import { buildSoftSilhouette } from '@/rules/softPoseRenderer';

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
  const [refSkeleton, setRefSkeleton] = useState<DynamicSkeleton | null>(null);
  const [isDetectingRefPose, setIsDetectingRefPose] = useState(false);
  const [zoomedRefOpen, setZoomedRefOpen] = useState(false);
  const [modelGender, setModelGender] = useState<ModelGender>('female');
  const [analyzedGender, setAnalyzedGender] = useState<ModelGender | null>(null);
  const [guide, setGuide] = useState<ShootingGuideResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // Ảnh mẫu đã crop & cân thẳng theo gợi ý AI
  const [croppedUrl, setCroppedUrl] = useState<string | null>(null);
  const [croppedFile, setCroppedFile] = useState<File | null>(null);
  const [cropPreviewActive, setCropPreviewActive] = useState(false);

  // Khung dáng đang chọn & vị trí kéo thả trên ảnh (mặc định ẩn khi mới tải ảnh)
  const [selectedPoseId, setSelectedPoseId] = useState<string>(POSE_TEMPLATES[0].id);
  const [selectedAiPoseIndex, setSelectedAiPoseIndex] = useState<number>(0);
  const [posePos, setPosePos] = useState({ x: 50, y: 54, scale: 0.9 });
  const [skeletonOffset, setSkeletonOffset] = useState({ dx: 0, dy: 0 });
  const [flipPose, setFlipPose] = useState(false);
  const [showOverlay, setShowOverlay] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [showAllPoses, setShowAllPoses] = useState(false);
  const [deviceType, setDeviceType] = useState<ShootingDevice>('phone');
  const [targetPoint, setTargetPoint] = useState<{ xPercent: number; yPercent: number } | null>(null);
  const [userNote, setUserNote] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const refInputRef = useRef<HTMLInputElement>(null);
  const outerStageRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const draggingPoseRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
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
    setMoreMenuOpen(false);
    setPosePos({ x: 50, y: 54, scale: 0.9 });
    setSkeletonOffset({ dx: 0, dy: 0 });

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
    setRefSkeleton(null);
    setIsDetectingRefPose(true);
    try {
      const img = await loadImage(file);
      const sk = await extractSkeletonFromImage(img);
      if (sk) {
        setRefSkeleton(sk);
        setSkeletonOffset({ dx: 0, dy: 0 });
        setShowOverlay(true);
      }
    } catch {
      // Nếu MediaPipe chưa tải được vẫn giữ ảnh mẫu để user xem PiP & dùng cho AI
    } finally {
      setIsDetectingRefPose(false);
    }
  };

  const handleClearRef = () => {
    if (refUrl) URL.revokeObjectURL(refUrl);
    setRefUrl(null);
    setRefSkeleton(null);
    if (refInputRef.current) refInputRef.current.value = '';
  };

  const handleAnalyze = async () => {
    if (!sceneFile) return;
    if (!hasApiKey && !hasAiAccess()) {
      onOpenSettings();
      return;
    }

    setIsAnalyzing(true);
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

      const result = await analyzeShootingScene({
        sceneImage: sceneImg,
        referenceImage: refImg,
        exif: sceneExif,
        modelGender,
        deviceType,
        targetPoint,
        userNote,
        previousPoseTitles,
      });

      onQuotaUpdated(getDemoQuota());
      setGuide(result);
      setAnalyzedGender(modelGender);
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
        setPosePos({ x: first.xPercent, y: first.yPercent, scale: first.scale });
        setSkeletonOffset({ dx: 0, dy: 0 });
        setFlipPose(Boolean(first.flipHorizontal));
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

  const remapPoseForCrop = (
    pos: { x: number; y: number; scale: number },
    crop: SuggestedCrop,
    toCropped: boolean,
  ) => {
    if (toCropped) {
      return {
        x: Math.min(88, Math.max(12, ((pos.x - crop.xPercent) / crop.widthPercent) * 100)),
        y: Math.min(85, Math.max(15, ((pos.y - crop.yPercent) / crop.heightPercent) * 100)),
        scale: Math.min(1.25, Math.max(0.55, pos.scale / (crop.heightPercent / 100))),
      };
    }
    return {
      x: Math.min(88, Math.max(12, crop.xPercent + (pos.x / 100) * crop.widthPercent)),
      y: Math.min(85, Math.max(15, crop.yPercent + (pos.y / 100) * crop.heightPercent)),
      scale: Math.min(1.25, Math.max(0.55, pos.scale * (crop.heightPercent / 100))),
    };
  };

  const handleToggleCropPreview = () => {
    if (!guide?.suggestedCrop || !croppedUrl) return;
    const next = !cropPreviewActive;
    setCropPreviewActive(next);
    setPosePos((prev) => remapPoseForCrop(prev, guide.suggestedCrop!, next));
  };

  const handleSelectAiPose = (p: PoseSuggestion, idx: number) => {
    setSelectedPoseId(p.poseId);
    setSelectedAiPoseIndex(idx);
    setFlipPose(Boolean(p.flipHorizontal));
    setSkeletonOffset({ dx: 0, dy: 0 });
    setRefSkeleton(null);
    const base = { x: p.xPercent, y: p.yPercent, scale: p.scale };
    if (cropPreviewActive && guide?.suggestedCrop) {
      setPosePos(remapPoseForCrop(base, guide.suggestedCrop, true));
    } else {
      setPosePos(base);
    }
    setShowOverlay(true);
  };

  const handleSelectLibraryPose = (p: PoseTemplate) => {
    setSelectedPoseId(p.id);
    setSkeletonOffset({ dx: 0, dy: 0 });
    setRefSkeleton(null);
    setShowOverlay(true);
  };

  const updatePoseDrag = (clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    if (activeDynamicSkeleton && dragStartRef.current) {
      const dxPct = ((clientX - dragStartRef.current.x) / rect.width) * 100;
      const dyPct = ((clientY - dragStartRef.current.y) / rect.height) * 100;
      dragStartRef.current = { x: clientX, y: clientY };
      setSkeletonOffset((prev) => ({
        dx: Math.min(45, Math.max(-45, prev.dx + dxPct)),
        dy: Math.min(45, Math.max(-45, prev.dy + dyPct)),
      }));
      return;
    }

    const x = Math.min(88, Math.max(12, ((clientX - rect.left) / rect.width) * 100));
    const y = Math.min(85, Math.max(15, ((clientY - rect.top) / rect.height) * 100));
    setPosePos((prev) => ({ ...prev, x, y }));
  };

  const activeTemplate = getPoseById(selectedPoseId);
  const activeAiPose =
    !showAllPoses && guide?.poses
      ? guide.poses[selectedAiPoseIndex] || guide.poses.find((p) => p.poseId === selectedPoseId)
      : undefined;
  const activeDynamicSkeleton = refSkeleton || (!showAllPoses ? activeAiPose?.skeleton : undefined);
  const activeTipText = refSkeleton
    ? 'Khung dáng được tách tự động từ Ảnh mẫu của bạn (kéo để chỉnh vị trí).'
    : activeAiPose?.tip || activeTemplate.defaultTip;
  const activeRefPhotoUrl = refUrl || null;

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
              onPointerDown={(e) => {
                if (!showOverlay) return;
                draggingPoseRef.current = true;
                dragStartRef.current = { x: e.clientX, y: e.clientY };
                e.currentTarget.setPointerCapture(e.pointerId);
                if (!activeDynamicSkeleton) {
                  updatePoseDrag(e.clientX, e.clientY);
                }
              }}
              onPointerMove={(e) => {
                if (!draggingPoseRef.current || !showOverlay) return;
                updatePoseDrag(e.clientX, e.clientY);
              }}
              onPointerUp={() => {
                draggingPoseRef.current = false;
                dragStartRef.current = null;
              }}
              onPointerCancel={() => {
                draggingPoseRef.current = false;
                dragStartRef.current = null;
              }}
              onClick={(e) => {
                setMoreMenuOpen(false);
                if (draggingPoseRef.current) return;
                const el = stageRef.current;
                if (!el) return;
                const rect = el.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const xPercent = Math.min(92, Math.max(8, ((e.clientX - rect.left) / rect.width) * 100));
                const yPercent = Math.min(92, Math.max(8, ((e.clientY - rect.top) / rect.height) * 100));
                setTargetPoint({ xPercent, yPercent });
              }}
              className={`relative flex items-center justify-center overflow-hidden rounded-xl select-none ${
                imgBoxSize ? '' : 'max-h-full max-w-full'
              } ${showOverlay ? 'touch-none cursor-move' : 'cursor-crosshair'}`}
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

              {/* Khung lưới 1/3 đề xuất crop góc chụp */}
              {!cropPreviewActive && guide?.suggestedCrop && (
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

              {/* Lớp khung dáng nét trắng: ưu tiên Dynamic Skeleton (MediaPipe hoặc AI) */}
              {showOverlay && activeDynamicSkeleton ? (
                (() => {
                  const sk: DynamicSkeleton = activeDynamicSkeleton;
                  const boxW = imgBoxSize?.width || 300;
                  const boxH = imgBoxSize?.height || 400;
                  const sc = cropPreviewActive ? guide?.suggestedCrop : undefined;
                  const centerX = sc
                    ? ((sk.neck.x - sc.xPercent) / sc.widthPercent) * 100
                    : sk.neck.x;

                  const mapPt = (pt: { x: number; y: number }) => {
                    let px = sc ? ((pt.x - sc.xPercent) / sc.widthPercent) * 100 : pt.x;
                    const py = sc ? ((pt.y - sc.yPercent) / sc.heightPercent) * 100 : pt.y;
                    if (flipPose) {
                      px = centerX - (px - centerX);
                    }
                    return {
                      x: ((px + skeletonOffset.dx) / 100) * boxW,
                      y: ((py + skeletonOffset.dy) / 100) * boxH,
                    };
                  };

                  const mapped = {
                    head: mapPt(sk.head),
                    faceTarget: sk.faceTarget ? mapPt(sk.faceTarget) : undefined,
                    neck: mapPt(sk.neck),
                    spineMid: sk.spineMid ? mapPt(sk.spineMid) : undefined,
                    lShoulder: mapPt(sk.lShoulder),
                    rShoulder: mapPt(sk.rShoulder),
                    lElbow: mapPt(sk.lElbow),
                    rElbow: mapPt(sk.rElbow),
                    lWrist: mapPt(sk.lWrist),
                    rWrist: mapPt(sk.rWrist),
                    lHand: sk.lHand ? mapPt(sk.lHand) : undefined,
                    rHand: sk.rHand ? mapPt(sk.rHand) : undefined,
                    lHip: mapPt(sk.lHip),
                    rHip: mapPt(sk.rHip),
                    lKnee: mapPt(sk.lKnee),
                    rKnee: mapPt(sk.rKnee),
                    lAnkle: mapPt(sk.lAnkle),
                    rAnkle: mapPt(sk.rAnkle),
                    lFoot: sk.lFoot ? mapPt(sk.lFoot) : undefined,
                    rFoot: sk.rFoot ? mapPt(sk.rFoot) : undefined,
                  };

                  const sil = buildSoftSilhouette(mapped, modelGender);

                  return (
                    <svg
                      viewBox={`0 0 ${boxW} ${boxH}`}
                      className="pointer-events-none absolute inset-0 h-full w-full drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)]"
                      fill="none"
                    >
                      {/* Vòng tròn nét đứt định vị đầu + mũi tên hướng nhìn */}
                      <circle
                        cx={sil.headCx}
                        cy={sil.headCy}
                        r={sil.headR}
                        stroke="rgba(255,255,255,0.85)"
                        strokeWidth="2"
                        strokeDasharray="4 4"
                      />
                      {sil.gazeArrowPath && (
                        <path
                          d={sil.gazeArrowPath}
                          stroke="rgba(253,224,71,0.95)"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}

                      {/* Trục nghiêng thân người */}
                      <path
                        d={sil.torsoCurvePath}
                        stroke="rgba(255,255,255,0.7)"
                        strokeWidth="2"
                        strokeDasharray="5 5"
                        strokeLinecap="round"
                      />

                      {/* Đường nét đứt + mũi tên chỉ hướng Tay & Chân */}
                      <g
                        stroke="rgba(255,255,255,0.96)"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d={sil.leftArmPath} strokeDasharray="6 5" />
                        <path d={sil.rightArmPath} strokeDasharray="6 5" />
                        <path d={sil.leftLegPath} strokeDasharray="7 5" />
                        <path d={sil.rightLegPath} strokeDasharray="7 5" />

                        {sil.leftArmArrow && <path d={sil.leftArmArrow} />}
                        {sil.rightArmArrow && <path d={sil.rightArmArrow} />}
                        {sil.leftLegArrow && <path d={sil.leftLegArrow} />}
                        {sil.rightLegArrow && <path d={sil.rightLegArrow} />}
                      </g>
                    </svg>
                  );
                })()
              ) : showOverlay ? (
                <div
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                  style={{
                    left: `${posePos.x}%`,
                    top: `${posePos.y}%`,
                    height: `${Math.round(posePos.scale * 62)}%`,
                    aspectRatio: '200 / 320',
                  }}
                >
                  <svg
                    viewBox="0 0 200 320"
                    className="h-full w-full drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)] transition-transform duration-150"
                    style={flipPose ? { transform: 'scaleX(-1)' } : undefined}
                    fill="none"
                  >
                    {activeTemplate.head && (
                      <circle
                        cx={activeTemplate.head.cx}
                        cy={activeTemplate.head.cy}
                        r={activeTemplate.head.r}
                        stroke="rgba(255,255,255,0.88)"
                        strokeWidth="2.4"
                        strokeDasharray="5 4"
                      />
                    )}
                    {activeTemplate.paths.map((d, idx) => (
                      <path
                        key={idx}
                        d={d}
                        stroke="rgba(255,255,255,0.9)"
                        strokeWidth="2.4"
                        strokeDasharray="6 5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                  </svg>
                </div>
              ) : null}

              {/* Ghim điểm vị trí muốn chụp khi người dùng chạm lên ảnh */}
              {targetPoint && (
                <div
                  className="pointer-events-auto absolute z-20 -translate-x-1/2 -translate-y-full"
                  style={{ left: `${targetPoint.xPercent}%`, top: `${targetPoint.yPercent}%` }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-1 rounded-full border border-amber-300 bg-zinc-950/85 px-2 py-0.5 text-[10.5px] font-semibold text-amber-300 shadow-lg backdrop-blur-xs">
                    <MapPin size={11} className="shrink-0 text-amber-400" />
                    <span>Vị trí chụp</span>
                    <button
                      type="button"
                      onClick={() => setTargetPoint(null)}
                      className="ml-0.5 rounded-full p-0.5 text-zinc-400 hover:bg-white/15 hover:text-white"
                      title="Xóa điểm vị trí"
                      aria-label="Xóa điểm vị trí"
                    >
                      <X size={10} />
                    </button>
                  </div>
                  <div className="mx-auto h-2 w-0.5 bg-amber-400" />
                  <div className="mx-auto h-2 w-2 rounded-full border border-white bg-amber-400 shadow" />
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
            {(showOverlay || refUrl) && activeRefPhotoUrl && (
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
                  <span>{refUrl ? 'Ảnh mẫu' : 'Mẫu thật'}</span>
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
              {(guide || refSkeleton || showAllPoses) && (
                <button
                  type="button"
                  onClick={() => setShowOverlay((s) => !s)}
                  className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-zinc-950/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-zinc-900"
                >
                  {showOverlay ? <EyeOff size={12} /> : <Eye size={12} />}
                  <span>{showOverlay ? 'Ẩn dáng' : 'Hiện dáng'}</span>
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
                    {showOverlay && (
                      <button
                        type="button"
                        onClick={() => {
                          setFlipPose((f) => !f);
                          setMoreMenuOpen(false);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-zinc-50"
                      >
                        <FlipHorizontal2 size={13} className="text-zinc-500" />
                        Lật hướng dáng
                      </button>
                    )}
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
            {/* Dải chọn dáng (giống thanh chọn dáng bên dưới của Huawei) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-semibold text-zinc-700">
                  {guide && !showAllPoses
                    ? 'Dáng AI gợi ý (kéo khung trên ảnh để chỉnh vị trí)'
                    : 'Thư viện dáng mẫu (Miễn phí)'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowAllPoses((s) => !s)}
                  className="font-medium text-amber-700 hover:underline"
                >
                  {showAllPoses ? (guide ? 'Xem dáng AI' : 'Thu gọn') : 'Xem tất cả dáng'}
                </button>
              </div>

              <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                {guide && !showAllPoses
                  ? guide.poses.map((p, idx) => {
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
                    })
                  : POSE_TEMPLATES.map((tpl) => {
                      const active = selectedPoseId === tpl.id && showOverlay;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => handleSelectLibraryPose(tpl)}
                          className={`shrink-0 rounded-xl border px-3 py-1.5 text-[12px] transition-all ${
                            active
                              ? 'border-amber-500 bg-amber-50 font-semibold text-amber-950'
                              : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'
                          }`}
                        >
                          {tpl.name}
                        </button>
                      );
                    })}
              </div>
            </div>

            {/* 2 Dropdown rõ ràng (Thiết bị & Đối tượng mẫu) + Ghi chú vị trí ngắn gọn */}
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wide text-zinc-500">
                    Thiết bị chụp
                  </span>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500">
                      {deviceType === 'phone' ? <Smartphone size={14} /> : <Camera size={14} />}
                    </span>
                    <select
                      value={deviceType}
                      onChange={(e) => setDeviceType(e.target.value as ShootingDevice)}
                      className="h-9 w-full appearance-none rounded-xl border border-zinc-300 bg-white pl-8 pr-7 text-[12.5px] font-semibold text-zinc-800 shadow-2xs transition-colors hover:border-amber-400 focus:border-amber-500 focus:outline-none"
                      aria-label="Chọn thiết bị chụp"
                    >
                      <option value="phone">Điện thoại</option>
                      <option value="camera">Máy ảnh</option>
                    </select>
                    <ChevronDown
                      size={14}
                      className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400"
                    />
                  </div>
                </label>

                <label className="block">
                  <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wide text-zinc-500">
                    Đối tượng mẫu
                  </span>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500">
                      <Users size={14} />
                    </span>
                    <select
                      value={modelGender}
                      onChange={(e) => setModelGender(e.target.value as ModelGender)}
                      className="h-9 w-full appearance-none rounded-xl border border-zinc-300 bg-white pl-8 pr-7 text-[12.5px] font-semibold text-zinc-800 shadow-2xs transition-colors hover:border-amber-400 focus:border-amber-500 focus:outline-none"
                      aria-label="Chọn đối tượng mẫu"
                    >
                      <option value="female">Nữ</option>
                      <option value="male">Nam</option>
                      <option value="couple">Cặp đôi</option>
                      <option value="child">Trẻ em</option>
                      <option value="elderly">Người cao tuổi</option>
                    </select>
                    <ChevronDown
                      size={14}
                      className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400"
                    />
                  </div>
                </label>
              </div>

              {/* Ghi chú vị trí / tư thế mong muốn (tùy chọn) + chip nhanh */}
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <input
                    type="text"
                    value={userNote}
                    maxLength={80}
                    onChange={(e) => setUserNote(e.target.value)}
                    placeholder={
                      targetPoint
                        ? 'Đã ghim 📍 trên ảnh · thêm ghi chú nếu muốn...'
                        : 'Chạm ảnh chọn chỗ hoặc gõ ngắn (vd: ngồi ghế)...'
                    }
                    className="h-8 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 text-[12px] text-zinc-800 placeholder:text-zinc-400 focus:border-amber-400 focus:bg-white focus:outline-none"
                  />
                </div>
                {(['Ngồi', 'Đứng', 'Tựa'] as const).map((chip) => {
                  const active = userNote.toLowerCase().includes(chip.toLowerCase());
                  return (
                    <button
                      key={chip}
                      type="button"
                      onClick={() =>
                        setUserNote((prev) =>
                          active
                            ? prev.replace(new RegExp(`\\b${chip}\\b`, 'i'), '').trim()
                            : prev.trim()
                            ? `${chip}, ${prev.trim()}`
                            : chip,
                        )
                      }
                      className={`h-8 shrink-0 rounded-xl border px-2.5 text-[11.5px] font-medium transition-colors ${
                        active
                          ? 'border-amber-400 bg-amber-50 text-amber-900 font-semibold'
                          : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                      }`}
                    >
                      {chip}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Nhắc tạo lại tư thế khi đổi đối tượng mẫu */}
            {guide && analyzedGender && analyzedGender !== modelGender && (
              <button
                type="button"
                onClick={handleAnalyze}
                disabled={isAnalyzing}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-amber-950 hover:bg-amber-100 transition-colors"
              >
                <RefreshCw size={13} className={isAnalyzing ? 'animate-spin' : ''} />
                <span>
                  Đã đổi sang{' '}
                  {modelGender === 'male'
                    ? 'Nam'
                    : modelGender === 'couple'
                    ? 'Cặp đôi'
                    : modelGender === 'child'
                    ? 'Trẻ em'
                    : modelGender === 'elderly'
                    ? 'Người cao tuổi'
                    : 'Nữ'}{' '}
                  — Bấm để tạo lại tư thế phù hợp
                </span>
              </button>
            )}

            {/* Nút AI phân tích góc & thông số + Tùy chọn ảnh mẫu */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAnalyze}
                disabled={isAnalyzing}
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-3 text-[13px] font-bold text-zinc-950 shadow-xs hover:bg-amber-300 active:scale-[0.98] disabled:opacity-50 transition-all"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>AI đang phân tích...</span>
                  </>
                ) : (
                  <>
                    <Sparkles size={15} />
                    <span>
                      AI Phân tích góc & Thông số
                      {!hasApiKey && hasDemoProxy() && demoQuota
                        ? ` (${demoQuota.remaining}/${demoQuota.limit})`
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

            {/* Trạng thái MediaPipe đang tách dáng từ Ảnh mẫu */}
            {isDetectingRefPose && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11.5px] font-medium text-amber-900">
                <Loader2 size={13} className="animate-spin text-amber-600" />
                <span>Đang tách tư thế từ Ảnh mẫu trên máy bạn...</span>
              </div>
            )}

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
                {refUrl ? 'Ảnh mẫu bạn đã chọn' : `Mẫu minh họa: ${activeTemplate.name}`}
              </p>
              <p className="text-[12px] leading-relaxed text-zinc-300">{activeTipText}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
