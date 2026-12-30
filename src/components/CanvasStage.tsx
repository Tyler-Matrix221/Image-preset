import { useRef, useState } from 'react';
import { Columns2, Eraser, Focus, LoaderCircle, MoveHorizontal, Pipette, RefreshCw, RotateCcw, ScanFace, Sun, ZoomIn, ZoomOut } from 'lucide-react';

interface CanvasStageProps {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  showOriginal: boolean;
  originalUrl?: string | null;
  onHoldOriginal?: (pressed: boolean) => void;
  onChangePhoto?: () => void;
  onRemoveObjects?: () => void;
  onColorMatch?: () => void;
  onSunlight?: () => void;
  onSubjectSharpness?: () => void;
  onFaceRetouch?: () => void;
  aiPhotoEdit?: 'face' | 'subject-restore' | null;
}

export default function CanvasStage({
  canvasRef,
  showOriginal,
  originalUrl,
  onHoldOriginal,
  onChangePhoto,
  onRemoveObjects,
  onColorMatch,
  onSunlight,
  onSubjectSharpness,
  onFaceRetouch,
  aiPhotoEdit,
}: CanvasStageProps) {
  const retouchingFace = aiPhotoEdit === 'face';
  const sharpening = aiPhotoEdit === 'subject-restore';
  const [compareMode, setCompareMode] = useState(false);
  const [splitPos, setSplitPos] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const wrapperRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    startDist: number;
    startScale: number;
    startMidX: number;
    startMidY: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const lastTapRef = useRef<number>(0);

  const clampPan = (x: number, y: number, scale: number) => {
    const el = wrapperRef.current;
    if (!el || scale <= 1) return { x: 0, y: 0 };
    const maxX = (el.clientWidth * (scale - 1)) / 2;
    const maxY = (el.clientHeight * (scale - 1)) / 2;
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  };

  const resetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const applyZoom = (next: number) => {
    const clamped = Math.min(5, Math.max(1, Math.round(next * 10) / 10));
    setZoom(clamped);
    setPan((prev) => (clamped <= 1.01 ? { x: 0, y: 0 } : clampPan(prev.x, prev.y, clamped)));
  };

  const updatePosition = (clientX: number) => {
    const el = wrapperRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPos(Math.min(96, Math.max(4, pct)));
  };

  return (
    <div className="relative flex min-h-[180px] w-full flex-1 items-center justify-center overflow-hidden bg-zinc-200/50 px-3 py-2">
      <div
        ref={wrapperRef}
        onPointerDown={(e) => {
          pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          e.currentTarget.setPointerCapture(e.pointerId);

          // 2-finger pinch-to-zoom start
          if (pointersRef.current.size === 2) {
            draggingRef.current = false;
            panDragRef.current = null;
            if (onHoldOriginal) onHoldOriginal(false);
            const [p1, p2] = Array.from(pointersRef.current.values());
            pinchRef.current = {
              startDist: Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1,
              startScale: zoom,
              startMidX: (p1.x + p2.x) / 2,
              startMidY: (p1.y + p2.y) / 2,
              startPanX: pan.x,
              startPanY: pan.y,
            };
            return;
          }

          if (pointersRef.current.size > 2) return;

          // Double-tap to reset zoom (when zoomed in)
          const now = Date.now();
          if (now - lastTapRef.current < 280 && zoom > 1.01) {
            lastTapRef.current = 0;
            resetZoom();
            return;
          }
          lastTapRef.current = now;

          if (compareMode && !showOriginal) {
            draggingRef.current = true;
            updatePosition(e.clientX);
            return;
          }

          // When zoomed in, 1-finger drag pans the image
          if (zoom > 1.01) {
            panDragRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              startPanX: pan.x,
              startPanY: pan.y,
            };
            return;
          }

          if (!compareMode && onHoldOriginal) {
            onHoldOriginal(true);
          }
        }}
        onPointerMove={(e) => {
          if (pointersRef.current.has(e.pointerId)) {
            pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          }

          // Handle 2-finger pinch zoom & pan
          if (pointersRef.current.size === 2 && pinchRef.current) {
            const [p1, p2] = Array.from(pointersRef.current.values());
            const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            const midX = (p1.x + p2.x) / 2;
            const midY = (p1.y + p2.y) / 2;
            const nextScale = Math.min(5, Math.max(1, pinchRef.current.startScale * (dist / pinchRef.current.startDist)));
            if (nextScale <= 1.02) {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            } else {
              const dx = midX - pinchRef.current.startMidX;
              const dy = midY - pinchRef.current.startMidY;
              setZoom(nextScale);
              setPan(clampPan(pinchRef.current.startPanX + dx, pinchRef.current.startPanY + dy, nextScale));
            }
            return;
          }

          // Handle 1-finger pan while zoomed in
          if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
            const dx = e.clientX - panDragRef.current.startX;
            const dy = e.clientY - panDragRef.current.startY;
            setPan(clampPan(panDragRef.current.startPanX + dx, panDragRef.current.startPanY + dy, zoom));
            return;
          }

          if (!draggingRef.current || !compareMode || showOriginal) return;
          updatePosition(e.clientX);
        }}
        onPointerUp={(e) => {
          pointersRef.current.delete(e.pointerId);
          if (pointersRef.current.size < 2) pinchRef.current = null;
          if (panDragRef.current?.pointerId === e.pointerId) panDragRef.current = null;
          draggingRef.current = false;
          if (!compareMode && onHoldOriginal) onHoldOriginal(false);
        }}
        onPointerCancel={(e) => {
          pointersRef.current.delete(e.pointerId);
          if (pointersRef.current.size < 2) pinchRef.current = null;
          if (panDragRef.current?.pointerId === e.pointerId) panDragRef.current = null;
          draggingRef.current = false;
          if (!compareMode && onHoldOriginal) onHoldOriginal(false);
        }}
        onContextMenu={(e) => e.preventDefault()}
        className={`relative flex h-full w-full items-center justify-center overflow-hidden select-none touch-none ${
          compareMode && !showOriginal ? 'cursor-ew-resize' : zoom > 1.01 ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
        }`}
        title={compareMode ? 'Kéo để so sánh Trước / Sau' : 'Chạm giữ để xem ảnh gốc · Kéo 2 ngón tay để phóng to'}
      >
        <div
          className="relative flex h-full w-full items-center justify-center will-change-transform"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            transformOrigin: 'center center',
          }}
        >
          <canvas
            ref={canvasRef}
            className="block max-h-full max-w-full rounded-xl object-contain shadow-[0_6px_30px_rgba(0,0,0,0.12)] border border-zinc-300/60"
          />

          {compareMode && !showOriginal && originalUrl && (
            <img
              src={originalUrl}
              alt="Ảnh gốc"
              draggable={false}
              className="pointer-events-none absolute inset-0 h-full w-full rounded-xl object-contain"
              style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
            />
          )}
        </div>

        {showOriginal && (
          <span className="pointer-events-none absolute left-2.5 top-2.5 z-10 rounded-full bg-zinc-900/80 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm backdrop-blur-xs">
            Ảnh gốc
          </span>
        )}

        {compareMode && !showOriginal && originalUrl && (
          <>
            <div
              className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,0.45)]"
              style={{ left: `${splitPos}%` }}
            >
              <div className="absolute left-1/2 top-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-zinc-200 bg-white/95 text-zinc-800 shadow-md">
                <MoveHorizontal size={14} />
              </div>
            </div>
            <span className="pointer-events-none absolute left-2.5 bottom-2.5 rounded-full bg-zinc-900/75 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
              Gốc
            </span>
            <span className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-full bg-amber-500/90 px-2 py-0.5 text-[10px] font-semibold text-zinc-950 backdrop-blur-xs">
              Sau chỉnh
            </span>
          </>
        )}

        {originalUrl && !showOriginal && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-zinc-200/90 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-sm backdrop-blur-xs"
          >
            <button
              type="button"
              onClick={() => applyZoom(zoom - 0.5)}
              disabled={zoom <= 1}
              aria-label="Thu nhỏ ảnh"
              className="rounded-full p-0.5 text-zinc-600 hover:bg-zinc-100 disabled:opacity-35"
            >
              <ZoomOut size={13} />
            </button>
            <input
              type="range"
              min={1}
              max={5}
              step={0.1}
              value={zoom}
              aria-label="Thanh trượt phóng to thu nhỏ ảnh"
              onChange={(e) => applyZoom(Number(e.target.value))}
              className="h-1.5 w-24 cursor-pointer accent-amber-500 sm:w-28"
            />
            <button
              type="button"
              onClick={() => applyZoom(zoom + 0.5)}
              disabled={zoom >= 5}
              aria-label="Phóng to ảnh"
              className="rounded-full p-0.5 text-zinc-600 hover:bg-zinc-100 disabled:opacity-35"
            >
              <ZoomIn size={13} />
            </button>
            <span className="min-w-[2.4rem] text-center tabular-nums text-[11px] text-zinc-600">
              {Math.round(zoom * 100)}%
            </span>
            {zoom > 1.01 && (
              <button
                type="button"
                onClick={resetZoom}
                aria-label="Đặt lại mức thu phóng"
                className="inline-flex items-center gap-0.5 rounded-full bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-zinc-800"
              >
                <RotateCcw size={10} />
                <span>100%</span>
              </button>
            )}
          </div>
        )}
      </div>

      {originalUrl && !showOriginal && (
        <div className="pointer-events-none absolute left-4 right-4 top-3 z-10 flex flex-wrap items-center justify-end gap-1.5 [&>button]:pointer-events-auto">
          {onFaceRetouch && (
            <button
              type="button"
              onClick={onFaceRetouch}
              disabled={Boolean(aiPhotoEdit)}
              title="Tự động chỉnh mắt và da bằng OpenAI. Gửi vùng gương mặt và dùng một lượt chỉnh ảnh."
              aria-label={retouchingFace ? 'Đang xử lý gương mặt' : 'Tự động chỉnh gương mặt'}
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-xs backdrop-blur-xs transition-colors hover:bg-white disabled:opacity-60"
            >
              {retouchingFace ? <LoaderCircle size={12} className="animate-spin" /> : <ScanFace size={12} />}
              <span>{retouchingFace ? 'Đang xử lý' : 'Chỉnh gương mặt'}</span>
            </button>
          )}
          {onSubjectSharpness && (
            <button
              type="button"
              onClick={onSubjectSharpness}
              disabled={Boolean(aiPhotoEdit)}
              aria-busy={sharpening}
              title="Gửi ảnh đến Gemini và dùng một lượt chỉnh ảnh."
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-xs backdrop-blur-xs transition-colors hover:bg-white disabled:opacity-60"
            >
              {sharpening ? <LoaderCircle size={12} className="animate-spin" /> : <Focus size={12} />}
              <span>{sharpening ? 'Đang xử lý' : 'Làm nét ảnh'}</span>
            </button>
          )}
          {onSunlight && (
            <button
              type="button"
              onClick={onSunlight}
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-xs backdrop-blur-xs transition-colors hover:bg-white"
            >
              <Sun size={12} />
              <span>Tia nắng</span>
            </button>
          )}
          {onColorMatch && (
            <button
              type="button"
              onClick={onColorMatch}
              title="Chọn vùng bằng Đũa thần/Cọ rồi lấy màu gốc để cân bằng màu tự động"
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-xs backdrop-blur-xs transition-colors hover:bg-white"
            >
              <Pipette size={12} />
              <span>Cân màu vùng</span>
            </button>
          )}
          {onRemoveObjects && (
            <button
              type="button"
              onClick={onRemoveObjects}
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-xs backdrop-blur-xs transition-colors hover:bg-white"
            >
              <Eraser size={12} />
              <span>Xóa vật thể</span>
            </button>
          )}
          {onChangePhoto && (
            <button
              type="button"
              onClick={onChangePhoto}
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white/85 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-xs backdrop-blur-xs transition-all hover:bg-white"
              title="Đổi ảnh khác để chỉnh màu"
            >
              <RefreshCw size={12} />
              <span>Đổi ảnh</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setCompareMode((m) => !m)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-xs backdrop-blur-xs transition-all ${
              compareMode
                ? 'border-amber-500 bg-amber-400/95 text-zinc-950 font-semibold'
                : 'border-zinc-200/80 bg-white/85 text-zinc-700 hover:bg-white'
            }`}
            title="Kéo thanh chia đôi để so sánh Trước / Sau"
          >
            <Columns2 size={13} />
            <span>{compareMode ? 'Tắt so sánh' : 'So sánh'}</span>
          </button>
        </div>
      )}

      {showOriginal && (
        <span className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-full bg-zinc-900/85 px-3 py-1 text-[12px] font-medium tracking-wide text-white shadow-md backdrop-blur">
          ẢNH GỐC
        </span>
      )}
    </div>
  );
}
