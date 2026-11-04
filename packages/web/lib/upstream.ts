import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup } from "node:dns";
import { isIP, BlockList } from "node:net";
import { Readable } from "node:stream";
import { panels, WebError } from "./security";

const blocked = new BlockList();
for (const [ip, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(ip, prefix, "ipv4");
export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !blocked.check(address, "ipv4");
  if (isIP(address) === 6)
    return (
      /^[23][0-9a-f]{3}:/i.test(address) && !/^2001:(0*:|db8:)/i.test(address)
    );
  return false;
}
export function allowedUrl(value: string): URL {
  const url = new URL(value);
  const extra = [
    process.env.NORSTREAM_MEDIA_ORIGINS ?? "",
    process.env.NORSTREAM_IMAGE_ORIGINS ?? "https://image.tmdb.org",
  ].join(",");
  const allowed = new Set([
    ...panels().map((p) => p.origin),
    ...extra
      .split(",")
      .filter(Boolean)
      .map((s) => new URL(s.trim()).origin),
  ]);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !allowed.has(url.origin)
  )
    throw new WebError(
      502,
      "Udbyderens streamserver er ikke godkendt i webversionen.",
    );
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !publicAddress(host))
    throw new WebError(502, "Udbyderadressen kan ikke bruges.");
  return url;
}
/** DNS valideres i selve forbindelsen; redirects skal ogsaa vaere godkendt. */
export async function upstream(
  value: string,
  options: { signal?: AbortSignal; range?: string; method?: string } = {},
  redirects = 0,
): Promise<{ response: Response; url: string }> {
  const url = allowedUrl(value);
  const response = await new Promise<Response>((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        method: options.method ?? "GET",
        signal: options.signal,
        headers: {
          "User-Agent": "NorStream-Web/1.0",
          "Accept-Encoding": "identity",
          ...(options.range ? { Range: options.range } : {}),
        },
        lookup(host, _options, callback) {
          lookup(host, { all: true }, (error, addresses) => {
            if (
              error ||
              !addresses.length ||
              addresses.some((a) => !publicAddress(a.address))
            ) {
              callback(new Error("Blocked upstream address"), []);
              return;
            }
            // Node vaelger med autoSelectFamily fra den validerede liste.
            if (_options.all) callback(null, addresses);
            else callback(null, addresses[0].address, addresses[0].family);
          });
        },
      },
      (incoming) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers))
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        const status = incoming.statusCode ?? 502;
        const body =
          options.method === "HEAD" || [204, 205, 304].includes(status)
            ? null
            : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
        if (body === null) incoming.resume();
        resolve(new Response(body, { status, headers }));
      },
    );
    req.setTimeout(30_000, () =>
      req.destroy(new Error("Upstream idle timeout")),
    );
    req.on("error", reject);
    req.end();
  });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    if (redirects >= 4 || !response.headers.get("location"))
      throw new WebError(502, "Udbyderen kunne ikke åbne streamen.");
    return upstream(
      new URL(response.headers.get("location")!, url).href,
      options,
      redirects + 1,
    );
  }
  return { response, url: url.href };
}
export async function boundedBytes(
  response: Response,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit)
        throw new WebError(502, "Udbyderens svar er for stort.");
      chunks.push(chunk.value);
    }
    return new Uint8Array(Buffer.concat(chunks));
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export async function boundedText(
  response: Response,
  limit = 32 * 1024 * 1024,
): Promise<string> {
  return new TextDecoder().decode(await boundedBytes(response, limit));
}
export function rewritePlaylist(
  text: string,
  base: string,
  wrap: (url: string) => string,
): string {
  if (!text.trimStart().startsWith("#EXTM3U"))
    throw new WebError(415, "Udbyderen leverer ikke HLS til denne afspilning.");
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (!line.startsWith("#")) return wrap(new URL(line.trim(), base).href);
      return line.replace(
        /URI="([^"]+)"/g,
        (_match, uri: string) => `URI="${wrap(new URL(uri, base).href)}"`,
      );
    })
    .join("\n");
}
