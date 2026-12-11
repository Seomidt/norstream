package dk.seomidt.norstream.home;

import java.io.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.interfaces.RSAPublicKey;
import java.util.*;
import javax.crypto.Cipher;

public class HomePermissionRepairTest {
  static void check(boolean ok) { if (!ok) throw new AssertionError(); }
  static void packet(ByteArrayOutputStream out, int type, int a, int b, byte[] data) throws Exception {
    HomePermissionRepair.send(out,type,a,b,data);
  }
  static byte[] bytes(String s) { return s.getBytes(StandardCharsets.UTF_8); }
  static byte[] session(boolean auth, String answer) throws Exception {
    ByteArrayOutputStream input = new ByteArrayOutputStream();
    if (auth) {
      packet(input,HomePermissionRepair.AUTH,1,0,new byte[20]);
      packet(input,HomePermissionRepair.AUTH,1,0,new byte[20]);
    }
    packet(input,HomePermissionRepair.CNXN,0x01000000,4096,bytes("device::\0"));
    packet(input,HomePermissionRepair.OKAY,7,1,new byte[0]);
    packet(input,HomePermissionRepair.WRTE,7,1,bytes(answer));
    packet(input,HomePermissionRepair.CLSE,7,1,new byte[0]);
    return input.toByteArray();
  }
  static void fails(byte[] input, KeyPair key) throws Exception {
    try { HomePermissionRepair.runProtocol(new ByteArrayInputStream(input),new ByteArrayOutputStream(),key); }
    catch (IOException expected) { return; }
    throw new AssertionError("ugyldigt svar blev accepteret");
  }
  public static void main(String[] args) throws Exception {
    KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA"); generator.initialize(2048);
    KeyPair key = generator.generateKeyPair();
    byte[] token = new byte[20]; new SecureRandom().nextBytes(token);
    Cipher rsa = Cipher.getInstance("RSA/ECB/PKCS1Padding"); rsa.init(Cipher.DECRYPT_MODE,key.getPublic());
    byte[] decoded = rsa.doFinal(HomePermissionRepair.sign(key,token));
    check(decoded.length==35 && Arrays.equals(token,Arrays.copyOfRange(decoded,15,35)));
    byte[] publicData = HomePermissionRepair.publicKey(key);
    String publicText = new String(publicData,StandardCharsets.UTF_8);
    check(publicText.endsWith(" NorStream@TV\0"));
    ByteBuffer publicBuffer = ByteBuffer.wrap(Base64.getDecoder().decode(publicText.split(" ")[0])).order(ByteOrder.LITTLE_ENDIAN);
    check(publicBuffer.capacity()==524 && publicBuffer.getInt()==64);
    long inverse=publicBuffer.getInt() & 0xffffffffL;
    long firstWord=((RSAPublicKey)key.getPublic()).getModulus().longValue() & 0xffffffffL;
    check(((firstWord*inverse)&0xffffffffL)==0xffffffffL);
    for (boolean auth : new boolean[]{false,true}) {
      ByteArrayOutputStream output = new ByteArrayOutputStream();
      HomePermissionRepair.runProtocol(new ByteArrayInputStream(session(auth,"ACCESS_RESTRICTED_SETTINGS: allow\n")),output,key);
      ByteArrayInputStream sent = new ByteArrayInputStream(output.toByteArray());
      check(HomePermissionRepair.read(sent).command==HomePermissionRepair.CNXN);
      if (auth) {
        var signature=HomePermissionRepair.read(sent); check(signature.command==HomePermissionRepair.AUTH && signature.arg0==2 && signature.data.length==256);
        var offered=HomePermissionRepair.read(sent); check(offered.command==HomePermissionRepair.AUTH && offered.arg0==3);
      }
      var open=HomePermissionRepair.read(sent); check(open.command==HomePermissionRepair.OPEN);
      check(new String(open.data,StandardCharsets.UTF_8).equals(HomePermissionRepair.COMMAND));
      check(!HomePermissionRepair.COMMAND.contains("WRITE_SECURE_SETTINGS"));
      check(!HomePermissionRepair.COMMAND.contains("enabled_accessibility_services"));
      check(HomePermissionRepair.read(sent).command==HomePermissionRepair.OKAY);
      check(sent.available()==0);
    }
    fails(session(false,"ACCESS_RESTRICTED_SETTINGS: deny\n"),key);
    fails(session(false,"Unknown operation ACCESS_RESTRICTED_SETTINGS\n"),key);
    fails(session(false,"ACCESS_RESTRICTED_SETTINGS: allow_invalid\n"),key);
    byte[] corrupt=session(false,"ACCESS_RESTRICTED_SETTINGS: allow\n"); corrupt[20]^=1; fails(corrupt,key);
    fails(new byte[3],key);
    ByteArrayOutputStream badAuth=new ByteArrayOutputStream(); packet(badAuth,HomePermissionRepair.AUTH,1,0,new byte[5]); fails(badAuth.toByteArray(),key);
    ByteArrayOutputStream wrongId=new ByteArrayOutputStream();
    packet(wrongId,HomePermissionRepair.CNXN,0x01000000,4096,bytes("device::\0"));
    packet(wrongId,HomePermissionRepair.OKAY,7,2,new byte[0]); fails(wrongId.toByteArray(),key);
    System.out.println("Lokal Hjem-reparation: RSA, offentlig noegle, godkendelse, fast kommando, afvisning og protokolfejl OK");
  }
}
