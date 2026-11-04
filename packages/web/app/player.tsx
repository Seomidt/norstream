"use client";
import { useEffect, useRef, useState } from "react";
export function Player({
  play,
  onClose,
  onProgress,
}: {
  play: { url: string; title: string; kind: string; resume?: number };
  onClose: () => void;
  onProgress: (position: number, duration: number) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const progress = useRef(onProgress);
  const resumeAt = useRef(play.resume ?? 0);
  progress.current = onProgress;
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(true);
  const [pausedForBackground, setPausedForBackground] = useState(false);
  useEffect(() => {
    const video = ref.current!;
    let last = 0;
    const save = () => progress.current(video.currentTime, video.duration);
    const update = () => {
      if (Date.now() - last > 5000) {
        last = Date.now();
        save();
      }
    };
    const metadata = () => {
      if (resumeAt.current && Number.isFinite(video.duration))
        video.currentTime = Math.min(
          resumeAt.current,
          Math.max(0, video.duration - 1),
        );
    };
    const failed = () => {
      setWaiting(false);
      setError(
        "Streamen kunne ikke afspilles. Udbyderens format er muligvis ikke understøttet på iPhone. Prøv igen eller vælg en anden titel.",
      );
    };
    const visibility = () => {
      if (document.hidden) {
        resumeAt.current = video.currentTime;
        save();
        video.pause();
        video.removeAttribute("src");
        video.load();
        setPausedForBackground(true);
      }
    };
    if (
      play.url.includes("stream.m3u8") &&
      !video.canPlayType("application/vnd.apple.mpegurl")
    ) {
      setError(
        "Denne stream kræver Safari på iPhone eller en browser med HLS-understøttelse.",
      );
      setWaiting(false);
      return;
    }
    video.addEventListener("timeupdate", update);
    video.addEventListener("loadedmetadata", metadata);
    video.addEventListener("error", failed);
    video.addEventListener("pause", save);
    document.addEventListener("visibilitychange", visibility);
    video.src = play.url;
    video.load();
    void video.play().catch(() => setWaiting(false));
    return () => {
      save();
      video.removeEventListener("timeupdate", update);
      video.removeEventListener("loadedmetadata", metadata);
      video.removeEventListener("error", failed);
      video.removeEventListener("pause", save);
      document.removeEventListener("visibilitychange", visibility);
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [play.url, play.resume]);
  return (
    <section
      className="player"
      role="dialog"
      aria-modal="true"
      aria-label={play.title}
    >
      <header>
        <button autoFocus onClick={onClose}>
          ← Tilbage
        </button>
        <strong>{play.title}</strong>
      </header>
      <video
        ref={ref}
        controls
        playsInline
        preload="metadata"
        onPlaying={() => setWaiting(false)}
        onWaiting={() => setWaiting(true)}
        onEnded={() => {
          setWaiting(false);
          progress.current(ref.current!.currentTime, ref.current!.duration);
        }}
      />
      {waiting && !pausedForBackground && <p role="status">Forbinder…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {pausedForBackground && (
        <button
          className="primary"
          onClick={() => {
            const video = ref.current!;
            video.src = play.url;
            video.load();
            void video.play().catch(() => {});
            setPausedForBackground(false);
          }}
        >
          ▶ Fortsæt afspilning
        </button>
      )}
      <p className="hint">
        Tryk på afspilningsknappen, hvis videoen ikke starter automatisk.
      </p>
    </section>
  );
}
