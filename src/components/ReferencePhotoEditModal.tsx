import { useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, Upload, X } from 'lucide-react';
import { loadImage } from '@/lib/imageEngine';

export interface ReferenceEditDraft {
  before: string;
  after: string;
  mask: string;
  skinApplied: boolean;
  summary: string;
  apply: () => boolean;
}

interface ReferencePhotoEditModalProps {
  targetPreview: string;
  onClose: () => void;
  onPrepare: (reference: HTMLImageElement, presetName: string, signal: AbortSignal) => Promise<ReferenceEditDraft | null>;
}

export default function ReferencePhotoEditModal({ targetPreview, onClose, onPrepare }: ReferencePhotoEditModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [referencePreview, setReferencePreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState<ReferenceEditDraft | null>(null);
  const [showBefore, setShowBefore] = useState(false);
  const [showMask, setShowMask] = useState(false);

  useEffect(() => () => { controller.current?.abort(); }, []);

  useEffect(() => {
    if (!file) { setReferencePreview(null); return; }
    const url = URL.createObjectURL(file);
    setReferencePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !inFlight.current) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const selectFile = (next: File) => {
    if (inFlight.current) return;
    if (!next.type.startsWith('image/')) {
      setError('Vui lòng chọn file ảnh JPEG, PNG hoặc WEBP.');
      return;
    }
    setFile(next);
    setDraft(null);
    setError(null);
  };

  const apply = async () => {
    if (!file || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    try {
      const reference = await loadImage(file);
      const name = `AI theo mẫu · ${file.name.replace(/\.[^.]+$/, '').slice(0, 25)}`;
      request.signal.throwIfAborted();
      const result = await onPrepare(reference, name, request.signal);
      if (!request.signal.aborted) { setDraft(result); setShowBefore(false); setShowMask(false); }
    } catch (cause) {
      if (request.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : 'Không thể đọc ảnh tham chiếu.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/40 p-4 backdrop-blur-xs" role="dialog" aria-modal="true" aria-labelledby="match-color-title">
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-zinc-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div>
            <h2 id="match-color-title" className="text-[15px] font-bold text-zinc-900">Chỉnh ảnh theo mẫu bằng AI</h2>
            <p className="mt-1 text-[12px] text-zinc-500">Chọn một ảnh bạn thấy đẹp. AI sẽ phân tích và tự chỉnh ảnh của bạn theo phong cách đó.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Đóng" className="rounded-full p-1 text-zinc-500"><X size={18} /></button>
        </div>

        <div className="space-y-4 px-5 py-4 text-[13px]">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="mb-2 font-semibold text-zinc-700">Ảnh cần chỉnh</p>
              <img src={targetPreview} alt="Ảnh gốc cần chỉnh" className="h-40 w-full rounded-xl bg-zinc-100 object-contain" />
            </div>
            <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const dropped = e.dataTransfer.files[0]; if (dropped) selectFile(dropped); }}>
              <p className="mb-2 font-semibold text-zinc-700">Ảnh tham chiếu</p>
              <button type="button" onClick={() => fileInput.current?.click()} disabled={busy} className="flex h-40 w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-dashed border-amber-400 bg-amber-50/40 text-amber-900 disabled:opacity-60">
                {referencePreview ? <img src={referencePreview} alt="Ảnh mẫu bạn muốn hướng tới" className="h-full w-full object-contain" /> : <><Upload size={22} /><span>Chọn hoặc thả ảnh</span></>}
              </button>
              {file && <p className="mt-1 truncate text-[11px] text-zinc-500">{file.name} · Bấm ảnh để đổi</p>}
            </div>
          </div>
          <input ref={fileInput} type="file" accept="image/*" disabled={busy} className="hidden" onChange={(e) => { const next = e.target.files?.[0]; if (next) selectFile(next); e.target.value = ''; }} />
          <ol className="list-decimal space-y-1 pl-4 text-[12px] leading-relaxed text-zinc-600">
            <li>Nhận diện cách xử lý ánh sáng, tương phản và màu sắc của ảnh mẫu.</li>
            <li>Đánh giá ảnh của bạn cần cải thiện gì để có vẻ ngoài tương tự.</li>
            <li>Làm mịn nhẹ vùng da AI nhận diện, giữ chi tiết móng và trang sức trong vùng bảo vệ.</li>
            <li>Tạo bản xem trước với ánh sáng và màu sắc đã điều chỉnh.</li>
          </ol>
          <p className="text-[12px] text-zinc-600">Bạn không cần biết chỉnh thông số. Xem Trước / Sau và kiểm tra vùng da trước khi áp dụng. Nền và hình dáng được giữ nguyên.</p>
          <p className="text-[11px] leading-relaxed text-zinc-500">Thay thế các điều chỉnh ánh sáng và màu hiện tại. Bản thu nhỏ của hai ảnh được gửi tới Gemini, với OpenAI dự phòng khi cần.</p>
          {error && <p role="alert" className="text-[12px] text-red-700">{error}</p>}
          {draft && (
            <div className="space-y-2 rounded-xl border border-emerald-200 p-2">
              <div className="relative">
                <img src={showBefore ? draft.before : draft.after} alt={showBefore ? 'Trước khi xử lý' : 'Kết quả AI xem trước'} className="max-h-72 w-full rounded-lg object-contain" />
                {showMask && <img src={draft.mask} alt="Vùng làm mịn da AI nhận diện" className="pointer-events-none absolute inset-0 h-full w-full object-contain opacity-50" />}
              </div>
              <div className="flex flex-wrap gap-3 text-[12px]">
                <button type="button" onClick={() => setShowBefore((v) => !v)} className="rounded-lg border px-3 py-1">{showBefore ? 'Xem sau' : 'Xem trước'}</button>
                <label className="flex items-center gap-1"><input type="checkbox" checked={showMask} onChange={(e) => setShowMask(e.target.checked)} />Xem vùng làm mịn</label>
              </div>
              <p className="text-[12px]">{draft.summary}</p>
              <p className="text-[11px] text-zinc-500">{draft.skinApplied ? 'Đã làm mịn nhẹ vùng da. Kiểm tra móng, trang sức và các nét tự nhiên trước khi áp dụng.' : 'Không áp dụng làm mịn da: AI không chọn vùng phù hợp hoặc không cần làm mịn. Bản xem trước chỉ chỉnh ánh sáng và màu.'}</p>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-zinc-100 bg-zinc-50 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-xl border border-zinc-200 bg-white px-4 py-2 text-[13px]">Hủy</button>
          <button type="button" onClick={() => { if (draft) { if (draft.apply()) onClose(); } else void apply(); }} disabled={busy || !file} className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-[13px] font-bold text-zinc-950 disabled:opacity-50">
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
            {busy ? 'AI đang phân tích và xử lý…' : draft ? 'Áp dụng kết quả' : 'Xử lý AI và xem trước'}
          </button>
        </div>
      </div>
    </div>
  );
}
