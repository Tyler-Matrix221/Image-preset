const MAX_PNG_BYTES = 18 * 1024 * 1024;
const MAX_MASK_BYTES = 4 * 1024 * 1024;
const MAX_REFERENCE_BYTES = 6 * 1024 * 1024;
const MAX_GEMINI_INLINE_BYTES = 14 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const OBJECT_PROMPT = 'Remove all unwanted people or objects in the transparent area of the mask, including masked shadows and reflections. Reconstruct the background naturally by continuing nearby patterns, perspective, and lighting. Keep the original framing and the rest of the scene unchanged.';
const FACE_PROMPT = 'Retouch this portrait conservatively within the transparent mask. For partly open eyes, soften only tension in the eyelids and the shadows around them. Keep the exact location and size of each visible iris and pupil, the catchlights, eye corners, and the existing amount of visible sclera. Never move the gaze farther sideways, widen a partly open eye, or equalize eyes seen at different angles. Where the entire eye itself is editable and a clear accidental blink is visible, restore a modest natural opening for this same person consistent with their existing gaze and head angle. Keep natural depth of field and expression. Reduce only visible under-eye puffiness, uneven skin texture, temporary blemishes, and the contrast of prominent freckles. Keep pores, naturally visible freckles, makeup, skin tone, lighting, facial proportions, eyebrows, lips, nose, hair, clothing, and exact framing.';
const RESTORE_PROMPT = 'Enhance the portrait in image 1 while strictly preserving the subject’s identity, facial geometry, face shape, pose, gaze, and expression. Restore missed focus with the clean fine detail of a Sony A1 portrait shot with an 85mm f/1.4 lens at f/1.6, ISO 100, and 1/200 second. Use these settings only as a cue for sharpness and natural texture. Make the improvement visible in the existing eyes, glasses, hair, and fabric. Preserve soft skin transitions and the original lighting, depth of field and perspective. Keep the exact background, objects, camera framing, and any blank margins in the square image. Do not crop, reposition, add, or replace anything.';
const REFERENCE_INSTRUCTION = ' Image 2 provides identity cues only. The pose, angle, gaze, lighting, clothing and accessories must come from image 1, even when the reference differs.';

async function readPngSize(file: File | string | null, maxBytes: number) {
  if (typeof file === 'string' || !file || file.type !== 'image/png' || file.size < 33 || file.size >= maxBytes) {
    return null;
  }
  const bytes = new Uint8Array(await file.slice(0, 24).arrayBuffer());
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return null;
  const header = new DataView(bytes.buffer);
  if (header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return null;
  return { width: header.getUint32(16), height: header.getUint32(20) };
}

async function inlinePng(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 24 * 1024; // Divisible by three so only the final base64 chunk needs padding.
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(start, start + chunkSize))));
  }
  return { inlineData: { mimeType: 'image/png', data: chunks.join('') } };
}

async function restoreViaGemini(apiKey: string, image: File, reference: File | null, size: number, signal: AbortSignal) {
  const files = reference ? [image, reference] : [image];
  const images = await Promise.all(files.map(inlinePng));
  return fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent', {
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [...images, { text: RESTORE_PROMPT + (reference ? REFERENCE_INSTRUCTION : '') }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: size === 2048 ? '2K' : '1K' } },
    }),
    signal,
  });
}

export async function handleMaskedImageEdit(
  request: Request,
  apiKey: string,
  reserveAttempt: () => Promise<Response>,
  cors: Record<string, string>,
  mode: 'objects' | 'face' | 'openai-restore' | 'gemini-restore',
): Promise<Response> {
  const headers = { ...cors, 'Cache-Control': 'no-store' };
  const failure = (error: string, status: number) => Response.json({ error }, { status, headers });
  const geminiRestore = mode === 'gemini-restore';
  const subjectRestore = geminiRestore || mode === 'openai-restore';
  const contentType = request.headers.get('Content-Type');
  const maxBodyBytes = MAX_PNG_BYTES + MAX_MASK_BYTES + (subjectRestore ? MAX_REFERENCE_BYTES : 0) + 4096;
  if (!contentType?.startsWith('multipart/form-data;') || !request.body) {
    return failure('Yêu cầu chỉnh ảnh phải chứa ảnh và mặt nạ PNG.', 400);
  }
  if (Number(request.headers.get('Content-Length')) > maxBodyBytes) {
    return failure('Vùng ảnh gửi lên quá lớn. Hãy chọn mức 1K.', 413);
  }

  let upload: FormData;
  let uploadedBytes = 0;
  try {
    const boundedBody = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        uploadedBytes += chunk.byteLength;
        if (uploadedBytes > maxBodyBytes) {
          controller.error(new Error('Image upload exceeds size limit'));
          return;
        }
        controller.enqueue(chunk);
      },
    }));
    upload = await new Response(boundedBody, { headers: { 'Content-Type': contentType } }).formData();
  } catch {
    return uploadedBytes > maxBodyBytes
      ? failure('Vùng ảnh gửi lên quá lớn. Hãy chọn mức 1K.', 413)
      : failure('Không đọc được ảnh và mặt nạ gửi lên.', 400);
  }

  const image = upload.get('image');
  const mask = upload.get('mask');
  const [imageSize, maskSize] = await Promise.all([
    readPngSize(image, MAX_PNG_BYTES),
    readPngSize(mask, MAX_MASK_BYTES),
  ]);
  if (!image || typeof image === 'string' || !mask || typeof mask === 'string' || !imageSize || !maskSize
    || ![1024, 2048].includes(imageSize.width) || imageSize.width !== imageSize.height
    || imageSize.width !== maskSize.width || imageSize.height !== maskSize.height) {
    return failure('Ảnh và mặt nạ phải là PNG vuông 1K hoặc 2K cùng kích thước.', 400);
  }

  const reference = subjectRestore ? upload.get('reference') : null;
  if (reference !== null) {
    const referenceSize = await readPngSize(reference, MAX_REFERENCE_BYTES);
    if (!reference || typeof reference === 'string' || !referenceSize
      || referenceSize.width < 36 || referenceSize.width > 1024 || referenceSize.width !== referenceSize.height) {
      return failure('Ảnh tham chiếu phải là ảnh PNG vuông từ 36 đến 1024 pixel.', 400);
    }
  }
  const referenceFile = reference && typeof reference !== 'string' ? reference : null;
  if (geminiRestore && image.size + (referenceFile?.size ?? 0) > MAX_GEMINI_INLINE_BYTES) {
    return failure('Ảnh quá lớn để gửi đến Gemini. Hãy thử với ảnh nhỏ hơn.', 413);
  }

  let upstream: Response;
  try {
    const reservation = await reserveAttempt();
    if (reservation.status === 429) return failure('Bạn đã dùng hết lượt chỉnh ảnh hôm nay. Hãy quay lại sau 0 giờ.', 429);
    if (!reservation.ok) return failure('Không kiểm tra được lượt chỉnh ảnh. Hãy thử lại sau.', 503);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(240_000)]);
    if (geminiRestore) {
      upstream = await restoreViaGemini(apiKey, image, referenceFile, imageSize.width, signal);
    } else {
      const form = new FormData();
      form.set('image[]', image, 'region.png');
      if (referenceFile) form.append('image[]', referenceFile, 'reference.png');
      form.set('mask', mask, 'mask.png');
      form.set('model', 'gpt-image-2.6-flare');
      form.set('size', `${imageSize.width}x${imageSize.height}`);
      form.set('quality', 'medium');
      form.set('output_format', 'png');
      form.set('n', '1');
      form.set('prompt', subjectRestore ? RESTORE_PROMPT + (referenceFile ? REFERENCE_INSTRUCTION : '')
        : mode === 'face' ? FACE_PROMPT : OBJECT_PROMPT);
      upstream = await fetch('https://api.openai.com/v1/images/edits', {
        method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal,
      });
    }
  } catch {
    return failure('Không nhận được phản hồi từ dịch vụ chỉnh ảnh. Hãy thử lại sau.', 502);
  }

  if (geminiRestore) {
    if (upstream.status === 429) return failure('Gemini đang giới hạn yêu cầu hoặc dự án chưa có hạn mức chỉnh ảnh. Kiểm tra gói thanh toán Gemini API hoặc thử lại sau.', 429);
    if ([401, 403, 404].includes(upstream.status)) return failure('Key Gemini của Worker chưa có quyền dùng Gemini 3.1 Flash Image.', 503);
    if (upstream.status === 400) return failure('Gemini không chấp nhận yêu cầu chỉnh ảnh này.', 400);
    if (!upstream.ok) return failure('Gemini đang gặp lỗi khi chỉnh ảnh. Hãy thử lại sau.', 502);
    const result = await upstream.json<{
      candidates?: { content?: { parts?: { thought?: boolean; inlineData?: { mimeType?: string; data?: string } }[] } }[];
    }>().catch(() => null);
    for (const candidate of result?.candidates ?? []) {
      for (const part of candidate.content?.parts ?? []) {
        const { mimeType, data } = part.inlineData ?? {};
        if (!part.thought && (mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp') && data) {
          return Response.json({ image: data, mimeType, provider: 'gemini' }, { headers });
        }
      }
    }
    return failure('Gemini chưa trả về ảnh đã xử lý.', 422);
  }

  const result = await upstream.json<{
    data?: { b64_json?: string }[];
    error?: { code?: string };
  }>().catch(() => null);
  if (!upstream.ok) {
    if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404 || result?.error?.code === 'insufficient_quota') {
      return failure('Dịch vụ chỉnh ảnh chưa có quyền truy cập hoặc hạn mức OpenAI.', 503);
    }
    if (upstream.status === 429) return failure('OpenAI đang giới hạn lượt xử lý. Hãy thử lại sau.', 429);
    if (upstream.status === 400) return failure('OpenAI không xử lý được vùng ảnh này. Hãy kiểm tra vùng tô hoặc thử mức 1K.', 400);
    return failure('Dịch vụ chỉnh ảnh đang gặp lỗi. Hãy thử lại sau.', 502);
  }

  const base64 = result?.data?.[0]?.b64_json;
  if (typeof base64 !== 'string' || !base64) return failure('OpenAI chưa trả về ảnh đã xử lý.', 502);
  return Response.json({ image: base64 }, { headers });
}
