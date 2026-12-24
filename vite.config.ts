import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { readFileSync } from 'node:fs';

const buildId = String(Date.now());

// Local-only server endpoint. The credential is never included in the browser bundle.
function localImageProxy(): Plugin {
  return {
    name: 'local-image-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/image-gen', async (req, res) => {
        const reply = (status: number, body: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}`) {
          reply(403, { error: 'Origin không được phép.' });
          return;
        }
        if (req.method !== 'POST') {
          reply(405, { error: 'Method Not Allowed' });
          return;
        }
        let key = '';
        try {
          const vars = readFileSync(new URL('./cloudflare-worker/.dev.vars', import.meta.url), 'utf8');
          key = vars.match(/^XAH_API_KEY=(.+)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '') || '';
        } catch { /* Report missing configuration without exposing file contents. */ }
        if (!key) {
          reply(503, { error: 'Chưa cấu hình XAH_API_KEY trong cloudflare-worker/.dev.vars.' });
          return;
        }
        try {
          const chunks: Buffer[] = [];
          let bytes = 0;
          for await (const chunk of req) {
            bytes += chunk.length;
            if (bytes > 16384) {
              reply(413, { error: 'Mô tả ảnh quá dài.' });
              return;
            }
            chunks.push(Buffer.from(chunk));
          }
          let input: { prompt?: unknown };
          try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { reply(400, { error: 'JSON không hợp lệ.' }); return; }
          const prompt = typeof input?.prompt === 'string' ? input.prompt.trim().slice(0, 1200) : '';
          if (!prompt) { reply(400, { error: 'Thiếu mô tả ảnh.' }); return; }
          const upstream = await fetch('https://api.xah.io/v1/images/generations', {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'wowztools/nano-banana-pro', prompt, n: 1, size: '1024x1024' }),
            signal: AbortSignal.timeout(170000),
          });
          if (!upstream.ok) {
            reply(upstream.status, { error: `XAH trả lỗi HTTP ${upstream.status}. Kiểm tra key, số dư và quyền sử dụng model.` });
            return;
          }
          const result = await upstream.json() as { data?: Array<{ url?: string; b64_json?: string }> };
          const first = result.data?.[0];
          if (!first?.url && !first?.b64_json) {
            reply(502, { error: 'XAH không trả về dữ liệu ảnh.' });
            return;
          }
          reply(200, { data: [{ url: first.url, b64_json: first.b64_json }] });
        } catch {
          reply(502, { error: 'Không kết nối được XAH hoặc yêu cầu tạo ảnh đã quá thời gian.' });
        }
      });
    },
  };
}

function versionJsonPlugin(): Plugin {
  return {
    name: 'version-json-plugin',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: buildId }),
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  base: process.env.GITHUB_ACTIONS ? '/Image-preset/' : '/',
  plugins: [react(), versionJsonPlugin(), localImageProxy()],
  define: {
    __APP_BUILD_ID__: JSON.stringify(buildId),
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  server: {
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/api_key/**', '**/.dev.vars*'],
    },
  },
});
