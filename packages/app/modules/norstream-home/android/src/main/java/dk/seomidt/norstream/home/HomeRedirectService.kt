package dk.seomidt.norstream.home

import android.accessibilityservice.AccessibilityService
import android.app.UiModeManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.SystemClock
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent

/** Kun vinduesskift fra Google-launcheren; ingen adgang til vinduesindhold. */
class HomeRedirectService : AccessibilityService() {
  private val policy = HomeRedirectPolicy()
  private val homeActivities = mutableSetOf<String>()

  override fun onServiceConnected() {
    super.onServiceConnected()
    connected = true
    startupError = false
    // Aktivitetens faktiske klassenavn varierer mellem Google TV-udgaver.
    // Pakke alene er ikke nok: Google-launcheren kan ogsaa vise indstillinger.
    for (pkg in GOOGLE_LAUNCHERS) {
      try {
        val homes = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(pkg)
        packageManager.queryIntentActivities(homes, 0).forEach { homeActivities.add(pkg + "/" + it.activityInfo.name) }
        packageManager.getLeanbackLaunchIntentForPackage(pkg)?.component?.className?.let { homeActivities.add(pkg + "/" + it) }
        packageManager.getLaunchIntentForPackage(pkg)?.component?.className?.let { homeActivities.add(pkg + "/" + it) }
      } catch (_: Exception) { startupError = true }

    }
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event == null || event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
    val mode = getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
    val enabled = getSharedPreferences("norstream-home-settings", MODE_PRIVATE).getBoolean("override_google_home", false)
    if (!policy.shouldRedirect(enabled, mode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION,
        event.packageName?.toString(), event.className?.toString(), homeActivities, SystemClock.elapsedRealtime())) return
    try {
      startActivity(Intent(this, HomeActivity::class.java)
        .setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED))
    } catch (_: Exception) { /* Slukket aktivitet eller enhedspolitik: lad Google forblive tilgaengelig. */ }
  }

  override fun onInterrupt() = Unit
  override fun onUnbind(intent: Intent?): Boolean { connected = false; return super.onUnbind(intent) }
  override fun onDestroy() { connected = false; super.onDestroy() }

  companion object {
    @Volatile var connected = false
      private set
    @Volatile var startupError = false
      private set
    fun permissionStatus(context: Context): String {
      return try {
        val manager = context.getSystemService(Context.APP_OPS_SERVICE) as android.app.AppOpsManager
        val mode = manager.checkOpNoThrow("android:access_restricted_settings", android.os.Process.myUid(), context.packageName)
        when (mode) {
          android.app.AppOpsManager.MODE_ALLOWED -> "Tilladelse: givet"
          android.app.AppOpsManager.MODE_ERRORED, android.app.AppOpsManager.MODE_IGNORED -> "Tilladelse: blokeret af Android"
          else -> "Tilladelse: ikke bekræftet"
        }
      } catch (_: Exception) { "Tilladelse: kan ikke aflæses på denne boks" }
    }

    private val GOOGLE_LAUNCHERS = setOf("com.google.android.apps.tv.launcherx", "com.google.android.tvlauncher")
    fun isEnabled(context: Context): Boolean {
      val own = ComponentName(context, HomeRedirectService::class.java)
      val enabled = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
      return enabled.split(':').any { ComponentName.unflattenFromString(it) == own }
    }
  }
}
