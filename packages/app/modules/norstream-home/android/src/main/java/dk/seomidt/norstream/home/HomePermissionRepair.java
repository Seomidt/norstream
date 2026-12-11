package dk.seomidt.norstream.home;

import java.io.*;
import java.net.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.math.BigInteger;
import java.security.*;
import java.security.interfaces.RSAPublicKey;
import java.util.Base64;
import javax.crypto.Cipher;

/** Engangsreparation paa den lokale boks. Ingen vaert, port eller kommando fra brugerinput. */
public final class HomePermissionRepair {
  static final int CNXN = 0x4e584e43, AUTH = 0x48545541, OPEN = 0x4e45504f;
  static final int OKAY = 0x59414b4f, WRTE = 0x45545257, CLSE = 0x45534c43;
  static final String COMMAND = "shell:appops set dk.seomidt.norstream ACCESS_RESTRICTED_SETTINGS allow && appops get dk.seomidt.norstream ACCESS_RESTRICTED_SETTINGS\0";
  private HomePermissionRepair() {}

  public static final class Attempt implements AutoCloseable {
    private final Socket socket = new Socket();
    public void run(KeyPair key) throws Exception {
      // Kun IPv4-loopback, aldrig LAN-soegning eller en ekstern ADB-vaert.
      java.util.Timer deadline = new java.util.Timer("norstream-home-deadline", true);
      deadline.schedule(new java.util.TimerTask() { public void run() { close(); } }, 90000L);
      try (Socket closing = socket) {
        socket.connect(new InetSocketAddress(InetAddress.getByAddress(new byte[]{127,0,0,1}), 5555), 2000);
        socket.setSoTimeout(60000);
        runProtocol(socket.getInputStream(), socket.getOutputStream(), key);
      } finally { deadline.cancel(); }
    }
    @Override public void close() { try { socket.close(); } catch (IOException ignored) {} }
  }

  static void runProtocol(InputStream input, OutputStream output, KeyPair key) throws Exception {
    send(output, CNXN, 0x01000000, 4096, "host::norstream-home\0".getBytes(StandardCharsets.UTF_8));
    boolean signed = false, offered = false, connected = false;
    for (int i = 0; i < 8; i++) {
      Packet packet = read(input);
      if (packet.command == CNXN) { connected = true; break; }
      if (packet.command != AUTH || packet.arg0 != 1 || packet.data.length != 20) throw new IOException("AUTH_PROTOCOL");
      if (!signed) {
        send(output, AUTH, 2, 0, sign(key, packet.data)); signed = true;
      } else if (!offered) {
        send(output, AUTH, 3, 0, publicKey(key)); offered = true;
      } else throw new IOException("AUTH_DENIED");
    }
    if (!connected) throw new IOException("AUTH_DENIED");
    send(output, OPEN, 1, 0, COMMAND.getBytes(StandardCharsets.UTF_8));
    int remote = 0;
    ByteArrayOutputStream result = new ByteArrayOutputStream();
    for (int count = 0; count < 64; count++) {
      Packet packet = read(input);
      if (packet.arg1 != 1) throw new IOException("STREAM_ID");
      if (packet.command == OKAY) {
        if (remote != 0 || packet.arg0 == 0) throw new IOException("STREAM_OPEN");
        remote = packet.arg0;
      } else if (packet.command == WRTE) {
        if (remote == 0 || packet.arg0 != remote || result.size() + packet.data.length > 8192) throw new IOException("STREAM_DATA");
        result.write(packet.data);
        send(output, OKAY, 1, remote, new byte[0]);
      } else if (packet.command == CLSE) {
        if (remote != 0 && packet.arg0 != remote) throw new IOException("STREAM_CLOSE");
        String text = new String(result.toByteArray(), StandardCharsets.UTF_8);
        if (!text.matches("(?s).*\\bACCESS_RESTRICTED_SETTINGS: allow(?:[;\\s].*|$)")) throw new IOException("PERMISSION_NOT_CONFIRMED");
        return;
      } else throw new IOException("STREAM_PROTOCOL");
    }
    throw new IOException("STREAM_LIMIT");
  }

  static byte[] sign(KeyPair pair, byte[] token) throws Exception {
    // ADB-tokenet er allerede en SHA-1-digest. SHA1withRSA ville hashe igen.
    byte[] prefix = {0x30,0x21,0x30,0x09,0x06,0x05,0x2b,0x0e,0x03,0x02,0x1a,0x05,0x00,0x04,0x14};
    byte[] digestInfo = new byte[prefix.length + token.length];
    System.arraycopy(prefix, 0, digestInfo, 0, prefix.length);
    System.arraycopy(token, 0, digestInfo, prefix.length, token.length);
    Cipher rsa = Cipher.getInstance("RSA/ECB/PKCS1Padding");
    rsa.init(Cipher.ENCRYPT_MODE, pair.getPrivate());
    return rsa.doFinal(digestInfo);
  }

  static byte[] publicKey(KeyPair pair) {
    RSAPublicKey key = (RSAPublicKey) pair.getPublic();
    BigInteger n = key.getModulus(), word = BigInteger.ONE.shiftLeft(32);
    ByteBuffer b = ByteBuffer.allocate(524).order(ByteOrder.LITTLE_ENDIAN);
    b.putInt(64);
    b.putInt(n.mod(word).modInverse(word).negate().mod(word).intValue());
    littleEndian(b, n);
    littleEndian(b, BigInteger.ONE.shiftLeft(4096).mod(n));
    b.putInt(key.getPublicExponent().intValue());
    return (Base64.getEncoder().encodeToString(b.array()) + " NorStream@TV\0").getBytes(StandardCharsets.UTF_8);
  }

  private static void littleEndian(ByteBuffer b, BigInteger value) {
    for (int i = 0; i < 64; i++) { b.putInt(value.intValue()); value = value.shiftRight(32); }
  }
  static void send(OutputStream out, int command, int arg0, int arg1, byte[] data) throws IOException {
    int sum = 0; for (byte value : data) sum += value & 255;
    ByteBuffer header = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN);
    header.putInt(command).putInt(arg0).putInt(arg1).putInt(data.length).putInt(sum).putInt(command ^ -1);
    out.write(header.array()); out.write(data); out.flush();
  }
  static Packet read(InputStream in) throws IOException {
    byte[] h = new byte[24]; new DataInputStream(in).readFully(h);
    ByteBuffer b = ByteBuffer.wrap(h).order(ByteOrder.LITTLE_ENDIAN);
    int command = b.getInt(), arg0 = b.getInt(), arg1 = b.getInt(), length = b.getInt(), checksum = b.getInt(), magic = b.getInt();
    if (magic != (command ^ -1) || length < 0 || length > 1048576) throw new IOException("PACKET_HEADER");
    byte[] data = new byte[length]; new DataInputStream(in).readFully(data);
    int sum = 0; for (byte value : data) sum += value & 255;
    if (sum != checksum) throw new IOException("PACKET_CHECKSUM");
    return new Packet(command, arg0, arg1, data);
  }
  static final class Packet {
    final int command, arg0, arg1; final byte[] data;
    Packet(int command, int arg0, int arg1, byte[] data) { this.command=command; this.arg0=arg0; this.arg1=arg1; this.data=data; }
  }
}
