import dk.seomidt.norstream.home.HomeRedirectPolicy;
import java.util.Set;

public class HomeRedirectPolicyTest {
  private static void check(boolean value) { if (!value) throw new AssertionError(); }
  public static void main(String[] args) {
    var policy = new HomeRedirectPolicy();
    var pkg = "com.google.android.apps.tv.launcherx";
    var activity = "com.google.android.apps.tv.launcherx.MainActivity";
    var homes = Set.of(pkg + "/" + activity);
    check(!policy.shouldRedirect(false, true, pkg, activity, homes, 0));
    check(!policy.shouldRedirect(true, false, pkg, activity, homes, 0));
    check(!policy.shouldRedirect(true, true, "com.android.vending", activity, homes, 0));
    check(!policy.shouldRedirect(true, true, pkg, "SettingsActivity", homes, 0));
    check(!policy.shouldRedirect(true, true, pkg, null, homes, 0));
    check(!policy.shouldRedirect(true, true, null, activity, homes, 0));
    check(!policy.shouldRedirect(true, true, "evil.package", activity, Set.of("evil.package/" + activity), 0));
    check(policy.shouldRedirect(true, true, pkg, activity, homes, 0));
    check(!policy.shouldRedirect(true, true, pkg, activity, homes, 1499));
    check(policy.shouldRedirect(true, true, pkg, activity, homes, 1500));
    check(!policy.shouldRedirect(false, true, pkg, activity, homes, 4000));
    check(policy.shouldRedirect(true, true, pkg, activity, homes, 4000));
    System.out.println("Hjem-policy: Google Home, samtykke, telefon, butik, indstillinger og gentagne events OK");
  }
}
