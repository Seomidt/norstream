import { createHmac, randomUUID } from "node:crypto";
import {
  XtreamClient,
  buildLiveUrl,
  buildMovieUrl,
  buildEpisodeUrl,
  buildTimeshiftUrl,
  panelOffsetForDate,
} from "@norstream/core";
import type { Channel, VodItem } from "@norstream/core";
import {
  COOKIE,
  SESSION_SECONDS,
  WebError,
  appOrigin,
  cookie,
  mediaToken,
  mediaUrl,
  panels,
  sameOrigin,
  seal,
  session,
} from "../../../lib/security";
import type { Session } from "../../../lib/security";
import {
  allowedUrl,
  boundedBytes,
  boundedText,
  rewritePlaylist,
  upstream,
} from "../../../lib/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store", ...headers },
  });
const attempts = new Map<string, { count: number; until: number }>();
function throttle(key: string) {
  const now = Date.now();
  for (const [id, entry] of attempts)
    if (entry.until <= now) attempts.delete(id);
  const entry = attempts.get(key) ?? { count: 0, until: now + 60_000 };
  if (++entry.count > 8 || (!attempts.has(key) && attempts.size >= 2000))
    throw new WebError(429, "Vent et minut før næste loginforsøg.");
  attempts.set(key, entry);
}
function client(current: Session, signal?: AbortSignal) {
  return new XtreamClient(current.credentials, async (url) => {
    const result = await upstream(url, {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(25_000)])
        : AbortSignal.timeout(25_000),
    });
    const text = await boundedText(result.response);
    return {
      ok: result.response.ok,
      status: result.response.status,
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  });
}
function id(value: string | null): string {
  if (!value || !/^\d{1,16}$/.test(value))
    throw new WebError(400, "Vælg en gyldig titel eller kanal.");
  return value;
}
function image(value: string | null, current: Session): string | null {
  if (!value) return null;
  try {
    allowedUrl(value);
    return `/api/image?token=${mediaToken(value, current)}`;
  } catch {
    return null;
  }
}
function channels(items: Channel[], current: Session) {
  return items.map((item) => ({
    ...item,
    logoUrl: image(item.logoUrl, current),
  }));
}
function vod(items: VodItem[], current: Session) {
  return items.map((item) => ({
    ...item,
    posterUrl: image(item.posterUrl, current),
  }));
}
async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\//, "");
  try {
    if (route === "config" && request.method === "GET")
      return json({ panels: panels().map(({ id, name }) => ({ id, name })) });
    if (request.method === "POST") sameOrigin(request);
    if (route === "login" && request.method === "POST") {
      // Reverse proxy boer ogsaa begraense login per klient-IP.
      const body = JSON.parse(
        await boundedText(new Response(request.body), 4096),
      );
      const panel = panels().find((p) => p.id === body.panel);
      if (
        !panel ||
        typeof body.username !== "string" ||
        typeof body.password !== "string" ||
        !body.username ||
        !body.password ||
        body.username.length > 256 ||
        body.password.length > 256
      )
        throw new WebError(400, "Udfyld udbyder, brugernavn og kodeord.");
      const fingerprint = createHmac(
        "sha256",
        process.env.NORSTREAM_SESSION_KEY ?? "",
      )
        .update(`${panel.id}:${body.username}`)
        .digest("hex");
      throttle(fingerprint);
      const current: Session = {
        id: randomUUID(),
        panel: panel.id,
        credentials: {
          baseUrl: panel.origin,
          username: body.username,
          password: body.password,
        },
        expires: Date.now() + SESSION_SECONDS * 1000,
      };
      await client(current, request.signal).authenticate();
      return json({ ok: true }, 200, {
        "Set-Cookie": cookie(seal(current, "session")),
      });
    }
    if (route === "logout" && request.method === "POST")
      return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
    const current = session(request);
    const api = client(current, request.signal);
    if (route === "session" && request.method === "GET") {
      const account = createHmac("sha256", process.env.NORSTREAM_SESSION_KEY!)
        .update(`${current.panel}:${current.credentials.username}`)
        .digest("hex")
        .slice(0, 24);
      return json({
        account,
        panel: panels().find((p) => p.id === current.panel)!.name,
      });
    }
    if (route === "catalog" && request.method === "GET") {
      const kind = url.searchParams.get("kind");
      if (kind === "live") {
        const [items, categories] = await Promise.all([
          api.getLiveStreams(),
          api.getLiveCategories(),
        ]);
        return json({ items: channels(items, current), categories });
      }
      if (kind === "movie") {
        const [items, categories] = await Promise.all([
          api.getVodStreams(),
          api.getVodCategories(),
        ]);
        return json({ items: vod(items, current), categories });
      }
      if (kind === "series") {
        const [items, categories] = await Promise.all([
          api.getSeries(),
          api.getSeriesCategories(),
        ]);
        return json({ items: vod(items, current), categories });
      }
      throw new WebError(400, "Vælg live-TV, film eller serier.");
    }
    if (route === "epg" && request.method === "GET")
      return json({
        programmes: await api.getFullEpg(id(url.searchParams.get("id"))),
      });
    if (route === "details" && request.method === "GET") {
      const itemId = id(url.searchParams.get("id"));
      const kind = url.searchParams.get("kind");
      const result =
        kind === "series"
          ? await api.getSeriesInfo(itemId)
          : kind === "movie"
            ? { details: await api.getVodInfo(itemId), episodes: [] }
            : null;
      if (!result) throw new WebError(400, "Vælg en film eller serie.");
      return json({
        ...result,
        details: {
          ...result.details,
          posterUrl: image(result.details.posterUrl, current),
          backdropUrl: image(result.details.backdropUrl, current),
        },
      });
    }
    if (route === "play" && request.method === "POST") {
      const body = JSON.parse(
        await boundedText(new Response(request.body), 4096),
      );
      const itemId = id(body.id);
      let stream: string;
      if (body.kind === "live")
        stream = buildLiveUrl(current.credentials, itemId, "m3u8");
      else if (body.kind === "movie" || body.kind === "episode") {
        if (!/^[a-z0-9]{2,5}$/.test(body.extension ?? "mp4"))
          throw new WebError(400, "Filformatet er ugyldigt.");
        stream = (body.kind === "movie" ? buildMovieUrl : buildEpisodeUrl)(
          current.credentials,
          itemId,
          body.extension ?? "mp4",
        );
      } else if (body.kind === "archive") {
        const [all, epg, clock] = await Promise.all([
          api.getLiveStreams(),
          api.getFullEpg(itemId),
          api.getPanelClock(),
        ]);
        const channel = all.find((c) => c.id === itemId);
        const programme = epg.find(
          (p) =>
            p.start.toISOString() === body.start &&
            p.stop.toISOString() === body.stop,
        );
        if (
          !channel?.hasArchive ||
          !programme ||
          Date.now() <
            Math.ceil(programme.stop.getTime() / 60_000) * 60_000 + 120_000 ||
          programme.start.getTime() <
            Date.now() - channel.archiveDays * 86400_000
        )
          throw new WebError(
            400,
            "Denne udsendelse er endnu ikke tilgængelig i arkivet.",
          );
        if (!clock)
          throw new WebError(502, "Udbyderens tidszone kunne ikke bekræftes.");
        stream = buildTimeshiftUrl(
          current.credentials,
          itemId,
          programme.start,
          (programme.stop.getTime() - programme.start.getTime()) / 60_000,
          "path",
          panelOffsetForDate(clock, programme.start),
          "m3u8",
        );
      } else throw new WebError(400, "Ukendt afspilning.");
      allowedUrl(stream);
      return json({
        url: `/api/media/stream${body.kind === "live" || body.kind === "archive" ? ".m3u8" : ""}?token=${mediaToken(stream, current)}`,
      });
    }
    if (
      (route === "image" || route.startsWith("media/")) &&
      ["GET", "HEAD"].includes(request.method)
    ) {
      const target = mediaUrl(url.searchParams.get("token") ?? "", current);
      const range = request.headers.get("range");
      if (range && !/^bytes=\d*-\d*$/.test(range))
        throw new WebError(416, "Ugyldigt byte-interval.");
      const { response: remote, url: finalUrl } = await upstream(target, {
        signal: request.signal,
        range: range ?? undefined,
        method: request.method,
      });
      if (!remote.ok) {
        await remote.body?.cancel();
        throw new WebError(
          remote.status === 416 ? 416 : 502,
          "Udbyderen kunne ikke levere afspilningen.",
        );
      }
      const type = remote.headers.get("content-type") ?? "";
      if (route === "image") {
        if (!/^image\/(png|jpeg|webp|gif|avif)(;|$)/i.test(type)) {
          await remote.body?.cancel();
          throw new WebError(415, "Billedet kunne ikke vises.");
        }
        const bytes = await boundedBytes(remote, 4 * 1024 * 1024);
        return new Response(bytes, {
          headers: {
            "Content-Type": type,
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (
        /mpegurl/i.test(type) ||
        new URL(finalUrl).pathname.endsWith(".m3u8")
      ) {
        const text = rewritePlaylist(
          await boundedText(remote, 2 * 1024 * 1024),
          finalUrl,
          (resource) => {
            allowedUrl(resource);
            return `/api/media/resource?token=${mediaToken(resource, current)}`;
          },
        );
        return new Response(text, {
          headers: {
            "Content-Type": "application/vnd.apple.mpegurl",
            "Cache-Control": "private, no-store",
          },
        });
      }
      if (/text\/html|application\/json/i.test(type)) {
        await remote.body?.cancel();
        throw new WebError(
          415,
          "Udbyderen leverer ikke et understøttet videoformat.",
        );
      }
      const headers = new Headers({
        "Cache-Control": "private, no-store",
        "Content-Type": type || "application/octet-stream",
      });
      for (const name of ["content-length", "content-range", "accept-ranges"])
        if (remote.headers.has(name))
          headers.set(name, remote.headers.get(name)!);
      return new Response(remote.body, { status: remote.status, headers });
    }
    return json({ error: "Siden findes ikke." }, 404);
  } catch (error) {
    // Ingen raa fejl fra panelet: de kan indeholde brugernavn og kodeord.
    if (error instanceof WebError)
      return json({ error: error.message }, error.status);
    if (error instanceof SyntaxError)
      return json({ error: "Handlingen kunne ikke læses." }, 400);
    if (error instanceof Error && error.name === "XtreamAuthError")
      return json(
        { error: "Udbyderen afviste brugernavn eller kodeord." },
        401,
      );
    return json({ error: "Udbyderen svarede ikke korrekt. Prøv igen." }, 502);
  }
}
export const GET = handle;
export const HEAD = handle;
export const POST = handle;
