import { type NextRequest, NextResponse } from "next/server";
import {
  BUYER_SESSION_MAX_AGE_SECONDS,
  buyerSessionCookieName,
  issueBuyerSession,
  readBuyerSession,
} from "@/modules/ticketing/domain/buyer-session";

/**
 * CSP com nonce por pedido (scripts). Estilos: 'unsafe-inline' é necessário para atributos
 * `style` do React (ex.: barras de progresso); scripts continuam estritamente controlados.
 * Ver docs/decisions/0005-seguranca-http-csp.md.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const isDev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // Caminho pedido, para layouts que precisam de redirecionar e voltar (ex.: /admin/confirmar).
  requestHeaders.set("x-pathname", request.nextUrl.pathname);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  if (!isDev) {
    response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  }
  if (request.nextUrl.pathname.startsWith("/e/")) ensureBuyerSession(request, response);
  return response;
}

/** Sessão de compra anónima para os limites por browser (ADR-0023). Sem segredo configurado, não é emitida. */
function ensureBuyerSession(request: NextRequest, response: NextResponse) {
  const secret = process.env.ORDER_ACCESS_SECRET;
  const name = buyerSessionCookieName();
  if (!secret || readBuyerSession(secret, request.cookies.get(name)?.value)) return;
  response.cookies.set(name, issueBuyerSession(secret), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: BUYER_SESSION_MAX_AGE_SECONDS,
  });
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
