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
    readSnapshot()
    handler.removeCallbacks(tick)
    handler.post(tick)
  }
  override fun onPause() {
    handler.removeCallbacks(tick)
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
    if (isDefaultHome()) { (body.getChildAt(0) as? LinearLayout)?.getChildAt(1)?.requestFocus() } else super.onBackPressed()
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
  private fun row() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
  private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
  private fun label(text: String, size: Float = 16f, color: Int = Color.WHITE) = TextView(this).apply {
    this.text = text; textSize = size; setTextColor(color); includeFontPadding = false
  }
  private fun shape(fill: Int, stroke: Int = Color.TRANSPARENT, radius: Float = 14f) = GradientDrawable().apply {
    setColor(fill); cornerRadius = dp(radius.toInt()).toFloat(); setStroke(dp(2), stroke)
  }
  private fun focus(view: View, fill: Int = panel) {
    view.isFocusable = true; view.isFocusableInTouchMode = false
    view.background = shape(fill)
    view.setOnFocusChangeListener { v, yes ->
      v.background = shape(if (yes) Color.rgb(30, 59, 79) else fill, if (yes) Color.WHITE else Color.TRANSPARENT)
      v.animate().scaleX(if (yes) 1.025f else 1f).scaleY(if (yes) 1.025f else 1f).setDuration(90).start()
      if (yes) v.elevation = dp(4).toFloat() else v.elevation = 0f
    }
  }
  private fun button(text: String, action: () -> Unit): TextView = label(text, 15f).apply {
    gravity = Gravity.CENTER; setPadding(dp(18), dp(12), dp(18), dp(12))
    focus(this); setOnClickListener { action() }
    layoutParams = LinearLayout.LayoutParams(-2, -2).apply { setMargins(0, 0, dp(8), 0) }
  }
  private fun heading(text: String) { body.addView(label(text, 19f).apply {
    typeface = Typeface.DEFAULT_BOLD; setPadding(0, dp(18), 0, dp(10))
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
    scroll = ScrollView(this).apply { setBackgroundColor(bg); isFillViewport = true; clipToPadding = false }
    body = column().apply { setPadding(dp(28), dp(16), dp(28), dp(28)); clipChildren = false; clipToPadding = false }
    scroll.addView(body)
    setContentView(scroll)
    val nav = row()
    nav.addView(label("N  NorStream Home", 21f, blue).apply { typeface = Typeface.DEFAULT_BOLD }, LinearLayout.LayoutParams(0, dp(44), 1f))
    for ((title, target) in listOf("Hjem" to "home", "Film" to "movies", "Serier" to "series", "Apps" to "apps")) {
      nav.addView(button(title) { page = target; render() }.apply { tag = "nav" })
    }
    nav.addView(button("⚙") { setup() }.apply { contentDescription = "Indstillinger for startskærm"; tag = "nav" })
    clock = label("", 17f, muted).apply { gravity = Gravity.CENTER; minWidth = dp(60) }
    nav.addView(clock)
    body.addView(nav)
    if (newerVersion > 0) addUpdateButton()
    if (!getPreferences(0).getBoolean("setup_seen", false)) {
      body.addView(button("Velkommen · Brug som startskærm") { setup() })
    }
    if (page == "apps") {
      heading("Alle apps")
      appGrid()
    } else {
      hero()
      heading("Dine apps")
      appsRow()
      val continuing = entries("continuing")
      if (continuing.isNotEmpty()) { heading("Se videre"); shelf(continuing, false) }
      val newest = entries("newest")
      heading(if (page == "series") "Nye serier i din pakke" else if (page == "movies") "Nye film i din pakke" else "Nyt i din pakke")
      if (newest.isEmpty()) {
        body.addView(label("Åbn NorStream for at hente og bekræfte filmforslag fra din pakke.\nKun titler med bekræftet klassifikation vises her.", 15f, muted))
        body.addView(button("Opdater filmforslag i NorStream") { openNorstream("norstream://home/home") })
      } else shelf(newest, true)
    }
    body.post { if (alive) { (nav.getChildAt(1) as? TextView)?.requestFocus(); tick.runOnce() } }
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
    val frame = FrameLayout(this).apply { background = shape(panel); clipToOutline = true }
    val heroHeight = dp(205)
    if (item != null) {
      val art = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
      frame.addView(art, FrameLayout.LayoutParams(-1, -1))
      loadImage(item.optString("backdrop"), art)
    }
    frame.addView(View(this).apply { background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
      intArrayOf(bg, Color.argb(245, 7, 16, 29), Color.argb(15, 7, 16, 29))) }, FrameLayout.LayoutParams(-1, -1))
    val content = column().apply { setPadding(dp(25), dp(20), dp(25), dp(15)) }
    content.addView(label("ANBEFALET FRA NORSTREAM", 12f, blue))
    content.addView(label(item?.optString("title") ?: "Dit TV. Din startskærm.", 31f).apply {
      typeface = Typeface.DEFAULT_BOLD; maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END
      setPadding(0, dp(7), 0, dp(6))
    })
    content.addView(label(item?.optString("description")?.takeIf { it.isNotBlank() } ?: "Dine apps og underholdning samlet ét sted.", 14f, muted).apply {
      maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END
    }, LinearLayout.LayoutParams(dp(420), dp(43)))
    content.addView(button("Åbn i NorStream  ›") { openNorstream(item?.optString("uri") ?: "norstream://home/home") })
    frame.addView(content, FrameLayout.LayoutParams(-1, -1))
    body.addView(frame, LinearLayout.LayoutParams(-1, heroHeight).apply { topMargin = dp(14) })
  }
  private fun horizontal(): LinearLayout {
    val list = row().apply { clipChildren = false; clipToPadding = false; setPadding(dp(3), dp(4), dp(3), dp(4)) }
    body.addView(HorizontalScrollView(this).apply {
      isHorizontalScrollBarEnabled = false; clipToPadding = false; addView(list)
    })
    return list
  }
  private fun shelf(titles: List<JSONObject>, portrait: Boolean) {
    val list = horizontal()
    for (item in titles) {
      val tile = column().apply { setPadding(dp(5), dp(5), dp(5), dp(7)) }
      val width = if (portrait) 112 else 190
      val art = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
      tile.addView(art, LinearLayout.LayoutParams(-1, dp(if (portrait) 145 else 90)))
      loadImage(if (portrait) item.optString("poster") else item.optString("backdrop").takeIf { validImage(it) } ?: item.optString("poster"), art)
      tile.addView(label(item.optString("title"), 13f).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END; setPadding(dp(3), dp(6), 0, 0) })
      if (!portrait) tile.addView(ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
        max = 1000; progress = (1000 * item.optDouble("progress", 0.0)).toInt().coerceIn(0, 1000)
        progressTintList = android.content.res.ColorStateList.valueOf(blue)
      }, LinearLayout.LayoutParams(-1, dp(5)).apply { topMargin = dp(6) })
      focus(tile)
      tile.contentDescription = item.optString("title") + if (portrait) " · Åbn i NorStream" else " · Fortsæt i NorStream"
      tile.setOnClickListener { openNorstream(item.optString("uri")) }
      list.addView(tile, LinearLayout.LayoutParams(dp(width), -2).apply { rightMargin = dp(12) })
    }
  }
  private fun installed(): List<ResolveInfo> {
    val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)
    return packageManager.queryIntentActivities(intent, 0).distinctBy { it.activityInfo.packageName }
      .sortedWith(compareBy<ResolveInfo> { if (it.activityInfo.packageName == packageName) 0 else 1 }
        .thenBy { it.loadLabel(packageManager).toString().lowercase() })
  }
  private fun appTile(info: ResolveInfo): View {
    val tile = column().apply { gravity = Gravity.CENTER; setPadding(dp(8), dp(6), dp(8), dp(5)) }
    val icon = ImageView(this).apply { setImageDrawable(info.loadIcon(packageManager)); scaleType = ImageView.ScaleType.FIT_CENTER }
    tile.addView(icon, LinearLayout.LayoutParams(dp(38), dp(38)))
    val name = info.loadLabel(packageManager).toString()
    tile.addView(label(name, 12f).apply { maxLines = 1; gravity = Gravity.CENTER; ellipsize = android.text.TextUtils.TruncateAt.END })
    tile.contentDescription = "Åbn $name"
    focus(tile)
    tile.setOnClickListener {
      if (info.activityInfo.packageName == packageName) openNorstream("norstream://home/home")
      else safeStart(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)
        .setComponent(ComponentName(info.activityInfo.packageName, info.activityInfo.name)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    return tile
  }
  private fun appsRow() {
    val list = horizontal()
    for (info in installed().take(8)) list.addView(appTile(info), LinearLayout.LayoutParams(dp(102), dp(66)).apply { rightMargin = dp(10) })
    list.addView(button("Alle apps  ›") { page = "apps"; render() })
  }
  private fun appGrid() {
    for (group in installed().chunked(6)) {
      val line = row().apply { setPadding(0, dp(8), 0, dp(8)) }
      for (info in group) line.addView(appTile(info), LinearLayout.LayoutParams(0, dp(88), 1f).apply { rightMargin = dp(10) })
      body.addView(line)
    }
    body.addView(button("Boksens indstillinger") { safeStart(Intent(Settings.ACTION_SETTINGS)) })
  }
  private fun isDefaultHome(): Boolean = packageManager.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0)?.activityInfo?.name == HomeActivity::class.java.name
  private fun setup() {
    val choices = arrayOf(if (isDefaultHome()) "NorStream Home er din startskærm ✓" else "Brug som startskærm", "Åbn NorStream-indstillinger", "Vælg en anden startskærm", "Boksens indstillinger")
    AlertDialog.Builder(this).setTitle("NorStream Home").setMessage(null as String?)
      .setItems(choices) { _, which -> when (which) {
        0 -> chooseHome()
        1 -> openNorstream("norstream://home/settings")
        2 -> safeStart(Intent(Settings.ACTION_HOME_SETTINGS))
        3 -> safeStart(Intent(Settings.ACTION_SETTINGS))
      } }.setNegativeButton("Luk", null).show()
    getPreferences(0).edit().putBoolean("setup_seen", true).apply()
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
