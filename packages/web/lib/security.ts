import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { XtreamCredentials } from "@norstream/core";

export class WebError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export interface Panel {
  id: string;
  name: string;
  origin: string;
}
export interface Session {
  id: string;
  panel: string;
  credentials: XtreamCredentials;
  expires: number;
}
export const COOKIE = "norstream_session";
export const SESSION_SECONDS = 12 * 60 * 60;

export function panels(): Panel[] {
  try {
    const value: unknown = JSON.parse(process.env.NORSTREAM_PANELS ?? "[]");
    if (!Array.isArray(value)) throw new Error();
    return value.map((panel) => {
      if (
        !panel ||
        !/^[a-z0-9-]{1,40}$/.test(panel.id) ||
        typeof panel.name !== "string"
      )
        throw new Error();
      const url = new URL(panel.origin);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
      )
        throw new Error();
      return {
        id: panel.id,
        name: panel.name.slice(0, 80),
        origin: url.origin,
      };
    });
  } catch {
    throw new WebError(
      503,
      "Webversionens udbydere er ikke konfigureret korrekt.",
    );
  }
}
function key(): Buffer {
  const secret = process.env.NORSTREAM_SESSION_KEY ?? "";
  if (!/^[a-f0-9]{64}$/i.test(secret))
    throw new WebError(503, "Webversionen mangler sikker loginopsætning.");
  return Buffer.from(secret, "hex");
}
export function seal(value: unknown, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(purpose));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString(
    "base64url",
  );
}
export function unseal<T>(token: string, purpose: string): T {
  try {
    if (token.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(token))
      throw new Error();
    const bytes = Buffer.from(token, "base64url");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(),
      bytes.subarray(0, 12),
      { authTagLength: 16 },
    );
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString("utf8"),
    ) as T;
  } catch {
    throw new WebError(401, "Log ind igen for at fortsætte.");
  }
}
export function session(request: Request): Session {
  const cookie = request.headers
    .get("cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${COOKIE}=`));
  const value = unseal<Session>(
    cookie?.slice(COOKIE.length + 1) ?? "",
    "session",
  );
  const panel = panels().find((p) => p.id === value.panel);
  if (
    !panel ||
    panel.origin !== value.credentials?.baseUrl ||
    value.expires <= Date.now()
  )
    throw new WebError(401, "Log ind igen for at fortsætte.");
  return value;
}
export function appOrigin(request: Request): string {
  if (
    process.env.NODE_ENV === "production" &&
    !process.env.NORSTREAM_APP_ORIGIN
  )
    throw new WebError(503, "Webadressen er ikke konfigureret.");
  return new URL(process.env.NORSTREAM_APP_ORIGIN ?? request.url).origin;
}
export function sameOrigin(request: Request): void {
  if (request.headers.get("origin") !== appOrigin(request))
    throw new WebError(403, "Åbn handlingen fra NorStream.");
}
export function cookie(value: string, maxAge = SESSION_SECONDS): string {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}
export function mediaToken(url: string, current: Session): string {
  return seal({ url, session: current.id, expires: current.expires }, "media");
}
export function mediaUrl(token: string, current: Session): string {
  const value = unseal<{ url: string; session: string; expires: number }>(
    token,
    "media",
  );
  if (value.session !== current.id || value.expires <= Date.now())
    throw new WebError(401, "Afspilningen er udløbet. Åbn den igen.");
  return value.url;
}
