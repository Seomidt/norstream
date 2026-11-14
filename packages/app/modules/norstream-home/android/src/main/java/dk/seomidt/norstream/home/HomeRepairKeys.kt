package dk.seomidt.norstream.home

import android.content.Context
import java.io.File
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPrivateCrtKey
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.RSAPublicKeySpec

/** En noegle kun paa denne installation. Eksporteres ikke med backup eller log. */
object HomeRepairKeys {
  fun load(context: Context): KeyPair {
    val file = File(context.noBackupFilesDir, "home-repair.pk8")
    val factory = KeyFactory.getInstance("RSA")
    if (file.exists() && file.length() in 1..8192) {
      try {
      val privateKey = factory.generatePrivate(PKCS8EncodedKeySpec(file.readBytes())) as RSAPrivateCrtKey
      val publicKey = factory.generatePublic(RSAPublicKeySpec(privateKey.modulus, privateKey.publicExponent))
      return KeyPair(publicKey, privateKey)
      } catch (_: Exception) { /* Beskadiget lokal noegle: dan en ny og bed om godkendelse igen. */ }
    }
    val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    val temp = File(context.noBackupFilesDir, "home-repair.tmp")
    temp.writeBytes(pair.private.encoded)
    check(temp.renameTo(file))
    return pair
  }
}
