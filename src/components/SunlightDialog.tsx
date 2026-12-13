import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Eraser, Paintbrush, Sun, X } from 'lucide-react';
import { ImageEngine } from '@/lib/imageEngine';
import { DEFAULT_SUNLIGHT, type SunlightEffect } from '@/lib/sunlight';

interface Props {
  source: HTMLCanvasElement;
  effect: SunlightEffect | null;
  renderPreview: (engine: ImageEngine, effect: SunlightEffect | null) => void;
  onApply: (effect: SunlightEffect | null) => void;
  onClose: () => void;
}

interface Point {
  x: number;
  y: number;
}

const plainButton = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium hover:bg-zinc-50 aria-pressed:border-amber-500 aria-pressed:bg-amber-50 disabled:opacity-40';
const effectSliders = [
  { key: 'angle', label: 'Hướng tia', min: 0, max: 359, unit: '°' },
  { key: 'strength', label: 'Cường độ nắng', min: 0, max: 100, unit: '%' },
  { key: 'warmth', label: 'Độ ấm', min: 0, max: 100, unit: '%' },
  { key: 'softness', label: 'Độ mềm', min: 0, max: 100, unit: '%' },
] as const;

function clampPosition(value: number) {
  return Math.max(0, Math.min(1, value));
}

export default function SunlightDialog({ source, effect, renderPreview, onApply, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ImageEngine | null>(null);
  const maskRef = useRef<CanvasRenderingContext2D | null>(null);
  const pointerRef = useRef<{ id: number; point: Point } | null>(null);
  const [draft, setDraft] = useState(effect ?? DEFAULT_SUNLIGHT);
  const [mode, setMode] = useState<'light' | 'shade' | 'restore'>('light');
  const [brush, setBrush] = useState(42);
  const [showBefore, setShowBefore] = useState(false);
  const [displayWidth, setDisplayWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const aspect = source.width / source.height;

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
      setDisplayWidth(Math.floor(Math.min(width, height * aspect)));
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [aspect]);

  useLayoutEffect(() => {
    const preview = previewRef.current;
    if (!preview) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(source.width, source.height));
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    canvas.className = 'absolute inset-0 block h-full w-full rounded-md';
    preview.prepend(canvas);
    let engine: ImageEngine;
    try {
      engine = new ImageEngine(canvas, source);
    } catch (cause) {
      canvas.remove();
      setError(cause instanceof Error ? cause.message : 'Không mở được bản xem trước.');
      return;
    }
    engineRef.current = engine;
    return () => {
      engineRef.current = null;
      engine.dispose();
      canvas.remove();
    };
  }, [source]);

  useLayoutEffect(() => {
    const engine = engineRef.current;
    if (engine) renderPreview(engine, showBefore ? null : draft);
  }, [source, renderPreview, showBefore, draft]);

  function maskContext() {
    if (maskRef.current) return maskRef.current;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1024 / Math.max(source.width, source.height));
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    if (effect?.occlusion) ctx.drawImage(effect.occlusion.canvas, 0, 0, canvas.width, canvas.height);
    maskRef.current = ctx;
    return ctx;
  }

  function paintShadow(rect: DOMRect, from: Point, to: Point) {
    const ctx = maskContext();
    if (!ctx) return;
    const { width, height } = ctx.canvas;
    const radius = brush * width / (2 * rect.width);
    const dx = (to.x - from.x) * width;
    const dy = (to.y - from.y) * height;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (radius * 0.4)));
    ctx.globalCompositeOperation = mode === 'restore' ? 'destination-out' : 'source-over';
    for (let step = 1; step <= steps; step++) {
      const x = from.x * width + dx * step / steps;
      const y = from.y * height + dy * step / steps;
      const paint = ctx.createRadialGradient(x, y, radius * 0.48, x, y, radius);
      paint.addColorStop(0, '#000');
      paint.addColorStop(1, 'transparent');
      ctx.fillStyle = paint;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    setDraft((previous) => ({ ...previous, occlusion: { canvas: ctx.canvas } }));
  }

  function imagePoint(event: PointerEvent<HTMLDivElement>, rect: DOMRect): Point {
    return {
      x: clampPosition((event.clientX - rect.left) / rect.width),
      y: clampPosition((event.clientY - rect.top) / rect.height),
    };
  }

  function clearShadow() {
    const ctx = maskContext();
    if (ctx) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    setDraft((previous) => ({ ...previous, occlusion: null }));
  }

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      aria-labelledby="sunlight-title"
      className="m-auto h-[100dvh] max-h-none w-full max-w-4xl overflow-hidden border border-zinc-200 bg-white text-zinc-900 shadow-xl backdrop:bg-zinc-950/55 sm:h-[min(52rem,94dvh)] sm:w-[94vw] sm:rounded-2xl"
    >
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-4 py-2.5">
          <h2 id="sunlight-title" className="flex items-center gap-2 text-sm font-semibold">
            <Sun size={17} /> Tia nắng
          </h2>
          <button type="button" onClick={onClose} aria-label="Đóng" className="rounded-md p-2 text-zinc-600 hover:bg-zinc-100">
            <X size={19} />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col bg-zinc-100 p-2 sm:p-4">
          <div ref={viewportRef} className="grid min-h-0 flex-1 place-items-center">
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <div
              ref={previewRef}
              role="group"
              aria-label="Ảnh xem trước tia nắng"
              tabIndex={error ? -1 : 0}
              aria-describedby="sunlight-instructions"
              className="relative touch-none select-none rounded-md shadow-sm outline-amber-500"
              style={{ width: displayWidth, aspectRatio: aspect, cursor: showBefore ? 'default' : 'crosshair' }}
              onPointerDown={(event) => {
                if (event.button !== 0 || pointerRef.current || error || showBefore) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const point = imagePoint(event, rect);
                pointerRef.current = { id: event.pointerId, point };
                event.currentTarget.setPointerCapture(event.pointerId);
                if (mode === 'light') setDraft((previous) => ({ ...previous, ...point }));
                else paintShadow(rect, point, point);
              }}
              onPointerMove={(event) => {
                const pointer = pointerRef.current;
                if (pointer?.id !== event.pointerId) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const point = imagePoint(event, rect);
                if (mode === 'light') {
                  const dx = (point.x - pointer.point.x) * rect.width;
                  const dy = (point.y - pointer.point.y) * rect.height;
                  if (Math.hypot(dx, dy) >= 6) {
                    const angle = (Math.round(Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
                    setDraft((previous) => ({ ...previous, angle }));
                  }
                } else {
                  paintShadow(rect, pointer.point, point);
                  pointer.point = point;
                }
              }}
              onLostPointerCapture={(event) => {
                if (pointerRef.current?.id === event.pointerId) pointerRef.current = null;
              }}
              onKeyDown={(event) => {
                if (mode !== 'light' || showBefore) return;
                const offsets: Record<string, Point> = {
                  ArrowUp: { x: 0, y: -1 },
                  ArrowDown: { x: 0, y: 1 },
                  ArrowLeft: { x: -1, y: 0 },
                  ArrowRight: { x: 1, y: 0 },
                };
                const offset = offsets[event.key];
                if (!offset) return;
                event.preventDefault();
                setDraft((previous) => ({ ...previous, x: clampPosition(previous.x + offset.x * 0.02),
                  y: clampPosition(previous.y + offset.y * 0.02) }));
              }}
            >
              {!error && mode === 'light' && !showBefore && (
                <span aria-hidden="true" className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white shadow-[0_0_0_1px_#191919]" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }} />
              )}
            </div>
          </div>
        </div>
        <div className="max-h-[57dvh] shrink-0 space-y-2.5 overflow-y-auto border-t border-zinc-200 p-3 sm:px-4">
          <div className="flex min-h-9 items-center gap-2">
            <p id="sunlight-instructions" className={mode === 'light' ? 'text-xs text-zinc-600' : 'sr-only'}>
              {mode === 'light' ? 'Chạm để đặt nguồn sáng. Kéo từ nguồn để chỉnh hướng tia.' : mode === 'shade'
                ? 'Tô lên vật chắn sáng để tia nắng đi phía sau.' : 'Tô lên vùng đã che để khôi phục nắng.'}
            </p>
            {mode !== 'light' && (
              <>
                <label className="flex items-center gap-1.5 text-xs">
                  Cỡ cọ <input type="range" min={12} max={120} value={brush} onChange={(event) => setBrush(Number(event.target.value))} className="w-20 accent-amber-500" />
                </label>
                <button type="button" className={plainButton} disabled={!draft.occlusion} onClick={clearShadow}>Xóa vùng che</button>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={plainButton} aria-pressed={mode === 'light'} onClick={() => { setMode('light'); setShowBefore(false); }}><Sun size={14} /> Đặt nắng</button>
            <button type="button" className={plainButton} aria-pressed={mode === 'shade'} onClick={() => { setMode('shade'); setShowBefore(false); }}><Paintbrush size={14} /> Che nắng</button>
            <button type="button" className={plainButton} aria-pressed={mode === 'restore'} onClick={() => { setMode('restore'); setShowBefore(false); }}><Eraser size={14} /> Khôi phục nắng</button>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            {effectSliders.map(({ key, label, min, max, unit }) => (
              <label key={key} className="grid gap-1 text-xs">
                <span className="flex justify-between gap-2">{label} <span className="tabular-nums text-zinc-500">{draft[key]}{unit}</span></span>
                <input type="range" aria-label={label} min={min} max={max} value={draft[key]} className="w-full accent-amber-500"
                  onChange={(event) => {
                    setShowBefore(false);
                    setDraft((previous) => ({ ...previous, [key]: Number(event.target.value) }));
                  }} />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap justify-between gap-1.5">
            <button type="button" className={plainButton} disabled={Boolean(error)} aria-pressed={showBefore} onClick={() => setShowBefore(!showBefore)}>
              {showBefore ? 'Xem tia nắng' : 'Xem ảnh chưa thêm nắng'}
            </button>
            <div className="flex gap-1.5">
              {effect && <button type="button" className={plainButton} onClick={() => onApply(null)}>Bỏ hiệu ứng</button>}
              <button type="button" disabled={Boolean(error)} onClick={() => onApply(draft.strength ? draft : null)}
                className="min-h-9 rounded-lg bg-amber-400 px-4 text-xs font-semibold hover:bg-amber-300 disabled:opacity-40">Áp dụng</button>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
