type VisionContent =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface GeminiVisionPayload {
  contents?: { parts?: { text?: string; inline_data?: { data?: string; mime_type?: string } }[] }[];
}

export function openAiFallbackError() {
  return Response.json({
    code: 'OPENAI_FALLBACK_FAILED',
    error: 'OpenAI dự phòng chưa phản hồi được. Vui lòng thử lại sau.',
  }, { status: 502 });
}

export async function runOpenAiVision(payload: unknown, apiKey: string): Promise<Response> {
  const parts = (payload as GeminiVisionPayload | null)?.contents?.[0]?.parts;
  const content: VisionContent[] = [];
  if (Array.isArray(parts)) {
    for (const part of parts) {
      const image = part?.inline_data;
      if (image && typeof image.data === 'string' && typeof image.mime_type === 'string'
        && ['image/jpeg', 'image/png', 'image/webp'].includes(image.mime_type)) {
        content.push({ type: 'image_url', image_url: { url: `data:${image.mime_type};base64,${image.data}` } });
      } else if (typeof part?.text === 'string' && part.text.trim()) {
        content.push({ type: 'text', text: part.text });
      }
    }
  }
  if (!content.some(({ type }) => type === 'text')) {
    return Response.json({ error: 'Thiếu nội dung phân tích ảnh.' }, { status: 400 });
  }

  try {
    const upstream = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: 'Return a JSON object using the fields and format requested in the prompt.' },
          { role: 'user', content },
        ],
        temperature: 0.4,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(35_000),
    });
    if (!upstream.ok) return openAiFallbackError();
    const result = await upstream.json<{
      choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[];
    }>();
    const choice = result.choices?.[0];
    const output = choice?.message?.content;
    if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal) {
      return Response.json({ error: 'OpenAI không thể phân tích nội dung ảnh này.' }, { status: 422 });
    }
    if (typeof output !== 'string' || !output.trim() || choice?.finish_reason === 'length') return openAiFallbackError();
    const parsed: unknown = JSON.parse(output);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return openAiFallbackError();
    return Response.json({ output_text: output, provider: 'openai' });
  } catch {
    return openAiFallbackError();
  }
}
