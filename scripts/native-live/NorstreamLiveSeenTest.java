package expo.modules.video;

/** Koeres af liveSeenNative.test.ts med javac; ingen Android eller Media3. */
public final class NorstreamLiveSeenTest {
  private static final long S = 90_000L;
  private static void check(boolean pass, String message) { if (!pass) throw new AssertionError(message); }

  /** Et minuts DR1 fra pts start: video med noeglebillede hvert andet sekund, lyd hvert halve. */
  private static int[] play(NorstreamLiveSeen.Connection c, long start, int seconds, long now) {
    int kept = 0, dropped = 0;
    for (int i = 0; i < seconds * 2; i++) {
      long pts = start + i * S / 2;
      if (c.keep(true, pts, i % 4 == 0, now)) kept++; else dropped++;
      if (c.keep(false, pts, true, now)) kept++; else dropped++;
    }
    return new int[] {kept, dropped};
  }

  public static void main(String[] args) {
    // 1. Foerste aabning: intet kasseres, heller ikke med resume.
    NorstreamLiveSeen.forgetAll();
    NorstreamLiveSeen.Connection first = NorstreamLiveSeen.open("dr1", true);
    check(play(first, 1000 * S, 60, 0)[1] == 0, "Foerste forbindelse viser alt");
    check(!NorstreamLiveSeen.waiting(), "Foerste forbindelse venter ikke");

    // 2. Signalet var vaek; panelet sender sit gamle minut igen. Alt er set.
    NorstreamLiveSeen.sourceChanged();
    NorstreamLiveSeen.Connection stale = NorstreamLiveSeen.open("dr1", true);
    int[] staleResult = play(stale, 1000 * S, 60, 30_000);
    check(staleResult[0] == 0, "Et allerede set minut vises ikke igen: " + staleResult[0]);
    check(NorstreamLiveSeen.waiting(), "Appen faar besked om at der ventes paa nyt indhold");
    check(Math.abs(NorstreamLiveSeen.skippedSeconds() - 59.5) < 0.01, "Sprunget over: " + NorstreamLiveSeen.skippedSeconds());

    // 3. Signalet kommer igen: forbuffer med 45 s set + 30 s nyt. Kun det nye vises,
    // video fra foerste noeglebillede efter kanten.
    NorstreamLiveSeen.sourceChanged();
    NorstreamLiveSeen.Connection back = NorstreamLiveSeen.open("dr1", true);
    long edge = 1000 * S + 59 * S + S / 2;
    boolean firstVideo = true;
    int keptOld = 0;
    for (int i = 0; i < 150; i++) {
      long pts = 1015 * S + i * S / 2;
      boolean key = i % 4 == 0;
      boolean video = back.keep(true, pts, key, 60_000);
      boolean audio = back.keep(false, pts, true, 60_000);
      if ((video || audio) && pts <= edge) keptOld++;
      if (video && firstVideo) {
        check(key && pts > edge, "Video starter ved et noeglebillede efter kanten");
        firstVideo = false;
      }
    }
    check(keptOld == 0, "Intet set indhold kommer igen");
    // Det nye indhold starter ved kanten (0), ens for alle spor; foer forbindelsen
    // sprang over, er tiden uaendret.
    check(back.shifted(), "Forbindelsen sprang over");
    check(back.presentationUs(777, edge + S) == 1_000_000L, "Et sekund efter kanten er 1 s");
    check(back.presentationUs(777, edge - S) < 0, "Foer kanten er negativ (undertekst kasseres)");
    check(!first.shifted() && first.presentationUs(777, edge) == 777, "Uden spring er tiden uaendret");
    check(!firstVideo, "Nyt indhold vises");
    check(!NorstreamLiveSeen.waiting(), "Ventetiden slutter med nyt indhold");

    // 4. Uden resume (kanalskift tilbage): intet kasseres, kanten flytter til forbindelsen.
    NorstreamLiveSeen.sourceChanged();
    NorstreamLiveSeen.Connection zap = NorstreamLiveSeen.open("dr1", false);
    check(play(zap, 1040 * S, 20, 70_000)[1] == 0, "Et almindeligt kanalskift roeres ikke");

    // 5. Panelet genstartede stroemmen: ny tidslinje langt fra kanten roeres ikke.
    NorstreamLiveSeen.forgetAll();
    play(NorstreamLiveSeen.open("dr2", false), 5000 * S, 60, 0);
    check(play(NorstreamLiveSeen.open("dr2", true), 10 * S, 30, 1000)[1] == 0, "Ny tidslinje bagud");
    NorstreamLiveSeen.forgetAll();
    play(NorstreamLiveSeen.open("dr2", false), 5000 * S, 60, 0);
    check(play(NorstreamLiveSeen.open("dr2", true), 4000 * S, 30, 1000)[1] == 0, "Mere end tre minutter bagud er ikke et forbuffer");

    // 6. For gammel kant (over ti minutter uden bekraeftelse) bruges ikke.
    NorstreamLiveSeen.forgetAll();
    play(NorstreamLiveSeen.open("dr3", false), 1000 * S, 60, 0);
    check(play(NorstreamLiveSeen.open("dr3", true), 1000 * S, 60, 11 * 60_000)[1] == 0, "Gammel kant ignoreres");

    // 7. 33-bit-ombrydning: kanten lige efter nul, forbufferet lige foer.
    NorstreamLiveSeen.forgetAll();
    long wrap = NorstreamLiveSeen.WRAP;
    play(NorstreamLiveSeen.open("dr4", false), wrap - 30 * S, 60, 0);
    int[] wrapped = play(NorstreamLiveSeen.open("dr4", true), wrap - 30 * S, 60, 5000);
    check(wrapped[0] == 0, "Ombrydning: set indhold genkendes");

    // 8. Media3's eget genforsoeg (seek til 0) er altid efter en fejl.
    NorstreamLiveSeen.forgetAll();
    NorstreamLiveSeen.Connection internal = NorstreamLiveSeen.open("dr5", false);
    play(internal, 1000 * S, 60, 0);
    internal.restart();
    check(play(internal, 1000 * S, 60, 1000)[0] == 0, "Internt genforsoeg viser ikke det samme minut");

    // 8b. Media3 kalder seek(0) foer allerfoerste byte; et kanalskift tilbage er
    // stadig ikke et udfald.
    NorstreamLiveSeen.forgetAll();
    play(NorstreamLiveSeen.open("dr5", false), 1000 * S, 60, 0);
    NorstreamLiveSeen.Connection fresh = NorstreamLiveSeen.open("dr5", false);
    fresh.restart();
    check(play(fresh, 1000 * S, 60, 1000)[1] == 0, "Foerste seek(0) goer ikke forbindelsen til en genforbindelse");

    // 9. Andre kanaler deler ikke kant.
    NorstreamLiveSeen.forgetAll();
    play(NorstreamLiveSeen.open("dr1", false), 1000 * S, 60, 0);
    check(play(NorstreamLiveSeen.open("tv2", true), 1000 * S, 60, 1000)[1] == 0, "Kanaler er adskilt");

    // 10. Hele forbindelsen bekraefter kanten, saa et langt udfald ikke udloeber den.
    NorstreamLiveSeen.forgetAll();
    play(NorstreamLiveSeen.open("dr6", false), 1000 * S, 60, 0);
    for (int minute = 1; minute <= 30; minute++) {
      check(play(NorstreamLiveSeen.open("dr6", true), 1000 * S, 60, minute * 60_000L)[0] == 0, "Udfald i minut " + minute);
    }
    System.out.println("OK");
  }
}
