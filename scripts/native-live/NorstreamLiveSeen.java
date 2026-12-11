package expo.modules.video;

import java.util.HashMap;
import java.util.Map;

/**
 * Norstream v439: live-TS efter et udfald viser ikke det man allerede har set.
 *
 * Et Xtream-panel sender ved hver ny forbindelse sit forbuffer: op til et
 * minut der allerede er sendt. Naar kanalens signal falder ud hos udbyderen,
 * spiller boksen sin buffer ud til panelets kant, og ved genforbindelsen kom
 * det samme minut igen — flere gange, saa laenge signalet var vaek.
 *
 * Hver kanal-adresse husker den hoejeste PTS (90 kHz, 33 bit) som blev lagt
 * i afspillerens koe. Efter et udfald (resume) kasseres samples til og med
 * den PTS, og video starter foerst igen ved et noeglebillede. Kun naar den
 * nye forbindelse aabenlyst ligger paa samme tidslinje lidt bagud (hoejst
 * tre minutter); et panel der har genstartet sin stroem, eller en ny
 * forbindelse der allerede er foran, roeres ikke.
 *
 * Rent Java uden Media3, saa reglerne kan testes uden Android. Ingen adresse
 * forlader klassen; noeglen ligger kun i hukommelsen.
 */
public final class NorstreamLiveSeen {
  /** Saettes af appen paa en live-genforbindelse; fjernes foer forespoergslen sendes. */
  public static final String RESUME_HEADER = "X-Norstream-Live-Resume";
  static final long WRAP = 1L << 33;
  static final long MAX_REPLAY = 180L * 90_000L;
  static final long MAX_AGE_MS = 10L * 60_000L;

  private static final Map<String, long[]> edges = new HashMap<>();
  private static boolean waiting;
  private static double skippedSeconds;

  private NorstreamLiveSeen() {}

  /** Afstand fra b til a paa 33-bit-uret, i intervallet [-2^32, 2^32). */
  static long signed(long a, long b) {
    long m = Math.floorMod(a - b, WRAP);
    return m >= WRAP / 2 ? m - WRAP : m;
  }

  /** Ny kilde i afspilleren: tallene til appen gaelder kun den aktuelle forbindelse. */
  public static synchronized void sourceChanged() {
    waiting = false;
    skippedSeconds = 0;
  }

  /** Sand mens forbindelsen kun har leveret allerede set indhold. */
  public static synchronized boolean waiting() { return waiting; }

  /** Hvor meget allerede set indhold denne forbindelse sprang over. */
  public static synchronized double skippedSeconds() { return skippedSeconds; }

  /** Kun til tests. */
  static synchronized void forgetAll() {
    edges.clear();
    sourceChanged();
  }

  public static Connection open(String key, boolean resume) { return new Connection(key, resume); }

  /** Én forbindelse (én extractor). Media3's eget genforsoeg starter forfra med restart(). */
  public static final class Connection {
    private final String key;
    private boolean resume;
    private boolean decided;
    private long target = -1;
    private boolean videoPassed;
    private boolean audioPassed;

    Connection(String key, boolean resume) {
      this.key = key;
      this.resume = resume;
    }

    /**
     * Media3 genlaeser en live-stroem fra byte 0 efter en netfejl: altid et
     * udfald. Den samme seek(0) kommer ogsaa foer allerfoerste byte; den er
     * ikke et udfald, saa intet aendres foer forbindelsen har leveret samples.
     */
    public void restart() {
      synchronized (NorstreamLiveSeen.class) {
        if (!decided) return;
        decided = false;
        target = -1;
        videoPassed = false;
        audioPassed = false;
        resume = true;
      }
    }

    /** Skal denne sample i afspillerens koe? pts er raa 90 kHz-PTS (kan vaere uden 33-bit-ombrydning). */
    public boolean keep(boolean video, long pts, boolean keyframe, long nowMs) {
      synchronized (NorstreamLiveSeen.class) {
        pts = Math.floorMod(pts, WRAP);
        if (!decided) decide(pts, nowMs);
        if (target >= 0 && !(video ? videoPassed : audioPassed)) {
          if (signed(pts, target) <= 0 || (video && !keyframe)) {
            long[] edge = edges.get(key);
            // Panelet bekraefter at tidslinjen stadig er den samme: kanten forbliver gyldig.
            if (edge != null) edge[1] = nowMs;
            return false;
          }
          if (video) videoPassed = true;
          else audioPassed = true;
          waiting = false;
        }
        long[] edge = edges.get(key);
        if (edge == null) edges.put(key, new long[] {pts, nowMs});
        else {
          if (signed(pts, edge[0]) > 0) edge[0] = pts;
          edge[1] = nowMs;
        }
        return true;
      }
    }

    /** Sprang denne forbindelse allerede vist indhold over? */
    public boolean shifted() {
      synchronized (NorstreamLiveSeen.class) { return target >= 0; }
    }

    /**
     * Afspilningstid for en sample. Uden spring er den uaendret. Med spring
     * starter det nye indhold ved 0 (kanten), for alle spor ens: ellers laa
     * foerste billede et minut inde, og Media3 regnede det tomme minut foran
     * afspilningspositionen for buffer og holdt op med at hente.
     */
    public long presentationUs(long timeUs, long pts) {
      synchronized (NorstreamLiveSeen.class) {
        if (target < 0) return timeUs;
        return signed(Math.floorMod(pts, WRAP), target) * 1_000_000L / 90_000L;
      }
    }

    private void decide(long first, long nowMs) {
      decided = true;
      long[] edge = edges.get(key);
      if (resume && edge != null && nowMs - edge[1] <= MAX_AGE_MS) {
        long behind = signed(edge[0], first);
        if (behind > 0 && behind <= MAX_REPLAY) {
          target = edge[0];
          waiting = true;
          skippedSeconds = behind / 90_000.0;
          return;
        }
      }
      // Ny tidslinje, foerste aabning eller allerede foran: denne forbindelse
      // bestemmer kanten fra nu af.
      edges.put(key, new long[] {first, nowMs});
    }
  }
}
