// The download of the app's update (Updater.java), with no Android in it so that a plain `java` test can run it
// (tools/android-java.mjs): it survives a network that drops. A connection that breaks is retried with a pause that
// grows, asking the server for the rest of the file (`Range: bytes=<done>-`) and appending it; a server that ignores
// Range (answers 200) is read again from the start. The SHA-256 is of the whole file, however many connections it
// took: the bytes already on disk go into the digest before the rest is appended.

package app.repackshot;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.function.BooleanSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class Download {
    private Download() {}

    /** A failure with the page's error code (`download`, `disk-full`, `install`, `cancelled`). */
    static final class Failure extends Exception {
        private static final long serialVersionUID = 1L;
        final String code;

        Failure(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    /** Where the download reports to. */
    interface Progress {
        void update(long done, long total);
    }

    /** Waits between two tries; replaced by a test. */
    interface Sleeper {
        void sleep(long ms) throws InterruptedException;
    }

    /** What a download does: how patient it is, and what it requires of the server. */
    static final class Options {
        /** Tries in a row that bring no new byte before the download is given up. */
        int tries = 5;
        /** All the tries of one download, progress or not. */
        int maxAttempts = 60;
        int connectTimeoutMs = 15_000;
        int readTimeoutMs = 30_000;
        /** The address (after the redirects) must be https. Only a test turns this off. */
        boolean requireHttps = true;
        Sleeper sleeper = Thread::sleep;
        String userAgent = "Repackshot-Android";
    }

    // ------------------------------------------------------------------ decisions (pure)

    /** The pause before try number `failed` (1 for the first retry): 1 s, 2 s, 4 s, 8 s, 16 s, 30 s at most. */
    static long backoffMs(int failed) {
        if (failed < 1) return 0;
        return Math.min(30_000L, 1000L << Math.min(failed - 1, 5));
    }

    /** Whether an HTTP answer is worth another try: the server's trouble and being told to wait, not a refusal. */
    static boolean retryableStatus(int code) {
        return code == 408 || code == 429 || code >= 500;
    }

    /**
     * What to do with the answer to a request that started at `offset`: append the body (206 from the right byte),
     * take the body as the whole file (200: the server ignored Range), the file is already complete (416 at its end),
     * throw the partial file away and ask again (a 206 from another byte, a 416 elsewhere), try later, or give up.
     */
    enum Reply { APPEND, RESTART, COMPLETE, DISCARD, RETRY, FAIL }

    static Reply replyTo(int code, long offset, String contentRange) {
        if (code == 206) return offset == 0 ? Reply.RETRY : rangeStart(contentRange) == offset ? Reply.APPEND : Reply.DISCARD;
        if (code == 200) return Reply.RESTART;
        if (code == 416) return offset == 0 ? Reply.RETRY : rangeTotal(contentRange) == offset ? Reply.COMPLETE : Reply.DISCARD;
        return retryableStatus(code) ? Reply.RETRY : Reply.FAIL;
    }

    private static final Pattern RANGE = Pattern.compile("bytes\\s+(\\d+)-(\\d+)/(\\d+|\\*)");
    private static final Pattern UNSATISFIED = Pattern.compile("bytes\\s+\\*/(\\d+)");

    /** The first byte of `Content-Range: bytes 100-199/200`; -1 when it is not one. */
    static long rangeStart(String contentRange) {
        if (contentRange == null) return -1;
        Matcher m = RANGE.matcher(contentRange.trim());
        return m.matches() ? Long.parseLong(m.group(1)) : -1;
    }

    /** The whole size in a `Content-Range` (`bytes 100-199/200` or `bytes *&#47;200`); -1 when unknown. */
    static long rangeTotal(String contentRange) {
        if (contentRange == null) return -1;
        String s = contentRange.trim();
        Matcher m = RANGE.matcher(s);
        if (m.matches()) return m.group(3).equals("*") ? -1 : Long.parseLong(m.group(3));
        m = UNSATISFIED.matcher(s);
        return m.matches() ? Long.parseLong(m.group(1)) : -1;
    }

    /**
     * Whether a package already on disk is the one the release's sums name: the file is there and its SHA-256 is the
     * sum. Then nothing is downloaded again.
     */
    static boolean verified(File file, String wantHex) {
        if (wantHex == null || !file.isFile()) return false;
        try {
            return hex(digestOf(file, file.length())).equals(wantHex.toLowerCase(Locale.ROOT));
        } catch (IOException e) {
            return false;
        }
    }

    static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(Character.forDigit((b >> 4) & 15, 16)).append(Character.forDigit(b & 15, 16));
        return sb.toString();
    }

    /** The SHA-256 of the first `length` bytes of a file. */
    static byte[] digestOf(File file, long length) throws IOException {
        return digestInto(newDigest(), file, length).digest();
    }

    private static MessageDigest newDigest() throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("no SHA-256 on this device", e);
        }
    }

    private static MessageDigest digestInto(MessageDigest sha, File file, long length) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[64 * 1024];
            long left = length;
            while (left > 0) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, left));
                if (n < 0) throw new IOException(file + " is shorter than " + length);
                sha.update(buf, 0, n);
                left -= n;
            }
        }
        return sha;
    }

    /** The SHA-256 a sums file gives for `name` (`<hex>  <name>` or `<hex> *<name>` per line), lower case; or null. */
    static String sumFor(String sums, String name) {
        for (String line : sums.split("\\r?\\n")) {
            String l = line.trim();
            int space = l.indexOf(' ');
            if (space != 64) continue;
            String hex = l.substring(0, 64).toLowerCase(Locale.ROOT);
            String file = l.substring(64).trim();
            if (file.startsWith("*")) file = file.substring(1);
            if (file.equals(name) && hex.matches("[0-9a-f]{64}")) return hex;
        }
        return null;
    }

    // ------------------------------------------------------------------ the download

    /** A small text (the sums): the bytes, read again from the start if the connection breaks. */
    static byte[] bytes(String url, long limit, Options o, BooleanSupplier cancelled) throws Failure {
        ByteArrayOutputStream memory = new ByteArrayOutputStream();
        run(url, null, memory, limit, o, cancelled, null);
        return memory.toByteArray();
    }

    /**
     * Downloads `url` into `to`, keeping what an earlier try left there: the file is continued, not started again.
     * Answers the SHA-256 (hex) of the whole file. `Failure("download")` when the tries are spent: the partial file
     * stays, for the next time.
     */
    static String file(String url, File to, long limit, Options o, BooleanSupplier cancelled, Progress progress) throws Failure {
        return run(url, to, null, limit, o, cancelled, progress);
    }

    private static String run(String url, File to, ByteArrayOutputStream memory, long limit, Options o, BooleanSupplier cancelled, Progress progress) throws Failure {
        int idle = 0;
        long total = -1;
        String last = "";
        for (int attempt = 1; attempt <= o.maxAttempts; attempt++) {
            if (cancelled.getAsBoolean()) throw new Failure("cancelled", "cancelled");
            long offset = to != null && to.isFile() ? to.length() : 0;
            if (memory != null) memory.reset();
            long before = offset;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(o.connectTimeoutMs);
                c.setReadTimeout(o.readTimeoutMs);
                c.setInstanceFollowRedirects(true);
                c.setRequestProperty("Accept", "application/octet-stream");
                c.setRequestProperty("User-Agent", o.userAgent);
                // The bytes are not compressed in transit: a Range is of the file as it is.
                c.setRequestProperty("Accept-Encoding", "identity");
                if (offset > 0) c.setRequestProperty("Range", "bytes=" + offset + "-");
                int code = c.getResponseCode();
                if (o.requireHttps && !"https".equals(c.getURL().getProtocol())) throw new Failure("download", "the download left https");
                Reply reply = replyTo(code, offset, c.getHeaderField("Content-Range"));
                if (reply == Reply.FAIL) throw new Failure("download", url + " answered " + code);
                if (reply == Reply.COMPLETE) return hex(digestOf(to, offset));
                if (reply == Reply.DISCARD) {
                    if (to != null && to.exists() && !to.delete()) throw new IOException("cannot replace " + to);
                    last = url + ": the partial file does not fit the server's";
                    continue;
                }
                if (reply == Reply.RETRY) {
                    last = url + " answered " + code;
                } else {
                    if (reply == Reply.RESTART) offset = 0;
                    long length = c.getContentLengthLong();
                    total = length < 0 ? -1 : offset + length;
                    if (total > limit) throw new Failure("download", "the file is larger than expected: " + total);
                    if (progress != null && total > 0) progress.update(offset, total);
                    long done = transfer(c, to, memory, offset, total, limit, cancelled, progress);
                    if (total > 0 && done != total) throw new IOException("the download stopped at " + done + " of " + total);
                    return to == null ? "" : hex(digestOf(to, done));
                }
            } catch (Failure f) {
                throw f;
            } catch (IOException e) {
                if (cancelled.getAsBoolean()) throw new Failure("cancelled", "cancelled");
                String text = String.valueOf(e.getMessage());
                if (text.contains("ENOSPC")) throw new Failure("disk-full", url + ": " + e);
                last = url + ": " + e;
            } finally {
                if (c != null) c.disconnect();
            }
            // The try failed. It counts against the patience only if it brought nothing.
            long now = to != null && to.isFile() ? to.length() : 0;
            idle = now > before ? 1 : idle + 1;
            if (idle > o.tries) break;
            try {
                o.sleeper.sleep(backoffMs(idle));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new Failure("cancelled", "cancelled");
            }
        }
        throw new Failure("download", last.isEmpty() ? url + ": gave up" : last);
    }

    /** Copies the body to the file (appending after `offset` bytes) or the memory; answers how many bytes the file has. */
    private static long transfer(HttpURLConnection c, File to, ByteArrayOutputStream memory, long offset, long total, long limit, BooleanSupplier cancelled, Progress progress) throws IOException, Failure {
        long done = offset;
        if (to != null && offset == 0 && to.exists() && !to.delete()) throw new IOException("cannot replace " + to);
        try (InputStream in = c.getInputStream(); OutputStream out = to == null ? memory : new FileOutputStream(to, offset > 0)) {
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) {
                if (cancelled.getAsBoolean() || Thread.currentThread().isInterrupted()) throw new Failure("cancelled", "cancelled");
                done += n;
                if (done > limit) throw new Failure("download", "the file is larger than expected");
                out.write(buf, 0, n);
                if (progress != null) progress.update(done, total);
            }
        }
        // A break leaves what was written before it: the next try continues from there.
        return done;
    }
}
