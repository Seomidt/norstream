package dk.seomidt.norstream.home;

import java.util.Set;

/** Ren beslutning, saa Hjem-hjaelpen kan testes uden Android eller brugerdata. */
public final class HomeRedirectPolicy {
  private long lastLaunch = -2000L;

  public boolean shouldRedirect(boolean enabled, boolean television, String pkg,
      String activity, Set<String> knownHomes, long now) {
    if (!enabled || !television || pkg == null || activity == null) return false;
    if (!pkg.equals("com.google.android.apps.tv.launcherx") && !pkg.equals("com.google.android.tvlauncher")) return false;
    if (!knownHomes.contains(pkg + "/" + activity) || now - lastLaunch < 1500L) return false;
    lastLaunch = now;
    return true;
  }
}
