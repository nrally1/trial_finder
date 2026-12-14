/** Response helpers, security headers and request parsing used by every route. */

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Strict-Transport-Security": "max-age=31536000",
};

export function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...extra },
  });
}

export function page(body: string, type: string, cache = "public, max-age=300"): Response {
  return new Response(body, { headers: { "Content-Type": type, "Cache-Control": cache, ...SECURITY_HEADERS } });
}

/** Reads a small JSON body. Callers still check every field, since T only describes the shape we hope for. */
export async function body<T = unknown>(req: Request): Promise<T> {
  if (Number(req.headers.get("Content-Length") ?? 0) > 32_000) throw new HttpError(413, "Request is too large.");
  try { return (await req.json()) as T; } catch { throw new HttpError(400, "Expected a JSON body."); }
}

export function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
