// Tests of the app's download (packaging/android/.../Download.java), run by tools/android-javac.mjs with a plain
// `java`: no JUnit, no Android. A local HTTP server plays the release's host: one that drops the connection halfway,
// one that serves a Range request, one that ignores it, one that is busy for a while.

package app.repackshot;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Random;
import java.util.concurrent.atomic.AtomicInteger;

public final class DownloadTest {
    private static int checks;
    private static final byte[] DATA = new byte[3 * 1024 * 1024 + 123];
    private static String sha;
    private static HttpServer server;
    private static String base;
    /** The Range header of each request, in order ("" when there was none). */
    private static final List<String> seen = new ArrayList<>();
    private static final java.util.Map<String, HttpHandler> handlers = new java.util.HashMap<>();

    public static void main(String[] args) throws Exception {
        new Random(7).nextBytes(DATA);
        sha = Download.hex(MessageDigest.getInstance("SHA-256").digest(DATA));
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();
        try {
            pure();
            dropAndResume();
            rangeIgnored();
            nextTapResumes();
            busyThenFine();
            refusal();
            alreadyComplete();
            garbagePartial();
            cancelled();
            textRetries();
            verifiedFile();
        } finally {
            server.stop(0);
        }
        System.out.println("DownloadTest: " + checks + " checks passed");
    }

    // ------------------------------------------------------------------ helpers

    private static void check(boolean ok, String what) {
        checks++;
        if (!ok) throw new AssertionError(what);
    }

    private static void eq(Object got, Object want, String what) {
        check(want.equals(got), what + ": got " + got + ", want " + want);
    }

    private static void route(String path, HttpHandler h) {
        if (!handlers.containsKey(path)) server.createContext(path, x -> handlers.get(path).handle(x));
        handlers.put(path, h);
    }

    private static Download.Options fast(List<Long> pauses) {
        Download.Options o = new Download.Options();
        o.requireHttps = false;
        o.readTimeoutMs = 5_000;
        o.sleeper = pauses::add;
        return o;
    }

    private static File temp() throws IOException {
        File dir = Files.createTempDirectory("rs-dl").toFile();
        dir.deleteOnExit();
        return new File(dir, "Repackshot-9.9.9-android-tablet.apk.part");
    }

    private static void send(HttpExchange x, int code, byte[] body, int from, int to, String contentRange) throws IOException {
        if (contentRange != null) x.getResponseHeaders().set("Content-Range", contentRange);
        x.sendResponseHeaders(code, to - from);
        try (OutputStream out = x.getResponseBody()) {
            out.write(body, from, to - from);
        }
    }

    /** Sends the headers of the whole body and `cut` bytes of it, then breaks the connection. */
    private static void drop(HttpExchange x, int code, int from, int cut, String contentRange) throws IOException {
        if (contentRange != null) x.getResponseHeaders().set("Content-Range", contentRange);
        x.sendResponseHeaders(code, DATA.length - from);
        OutputStream out = x.getResponseBody();
        out.write(DATA, from, cut);
        out.flush();
        try {
            x.close();
        } catch (RuntimeException | Error e) {
            // The server complains that the body is short: that is the point.
        }
    }

    /** A host that supports Range, and breaks the first `drops` connections after `cut` bytes of what it was asked. */
    private static HttpHandler resumable(AtomicInteger drops, int cut) {
        return x -> {
            String range = x.getRequestHeaders().getFirst("Range");
            synchronized (seen) {
                seen.add(range == null ? "" : range);
            }
            int from = 0;
            if (range != null) from = Integer.parseInt(range.replaceAll("[^0-9]*([0-9]+)-.*", "$1"));
            if (from >= DATA.length) {
                x.getResponseHeaders().set("Content-Range", "bytes */" + DATA.length);
                x.sendResponseHeaders(416, -1);
                x.close();
                return;
            }
            String cr = range == null ? null : "bytes " + from + "-" + (DATA.length - 1) + "/" + DATA.length;
            if (drops.getAndDecrement() > 0) drop(x, range == null ? 200 : 206, from, cut, cr);
            else send(x, range == null ? 200 : 206, DATA, from, DATA.length, cr);
        };
    }

    // ------------------------------------------------------------------ tests

    private static void pure() {
        eq(Download.backoffMs(0), 0L, "no pause before the first try");
        eq(Download.backoffMs(1), 1000L, "first pause");
        eq(Download.backoffMs(2), 2000L, "second pause");
        eq(Download.backoffMs(5), 16000L, "fifth pause");
        eq(Download.backoffMs(6), 30000L, "pauses stop growing at 30 s");
        eq(Download.backoffMs(500), 30000L, "and stay there");
        check(Download.retryableStatus(503) && Download.retryableStatus(500) && Download.retryableStatus(429) && Download.retryableStatus(408), "server trouble is retried");
        check(!Download.retryableStatus(404) && !Download.retryableStatus(403) && !Download.retryableStatus(401), "a refusal is not");

        eq(Download.rangeStart("bytes 100-199/200"), 100L, "range start");
        eq(Download.rangeTotal("bytes 100-199/200"), 200L, "range total");
        eq(Download.rangeTotal("bytes */200"), 200L, "unsatisfied range total");
        eq(Download.rangeTotal("bytes 0-9/*"), -1L, "unknown total");
        eq(Download.rangeStart("garbage"), -1L, "not a range");
        eq(Download.rangeStart(null), -1L, "no range");

        eq(Download.replyTo(206, 100, "bytes 100-199/200"), Download.Reply.APPEND, "206 from the right byte is appended");
        eq(Download.replyTo(206, 100, "bytes 0-199/200"), Download.Reply.DISCARD, "206 from another byte is not");
        eq(Download.replyTo(206, 100, null), Download.Reply.DISCARD, "206 without Content-Range is not");
        eq(Download.replyTo(206, 0, "bytes 0-9/10"), Download.Reply.RETRY, "206 to a request without Range is odd");
        eq(Download.replyTo(200, 100, null), Download.Reply.RESTART, "200: the server ignored Range, start again");
        eq(Download.replyTo(200, 0, null), Download.Reply.RESTART, "200 from the start");
        eq(Download.replyTo(416, 200, "bytes */200"), Download.Reply.COMPLETE, "416 at the end: it is complete");
        eq(Download.replyTo(416, 300, "bytes */200"), Download.Reply.DISCARD, "416 beyond the end: the half is wrong");
        eq(Download.replyTo(503, 0, null), Download.Reply.RETRY, "503");
        eq(Download.replyTo(404, 0, null), Download.Reply.FAIL, "404");

        String sums = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  Repackshot-1.0.0-windows-x64-setup.exe\r\n"
            + "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB *Repackshot-1.0.0-android-tablet.apk\n"
            + "cccc  short.txt\n";
        eq(Download.sumFor(sums, "Repackshot-1.0.0-android-tablet.apk"), "b".repeat(64), "sum with a star, upper case read as lower");
        eq(Download.sumFor(sums, "Repackshot-1.0.0-windows-x64-setup.exe"), "a".repeat(64), "sum with two spaces and CRLF");
        check(Download.sumFor(sums, "short.txt") == null, "a short hash is no sum");
        check(Download.sumFor(sums, "other.apk") == null, "a file that is not listed");
    }

    /** The connection breaks halfway: the rest is asked for with Range, appended, and the file is exact. */
    private static void dropAndResume() throws Exception {
        seen.clear();
        route("/drop", resumable(new AtomicInteger(1), 1_300_000));
        File to = temp();
        List<Long> pauses = new ArrayList<>();
        long[] last = {0, 0};
        String got = Download.file(base + "/drop", to, 512L << 20, fast(pauses), () -> false, (d, t) -> {
            last[0] = d;
            last[1] = t;
        });
        eq(got, sha, "drop and resume: the SHA-256 of the whole file");
        check(Arrays.equals(Files.readAllBytes(to.toPath()), DATA), "drop and resume: the exact bytes");
        eq(seen.size(), 2, "drop and resume: two requests");
        eq(seen.get(0), "", "drop and resume: the first asks for everything");
        check(seen.get(1).startsWith("bytes=") && seen.get(1).endsWith("-"), "drop and resume: the second asks for the rest: " + seen.get(1));
        long asked = Long.parseLong(seen.get(1).substring(6, seen.get(1).length() - 1));
        check(asked > 0 && asked <= 1_300_000, "drop and resume: from the bytes that arrived (" + asked + ")");
        eq(pauses.size(), 1, "drop and resume: one pause");
        eq(pauses.get(0), 1000L, "drop and resume: of a second");
        eq(last[0], (long) DATA.length, "drop and resume: the progress ends at the size");
        eq(last[1], (long) DATA.length, "drop and resume: of the whole file");

        // Dropped three times in a row: still within the patience, still exact.
        seen.clear();
        route("/drop3", resumable(new AtomicInteger(3), 700_000));
        File to3 = temp();
        eq(Download.file(base + "/drop3", to3, 512L << 20, fast(new ArrayList<>()), () -> false, null), sha, "three drops");
        check(Arrays.equals(Files.readAllBytes(to3.toPath()), DATA), "three drops: the exact bytes");
        eq(seen.size(), 4, "three drops: four requests");
    }

    /** A host that ignores Range and gives 200 with everything: the file is started again, never doubled. */
    private static void rangeIgnored() throws Exception {
        AtomicInteger n = new AtomicInteger();
        seen.clear();
        route("/norange", x -> {
            String range = x.getRequestHeaders().getFirst("Range");
            seen.add(range == null ? "" : range);
            if (n.getAndIncrement() == 0) drop(x, 200, 0, 900_000, null);
            else send(x, 200, DATA, 0, DATA.length, null);
        });
        File to = temp();
        String got = Download.file(base + "/norange", to, 512L << 20, fast(new ArrayList<>()), () -> false, null);
        eq(got, sha, "range ignored: the SHA-256");
        eq(to.length(), (long) DATA.length, "range ignored: not a byte more");
        check(Arrays.equals(Files.readAllBytes(to.toPath()), DATA), "range ignored: the exact bytes");
        check(seen.get(1).startsWith("bytes="), "range ignored: it was asked");
    }

    /** The tries run out (the network is gone): the half stays, and the next tap goes on from it. */
    private static void nextTapResumes() throws Exception {
        seen.clear();
        AtomicInteger first = new AtomicInteger();
        route("/gone", x -> {
            if (first.getAndIncrement() == 0) drop(x, 200, 0, 200_000, null);
            else x.sendResponseHeaders(503, -1);
            x.close();
        });
        File to = temp();
        Download.Options o = fast(new ArrayList<>());
        o.tries = 2;
        try {
            Download.file(base + "/gone", to, 512L << 20, o, () -> false, null);
            check(false, "gone: it should have failed");
        } catch (Download.Failure f) {
            eq(f.code, "download", "gone: the code");
        }
        check(to.length() > 0 && to.length() <= 200_000, "gone: the half is kept (" + to.length() + ")");
        long half = to.length();
        seen.clear();
        route("/gone", resumable(new AtomicInteger(0), 0));
        String got = Download.file(base + "/gone", to, 512L << 20, fast(new ArrayList<>()), () -> false, null);
        eq(got, sha, "next tap: the SHA-256");
        eq(seen.size(), 1, "next tap: one request");
        eq(seen.get(0), "bytes=" + half + "-", "next tap: it asks for the rest only");
        check(Arrays.equals(Files.readAllBytes(to.toPath()), DATA), "next tap: the exact bytes");

        // With no progress at all the patience is spent after `tries` pauses.
        route("/dead", x -> x.sendResponseHeaders(503, -1));
        List<Long> pauses = new ArrayList<>();
        Download.Options dead = fast(pauses);
        try {
            Download.file(base + "/dead", temp(), 512L << 20, dead, () -> false, null);
            check(false, "dead: it should have failed");
        } catch (Download.Failure f) {
            eq(f.code, "download", "dead: the code");
        }
        eq(pauses, Arrays.asList(1000L, 2000L, 4000L, 8000L, 16000L), "dead: five pauses that grow");
    }

    private static void busyThenFine() throws Exception {
        AtomicInteger n = new AtomicInteger();
        route("/busy", x -> {
            if (n.getAndIncrement() < 2) x.sendResponseHeaders(503, -1);
            else send(x, 200, DATA, 0, DATA.length, null);
            x.close();
        });
        File to = temp();
        eq(Download.file(base + "/busy", to, 512L << 20, fast(new ArrayList<>()), () -> false, null), sha, "busy twice, then fine");
        eq(n.get(), 3, "busy: three requests");
    }

    private static void refusal() throws Exception {
        AtomicInteger n = new AtomicInteger();
        route("/missing", x -> {
            n.incrementAndGet();
            x.sendResponseHeaders(404, -1);
            x.close();
        });
        List<Long> pauses = new ArrayList<>();
        try {
            Download.file(base + "/missing", temp(), 512L << 20, fast(pauses), () -> false, null);
            check(false, "404 should fail");
        } catch (Download.Failure f) {
            eq(f.code, "download", "404: the code");
        }
        eq(n.get(), 1, "404: asked once");
        check(pauses.isEmpty(), "404: no pause");
        // Larger than the limit: refused before a byte is stored.
        route("/big", x -> send(x, 200, DATA, 0, DATA.length, null));
        File to = temp();
        try {
            Download.file(base + "/big", to, 1000, fast(pauses), () -> false, null);
            check(false, "the size limit");
        } catch (Download.Failure f) {
            eq(f.code, "download", "the size limit: the code");
        }
        check(!to.exists() || to.length() == 0, "the size limit: nothing stored");
    }

    /** The file is whole on disk already (the connection broke after the last byte): 416 means it is done. */
    private static void alreadyComplete() throws Exception {
        route("/done", x -> {
            String range = x.getRequestHeaders().getFirst("Range");
            if (range == null) {
                send(x, 200, DATA, 0, DATA.length, null);
                return;
            }
            x.getResponseHeaders().set("Content-Range", "bytes */" + DATA.length);
            x.sendResponseHeaders(416, -1);
            x.close();
        });
        File to = temp();
        Files.write(to.toPath(), DATA);
        eq(Download.file(base + "/done", to, 512L << 20, fast(new ArrayList<>()), () -> false, null), sha, "already complete");
        eq(to.length(), (long) DATA.length, "already complete: unchanged");
    }

    /** A half that is not the start of this file (or longer than it): thrown away and fetched whole. */
    private static void garbagePartial() throws Exception {
        route("/fresh", resumable(new AtomicInteger(0), 0));
        File to = temp();
        Files.write(to.toPath(), new byte[DATA.length + 500]);
        eq(Download.file(base + "/fresh", to, 512L << 20, fast(new ArrayList<>()), () -> false, null), sha, "longer half: the SHA-256");
        check(Arrays.equals(Files.readAllBytes(to.toPath()), DATA), "longer half: the exact bytes");
        // A half of the right length that is not the file's beginning is the caller's to catch: the hash differs.
        File wrong = temp();
        Files.write(wrong.toPath(), new byte[1000]);
        String got = Download.file(base + "/fresh", wrong, 512L << 20, fast(new ArrayList<>()), () -> false, null);
        check(!got.equals(sha), "a wrong half gives a different SHA-256, which the caller refuses");
    }

    private static void cancelled() throws Exception {
        route("/slow", resumable(new AtomicInteger(0), 0));
        AtomicInteger calls = new AtomicInteger();
        try {
            Download.file(base + "/slow", temp(), 512L << 20, fast(new ArrayList<>()), () -> calls.incrementAndGet() > 3, null);
            check(false, "cancel should stop it");
        } catch (Download.Failure f) {
            eq(f.code, "cancelled", "cancel: the code");
        }
        // A cancel in the pause between two tries.
        route("/drop-cancel", resumable(new AtomicInteger(5), 1000));
        Download.Options o = fast(new ArrayList<>());
        o.sleeper = ms -> {
            throw new InterruptedException();
        };
        try {
            Download.file(base + "/drop-cancel", temp(), 512L << 20, o, () -> false, null);
            check(false, "interrupt should stop it");
        } catch (Download.Failure f) {
            eq(f.code, "cancelled", "interrupt in the pause: the code");
        }
        Thread.interrupted();
    }

    private static void textRetries() throws Exception {
        byte[] sums = ("0".repeat(64) + "  file\n").getBytes("UTF-8");
        AtomicInteger n = new AtomicInteger();
        route("/sums", x -> {
            if (n.getAndIncrement() == 0) {
                x.sendResponseHeaders(200, sums.length);
                x.getResponseBody().write(sums, 0, 10);
                try {
                    x.close();
                } catch (RuntimeException | Error e) {
                    // Short body, as meant.
                }
            } else send(x, 200, sums, 0, sums.length, null);
        });
        check(Arrays.equals(Download.bytes(base + "/sums", 64 * 1024, fast(new ArrayList<>()), () -> false), sums), "the sums, after a break");
    }

    private static void verifiedFile() throws Exception {
        File f = temp();
        check(!Download.verified(f, sha), "a file that is not there is not verified");
        Files.write(f.toPath(), DATA);
        check(Download.verified(f, sha), "a whole file with the release's sum is verified: nothing to download");
        check(Download.verified(f, sha.toUpperCase()), "the sum's case does not matter");
        check(!Download.verified(f, "0".repeat(64)), "another sum is not");
        check(!Download.verified(f, null), "no sum is not");
        Files.write(f.toPath(), Arrays.copyOf(DATA, DATA.length - 1));
        check(!Download.verified(f, sha), "a file one byte short is not");
    }
}
