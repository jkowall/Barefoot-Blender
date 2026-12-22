/** Response, cookie, and request-origin helpers for the API. */

/** Headers on every API response. `public/_headers` covers static assets only, not Worker responses. */
export const API_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  // The same as in public/_headers. Browsers ignore it over plain HTTP.
  "strict-transport-security": "max-age=31536000; includeSubDomains; preload",
};

export function json(body: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  const headers = new Headers(API_HEADERS);
  headers.set("content-type", "application/json; charset=utf-8");
  for (const [name, value] of new Headers(extraHeaders)) headers.append(name, value);
  return new Response(JSON.stringify(body), { status, headers });
}

export function error(status: number, code: string, extraHeaders: HeadersInit = {}): Response {
  return json({ error: code }, status, extraHeaders);
}

/** A small page of the Worker's own. `body` is markup, so nothing from a request may go into it unescaped. */
export function page(title: string, body: string, status = 200): Response {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-content: center; gap: 24px; padding: 24px; box-sizing: border-box; font: 18px/1.5 system-ui, sans-serif; text-align: center; background: Canvas; color: CanvasText; }
h1 { margin: 0; font-size: 24px; }
p { margin: 0; }
a { display: block; padding: 16px 24px; border: 2px solid; border-radius: 12px; color: inherit; font-weight: 600; text-decoration: none; }
</style>
</head>
<body>
<h1>Barefoot Blender</h1>
${body}
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      ...API_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

/** A 303 redirect back into the app, carrying any cookies to set. */
export function redirect(location: string, cookies: readonly string[] = []): Response {
  const headers = new Headers(API_HEADERS);
  headers.set("location", location);
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return null;
}

/**
 * The Authorization header's bearer token, or null with no such header. A header that is not a bearer
 * token reads as an empty one, so it never falls back to the cookie. Browsers never add this header by
 * themselves, and another site cannot, because this API answers no CORS preflight.
 */
export function readBearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  return header === null ? null : (/^Bearer (\S+)$/i.exec(header)?.[1] ?? "");
}

export interface CookieOptions {
  readonly maxAgeSeconds: number;
  readonly sameSite: "Lax" | "None";
}

/**
 * A `__Host-` cookie: Secure, HttpOnly, Path=/, and no Domain, so it cannot be set or read by a
 * sibling subdomain.
 */
export function hostCookie(name: string, value: string, options: CookieOptions): string {
  return `${name}=${value}; Max-Age=${options.maxAgeSeconds}; Path=/; Secure; HttpOnly; SameSite=${options.sameSite}`;
}

/**
 * Cross-site request forgery guard for cookie-authenticated writes: the browser's Origin header must
 * be the app's own origin. SameSite=Lax on the session cookie is the first line; this is the second.
 */
export function isSameOrigin(request: Request, appOrigin: string): boolean {
  return request.headers.get("origin") === appOrigin;
}

/**
 * Reads a body as text, counting bytes as they stream in and cancelling the stream as soon as the
 * count passes `maxBytes`. Null when the body is too large or not valid UTF-8.
 */
export async function readLimitedText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > maxBytes) return null;
  if (request.body === null) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Reads a JSON body of at most `maxBytes`; null when it is missing, too large, or not JSON. */
export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const text = await readLimitedText(request, maxBytes);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
