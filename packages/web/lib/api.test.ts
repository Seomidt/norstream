import { afterEach, beforeEach, expect, it, vi } from "vitest";
const stub = vi.hoisted(() => ({
  requests: [] as { url: string; range?: string }[],
}));
vi.mock("./upstream", async () => {
  const real = await vi.importActual<typeof import("./upstream")>("./upstream");
  return {
    ...real,
    upstream: vi.fn(async (value: string, options: { range?: string } = {}) => {
      stub.requests.push({ url: value, range: options.range });
      const url = new URL(value);
      let body: unknown;
      switch (url.searchParams.get("action")) {
        case "get_live_streams":
          body = [
            {
              stream_id: 1,
              name: "DR1",
              tv_archive: 1,
              tv_archive_duration: 7,
            },
          ];
          break;
        case "get_live_categories":
          body = [{ category_id: "1", category_name: "Danmark" }];
          break;
        case "get_simple_data_table":
          body = {
            epg_listings: [
              {
                title: "Tm9yU3RyZWFt",
                start_timestamp: Math.floor((Date.now() - 3600_000) / 1000),
                stop_timestamp: Math.floor((Date.now() - 1800_000) / 1000),
              },
            ],
          };
          break;
        default:
          body = {
            user_info: { auth: 1 },
            server_info: {
              time_now: "2026-11-04 13:00:00",
              timestamp_now: 1793793600,
              timezone: "Europe/Copenhagen",
            },
          };
      }
      if (url.pathname.endsWith("player_api.php"))
        return { response: Response.json(body), url: value };
      if (url.pathname.endsWith("m3u8"))
        return {
          response: new Response(
            '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\nsegment.ts\n',
            { headers: { "Content-Type": "application/vnd.apple.mpegurl" } },
          ),
          url: value,
        };
      return {
        response: new Response(new Uint8Array([1, 2, 3]), {
          status: options.range ? 206 : 200,
          headers: {
            "Content-Type": "video/mp4",
            "Content-Length": "3",
            "Accept-Ranges": "bytes",
            ...(options.range ? { "Content-Range": "bytes 0-2/3" } : {}),
          },
        }),
        url: value,
      };
    }),
  };
});
import { GET, POST } from "../app/api/[...path]/route";
import { cookie, mediaToken, seal } from "./security";
import type { Session } from "./security";
const current: Session = {
  id: "test",
  panel: "demo",
  credentials: {
    baseUrl: "https://panel.example",
    username: "private-user",
    password: "private-pass",
  },
  expires: Date.now() + 3600_000,
};
function req(
  path: string,
  body?: unknown,
  authenticated = true,
  extra: Record<string, string> = {},
) {
  return new Request(`https://web.example/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin: "https://web.example",
      ...(authenticated ? { cookie: cookie(seal(current, "session")) } : {}),
      ...extra,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
beforeEach(() => {
  stub.requests.length = 0;
  vi.stubEnv("NORSTREAM_SESSION_KEY", "ab".repeat(32));
  vi.stubEnv("NORSTREAM_APP_ORIGIN", "https://web.example");
  vi.stubEnv(
    "NORSTREAM_PANELS",
    JSON.stringify([
      { id: "demo", name: "Demo", origin: "https://panel.example" },
    ]),
  );
});
afterEach(() => vi.unstubAllEnvs());
it("logger ind uden at returnere credentials og udlogger med cookie-sletning", async () => {
  const response = await POST(
    req(
      "login",
      { panel: "demo", username: "private-user", password: "private-pass" },
      false,
    ),
  );
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('{"ok":true}');
  expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  const logout = await POST(req("logout", {}));
  expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
});
it("afviser login fra anden origin", async () => {
  expect(
    (await POST(req("login", {}, false, { origin: "https://evil.example" })))
      .status,
  ).toBe(403);
});
it("beskytter katalog, EPG og afspilning", async () => {
  for (const path of [
    "catalog?kind=live",
    "epg?id=1",
    "media/resource?token=invalid",
  ])
    expect((await GET(req(path, undefined, false))).status).toBe(401);
});
it("genbruger core til kanaler og EPG med datoer", async () => {
  const response = await GET(req("catalog?kind=live"));
  const body = await response.json();
  expect(body.items[0].name).toBe("DR1");
  expect(body.categories[0].name).toBe("Danmark");
  const epg = await GET(req("epg?id=1"));
  const list = await epg.json();
  expect(list.programmes[0].title).toBe("NorStream");
  expect(list.programmes[0].start).toMatch(/Z$/);
  expect(epg.headers.get("cache-control")).toBe("private, no-store");
});
it("afviser ukendt udbyder og ugyldigt stream-id", async () => {
  expect(
    (
      await POST(
        req("login", { panel: "evil", username: "x", password: "y" }, false),
      )
    ).status,
  ).toBe(400);
  expect((await GET(req("epg?id=../../etc"))).status).toBe(400);
});
it("skjuler streamadressen og omskriver HLS inkl. noegler", async () => {
  const response = await POST(req("play", { kind: "live", id: "1" }));
  const body = await response.json();
  expect(body.url).toMatch(/^\/api\/media\/stream.m3u8\?token=/);
  expect(body.url).not.toContain("private-pass");
  const media = await GET(req(body.url.replace("/api/", "")));
  const text = await media.text();
  expect(text).toContain("/api/media/resource?token=");
  expect(text).not.toContain("panel.example");
  expect(text).not.toContain("private-pass");
});
it("videresender Range og 206 til filmsøgning", async () => {
  const token = mediaToken(
    "https://panel.example/movie/user/pass/1.mp4",
    current,
  );
  const response = await GET(
    req(`media/resource?token=${token}`, undefined, true, {
      range: "bytes=0-2",
    }),
  );
  expect(response.status).toBe(206);
  expect(response.headers.get("content-range")).toBe("bytes 0-2/3");
  expect(stub.requests[0].range).toBe("bytes=0-2");
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3]);
});
it("afviser arkiv af en udsendelse som stadig sendes", async () => {
  const response = await POST(
    req("play", {
      kind: "archive",
      id: "1",
      start: new Date().toISOString(),
      stop: new Date(Date.now() + 60000).toISOString(),
    }),
  );
  expect(response.status).toBe(400);
});
it("udsteder kontospecifik lokal identitet uden credentials", async () => {
  const response = await GET(req("session"));
  const text = await response.text();
  expect(JSON.parse(text).account).toMatch(/^[a-f0-9]{24}$/);
  expect(text).not.toContain("private-user");
  expect(text).not.toContain("private-pass");
});
