import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Eraser, Eye, Paintbrush, Pipette, RotateCcw, Wand2, X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  buildColorMatchPatch,
  magicWandSelect,
  sampleColorRegion,
  type ColorSample,
} from '@/lib/colorMatch';
import { previewRemovals, type RemovalPatch } from '@/lib/objectRemoval';

interface Props {
  image: HTMLImageElement;
  originalPreview: HTMLCanvasElement;
  patches: readonly RemovalPatch[];
  onApply: (patch: RemovalPatch) => void;
  onClose: () => void;
}

type ToolMode = 'wand' | 'brush' | 'erase' | 'sample';

interface Point {
  x: number;
  y: number;
}

const btnBase = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-40';
const btnSecondary = btnBase + ' border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50';
const btnActive = btnBase + ' border border-amber-500 bg-amber-400 font-semibold text-zinc-950';
const btnPrimary = btnBase + ' bg-amber-400 font-semibold text-zinc-950 enabled:hover:bg-amber-300';

export default function ColorMatchDialog({
  image,
  originalPreview,
  patches,
  onApply,
  onClose,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const displayRef = useRef<HTMLCanvasElement>(null);
  const strokeRef = useRef<{ pointerId: number; point: Point } | null>(null);

  const [tool, setTool] = useState<ToolMode>('wand');
  const [tolerance, setTolerance] = useState(24);
  const [brushSize, setBrushSize] = useState(28);
  const [sampleRadius, setSampleRadius] = useState(24);

  const [strength, setStrength] = useState(85);
  const [luminanceMatch, setLuminanceMatch] = useState(65);
  const [feather, setFeather] = useState(10);

  const [maskVersion, setMaskVersion] = useState(0);
  const [hasSelection, setHasSelection] = useState(false);
  const [sample, setSample] = useState<ColorSample | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  const [holdOriginal, setHoldOriginal] = useState(false);
  const [displayWidth, setDisplayWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    startDist: number;
    startScale: number;
    startMidX: number;
    startMidY: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);

  const clampPan = (x: number, y: number, scale: number) => {
    const el = viewportRef.current;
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

  const before = useMemo(
    () => previewRemovals(originalPreview, image, patches),
    [originalPreview, image, patches],
  );

  const sourceData = useMemo(() => {
    const ctx = before.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    return ctx.getImageData(0, 0, before.width, before.height);
  }, [before]);

  const maskRef = useRef<Uint8Array>(new Uint8Array(before.width * before.height));

  useEffect(() => {
    maskRef.current = new Uint8Array(before.width * before.height);
    setHasSelection(false);
    setMaskVersion((v) => v + 1);
  }, [before.width, before.height]);

  // Pre-rendered selection overlay canvas
  const overlayCanvas = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = before.width;
    canvas.height = before.height;
    return canvas;
  }, [before.width, before.height]);

  // Compute live color-matched patch when both selection and reference sample exist
  const livePatch = useMemo(() => {
    if (!sourceData || !hasSelection || !sample) return null;
    return buildColorMatchPatch(
      sourceData,
      maskRef.current,
      sample,
      image.naturalWidth,
      image.naturalHeight,
      {
        strength: strength / 100,
        luminanceMatch: luminanceMatch / 100,
        feather,
      },
    );
    // maskVersion triggers recompute whenever maskRef.current is mutated
  }, [sourceData, hasSelection, sample, image.naturalWidth, image.naturalHeight, strength, luminanceMatch, feather, maskVersion]);

  const after = useMemo(
    () => (livePatch ? previewRemovals(originalPreview, image, [...patches, livePatch]) : null),
    [livePatch, originalPreview, image, patches],
  );

  const redraw = useCallback(() => {
    const ctx = displayRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, before.width, before.height);
    const base = !holdOriginal && after ? after : before;
    ctx.drawImage(base, 0, 0);

    // Draw selection overlay if enabled (dimmer when previewing result)
    if (showOverlay && !holdOriginal) {
      ctx.save();
      ctx.globalAlpha = after ? 0.35 : 0.75;
      ctx.drawImage(overlayCanvas, 0, 0);
      ctx.restore();
    }

    // Draw reference color sample marker
    if (sample && !holdOriginal) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(sample.x, sample.y, sample.radius, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(2, before.width / 350);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(sample.x, sample.y, sample.radius, 0, Math.PI * 2);
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = Math.max(2, before.width / 350);
      ctx.stroke();
      ctx.restore();
    }
  }, [before, after, holdOriginal, showOverlay, overlayCanvas, sample, maskVersion]);

  // Sync overlay canvas whenever maskVersion changes (e.g. magic wand, clear, stroke end)
  useEffect(() => {
    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(before.width, before.height);
    const out = img.data;
    const mask = maskRef.current;
    let any = false;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] >= 32) {
        any = true;
        const off = i * 4;
        out[off] = 59;      // blue-500
        out[off + 1] = 130;
        out[off + 2] = 246;
        out[off + 3] = 110;
      }
    }
    ctx.putImageData(img, 0, 0);
    setHasSelection(any);
    redraw();
  }, [maskVersion, overlayCanvas, before.width, before.height, redraw]);

  useEffect(redraw, [redraw]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setDisplayWidth(Math.floor(Math.min(width, (height * before.width) / before.height)));
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [before.width, before.height]);

  function getPoint(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) * before.width) / rect.width,
      y: ((event.clientY - rect.top) * before.height) / rect.height,
    };
  }

  function paintMaskLine(event: PointerEvent<HTMLCanvasElement>, start: Point, end: Point, eraseMode: boolean) {
    const rect = event.currentTarget.getBoundingClientRect();
    const radius = (brushSize * before.width) / rect.width / 2;
    const rSq = radius * radius;
    const mask = maskRef.current;
    const { width, height } = before;
    const val = eraseMode ? 0 : 255;

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(dist / Math.max(1, radius * 0.35)));

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = start.x + dx * t;
      const cy = start.y + dy * t;
      const x0 = Math.max(0, Math.floor(cx - radius));
      const x1 = Math.min(width - 1, Math.ceil(cx + radius));
      const y0 = Math.max(0, Math.floor(cy - radius));
      const y1 = Math.min(height - 1, Math.ceil(cy + radius));
      for (let y = y0; y <= y1; y++) {
        const ddy = y - cy;
        const row = y * width;
        for (let x = x0; x <= x1; x++) {
          const ddx = x - cx;
          if (ddx * ddx + ddy * ddy <= rSq) {
            mask[row + x] = val;
          }
        }
      }
    }

    // Fast live visual feedback on overlayCanvas without recomputing full color patch on every move
    const octx = overlayCanvas.getContext('2d');
    if (octx) {
      octx.save();
      octx.globalCompositeOperation = eraseMode ? 'destination-out' : 'source-over';
      octx.fillStyle = 'rgba(59, 130, 246, 0.43)';
      octx.strokeStyle = 'rgba(59, 130, 246, 0.43)';
      octx.lineWidth = radius * 2;
      octx.lineCap = 'round';
      octx.beginPath();
      octx.moveTo(start.x, start.y);
      octx.lineTo(end.x, end.y);
      octx.stroke();
      octx.beginPath();
      octx.arc(end.x, end.y, radius, 0, Math.PI * 2);
      octx.fill();
      octx.restore();
      redraw();
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || !sourceData) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture(event.pointerId);

    // 2-finger pinch-to-zoom & pan
    if (pointersRef.current.size === 2) {
      strokeRef.current = null;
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

    const pt = getPoint(event);

    if (tool === 'wand') {
      magicWandSelect(sourceData, maskRef.current, pt.x, pt.y, tolerance, event.altKey);
      setMaskVersion((v) => v + 1);
      return;
    }

    if (tool === 'sample') {
      const rect = event.currentTarget.getBoundingClientRect();
      const radiusPx = (sampleRadius * before.width) / rect.width;
      const nextSample = sampleColorRegion(sourceData, pt.x, pt.y, radiusPx);
      setSample(nextSample);
      return;
    }

    // Brush or erase
    strokeRef.current = { pointerId: event.pointerId, point: pt };
    paintMaskLine(event, pt, pt, tool === 'erase');
  }

  function handlePointerMove(event: PointerEvent<HTMLCanvasElement>) {
    if (pointersRef.current.has(event.pointerId)) {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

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

    const stroke = strokeRef.current;
    if (!stroke || stroke.pointerId !== event.pointerId) return;
    const end = getPoint(event);
    paintMaskLine(event, stroke.point, end, tool === 'erase');
    stroke.point = end;
  }

  function handlePointerEnd(event: PointerEvent<HTMLCanvasElement>) {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (strokeRef.current?.pointerId === event.pointerId) {
      strokeRef.current = null;
      setMaskVersion((v) => v + 1);
    }
  }

  function clearSelection() {
    maskRef.current.fill(0);
    setMaskVersion((v) => v + 1);
  }

  const stepHint = !hasSelection
    ? 'Bước 1: Chạm vào vùng bị lệch màu (vd: bàn tay) bằng Đũa thần hoặc Cọ để chọn vùng.'
    : !sample
      ? 'Bước 2: Chuyển sang "Lấy màu gốc" rồi chạm vào vùng màu chuẩn (vd: cánh tay).'
      : 'Đã cân màu tự động! Kéo thanh trượt bên dưới để tinh chỉnh độ đều màu và mềm viền.';

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      aria-labelledby="color-match-title"
      className="m-auto h-[min(56rem,100dvh)] max-h-none w-full max-w-4xl overflow-hidden rounded-none border border-zinc-200 bg-white text-zinc-900 shadow-xl backdrop:bg-zinc-950/55 sm:h-[min(56rem,94dvh)] sm:w-[94vw] sm:rounded-2xl"
    >
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h2 id="color-match-title" className="flex items-center gap-2 text-sm font-semibold">
              <Pipette size={17} /> Cân màu vùng chọn
            </h2>
            {sample && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] text-zinc-600">
                <span
                  className="inline-block h-3 w-3 rounded-full border border-zinc-300"
                  style={{ backgroundColor: sample.stats.hex }}
                />
                Mẫu: {sample.stats.hex}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-md p-2 text-zinc-600 hover:bg-zinc-100"
          >
            <X size={19} />
          </button>
        </header>

        {/* Thanh hướng dẫn bước */}
        <div className="shrink-0 border-b border-zinc-100 bg-amber-50/70 px-4 py-1.5 text-[12px] text-amber-950">
          {stepHint}
        </div>

        {/* Vùng hiển thị ảnh */}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-zinc-100 p-2 sm:p-4">
          <div ref={viewportRef} className="grid min-h-0 flex-1 place-items-center overflow-hidden">
            <canvas
              ref={displayRef}
              width={before.width}
              height={before.height}
              style={{
                width: displayWidth,
                height: 'auto',
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              aria-label="Ảnh để chọn vùng và lấy màu mẫu"
              className="block cursor-crosshair touch-none rounded-md shadow-sm will-change-transform"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
              onLostPointerCapture={handlePointerEnd}
            />
          </div>
          <div className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-zinc-200/90 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-sm backdrop-blur-xs">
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
        </div>

        {/* Thanh công cụ & Tinh chỉnh */}
        <footer className="shrink-0 space-y-2.5 border-t border-zinc-200 bg-white px-4 py-3">
          {/* Hàng 1: Công cụ chọn vùng & lấy mẫu */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTool('wand')}
              className={tool === 'wand' ? btnActive : btnSecondary}
              title="Click vào vùng da/vật thể để chọn nhanh theo màu (giữ Alt để trừ vùng)"
            >
              <Wand2 size={14} /> Đũa thần
            </button>
            <button
              type="button"
              onClick={() => setTool('brush')}
              className={tool === 'brush' ? btnActive : btnSecondary}
            >
              <Paintbrush size={14} /> Cọ cộng
            </button>
            <button
              type="button"
              onClick={() => setTool('erase')}
              className={tool === 'erase' ? btnActive : btnSecondary}
            >
              <Eraser size={14} /> Tẩy
            </button>

            <div className="mx-1 h-5 w-px bg-zinc-200" />

            <button
              type="button"
              onClick={() => setTool('sample')}
              className={tool === 'sample' ? btnActive : btnSecondary}
              title="Click lên vùng có màu chuẩn (vd: cánh tay) để làm màu gốc"
            >
              <Pipette size={14} /> Lấy màu gốc
            </button>

            {hasSelection && (
              <>
                <button
                  type="button"
                  onClick={() => setShowOverlay((v) => !v)}
                  className={btnSecondary}
                  title="Bật/tắt lớp xanh hiển thị vùng chọn"
                >
                  <Eye size={14} /> {showOverlay ? 'Ẩn vùng chọn' : 'Hiện vùng chọn'}
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className={btnSecondary}
                  title="Xóa toàn bộ vùng đã chọn"
                >
                  <RotateCcw size={14} /> Xóa vùng
                </button>
              </>
            )}

            {/* Thanh trượt theo công cụ đang chọn */}
            <div className="ml-auto flex items-center gap-2 text-xs text-zinc-600">
              {tool === 'wand' && (
                <label className="flex items-center gap-2">
                  <span>Dung sai: {tolerance}</span>
                  <input
                    type="range"
                    min={5}
                    max={60}
                    value={tolerance}
                    onChange={(e) => setTolerance(Number(e.target.value))}
                    className="w-24 accent-amber-500"
                  />
                </label>
              )}
              {(tool === 'brush' || tool === 'erase') && (
                <label className="flex items-center gap-2">
                  <span>Cỡ cọ: {brushSize}px</span>
                  <input
                    type="range"
                    min={8}
                    max={96}
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                    className="w-24 accent-amber-500"
                  />
                </label>
              )}
              {tool === 'sample' && (
                <label className="flex items-center gap-2">
                  <span>Vùng mẫu: {sampleRadius}px</span>
                  <input
                    type="range"
                    min={8}
                    max={64}
                    value={sampleRadius}
                    onChange={(e) => setSampleRadius(Number(e.target.value))}
                    className="w-24 accent-amber-500"
                  />
                </label>
              )}
            </div>
          </div>

          {/* Hàng 2: Thanh trượt cân màu + Nút hành động */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-2.5">
            <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-700">
              <label className="flex items-center gap-2">
                <span>Cường độ: {strength}%</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={strength}
                  disabled={!livePatch}
                  onChange={(e) => setStrength(Number(e.target.value))}
                  className="w-24 accent-amber-500"
                />
              </label>
              <label className="flex items-center gap-2">
                <span>Cân sáng: {luminanceMatch}%</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={luminanceMatch}
                  disabled={!livePatch}
                  onChange={(e) => setLuminanceMatch(Number(e.target.value))}
                  className="w-24 accent-amber-500"
                />
              </label>
              <label className="flex items-center gap-2">
                <span>Mềm viền: {feather}px</span>
                <input
                  type="range"
                  min={0}
                  max={30}
                  value={feather}
                  disabled={!livePatch}
                  onChange={(e) => setFeather(Number(e.target.value))}
                  className="w-24 accent-amber-500"
                />
              </label>
            </div>

            <div className="flex items-center gap-2">
              {livePatch && (
                <button
                  type="button"
                  onPointerDown={() => setHoldOriginal(true)}
                  onPointerUp={() => setHoldOriginal(false)}
                  onPointerLeave={() => setHoldOriginal(false)}
                  onPointerCancel={() => setHoldOriginal(false)}
                  className={btnSecondary}
                >
                  Giữ xem gốc
                </button>
              )}
              <button type="button" onClick={onClose} className={btnSecondary}>
                Hủy
              </button>
              <button
                type="button"
                disabled={!livePatch}
                onClick={() => {
                  if (livePatch) onApply(livePatch);
                }}
                className={btnPrimary}
              >
                Áp dụng
              </button>
            </div>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
