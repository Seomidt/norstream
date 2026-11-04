import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cookie,
  mediaToken,
  mediaUrl,
  panels,
  sameOrigin,
  seal,
  session,
  unseal,
} from "./security";
import type { Session } from "./security";
const key = "ab".repeat(32);
const current: Session = {
  id: "session-a",
  panel: "demo",
  credentials: {
    baseUrl: "https://panel.example",
    username: "example-user",
    password: "example-password",
  },
  expires: Date.now() + 3600_000,
};
beforeEach(() => {
  vi.stubEnv("NORSTREAM_SESSION_KEY", key);
  vi.stubEnv(
    "NORSTREAM_PANELS",
    JSON.stringify([
      { id: "demo", name: "Testpanel", origin: "https://panel.example" },
    ]),
  );
});
afterEach(() => vi.unstubAllEnvs());
describe("sessioner", () => {
  it("krypterer credentials med separat formaal", () => {
    const token = seal(current, "session");
    expect(token).not.toContain("example-password");
    expect(unseal(token, "session")).toEqual(current);
    expect(() => unseal(token, "media")).toThrow();
  });
  it("afviser aendret token", () => {
    const token = seal(current, "session");
    expect(() => unseal(`${token.slice(0, -8)}AAAAAAAA`, "session")).toThrow();
  });
  it("kraever en gyldig servernoegle", () => {
    vi.stubEnv("NORSTREAM_SESSION_KEY", "short");
    expect(() => seal(current, "session")).toThrow();
  });
  it("laeser kun gyldige ikke udloebne cookies til konfigureret panel", () => {
    const request = new Request("https://web.example/api/session", {
      headers: { cookie: cookie(seal(current, "session")) },
    });
    expect(session(request).id).toBe("session-a");
    expect(() => session(new Request("https://web.example"))).toThrow();
    const expired = { ...current, expires: Date.now() - 1 };
    expect(() =>
      session(
        new Request("https://web.example", {
          headers: { cookie: cookie(seal(expired, "session")) },
        }),
      ),
    ).toThrow();
    vi.stubEnv("NORSTREAM_PANELS", "[]");
    expect(() => session(request)).toThrow();
  });
  it("sikrer cookies paa produktion", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(cookie("test")).toContain("Secure");
    expect(cookie("test")).toContain("HttpOnly; SameSite=Strict");
  });
  it("binder medietokens til en session", () => {
    const token = mediaToken("https://panel.example/live/private", current);
    expect(mediaUrl(token, current)).toContain("/live/private");
    expect(() => mediaUrl(token, { ...current, id: "other" })).toThrow();
  });
  it("afviser tværgaaende login og logout", () => {
    vi.stubEnv("NORSTREAM_APP_ORIGIN", "https://web.example");
    expect(() =>
      sameOrigin(
        new Request("https://internal/api/login", {
          headers: { origin: "https://evil.example" },
        }),
      ),
    ).toThrow();
    expect(() =>
      sameOrigin(
        new Request("https://internal/api/login", {
          headers: { origin: "https://web.example" },
        }),
      ),
    ).not.toThrow();
  });
  it("accepterer kun eksakte panel-origins", () => {
    expect(panels()[0].origin).toBe("https://panel.example");
    vi.stubEnv(
      "NORSTREAM_PANELS",
      JSON.stringify([
        { id: "x", name: "X", origin: "https://user:pass@host.example" },
      ]),
    );
    expect(() => panels()).toThrow();
  });
});
