import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Eraser, LoaderCircle, Paintbrush, X } from 'lucide-react';
import {
  previewRemovals,
  requestMaskedEdit,
  type RemovalPatch,
} from '@/lib/objectRemoval';

interface Props {
  image: HTMLImageElement;
  originalPreview: HTMLCanvasElement;
  patches: readonly RemovalPatch[];
  onApply: (patch: RemovalPatch) => void;
  onClose: () => void;
  signedIn: boolean;
  onSignIn: () => Promise<unknown>;
}

interface Point {
  x: number;
  y: number;
}

const button = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-40';
const secondary = button + ' border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50';
const primary = button + ' bg-amber-400 font-semibold text-zinc-950 enabled:hover:bg-amber-300';

export default function ObjectRemovalDialog({ image, originalPreview, patches, onApply, onClose, signedIn, onSignIn }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const displayRef = useRef<HTMLCanvasElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const strokeRef = useRef<{ pointerId: number; point: Point } | null>(null);
  const [brush, setBrush] = useState(32);
  const [erase, setErase] = useState(false);
  const [size, setSize] = useState<1024 | 2048>(1024);
  const [painted, setPainted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<RemovalPatch | null>(null);
  const [compare, setCompare] = useState(false);
  const [displayWidth, setDisplayWidth] = useState(0);
  const before = useMemo(() => previewRemovals(originalPreview, image, patches), [originalPreview, image, patches]);
  const after = useMemo(() => result
    ? previewRemovals(originalPreview, image, [...patches, result])
    : null, [result, originalPreview, image, patches]);
  const mask = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = before.width;
    canvas.height = before.height;
    return canvas.getContext('2d', { willReadFrequently: true });
  }, [before.width, before.height]);

  const redraw = useCallback(() => {
    const ctx = displayRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, before.width, before.height);
    ctx.drawImage(!compare && after ? after : before, 0, 0);
    if (!after && mask) {
      ctx.globalAlpha = 0.55;
      ctx.drawImage(mask.canvas, 0, 0);
      ctx.globalAlpha = 1;
    }
  }, [before, after, compare, mask]);

  useEffect(redraw, [redraw]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      requestRef.current?.abort();
      dialog?.close();
    };
  }, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setDisplayWidth(Math.floor(Math.min(width, height * before.width / before.height)));
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [before.width, before.height]);

  function point(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * before.width / rect.width,
      y: (event.clientY - rect.top) * before.height / rect.height,
    };
  }

  function paint(event: PointerEvent<HTMLCanvasElement>, start: Point, end: Point) {
    if (!mask) return;
    const diameter = brush * before.width / event.currentTarget.getBoundingClientRect().width;
    mask.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    mask.fillStyle = '#ff3b30';
    mask.strokeStyle = '#ff3b30';
    mask.lineWidth = diameter;
    mask.lineCap = 'round';
    mask.beginPath();
    mask.moveTo(start.x, start.y);
    mask.lineTo(end.x, end.y);
    mask.stroke();
    mask.beginPath();
    mask.arc(end.x, end.y, diameter / 2, 0, Math.PI * 2);
    mask.fill();
    redraw();
  }

  function updateSelection() {
    if (!mask) return;
    const { data } = mask.getImageData(0, 0, mask.canvas.width, mask.canvas.height);
    setPainted(data.some((value, index) => index % 4 === 3 && value >= 32));
  }

  async function handlePreview() {
    if (!signedIn || !mask || !painted || requestRef.current || strokeRef.current) return;
    const request = new AbortController();
    requestRef.current = request;
    setBusy(true);
    setMessage(null);
    const timeout = window.setTimeout(() => request.abort('timeout'), 300_000);
    try {
      const patch = await requestMaskedEdit({ image, mask: mask.canvas, patches, size, signal: request.signal, mode: 'objects' });
      if (request.signal.aborted) return;
      setCompare(false);
      setResult(patch);
    } catch (error) {
      if (request.signal.reason === 'timeout') {
        setMessage('OpenAI phản hồi quá lâu. Bạn có thể thử lại.');
      } else if (!request.signal.aborted) {
        setMessage(error instanceof TypeError
          ? 'Không kết nối được dịch vụ chỉnh ảnh. Kiểm tra mạng rồi thử lại.'
          : error instanceof Error ? error.message : 'Không xóa được vật thể.');
      }
    } finally {
      window.clearTimeout(timeout);
      requestRef.current = null;
      if (!request.signal.aborted || request.signal.reason === 'timeout') setBusy(false);
    }
  }

  async function handleSignIn() {
    setSigningIn(true);
    setMessage(null);
    try {
      await onSignIn();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Đăng nhập Google thất bại.');
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      aria-labelledby="object-removal-title"
      className="m-auto h-[min(52rem,100dvh)] max-h-none w-full max-w-4xl overflow-hidden rounded-none border border-zinc-200 bg-white text-zinc-900 shadow-xl backdrop:bg-zinc-950/55 sm:h-[min(52rem,94dvh)] sm:w-[94vw] sm:rounded-2xl"
    >
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-4 py-2.5">
          <h2 id="object-removal-title" className="flex items-center gap-2 text-sm font-semibold">
            <Eraser size={17} /> Xóa vật thể
          </h2>
          <button type="button" onClick={onClose} aria-label="Đóng" className="rounded-md p-2 text-zinc-600 hover:bg-zinc-100">
            <X size={19} />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col bg-zinc-100 p-2 sm:p-4">
          <div ref={viewportRef} className="grid min-h-0 flex-1 place-items-center">
            <canvas
              ref={displayRef}
              width={before.width}
              height={before.height}
              style={{ width: displayWidth, height: 'auto' }}
              aria-label={result ? 'Bản xem trước sau khi xóa vật thể' : 'Ảnh để tô vùng cần xóa'}
              className={`block rounded-md shadow-sm ${result || busy ? '' : 'cursor-crosshair touch-none'}`}
              onPointerDown={(event) => {
                if (busy || result || strokeRef.current || event.button !== 0) return;
                const start = point(event);
                strokeRef.current = { pointerId: event.pointerId, point: start };
                event.currentTarget.setPointerCapture(event.pointerId);
                paint(event, start, start);
              }}
              onPointerMove={(event) => {
                const stroke = strokeRef.current;
                if (stroke?.pointerId !== event.pointerId) return;
                const end = point(event);
                paint(event, stroke.point, end);
                stroke.point = end;
              }}
              onLostPointerCapture={(event) => {
                if (strokeRef.current?.pointerId !== event.pointerId) return;
                strokeRef.current = null;
                updateSelection();
              }}
            />
          </div>
        </div>

        <div className="max-h-[55dvh] shrink-0 space-y-2 overflow-y-auto border-t border-zinc-200 p-3 sm:px-4">
          {result ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className={secondary} onClick={() => setCompare(!compare)} aria-pressed={compare}>
                {compare ? 'Xem kết quả' : 'Xem trước khi xóa'}
              </button>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={secondary} onClick={() => { setResult(null); setCompare(false); }}>
                  Sửa vùng tô
                </button>
                <button type="button" className={primary} onClick={() => onApply(result)}>Áp dụng</button>
              </div>
            </div>
          ) : (
            <>
              <p className="text-xs text-zinc-600">Tô kín vật thể, kể cả bóng đổ hoặc phản chiếu cần xóa.</p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={secondary + ' aria-pressed:border-amber-500'} disabled={busy} aria-pressed={!erase} onClick={() => setErase(false)}>
                  <Paintbrush size={14} /> Tô
                </button>
                <button type="button" className={secondary + ' aria-pressed:border-amber-500'} disabled={busy} aria-pressed={erase} onClick={() => setErase(true)}>
                  <Eraser size={14} /> Tẩy
                </button>
                <label className="flex items-center gap-2 text-xs text-zinc-700">
                  Cỡ cọ
                  <input type="range" min={8} max={100} value={brush} disabled={busy} className="w-20 accent-amber-500"
                    onChange={(event) => setBrush(Number(event.target.value))} />
                </label>
                <button type="button" className={secondary} disabled={!painted || busy} onClick={() => {
                  mask?.clearRect(0, 0, before.width, before.height);
                  setPainted(false);
                  setMessage(null);
                  redraw();
                }}>Xóa vùng tô</button>
              </div>
              {message && <p role="alert" className="text-xs text-red-700">{message}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-zinc-700">
                  Chi tiết
                  <select value={size} disabled={busy} className="rounded-md border border-zinc-200 bg-white p-1.5"
                    onChange={(event) => setSize(event.target.value === '2048' ? 2048 : 1024)}>
                    <option value={1024}>1K</option>
                    <option value={2048}>2K</option>
                  </select>
                </label>
                {signedIn ? (
                  <button type="button" className={primary + ' ml-auto'} disabled={!painted || busy} onClick={handlePreview}>
                    {busy && <LoaderCircle size={14} className="animate-spin" />}
                    {busy ? 'Đang xóa…' : 'Xem thử'}
                  </button>
                ) : (
                  <button type="button" className={primary + ' ml-auto'} disabled={signingIn} onClick={handleSignIn}>
                    {signingIn ? 'Đang đăng nhập…' : 'Đăng nhập Google'}
                  </button>
                )}
              </div>
              <p role="status" className="text-[11px] text-zinc-600">
                {busy ? 'Đang xử lý' : 'Xem thử gửi vùng ảnh lân cận và mặt nạ đến OpenAI qua máy chủ ứng dụng.'}
              </p>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
