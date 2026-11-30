const RELOAD_GUARD_KEY = 'studio_mau_reloaded_version';
const CHECK_THROTTLE_MS = 30_000;

let lastCheckAt = 0;

async function checkAndReloadIfOutdated(): Promise<void> {
  if (!import.meta.env.PROD) return;

  const now = Date.now();
  if (now - lastCheckAt < CHECK_THROTTLE_MS) return;
  lastCheckAt = now;

  try {
    const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
    const res = await fetch(`${base}version.json?t=${now}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) return;
    const data = await res.json();
    const serverVersion = typeof data?.version === 'string' ? data.version : '';
    if (!serverVersion || serverVersion === __APP_BUILD_ID__) return;

    // Chống lặp reload vô hạn nếu CDN chưa đồng bộ kịp
    try {
      if (sessionStorage.getItem(RELOAD_GUARD_KEY) === serverVersion) return;
      sessionStorage.setItem(RELOAD_GUARD_KEY, serverVersion);
    } catch {
      // ignore sessionStorage errors
    }

    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    }

    window.location.reload();
  } catch {
    // ignore offline/network errors
  }
}

/**
 * Tự động kiểm tra phiên bản mới trên server khi mở app hoặc quay lại tab,
 * dọn CacheStorage và reload sang bản mới (giữ nguyên localStorage của người dùng).
 */
export function startAutoVersionCheck(): () => void {
  if (!import.meta.env.PROD) return () => {};

  void checkAndReloadIfOutdated();

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void checkAndReloadIfOutdated();
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
