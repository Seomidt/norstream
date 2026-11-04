"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Category,
  Channel,
  Episode,
  VodDetails,
  VodItem,
} from "@norstream/core";
import { Player } from "./player";

type Kind = "live" | "movie" | "series";
type Item = (Channel | VodItem) & { name: string };
type Programme = {
  channelId: string;
  title: string;
  description: string | null;
  start: string;
  stop: string;
};
type Catalog = { items: Item[]; categories: Category[] };
type Play = {
  kind: "live" | "movie" | "episode" | "archive";
  id: string;
  title: string;
  extension?: string | null;
  start?: string;
  stop?: string;
  resume?: number;
};
type History = {
  play: Play;
  position: number;
  duration: number;
  updated: number;
};
async function api<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const result = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
    signal,
    cache: "no-store",
  });
  const value = await result.json();
  if (!result.ok) throw new Error(value.error ?? "Handlingen mislykkedes.");
  return value as T;
}
const time = (date: string) =>
  new Date(date).toLocaleTimeString("da-DK", {
    hour: "2-digit",
    minute: "2-digit",
  });
function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Privat browsing eller fyldt lager maa ikke stoppe appen. */
  }
}
export default function Home() {
  const [account, setAccount] = useState<string | null>(null);
  const [panel, setPanel] = useState("");
  const [boot, setBoot] = useState(true);
  const [providers, setProviders] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<Kind>("live");
  const [catalogs, setCatalogs] = useState<Partial<Record<Kind, Catalog>>>({});
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [history, setHistory] = useState<History[]>([]);
  const [limit, setLimit] = useState(72);
  const [selected, setSelected] = useState<Item | null>(null);
  const [details, setDetails] = useState<{
    details: VodDetails;
    episodes: Episode[];
  } | null>(null);
  const [programmes, setProgrammes] = useState<Programme[]>([]);
  const [day, setDay] = useState("");
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [play, setPlay] = useState<(Play & { url: string }) | null>(null);
  const playAttempt = useRef(0);
  const [now, setNow] = useState(Date.now());
  const [refresh, setRefresh] = useState(0);
  const more = useRef<HTMLDivElement>(null);
  const cache = useRef(new Map<Kind, Catalog>());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    const active = () => setNow(Date.now());
    document.addEventListener("visibilitychange", active);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", active);
    };
  }, []);
  async function loadSession() {
    const current = await api<{ account: string; panel: string }>("session");
    setAccount(current.account);
    setPanel(current.panel);
    setFavorites(read(`norstream:${current.account}:favorites`, []));
    setHistory(read(`norstream:${current.account}:history`, []));
  }
  useEffect(() => {
    Promise.all([
      api<{ panels: typeof providers }>("config").then((v) =>
        setProviders(v.panels),
      ),
      loadSession().catch(() => {}),
    ])
      .catch((e) => setError(e.message))
      .finally(() => setBoot(false));
  }, []);
  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    setError("");
    if (cache.current.has(kind)) {
      setBusy(false);
      return;
    }
    setBusy(true);
    api<Catalog>(`catalog?kind=${kind}`, undefined, controller.signal)
      .then((value) => {
        cache.current.set(kind, value);
        setCatalogs((previous) => ({ ...previous, [kind]: value }));
      })
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [account, kind, refresh]);
  useEffect(() => {
    setLimit(72);
  }, [query, category, onlyFavorites, kind]);
  const catalog = catalogs[kind];
  const key = (item: Item) => `${kind}:${item.id}`;
  const filtered = useMemo(
    () =>
      catalog?.items.filter(
        (item) =>
          (!category || item.categoryId === category) &&
          (!onlyFavorites || favorites.includes(`${kind}:${item.id}`)) &&
          item.name
            .toLocaleLowerCase("da")
            .includes(query.toLocaleLowerCase("da")),
      ) ?? [],
    [catalog, query, category, onlyFavorites, favorites, kind],
  );
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting))
          setLimit((value) => Math.min(value + 72, filtered.length));
      },
      { rootMargin: "500px" },
    );
    if (more.current) observer.observe(more.current);
    return () => observer.disconnect();
  }, [filtered.length, limit]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setLoadingDetail(true);
    setDetails(null);
    setProgrammes([]);
    setError("");
    const promise =
      kind === "live"
        ? api<{ programmes: Programme[] }>(
            `epg?id=${selected.id}`,
            undefined,
            controller.signal,
          ).then((v) => {
            setProgrammes(v.programmes);
            setDay(new Date().toLocaleDateString("en-CA"));
          })
        : api<{ details: VodDetails; episodes: Episode[] }>(
            `details?kind=${kind}&id=${selected.id}`,
            undefined,
            controller.signal,
          ).then(setDetails);
    promise
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingDetail(false);
      });
    return () => controller.abort();
  }, [selected, kind]);
  useEffect(() => {
    const back = () => {
      ++playAttempt.current;
      setPlay(null);
      setSelected(null);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  useEffect(() => {
    if (!selected && !play) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        ++playAttempt.current;
        if (play) setPlay(null);
        else setSelected(null);
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = document.querySelector(play ? ".player" : ".sheet");
      const targets = dialog?.querySelectorAll<HTMLElement>(
        "button:not(:disabled),input,select,video[controls]",
      );
      if (!targets?.length) return;
      const first = targets[0],
        last = targets[targets.length - 1];
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          !dialog?.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !dialog?.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keyboard);
      previous?.focus();
    };
  }, [!!selected, !!play]);
  async function start(value: Play) {
    const attempt = ++playAttempt.current;
    setPlay(null);
    setError("");
    setBusy(true);
    try {
      const result = await api<{ url: string }>("play", value);
      if (attempt !== playAttempt.current) return;
      setPlay({ ...value, url: result.url });
    } catch (e) {
      if (attempt === playAttempt.current) setError((e as Error).message);
    } finally {
      if (attempt === playAttempt.current) setBusy(false);
    }
  }
  function toggle(item: Item) {
    const itemKey = key(item);
    const next = favorites.includes(itemKey)
      ? favorites.filter((v) => v !== itemKey)
      : [...favorites, itemKey];
    setFavorites(next);
    write(`norstream:${account}:favorites`, next);
  }
  function remember(position: number, duration: number) {
    if (!play || !["movie", "episode"].includes(play.kind) || position < 5)
      return;
    const entry: History = {
      play: {
        kind: play.kind,
        id: play.id,
        title: play.title,
        extension: play.extension,
      },
      position,
      duration: Number.isFinite(duration) ? duration : 0,
      updated: Date.now(),
    };
    setHistory((previous) => {
      const remaining = previous.filter(
        (v) => !(v.play.kind === play.kind && v.play.id === play.id),
      );
      const next =
        duration > 0 && position >= duration - 10
          ? remaining
          : [entry, ...remaining].slice(0, 50);
      write(`norstream:${account}:history`, next);
      return next;
    });
  }
  if (boot)
    return (
      <main className="welcome">
        <div className="brand">
          N<span>NorStream</span>
        </div>
        <p role="status">Åbner NorStream…</p>
      </main>
    );
  if (!account)
    return (
      <main className="welcome">
        <div className="brand">
          N<span>NorStream</span>
        </div>
        <p className="eyebrow">DIT TV. HVOR DU ER.</p>
        <h1>
          Tag underholdningen
          <br />
          med dig.
        </h1>
        <p className="muted">
          Log ind med din TV-udbyder for at se live-TV, film og serier.
        </p>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            setBusy(true);
            setError("");
            try {
              await api("login", Object.fromEntries(form));
              await loadSession();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Udbyder
            <select name="panel" required>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Brugernavn
            <input
              name="username"
              autoComplete="username"
              required
              maxLength={256}
            />
          </label>
          <label>
            Kodeord
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={256}
            />
          </label>
          <button className="primary" disabled={busy || !providers.length}>
            {busy ? "Logger ind…" : "Log ind →"}
          </button>
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!providers.length && (
          <p className="notice">
            Webversionen mangler tilslutning til din udbyder.
          </p>
        )}
        <p className="hint">
          På iPhone: Åbn i Safari → Del → Føj til hjemmeskærm.
        </p>
      </main>
    );
  return (
    <main className="app">
      <header>
        <div className="brand">
          N<span>NorStream</span>
        </div>
        <button
          aria-label="Log ud"
          onClick={async () => {
            ++playAttempt.current;
            setPlay(null);
            try {
              await api("logout", {});
              setAccount(null);
              setCatalogs({});
              cache.current.clear();
              setSelected(null);
              setFavorites([]);
              setHistory([]);
              setError("");
              setQuery("");
              setCategory("");
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          Log ud
        </button>
      </header>
      <section className="intro">
        <p className="eyebrow">{panel}</p>
        <h1>Hvad vil du se?</h1>
        <p className="muted">Dine kanaler og historier, samlet ét sted.</p>
      </section>
      <nav aria-label="Indhold">
        {(
          [
            ["live", "Live-TV"],
            ["movie", "Film"],
            ["series", "Serier"],
          ] as const
        ).map(([value, title]) => (
          <button
            key={value}
            className={kind === value ? "active" : ""}
            onClick={() => {
              setKind(value);
              setCategory("");
              setSelected(null);
              setError("");
            }}
          >
            {title}
          </button>
        ))}
      </nav>
      {history.length > 0 && (
        <section className="continue">
          <h2>Se videre</h2>
          <div className="horizontal">
            {history.map((entry) => (
              <article key={`${entry.play.kind}:${entry.play.id}`}>
                <button
                  onClick={() =>
                    void start({ ...entry.play, resume: entry.position })
                  }
                >
                  <strong>{entry.play.title}</strong>
                  <span>
                    {Math.floor(entry.position / 60)} min set · Fortsæt ▶
                  </span>
                </button>
                <button
                  className="remove"
                  aria-label={`Fjern ${entry.play.title} fra Se videre`}
                  onClick={() => {
                    const next = history.filter((v) => v !== entry);
                    setHistory(next);
                    write(`norstream:${account}:history`, next);
                  }}
                >
                  ×
                </button>
              </article>
            ))}
          </div>
        </section>
      )}
      <section className="filters">
        <input
          aria-label="Søg"
          placeholder={
            kind === "live" ? "Søg efter en kanal…" : "Søg efter en titel…"
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div>
          <select
            aria-label="Kategori"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">Alle kategorier</option>
            {catalog?.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            className={onlyFavorites ? "active" : ""}
            aria-pressed={onlyFavorites}
            onClick={() => setOnlyFavorites((v) => !v)}
          >
            ★ Favoritter
          </button>
          <button
            aria-label="Opdatér katalog"
            onClick={() => {
              cache.current.delete(kind);
              setRefresh((v) => v + 1);
            }}
          >
            ↻
          </button>
        </div>
      </section>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="muted">
          Henter {kind === "live" ? "kanaler" : "katalog"}…
        </p>
      )}
      <p className="count">
        {filtered.length.toLocaleString("da-DK")}{" "}
        {kind === "live" ? "kanaler" : "titler"}
      </p>
      <section
        className={kind === "live" ? "channels" : "posters"}
        aria-label="Katalog"
      >
        {filtered.slice(0, limit).map((item) => {
          const src = "logoUrl" in item ? item.logoUrl : item.posterUrl;
          return (
            <article key={item.id}>
              <button
                className="card"
                onClick={() => {
                  window.history.pushState(null, "");
                  setSelected(item);
                }}
              >
                {src ? (
                  <img
                    loading="lazy"
                    src={src}
                    alt=""
                    onError={(e) => {
                      e.currentTarget.style.visibility = "hidden";
                    }}
                  />
                ) : (
                  <div className="placeholder">{item.name.slice(0, 1)}</div>
                )}
                <strong>{item.name}</strong>
                {"year" in item && (
                  <span>
                    {item.year ?? ""}
                    {item.rating ? ` · ★ ${item.rating}` : ""}
                  </span>
                )}
              </button>
              <button
                className="favorite"
                aria-label={`${favorites.includes(key(item)) ? "Fjern" : "Tilføj"} ${item.name} som favorit`}
                aria-pressed={favorites.includes(key(item))}
                onClick={() => toggle(item)}
              >
                {favorites.includes(key(item)) ? "★" : "☆"}
              </button>
            </article>
          );
        })}
      </section>
      <div ref={more} className="loadmore">
        {limit < filtered.length && (
          <button onClick={() => setLimit((v) => v + 72)}>Vis flere</button>
        )}
      </div>
      {!busy && catalog && !filtered.length && (
        <p className="notice">
          Ingen resultater. Prøv en anden søgning eller kategori.
        </p>
      )}
      {selected && (
        <div className="sheet-backdrop">
          <section
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label={selected.name}
          >
            <button
              className="close"
              aria-label="Luk detaljer"
              autoFocus
              onClick={() => setSelected(null)}
            >
              ×
            </button>
            <p className="eyebrow">
              {kind === "live"
                ? "LIVE-TV"
                : kind === "movie"
                  ? "FILM"
                  : "SERIE"}
            </p>
            <h2>{selected.name}</h2>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            {kind === "live" ? (
              <>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void start({
                      kind: "live",
                      id: selected.id,
                      title: selected.name,
                    })
                  }
                >
                  ▶ Se live
                </button>
                <h3>Programoversigt</h3>
                <div className="days">
                  {Array.from(
                    {
                      length:
                        ("archiveDays" in selected
                          ? Math.min(selected.archiveDays, 7)
                          : 0) + 2,
                    },
                    (_, i) => {
                      const date = new Date(now);
                      date.setDate(date.getDate() - i + 1);
                      const value = date.toLocaleDateString("en-CA");
                      return (
                        <button
                          key={value}
                          className={day === value ? "active" : ""}
                          onClick={() => setDay(value)}
                        >
                          {i === 1 ? "I dag " : ""}
                          {date.toLocaleDateString("da-DK", {
                            weekday: "short",
                            day: "numeric",
                            month: "numeric",
                          })}
                        </button>
                      );
                    },
                  )}
                </div>
                {programmes
                  .filter(
                    (p) =>
                      new Date(p.start).toLocaleDateString("en-CA") === day,
                  )
                  .map((p) => (
                    <article className="programme" key={`${p.start}:${p.stop}`}>
                      <time>
                        {time(p.start)}–{time(p.stop)}
                      </time>
                      <strong>{p.title}</strong>
                      {new Date(p.start).getTime() <= now &&
                      new Date(p.stop).getTime() > now ? (
                        <span className="onair">Sendes nu</span>
                      ) : "hasArchive" in selected &&
                        selected.hasArchive &&
                        now >=
                          Math.ceil(new Date(p.stop).getTime() / 60_000) *
                            60_000 +
                            120_000 &&
                        new Date(p.start).getTime() >=
                          now - selected.archiveDays * 86400_000 ? (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void start({
                              kind: "archive",
                              id: selected.id,
                              title: p.title,
                              start: p.start,
                              stop: p.stop,
                            })
                          }
                        >
                          ◷ Start forfra
                        </button>
                      ) : null}
                    </article>
                  ))}
                {!loadingDetail &&
                  !programmes.some(
                    (p) =>
                      new Date(p.start).toLocaleDateString("en-CA") === day,
                  ) && (
                    <p className="muted">
                      Udbyderen har ingen programoversigt for denne dato.
                    </p>
                  )}
              </>
            ) : (
              <>
                <p className="muted">{details?.details.genre}</p>
                <p>{details?.details.plot}</p>
                {kind === "movie" ? (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void start({
                        kind: "movie",
                        id: selected.id,
                        title: selected.name,
                        extension:
                          "containerExtension" in selected
                            ? selected.containerExtension
                            : null,
                      })
                    }
                  >
                    ▶ Afspil fra begyndelsen
                  </button>
                ) : (
                  details?.episodes.map((episode) => (
                    <button
                      className="episode"
                      key={episode.id}
                      disabled={busy}
                      onClick={() =>
                        void start({
                          kind: "episode",
                          id: episode.id,
                          title: `${selected.name} · ${episode.title}`,
                          extension: episode.containerExtension,
                        })
                      }
                    >
                      <span>
                        S{episode.season} · A{episode.episode}
                      </span>
                      <strong>{episode.title}</strong>
                      <span>▶</span>
                    </button>
                  ))
                )}
              </>
            )}
            {loadingDetail && <p role="status">Henter oplysninger…</p>}
          </section>
        </div>
      )}
      {play && (
        <Player
          key={play.url}
          play={play}
          onClose={() => {
            ++playAttempt.current;
            setPlay(null);
          }}
          onProgress={remember}
        />
      )}
      <footer>
        NorStream Web · Safari på iPhone · Favoritter og Se videre gemmes på
        denne enhed.
      </footer>
    </main>
  );
}
