/*
 * Service worker do terminal de check-in offline (ADR-0009, ADR-0013).
 * Registado apenas quando um terminal prepara o modo offline, com âmbito /app/checkin
 * (sessão pessoal) ou /portaria (terminal partilhado). Cada registo guarda a sua página.
 *  - Navegações na página do âmbito: rede primeiro (timeout curto), cópia em cache como recurso.
 *  - /_next/static/*: cache primeiro (ficheiros imutáveis com hash no nome).
 *  - Nunca guarda respostas de /api nem de outras origens.
 */
const VERSION = "vn-portaria-v1";
const PAGE_CACHE = `${VERSION}-pages`;
const STATIC_CACHE = `${VERSION}-static`;
// "/app/checkin" ou "/portaria", conforme o âmbito com que foi registado.
const PAGE_KEY = new URL(self.registration.scope).pathname.replace(/\/$/, "") || "/app/checkin";
const NAV_TIMEOUT_MS = 4000;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("vn-portaria-") && !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

function isStatic(url) {
  return url.origin === self.location.origin && url.pathname.startsWith("/_next/static/");
}

function isTerminalPage(url) {
  return url.origin === self.location.origin && (url.pathname === PAGE_KEY || url.pathname === `${PAGE_KEY}/`);
}

async function networkFirstPage(request) {
  const cache = await caches.open(PAGE_CACHE);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NAV_TIMEOUT_MS);
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    // Só se guarda a página do terminal renderizada com sucesso (não redirects para login).
    if (response.ok && !response.redirected && response.type === "basic") {
      await cache.put(PAGE_KEY, response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(PAGE_KEY);
    if (cached) return cached;
    return new Response(
      "<!doctype html><meta charset=utf-8><title>Sem ligação</title><p>Sem ligação e sem terminal offline guardado neste dispositivo.</p>",
      { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
}

async function cacheFirstStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") await cache.put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate" && isTerminalPage(url)) {
    event.respondWith(networkFirstPage(request));
  } else if (isStatic(url)) {
    event.respondWith(cacheFirstStatic(request));
  }
});

// O terminal envia a lista de ficheiros já carregados (antes de o SW controlar a página).
self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "cache-assets" || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      for (const raw of data.urls.slice(0, 300)) {
        try {
          const url = new URL(raw, self.location.origin);
          if (!isStatic(url) || (await cache.match(url.href))) continue;
          const response = await fetch(url.href);
          if (response.ok) await cache.put(url.href, response);
        } catch {
          /* ficheiro indisponível: será guardado no próximo carregamento */
        }
      }
      const page = await caches.open(PAGE_CACHE);
      if (!(await page.match(PAGE_KEY))) {
        try {
          const response = await fetch(PAGE_KEY, { credentials: "same-origin" });
          if (response.ok && !response.redirected) await page.put(PAGE_KEY, response);
        } catch {
          /* sem rede: tenta no próximo carregamento */
        }
      }
    })(),
  );
});
