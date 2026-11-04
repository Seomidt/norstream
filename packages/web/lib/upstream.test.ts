import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  allowedUrl,
  boundedText,
  publicAddress,
  rewritePlaylist,
} from "./upstream";
beforeEach(() =>
  vi.stubEnv(
    "NORSTREAM_PANELS",
    JSON.stringify([
      { id: "demo", name: "Demo", origin: "https://panel.example" },
    ]),
  ),
);
afterEach(() => vi.unstubAllEnvs());
it.each([
  "127.0.0.1",
  "10.1.2.3",
  "169.254.169.254",
  "172.16.0.1",
  "192.168.0.1",
  "0.0.0.0",
  "100.64.0.1",
  "::1",
  "::ffff:127.0.0.1",
  "fe80::1",
  "fd00::1",
  "2001:db8::1",
])("afviser intern IP %s", (address) =>
  expect(publicAddress(address)).toBe(false),
);
it.each(["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"])(
  "accepterer offentlig IP %s",
  (address) => expect(publicAddress(address)).toBe(true),
);
it("afviser ukendte hosts, credentials, protokoller og forkert port", () => {
  for (const url of [
    "https://evil.example/x",
    "https://panel.example.evil.example/x",
    "https://panel.example:444/x",
    "file:///etc/passwd",
    "https://x:y@panel.example/x",
  ])
    expect(() => allowedUrl(url)).toThrow();
  expect(allowedUrl("https://panel.example/live/x").hostname).toBe(
    "panel.example",
  );
});
it("omskriver segmenter, noegler, underplaylister og maps uden at vise credentials", () => {
  const input =
    '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXT-X-MAP:URI="init.mp4"\n../user/password/main.m3u8\nsegment.ts\n';
  const urls: string[] = [];
  const result = rewritePlaylist(
    input,
    "https://panel.example/live/master.m3u8",
    (url) => {
      urls.push(url);
      return "/api/media/opaque";
    },
  );
  expect(urls).toEqual([
    "https://panel.example/live/key.bin",
    "https://panel.example/live/init.mp4",
    "https://panel.example/user/password/main.m3u8",
    "https://panel.example/live/segment.ts",
  ]);
  expect(result).not.toContain("password");
  expect(result.match(/\/api\/media\/opaque/g)).toHaveLength(4);
});
it("afviser falsk HLS og begraenser svarstoerrelsen", async () => {
  expect(() =>
    rewritePlaylist("<html>error</html>", "https://panel.example", (x) => x),
  ).toThrow();
  await expect(boundedText(new Response("12345"), 4)).rejects.toThrow();
});
