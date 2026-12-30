import { DurableObject } from 'cloudflare:workers';
import { handleMaskedImageEdit } from './objectRemoval';
import { openAiFallbackError, runOpenAiVision } from './visionFallback';

export interface Env {
  GEMINI_API_KEY: string;
  OPENAI_API_KEY?: string;
  XAH_API_KEY?: string;
  DAILY_LIMIT?: string;
  AUTH_DAILY_LIMIT?: string;
  FIREBASE_PROJECT_ID?: string;
  ALLOWED_ORIGINS?: string;
  RATE_LIMIT_KV?: KVNamespace;
  OBJECT_REMOVAL_QUOTA: DurableObjectNamespace;
}

interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
}

const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let cachedJwks: { keys: JsonWebKey[]; expiresAt: number } | null = null;

function base64UrlToUint8Array(b64url: string): Uint8Array {
  const padLen = (4 - (b64url.length % 4)) % 4;
  const base64 = (b64url + '='.repeat(padLen)).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson(b64url: string): any {
  const bytes = base64UrlToUint8Array(b64url);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function getFirebaseJwks(): Promise<JsonWebKey[]> {
  if (cachedJwks && Date.now() < cachedJwks.expiresAt) {
    return cachedJwks.keys;
  }
  const res = await fetch(JWKS_URL);
  if (!res.ok) return cachedJwks?.keys || [];
  const data: any = await res.json();
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  cachedJwks = { keys, expiresAt: Date.now() + 3600 * 1000 };
  return keys;
}

async function verifyFirebaseToken(
  authHeader: string | null,
  projectId?: string,
): Promise<VerifiedFirebaseUser | null> {
  if (!authHeader || !projectId) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  const segments = token.split('.');
  if (segments.length !== 3) return null;

  try {
    const header = decodeBase64UrlJson(segments[0]);
    const payload = decodeBase64UrlJson(segments[1]);
    if (header?.alg !== 'RS256' || !header?.kid) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload?.aud !== projectId ||
      payload?.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof payload?.sub !== 'string' ||
      !payload.sub ||
      typeof payload?.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }

    const keys = await getFirebaseJwks();
    const jwk: any = keys.find((k: any) => k.kid === header.kid);
    if (!jwk) return null;

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );

    const signingInput = new TextEncoder().encode(`${segments[0]}.${segments[1]}`);
    const signature = base64UrlToUint8Array(segments[2]);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      signature,
      signingInput,
    );
    if (!valid) return null;

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      emailVerified: payload.email_verified === true,
    };
  } catch {
    return null;
  }
}

const UNLIMITED_ADMIN_EMAILS = new Set(['matrixmax221@gmail.com']);

function isUnlimitedAdmin(user: VerifiedFirebaseUser | null): boolean {
  return Boolean(
    user?.email && user.emailVerified &&
    UNLIMITED_ADMIN_EMAILS.has(user.email.trim().toLowerCase()),
  );
}

const ALLOWED_MODELS = new Set([
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.8-flash',
]);

function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const defaultOrigins = [
    'https://tyler-matrix221.github.io',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ];
  const allowedList = env.ALLOWED_ORIGINS
    ? env.ALLOWED_ORIGINS.split(',').map((s) => s.trim())
    : defaultOrigins;

  const allowOrigin = allowedList.includes(origin) ? origin : allowedList[0];

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-AI-Workflow-ID',
    'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Unlimited',
    Vary: 'Origin',
  };
}

function getVnDateKey(): string {
  // UTC+7 (Giờ Việt Nam) để reset lượt vào 00:00 mỗi ngày
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
}

export class ObjectRemovalQuota extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const { limit } = await request.json<{ limit: number }>();
    const day = getVnDateKey();
    const allowed = await this.ctx.storage.transaction(async (transaction) => {
      const counter = await transaction.get<{ day: string; used: number }>('daily');
      const used = counter?.day === day ? counter.used : 0;
      if (used >= limit) return false;
      await transaction.put('daily', { day, used: used + 1 });
      return true;
    });
    return new Response(null, { status: allowed ? 204 : 429 });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = getCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const verifiedUser = await verifyFirebaseToken(
      request.headers.get('Authorization'),
      env.FIREBASE_PROJECT_ID,
    );

    const faceRetouch = url.pathname === '/face-retouch';
    const geminiRestore = url.pathname === '/subject-restore-gemini';
    const subjectRestore = url.pathname === '/subject-restore' || geminiRestore;
    if ((url.pathname === '/object-removal' || faceRetouch || subjectRestore) && request.method === 'POST') {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      const tool = subjectRestore ? 'Lấy nét chủ thể bằng AI' : faceRetouch ? 'Chỉnh gương mặt' : 'Xóa vật thể';
      const apiKey = geminiRestore ? env.GEMINI_API_KEY : env.OPENAI_API_KEY;
      if (!apiKey || !env.OBJECT_REMOVAL_QUOTA) {
        return Response.json({ error: `Máy chủ chưa cấu hình tính năng ${tool}.` }, { status: 503, headers });
      }
      const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
      const configuredAuthLimit = Number(env.AUTH_DAILY_LIMIT || 15);
      const configuredGuestLimit = Number(env.DAILY_LIMIT || 5);
      const limit = verifiedUser
        ? (Number.isSafeInteger(configuredAuthLimit) && configuredAuthLimit > 0 ? configuredAuthLimit : 15)
        : (Number.isSafeInteger(configuredGuestLimit) && configuredGuestLimit > 0 ? configuredGuestLimit : 5);
      const quotaSubject = verifiedUser ? verifiedUser.uid : `ip:${clientIp}`;
      const quota = env.OBJECT_REMOVAL_QUOTA.get(env.OBJECT_REMOVAL_QUOTA.idFromName(quotaSubject));
      return handleMaskedImageEdit(request, apiKey, () => isUnlimitedAdmin(verifiedUser)
        ? Promise.resolve(new Response(null, { status: 204 }))
        : quota.fetch('https://quota.internal/reserve', {
        method: 'POST',
        body: JSON.stringify({ limit }),
      }), cors, geminiRestore ? 'gemini-restore' : subjectRestore ? 'openai-restore' : faceRetouch ? 'face' : 'objects');
    }

    const guestLimit = Math.max(1, Number(env.DAILY_LIMIT || 5));
    const authLimit = Math.max(1, Number(env.AUTH_DAILY_LIMIT || 15));
    const unlimitedAdmin = isUnlimitedAdmin(verifiedUser);
    const limit = verifiedUser ? authLimit : guestLimit;
    const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
    const quotaKey = verifiedUser
      ? `quota:uid:${verifiedUser.uid}:${getVnDateKey()}`
      : `quota:${clientIp}:${getVnDateKey()}`;
    const requestedWorkflowId = request.headers.get('X-AI-Workflow-ID') || '';
    const workflowId = /^[0-9a-f-]{36}$/i.test(requestedWorkflowId) ? requestedWorkflowId : '';
    const workflowKey = workflowId ? `workflow:${quotaKey}:${workflowId}` : '';
    const workflowAttemptsKey = workflowKey ? `${workflowKey}:attempts` : '';
    const workflowAlreadyCounted = Boolean(
      !unlimitedAdmin && workflowKey && env.RATE_LIMIT_KV && await env.RATE_LIMIT_KV.get(workflowKey),
    );
    const workflowAttempts = workflowAttemptsKey && env.RATE_LIMIT_KV
      ? Number((await env.RATE_LIMIT_KV.get(workflowAttemptsKey)) || '0')
      : 0;

    const currentUsed = !unlimitedAdmin && env.RATE_LIMIT_KV
      ? Number((await env.RATE_LIMIT_KV.get(quotaKey)) || '0')
      : 0;

    // Cho phép kiểm tra số lượt còn lại trong ngày
    if (request.method === 'GET' && url.pathname === '/quota') {
      const remaining = unlimitedAdmin ? null : Math.max(0, limit - currentUsed);
      return new Response(
        JSON.stringify({
          limit,
          used: currentUsed,
          remaining,
          authenticated: Boolean(verifiedUser),
          unlimited: unlimitedAdmin,
        }),
        {
          status: 200,
          headers: {
            ...cors,
            'Content-Type': 'application/json',
            'X-RateLimit-Limit': unlimitedAdmin ? '0' : String(limit),
            'X-RateLimit-Remaining': unlimitedAdmin ? '0' : String(remaining),
            'X-RateLimit-Unlimited': String(unlimitedAdmin),
          },
        },
      );
    }

    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
        status: 405,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    // Kiểm tra giới hạn lượt dùng miễn phí trong ngày
    if (!unlimitedAdmin && !workflowAlreadyCounted && currentUsed >= limit) {
      const limitMsg = verifiedUser
        ? `Tài khoản của bạn đã dùng hết ${limit} lượt AI miễn phí hôm nay. Hãy quay lại vào ngày mai hoặc nhập Gemini API Key cá nhân trong Cài đặt!`
        : `Bạn đã dùng hết ${limit} lượt dùng thử hôm nay. Đăng nhập Google để nhận ${authLimit} lượt/ngày, hoặc nhập Gemini API Key cá nhân!`;
      return new Response(
        JSON.stringify({
          code: 'DAILY_LIMIT_REACHED',
          error: limitMsg,
          limit,
          remaining: 0,
        }),
        {
          status: 429,
          headers: {
            ...cors,
            'Content-Type': 'application/json',
            'X-RateLimit-Limit': String(limit),
            'X-RateLimit-Remaining': '0',
          },
        },
      );
    }

    // One click currently needs four analysis calls and one image call; cap retries/replays too.
    if (workflowId && !unlimitedAdmin && workflowAttempts >= 6) {
      return new Response(JSON.stringify({ error: 'Quy trình này đã gửi quá nhiều bước AI. Hãy bắt đầu lượt phân tích mới.' }), {
        status: 429,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }
    if (workflowId && !unlimitedAdmin && env.RATE_LIMIT_KV) {
      await env.RATE_LIMIT_KV.put(workflowAttemptsKey, String(workflowAttempts + 1), { expirationTtl: 86400 });
    }

    // Tạo ảnh minh họa qua XAH Nano Banana Pro; key chỉ nằm phía Worker.
    if (url.pathname === '/image-gen') {
      if (!env.XAH_API_KEY) {
        return new Response(
          JSON.stringify({ error: 'Proxy chưa được cấu hình XAH_API_KEY cho tính năng tạo ảnh mẫu.' }),
          { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } },
        );
      }

      let imgBody: { prompt?: string; size?: string };
      try {
        imgBody = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
          status: 400,
          headers: { ...cors, 'Content-Type': 'application/json' },
        });
      }

      const prompt = typeof imgBody?.prompt === 'string' ? imgBody.prompt.trim().slice(0, 1200) : '';
      if (!prompt) {
        return new Response(JSON.stringify({ error: 'Thiếu mô tả ảnh.' }), {
          status: 400,
          headers: { ...cors, 'Content-Type': 'application/json' },
        });
      }

      // Kích thước được xác nhận trong mẫu API của nhà cung cấp.
      const size = '1024x1024';

      const xahRes = await fetch('https://api.xah.io/v1/images/generations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.XAH_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'wowztools/nano-banana-pro',
          prompt,
          n: 1,
          size,
        }),
      });

      const xahText = await xahRes.text();
      let nextUsed = currentUsed;
      if (xahRes.ok && env.RATE_LIMIT_KV && !unlimitedAdmin && !workflowAlreadyCounted) {
        nextUsed = currentUsed + 1;
        await env.RATE_LIMIT_KV.put(quotaKey, String(nextUsed), { expirationTtl: 86400 });
        if (workflowKey) {
          await env.RATE_LIMIT_KV.put(workflowKey, '1', { expirationTtl: 86400 });
        }
      }

      return new Response(xahText, {
        status: xahRes.status,
        headers: {
          ...cors,
          'Content-Type': 'application/json',
          'X-RateLimit-Limit': String(limit),
          'X-RateLimit-Remaining': String(Math.max(0, limit - nextUsed)),
          'X-RateLimit-Unlimited': String(unlimitedAdmin),
        },
      });
    }

    async function analysisResponse(response: Response) {
      let nextUsed = currentUsed;
      if (response.ok && env.RATE_LIMIT_KV && !unlimitedAdmin && !workflowAlreadyCounted) {
        nextUsed++;
        await env.RATE_LIMIT_KV.put(quotaKey, String(nextUsed), { expirationTtl: 86400 });
        if (workflowKey) {
          await env.RATE_LIMIT_KV.put(workflowKey, '1', { expirationTtl: 86400 });
        }
      }
      return new Response(response.body, {
        status: response.status,
        headers: {
          ...cors,
          'Content-Type': 'application/json',
          'X-RateLimit-Limit': String(limit),
          'X-RateLimit-Remaining': String(Math.max(0, limit - nextUsed)),
          'X-RateLimit-Unlimited': String(unlimitedAdmin),
        },
      });
    }

    let body: { model?: string; payload?: unknown; fallback?: string };
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/vision-fallback') {
      const result = env.OPENAI_API_KEY
        ? await runOpenAiVision(body?.payload, env.OPENAI_API_KEY)
        : openAiFallbackError();
      return analysisResponse(result);
    }

    const model = body?.model || 'gemini-2.5-flash';
    if (!ALLOWED_MODELS.has(model) || !body?.payload) {
      return new Response(JSON.stringify({ error: 'Model hoặc payload không hợp lệ.' }), {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const fallbackKey = body.fallback === 'openai' ? env.OPENAI_API_KEY : undefined;
    let geminiResponse: Response;
    if (!env.GEMINI_API_KEY) {
      geminiResponse = Response.json({ error: 'Proxy chưa được cấu hình GEMINI_API_KEY.' }, { status: 503 });
    } else {
      try {
        const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: JSON.stringify(body.payload),
          signal: AbortSignal.timeout(10_000),
        });
        geminiResponse = new Response(await upstream.text(), { status: upstream.status });
      } catch {
        geminiResponse = Response.json({ error: 'Gemini không phản hồi kịp.' }, { status: 504 });
      }
    }

    const status = geminiResponse.status;
    const unavailable = status === 408 || status === 429 || status >= 500
      || (status === 400 && (await geminiResponse.clone().text()).toLowerCase().includes('location is not supported'));
    const response = fallbackKey && unavailable
      ? await runOpenAiVision(body.payload, fallbackKey)
      : geminiResponse;
    return analysisResponse(response);
  },
};
