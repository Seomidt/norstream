package dk.seomidt.norstream.home

import android.content.Context
import android.content.Intent
import android.app.UiModeManager
import android.content.res.Configuration
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.File

class NorStreamHomeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NorStreamHome")
    AsyncFunction("publish") { json: String ->
      val context = appContext.reactContext ?: return@AsyncFunction
      if (json.length > 200_000) return@AsyncFunction
      val data = JSONObject(json)
      if (data.optInt("version") != 1) return@AsyncFunction
      val target = File(context.filesDir, "norstream-home.json")
      val temp = File(context.filesDir, "norstream-home.tmp")
      temp.writeText(json)
      check(temp.renameTo(target))
      context.sendBroadcast(Intent("dk.seomidt.norstream.HOME_CHANGED").setPackage(context.packageName))
    }
    AsyncFunction("open") {
      val context = appContext.reactContext ?: return@AsyncFunction
      val mode = context.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
      if (mode.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION) {
        context.startActivity(Intent(context, HomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }
  }
}
