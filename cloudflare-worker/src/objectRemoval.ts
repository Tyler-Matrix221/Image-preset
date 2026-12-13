const MAX_PNG_BYTES = 18 * 1024 * 1024;
const MAX_MASK_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const OBJECT_PROMPT = 'Remove all unwanted people or objects in the transparent area of the mask, including masked shadows and reflections. Reconstruct the background naturally by continuing nearby patterns, perspective, and lighting. Keep the original framing and the rest of the scene unchanged.';
const FACE_PROMPT = 'Retouch this portrait conservatively within the transparent mask. For partly open eyes, soften only tension in the eyelids and the shadows around them. Keep the exact location and size of each visible iris and pupil, the catchlights, eye corners, and the existing amount of visible sclera. Never move the gaze farther sideways, widen a partly open eye, or equalize eyes seen at different angles. Where the entire eye itself is editable and a clear accidental blink is visible, restore a modest natural opening for this same person consistent with their existing gaze and head angle. Keep natural depth of field and expression. Reduce only visible under-eye puffiness, uneven skin texture, temporary blemishes, and the contrast of prominent freckles. Keep pores, naturally visible freckles, makeup, skin tone, lighting, facial proportions, eyebrows, lips, nose, hair, clothing, and exact framing.';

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

export async function handleMaskedImageEdit(
  request: Request,
  apiKey: string,
  reserveAttempt: () => Promise<Response>,
  cors: Record<string, string>,
  faceRetouch: boolean,
): Promise<Response> {
  const headers = { ...cors, 'Cache-Control': 'no-store' };
  const failure = (error: string, status: number) => Response.json({ error }, { status, headers });
  const contentType = request.headers.get('Content-Type');
  const maxBodyBytes = MAX_PNG_BYTES + MAX_MASK_BYTES + 4096;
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

  const form = new FormData();
  form.set('image[]', image, 'region.png');
  form.set('mask', mask, 'mask.png');
  form.set('model', 'gpt-image-2.6-flare');
  form.set('size', `${imageSize.width}x${imageSize.height}`);
  form.set('quality', 'medium');
  form.set('output_format', 'png');
  form.set('n', '1');
  form.set('prompt', faceRetouch ? FACE_PROMPT : OBJECT_PROMPT);

  let upstream: Response;
  try {
    const reservation = await reserveAttempt();
    if (reservation.status === 429) return failure('Bạn đã dùng hết lượt chỉnh ảnh bằng OpenAI hôm nay. Hãy quay lại sau 0 giờ.', 429);
    if (!reservation.ok) return failure('Không kiểm tra được lượt chỉnh ảnh. Hãy thử lại sau.', 503);
    upstream = await fetch('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(240_000),
    });
  } catch {
    return failure('Không nhận được phản hồi từ dịch vụ chỉnh ảnh. Hãy thử lại sau.', 502);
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
