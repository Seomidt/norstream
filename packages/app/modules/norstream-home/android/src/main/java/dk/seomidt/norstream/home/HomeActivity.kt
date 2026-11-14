package dk.seomidt.norstream.home

import android.app.Activity
import android.app.AlertDialog
import android.app.role.RoleManager
import android.content.*
import android.content.pm.ResolveInfo
import android.graphics.*
import android.graphics.drawable.*
import android.net.Uri
import android.os.*
import android.provider.Settings
import android.view.*
import android.widget.*
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/** Valgfri HOME-aktivitet i samme APK. Ingen ekstra konto, tilladelser eller opdateringskanal. */
class HomeActivity : Activity() {
  private val bg = Color.rgb(7, 16, 29)
  private val panel = Color.rgb(19, 35, 53)
  private val blue = Color.rgb(50, 194, 244)
  private val muted = Color.rgb(164, 184, 203)
  private lateinit var scroll: ScrollView
  private lateinit var body: LinearLayout
  private var page = "home"
  private var repairAttempt: HomePermissionRepair.Attempt? = null
  private var repairMessage = ""
  private var repairStage = 1
  private var repairFocus: View? = null
  private var snapshot = JSONObject()
  private var receiverRegistered = false
  private var alive = true
  private var lastRendered = -1L
  private val handler = Handler(Looper.getMainLooper())
  private val images = Executors.newFixedThreadPool(2)
  private val io = Executors.newSingleThreadExecutor()
  private val bitmaps = object : android.util.LruCache<String, Bitmap>(16 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap) = value.byteCount
  }
  private var heroArt: ImageView? = null
  private var appReceiverRegistered = false
  private val appReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) { if (page == "apps") render() }
  }
  private var clock: TextView? = null
  private var updateButton: TextView? = null
  private var lastUpdateCheck = 0L
  private var newerVersion = 0L
  private val tick = object : Runnable {
    override fun run() {
      clock?.text = java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date())
      checkUpdate()
      handler.postDelayed(this, 60_000)
    }
  }
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) { readSnapshot() }
  }

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
    window.statusBarColor = bg
    window.navigationBarColor = bg
    render()
  }
  override fun onResume() {
    super.onResume()
    if (!receiverRegistered) {
      val filter = IntentFilter("dk.seomidt.norstream.HOME_CHANGED")
      if (Build.VERSION.SDK_INT >= 33) registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      else @Suppress("DEPRECATION") registerReceiver(receiver, filter)
      receiverRegistered = true
    }
    if (!appReceiverRegistered) {
      val filter = IntentFilter().apply {
        addAction(Intent.ACTION_PACKAGE_ADDED); addAction(Intent.ACTION_PACKAGE_REMOVED)
        addAction(Intent.ACTION_PACKAGE_REPLACED); addDataScheme("package")
      }
      if (Build.VERSION.SDK_INT >= 33) registerReceiver(appReceiver, filter, Context.RECEIVER_EXPORTED)
      else @Suppress("DEPRECATION") registerReceiver(appReceiver, filter)
      appReceiverRegistered = true
    }
    if (page == "apps" || page == "repair") render()
    readSnapshot()
    handler.removeCallbacks(tick)
    handler.post(tick)
  }
  override fun onPause() {
    handler.removeCallbacks(tick)
    if (appReceiverRegistered) { unregisterReceiver(appReceiver); appReceiverRegistered = false }
    if (receiverRegistered) { unregisterReceiver(receiver); receiverRegistered = false }
    super.onPause()
  }
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    if (page != "home") { page = "home"; render() }
    scroll.smoothScrollTo(0, 0)
  }
  override fun onDestroy() {
    repairAttempt?.close()
    repairAttempt = null
    alive = false
    images.shutdownNow()
    io.shutdownNow()
    bitmaps.evictAll()
    super.onDestroy()
  }
  @Deprecated("Android TV fjernbetjening")
  override fun onBackPressed() {
    if (page != "home") { page = "home"; render(); return }
    if (scroll.scrollY > 0) { scroll.smoothScrollTo(0, 0); body.findFocus()?.clearFocus(); (body.getChildAt(0) as? LinearLayout)?.getChildAt(1)?.requestFocus(); return }
    if (isDefaultHome() || (getSharedPreferences("norstream-home-settings", MODE_PRIVATE).getBoolean("override_google_home", false) && HomeRedirectService.isEnabled(this))) { (body.getChildAt(0) as? LinearLayout)?.getChildAt(1)?.requestFocus() } else super.onBackPressed()
  }

  private val layoutScale: Float get() = (resources.configuration.screenWidthDp / 960f).coerceIn(0.65f, 2.5f)
  private fun dp(value: Int) = (value * layoutScale * resources.displayMetrics.density).toInt()
  private fun row() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
  private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
  private fun label(text: String, size: Float = 16f, color: Int = Color.WHITE) = TextView(this).apply {
    this.text = text; textSize = size * layoutScale; setTextColor(color); includeFontPadding = false
  }
  private fun shape(fill: Int, stroke: Int = Color.TRANSPARENT, radius: Float = 14f) = GradientDrawable().apply {
    setColor(fill); cornerRadius = dp(radius.toInt()).toFloat(); setStroke(dp(2), stroke)
  }
  private fun focus(view: View, fill: Int = panel) {
    view.isFocusable = true; view.isFocusableInTouchMode = false
    view.background = shape(fill)
    view.setOnFocusChangeListener { v, yes ->
      if (v is FrameLayout) v.foreground = shape(Color.TRANSPARENT, if (yes) blue else Color.TRANSPARENT)
      v.background = shape(if (yes) Color.rgb(30, 59, 79) else fill, if (yes) Color.WHITE else Color.TRANSPARENT)
      v.animate().scaleX(if (yes) 1.025f else 1f).scaleY(if (yes) 1.025f else 1f).setDuration(90).start()
      if (yes) v.elevation = dp(4).toFloat() else v.elevation = 0f
    }
  }
  private fun button(text: String, action: () -> Unit): TextView = label(text, 15f).apply {
    gravity = Gravity.CENTER; setPadding(dp(14), dp(8), dp(14), dp(8))
    focus(this); setOnClickListener { action() }
    layoutParams = LinearLayout.LayoutParams(-2, -2).apply { setMargins(0, 0, dp(8), 0) }
  }
  private fun heading(text: String) { body.addView(label(text, 16f).apply {
    typeface = Typeface.DEFAULT_BOLD; setPadding(0, dp(10), 0, dp(7))
  }) }

  private fun readSnapshot() {
    io.execute {
      val value = try {
        val f = File(filesDir, "norstream-home.json")
        if (f.length() > 200_000) JSONObject() else JSONObject(f.readText())
      } catch (_: Exception) { JSONObject() }
      val stamp = value.optLong("generatedAt")
      val valid = value.optInt("version") == 1 && System.currentTimeMillis() - stamp in 0..86_400_000
      handler.post {
        if (!alive) return@post
        val next = if (valid) stamp else 0L
        if (next == lastRendered) return@post
        snapshot = if (valid) value else JSONObject()
        lastRendered = next
        // Opdateringer maa ikke fjerne den knap der har fokus midt i navigationen.
        if (scroll.scrollY == 0 && (currentFocus == null || currentFocus?.tag == "nav")) render()
      }
    }
  }
  private fun render() {
    updateButton = null
    repairFocus = null
    val root = FrameLayout(this).apply { setBackgroundColor(bg) }
    heroArt = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
    root.addView(heroArt, FrameLayout.LayoutParams(-1, dp(260)))
    root.addView(View(this).apply { background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
      intArrayOf(bg, Color.argb(170, 7, 16, 29), Color.TRANSPARENT)) }, FrameLayout.LayoutParams(-1, dp(260)))
    root.addView(View(this).apply { background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
      intArrayOf(Color.argb(60, 7, 16, 29), Color.TRANSPARENT, bg)) }, FrameLayout.LayoutParams(-1, dp(280)))
    scroll = ScrollView(this).apply { isFillViewport = true; clipToPadding = false; isVerticalScrollBarEnabled = false }
    body = column().apply { setPadding(dp(28), dp(10), dp(28), dp(20)); clipChildren = false; clipToPadding = false }
    scroll.addView(body)
    root.addView(scroll)
    setContentView(root)
    val nav = row()
    nav.addView(label("∿ NorStream Home", 21f).apply { typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER_VERTICAL }, LinearLayout.LayoutParams(0, dp(35), 1f))
    for ((title, target) in listOf("Hjem" to "home", "Film" to "movies", "Serier" to "series", "Apps" to "apps")) {
      nav.addView(button(title) { page = target; render() }.apply {
        tag = "nav"
        if (page == target) background = shape(Color.rgb(68, 86, 113), radius = 24f)
      })
    }
    nav.addView(button("⚙") { setup() }.apply { contentDescription = "Indstillinger for startskærm"; tag = "nav" })
    clock = label("", 17f, muted).apply { gravity = Gravity.CENTER; minWidth = dp(60) }
    nav.addView(clock)
    body.addView(nav)
    if (newerVersion > 0) addUpdateButton()
    if (!getPreferences(0).getBoolean("setup_seen", false)) {
      body.addView(button("Velkommen · Brug som startskærm") { setup() })
    }
    if (page == "repair") {
      repairPage()
    } else if (page == "apps") {
      heading("Alle apps")
      appGrid()
    } else {
      hero()
      appsRow()
      val continuing = entries("continuing")
      if (continuing.isNotEmpty()) { heading("Se videre"); shelf(continuing, false) }
      val newest = entries("newest")
      heading(if (page == "series") "Nye serier i din pakke" else if (page == "movies") "Nye film i din pakke" else "Nyt i din pakke")
      if (newest.isEmpty()) {
        body.addView(label("Åbn NorStream for at opdatere film og serier fra din pakke.", 15f, muted))
        body.addView(button("Opdater filmforslag i NorStream") { openNorstream("norstream://home/home") })
      } else shelf(newest, true)
    }
    body.post { if (alive) { (repairFocus ?: nav.getChildAt(1))?.requestFocus(); tick.runOnce() } }
  }
  private fun Runnable.runOnce() { clock?.text = java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date()) }
  private fun entries(name: String): List<JSONObject> {
    val array = snapshot.optJSONArray(name) ?: return emptyList()
    return (0 until array.length()).mapNotNull { array.optJSONObject(it) }.filter {
      (page != "movies" || it.optString("kind") == "movie") && (page != "series" || it.optString("kind") == "series") &&
        it.optString("uri").startsWith("norstream://vod/") && validImage(it.optString("poster"))
    }
  }
  private fun hero() {
    val item = entries("newest").firstOrNull()
    if (item != null) heroArt?.let { loadImage(item.optString("backdrop"), it) }
    val content = column().apply { setPadding(dp(12), dp(22), dp(12), dp(8)) }
    content.addView(label("ANBEFALET FRA NORSTREAM", 12f, Color.rgb(173, 218, 237)).apply { letterSpacing = 0.18f })
    content.addView(label(item?.optString("title") ?: "Dit TV. Din startskærm.", 38f).apply {
      typeface = Typeface.DEFAULT_BOLD; maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END
      setPadding(0, dp(7), 0, dp(6))
    }, LinearLayout.LayoutParams(dp(660), -2))
    content.addView(label(item?.optString("description")?.takeIf { it.isNotBlank() } ?: "Dine apps og underholdning samlet ét sted.", 15f).apply {
      maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END
    }, LinearLayout.LayoutParams(dp(540), dp(25)))
    content.addView(button("Åbn i NorStream") { openNorstream(item?.optString("uri") ?: "norstream://home/home") }.apply {
      setTextColor(bg)
      focus(this, Color.rgb(240, 244, 248))
      setOnFocusChangeListener { v, yes -> v.background = shape(Color.WHITE, if (yes) blue else Color.TRANSPARENT, 24f); v.scaleX = if (yes) 1.03f else 1f; v.scaleY = v.scaleX }
    })
    body.addView(content, LinearLayout.LayoutParams(-1, dp(165)))
  }
  private fun horizontal(): LinearLayout {
    val list = row().apply { clipChildren = false; clipToPadding = false; setPadding(dp(3), dp(4), dp(3), dp(4)) }
    body.addView(HorizontalScrollView(this).apply {
      isHorizontalScrollBarEnabled = false; clipToPadding = false; addView(list)
    })
    return list
  }
  private fun shelf(titles: List<JSONObject>, newest: Boolean) {
    val list = horizontal()
    for (item in titles) {
      val tile = FrameLayout(this).apply { clipToOutline = true }
      val width = if (newest) 170 else 217
      val height = if (newest) 76 else 87
      val art = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
      tile.addView(art, FrameLayout.LayoutParams(-1, -1))
      loadImage(item.optString("backdrop").takeIf { validImage(it) } ?: item.optString("poster"), art)
      tile.addView(View(this).apply { background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
        intArrayOf(Color.argb(20, 0, 0, 0), Color.argb(200, 7, 16, 29))) }, FrameLayout.LayoutParams(-1, -1))
      tile.addView(label(item.optString("title"), if (newest) 14f else 16f).apply {
        typeface = Typeface.DEFAULT_BOLD; maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END
      }, FrameLayout.LayoutParams(-1, -2, Gravity.TOP).apply { setMargins(dp(12), dp(10), dp(12), dp(12)) })
      val remaining = item.optDouble("remainingSeconds", 0.0)
      if (!newest && remaining > 0) tile.addView(label("${kotlin.math.ceil(remaining / 60).toInt()} min tilbage", 10f).apply {
        gravity = Gravity.RIGHT
      }, FrameLayout.LayoutParams(-1, dp(16), Gravity.BOTTOM).apply { setMargins(dp(10), 0, dp(10), dp(17)) })
      if (!newest) tile.addView(ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
        max = 1000; progress = (1000 * item.optDouble("progress", 0.0)).toInt().coerceIn(0, 1000)
        progressTintList = android.content.res.ColorStateList.valueOf(blue)
        progressBackgroundTintList = android.content.res.ColorStateList.valueOf(Color.argb(100, 220, 230, 240))
      }, FrameLayout.LayoutParams(-1, dp(4), Gravity.BOTTOM).apply { setMargins(dp(10), 0, dp(10), dp(9)) })
      focus(tile, Color.TRANSPARENT)
      tile.contentDescription = item.optString("title") + if (newest) " · Åbn i NorStream" else " · Fortsæt i NorStream"
      tile.setOnClickListener { openNorstream(item.optString("uri")) }
      list.addView(tile, LinearLayout.LayoutParams(dp(width), dp(height)).apply { rightMargin = dp(10) })
    }
  }
  private fun installed(): List<ResolveInfo> {
    val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)
    return packageManager.queryIntentActivities(intent, 0).distinctBy { it.activityInfo.packageName }
      .sortedWith(compareBy<ResolveInfo> { if (it.activityInfo.packageName == packageName) 0 else 1 }
        .thenBy { it.loadLabel(packageManager).toString().lowercase() })
  }
  private fun appTile(info: ResolveInfo): View {
    val tile = FrameLayout(this).apply { clipToOutline = true }
    // Tv-appens banner er lavet til brede felter; ikonet er kun reserve.
    val banner = try { info.activityInfo.loadBanner(packageManager) ?: packageManager.getApplicationBanner(info.activityInfo.packageName) } catch (_: Exception) { null }
    val name = info.loadLabel(packageManager).toString()
    val art = ImageView(this).apply {
      setImageDrawable(banner ?: info.loadIcon(packageManager))
      scaleType = if (banner == null) ImageView.ScaleType.FIT_CENTER else ImageView.ScaleType.CENTER_CROP
      if (banner == null) setPadding(dp(8), dp(5), dp(8), dp(19))
    }
    tile.addView(art, FrameLayout.LayoutParams(-1, -1))
    if (banner == null) tile.addView(label(name, 11f).apply {
      maxLines = 1; gravity = Gravity.CENTER; ellipsize = android.text.TextUtils.TruncateAt.END
    }, FrameLayout.LayoutParams(-1, dp(18), Gravity.BOTTOM))
    tile.contentDescription = "Åbn $name"
    focus(tile)
    tile.setOnClickListener {
      if (info.activityInfo.packageName == packageName) openNorstream("norstream://home/home")
      else safeStart(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)
        .setComponent(ComponentName(info.activityInfo.packageName, info.activityInfo.name)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    return tile
  }
  private fun storeTile(): View = button("＋ Hent apps") { openStore() }.apply {
    contentDescription = "Hent nye apps i Google Play Butik"
  }
  private fun openStore() {
    val store = packageManager.getLeanbackLaunchIntentForPackage("com.android.vending")
      ?: packageManager.getLaunchIntentForPackage("com.android.vending")
    if (store != null) { safeStart(store); return }
    try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://search?q=apps&c=apps")).setPackage("com.android.vending")) }
    catch (_: Exception) { Toast.makeText(this, "Google Play Butik er ikke tilgængelig på denne enhed.", Toast.LENGTH_LONG).show() }
  }
  private fun appsRow() {
    val list = horizontal()
    for (info in installed().take(5)) list.addView(appTile(info), LinearLayout.LayoutParams(dp(120), dp(57)).apply { rightMargin = dp(9) })
    list.addView(button("▦ Alle apps") { page = "apps"; render() }, LinearLayout.LayoutParams(dp(120), dp(57)).apply { rightMargin = dp(9) })
    list.addView(storeTile(), LinearLayout.LayoutParams(dp(120), dp(57)))
  }
  private fun appGrid() {
    body.addView(storeTile())
    for (group in installed().chunked(6)) {
      val line = row().apply { setPadding(0, dp(8), 0, dp(8)) }
      for (info in group) line.addView(appTile(info), LinearLayout.LayoutParams(dp(140), dp(79)).apply { rightMargin = dp(10) })
      body.addView(line)
    }
    body.addView(button("Boksens indstillinger") { safeStart(Intent(Settings.ACTION_SETTINGS)) })
  }
  private fun isDefaultHome(): Boolean = packageManager.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0)?.activityInfo?.name == HomeActivity::class.java.name
  private fun setup() {
    val prefs = getSharedPreferences("norstream-home-settings", MODE_PRIVATE)
    val enabled = prefs.getBoolean("override_google_home", false)
    val running = HomeRedirectService.isEnabled(this)
    val choices = arrayOf(if (isDefaultHome()) "NorStream Home er valgt som standard ✓" else "Brug som startskærm",
      if (enabled && running) "Hjem-knap: ekstra hjælp slået til ✓" else "Ret Hjem-knappen på Google TV",
      "Slå ekstra hjælp til Hjem-knappen fra", "Hent nye apps", "Åbn NorStream-indstillinger", "Vælg en anden startskærm", "Boksens indstillinger")
    AlertDialog.Builder(this).setTitle("NorStream Home")
      .setItems(choices) { _, which -> when (which) {
        0 -> chooseHome()
        1 -> { page = "repair"; render() }
        2 -> { prefs.edit().putBoolean("override_google_home", false).apply(); Toast.makeText(this, "Ekstra hjælp er slået fra", Toast.LENGTH_LONG).show() }
        3 -> openStore()
        4 -> openNorstream("norstream://home/settings")
        5 -> { prefs.edit().putBoolean("override_google_home", false).apply(); safeStart(Intent(Settings.ACTION_HOME_SETTINGS)) }
        6 -> safeStart(Intent(Settings.ACTION_SETTINGS))
      } }.setNegativeButton("Luk", null).show()
    getPreferences(0).edit().putBoolean("setup_seen", true).apply()
  }
  private fun repairPage() {
    heading("Få Hjem-knappen til at virke")
    val active = HomeRedirectService.isEnabled(this) && HomeRedirectService.connected && !HomeRedirectService.startupError
    if (active) repairStage = 4
    body.addView(label(if (active) "Hjem-hjælpen er slået til. Tryk Hjem for at teste." else
      "Hvis kontakten går tilbage til Off, skal Google TV give NorStream en ekstra tilladelse. Følg trinene her. Det skal kun gøres én gang.", 17f, muted))
    body.addView(label(HomeRedirectService.permissionStatus(this) + " · " +
      if (active) "Hjem-hjælp kører" else "Hjem-hjælp er ikke startet", 13f, muted).apply { setPadding(0, dp(8), 0, dp(8)) })
    heading("1. Slå fejlfinding til")
    body.addView(label("Åbn indstillingerne nedenfor. Slå USB-fejlretning til (kan også hedde Netværksfejlretning). Tryk derefter Tilbage hertil.", 15f, muted))
    body.addView(button("1 · Åbn udviklerindstillinger") { repairStage = 2; openDeveloperSettings() }.apply { if (repairStage == 1) repairFocus = this })
    heading("2. Giv NorStream tilladelse")
    body.addView(label("Tryk nedenfor. Hvis boksen spørger ‘Tillad USB-fejlretning?’, vælg Tillad med fjernbetjeningen. Reparationen ændrer kun NorStreams tilladelse til Hjem-hjælpen.", 15f, muted))
    body.addView(button(if (repairAttempt != null) "Venter på godkendelse …" else "2 · Reparer Hjem-knappen") { startHomeRepair() }.apply { if (repairStage == 2) repairFocus = this })
    if (repairMessage.isNotBlank()) body.addView(label(repairMessage, 16f, blue).apply { setPadding(0, dp(8), 0, dp(8)) })
    heading("3. Slå Hjem-hjælpen til")
    body.addView(label("Vælg NorStream Home – Hjem-knap på den næste side. Slå den til, og godkend Androids besked. Gå tilbage og tryk Hjem for at teste.", 15f, muted))
    body.addView(button("3 · Aktivér Hjem-hjælp") {
      getSharedPreferences("norstream-home-settings", MODE_PRIVATE).edit().putBoolean("override_google_home", true).apply()
      safeStart(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }.apply { if (repairStage == 3) repairFocus = this })
    heading("4. Slå fejlfinding fra igen")
    body.addView(label("Når Hjem-knappen virker: Åbn udviklerindstillinger, og slå USB-/netværksfejlretning fra igen. Hjem-hjælpen beholder sin tilladelse.", 15f, muted))
    body.addView(button("4 · Åbn og slå fejlfinding fra") { openDeveloperSettings() }.apply { if (repairStage == 4) repairFocus = this })
  }
  private fun openDeveloperSettings() {
    try { startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)) }
    catch (_: Exception) {
      AlertDialog.Builder(this).setTitle("Åbn udviklerindstillinger")
        .setMessage("Gå til Indstillinger → System → Om. Tryk syv gange på Android TV OS-build. Gå derefter til System → Udviklerindstillinger og slå USB-fejlretning til.")
        .setPositiveButton("Åbn indstillinger") { _, _ -> safeStart(Intent(Settings.ACTION_SETTINGS)) }.setNegativeButton("Luk", null).show()
    }
  }
  private fun startHomeRepair() {
    if (repairAttempt != null) return
    val attempt = HomePermissionRepair.Attempt()
    repairAttempt = attempt
    repairStage = 2
    repairMessage = "Vent på boksens godkendelse. Vælg Tillad, hvis den spørger."
    render()
    val waiting = AlertDialog.Builder(this).setTitle("Tillad på fjernsynet")
      .setMessage("NorStream kontakter kun denne boks. Vælg Tillad, hvis Android viser en besked om USB-fejlretning. Det kan tage op til halvandet minut.")
      .setCancelable(false).setNegativeButton("Afbryd") { _, _ -> attempt.close() }.create()
    waiting.show()
    io.execute {
      val message = try {
        attempt.run(HomeRepairKeys.load(this))
        "Tilladelsen er givet ✓ Fortsæt nu med trin 3."
      } catch (_: java.net.ConnectException) {
        "Fejlfinding er ikke tilgængelig. Slå USB-/netværksfejlretning til i trin 1, og prøv igen."
      } catch (_: java.net.SocketTimeoutException) {
        "Ingen godkendelse modtaget. Vælg Tillad på boksen, når du prøver trin 2 igen. Hvis din boks kun har trådløs parring med kode, kan denne lokale reparation ikke bruges."
      } catch (_: Exception) {
        "Reparationen blev ikke bekræftet eller blev afbrudt. Ingen andre app-tilladelser er ændret. Prøv igen efter trin 1."
      } finally { attempt.close() }
      handler.post {
        if (repairAttempt === attempt) repairAttempt = null
        if (alive) {
          waiting.dismiss(); repairMessage = message
          if (message.startsWith("Tilladelsen er givet")) repairStage = 3
          if (page == "repair") render()
        }
      }
    }
  }
  private fun chooseHome() {
    if (isDefaultHome()) { Toast.makeText(this, "NorStream Home er allerede valgt", Toast.LENGTH_LONG).show(); return }
    if (Build.VERSION.SDK_INT >= 29) {
      val roles = getSystemService(RoleManager::class.java)
      if (roles != null && roles.isRoleAvailable(RoleManager.ROLE_HOME)) {
        try { startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_HOME), 73); return } catch (_: Exception) { }
      }
    }
    if (Intent(Settings.ACTION_HOME_SETTINGS).resolveActivity(packageManager) != null) safeStart(Intent(Settings.ACTION_HOME_SETTINGS))
    else AlertDialog.Builder(this).setTitle("Vælg startskærm på boksen")
      .setMessage("Denne Google TV-udgave viser ikke Androids valg af startskærm. Du kan stadig åbne NorStream Home herfra. Udviklertilstand alene ændrer ikke Hjem-knappen. Googles startskærm bliver ikke deaktiveret.")
      .setPositiveButton("Forstået", null).show()
  }
  private fun openNorstream(uri: String) {
    // Eksplicit komponent: andre apps maa ikke opsnappe vores filmtitler.
    // CLEAR_TOP lukkede HomeActivity, naar MainActivity allerede laa nedenunder.
    // Det efterlod Google Home som tilbage-destination, hvis NorStream Home
    // endnu ikke var valgt som Androids standardlauncher. Behold HomeActivity
    // i stakken, saa TV-afspilleren kan aabnes og returnere korrekt.
    safeStart(Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setClassName(packageName, "$packageName.MainActivity")
      .addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP))
  }
  private fun safeStart(intent: Intent) {
    try { startActivity(intent) } catch (_: Exception) { Toast.makeText(this, "Kunne ikke åbne. Prøv igen fra boksens appmenu.", Toast.LENGTH_LONG).show() }
  }
  private fun addUpdateButton() {
    if (updateButton?.parent != null) return
    updateButton = button("Ny NorStream-opdatering klar · Åbn opdatering") { openNorstream("norstream://home/update") }
    body.addView(updateButton, 1)
  }
  private fun checkUpdate() {
    if (System.currentTimeMillis() - lastUpdateCheck < 30 * 60_000) return
    lastUpdateCheck = System.currentTimeMillis()
    io.execute {
      try {
        val c = URL("https://api.github.com/repos/Seomidt/norstream/releases/tags/latest-norstream-tv").openConnection() as HttpURLConnection
        c.connectTimeout = 8000; c.readTimeout = 8000; c.setRequestProperty("Accept", "application/vnd.github+json")
        val remote = try { c.inputStream.bufferedReader().use { JSONObject(it.readText()).optString("body").trim().toLongOrNull() ?: 0L } } finally { c.disconnect() }
        val local = packageManager.getPackageInfo(packageName, 0).longVersionCode
        handler.post { if (alive && remote > local) { newerVersion = remote; addUpdateButton() } }
      } catch (_: Exception) { }
    }
  }
  private fun validImage(url: String): Boolean = Regex("https://image\\.tmdb\\.org/t/p/(w342|w1280)/[a-zA-Z0-9_-]+\\.(jpg|png|webp)").matches(url)
  private fun loadImage(url: String, view: ImageView) {
    if (!validImage(url)) return
    view.tag = url
    bitmaps.get(url)?.let { view.setImageBitmap(it); return }
    images.execute {
      try {
        val directory = File(cacheDir, "home-art").apply { mkdirs() }
        val name = MessageDigest.getInstance("SHA-256").digest(url.toByteArray()).joinToString("") { "%02x".format(it) }
        val file = File(directory, name)
        if (!file.exists()) {
          val connection = URL(url).openConnection() as HttpURLConnection
          connection.connectTimeout = 8000; connection.readTimeout = 8000
          connection.instanceFollowRedirects = false
          val bytes = try { connection.inputStream.use { input ->
            val out = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (out.size() <= 2_000_000) {
              val count = input.read(buffer)
              if (count < 0) break
              out.write(buffer, 0, count)
            }
            out.toByteArray()
          } } finally { connection.disconnect() }
          if (bytes.size > 2_000_000) return@execute
          file.writeBytes(bytes)
          // Begraens diskforbruget; ingen panelets billeder eller legitimationsoplysninger.
          var total = directory.listFiles()?.sumOf { it.length() } ?: 0L
          directory.listFiles()?.sortedBy { it.lastModified() }?.forEach {
            if (total > 40 * 1024 * 1024 && it != file) { val size = it.length(); if (it.delete()) total -= size }
          }
        }
        val bitmap = BitmapFactory.decodeFile(file.path) ?: return@execute
        bitmaps.put(url, bitmap)
        handler.post { if (alive && view.tag == url) view.setImageBitmap(bitmap) }
      } catch (_: Exception) { }
    }
  }
}
