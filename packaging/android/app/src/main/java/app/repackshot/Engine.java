// The native engine of the Android tablet app (phase P11). The desktop launcher, built static for the device's
// processor (packaging/release.mjs), rides in the APK as `librepackshot.so`: a program, not a JNI library, which
// Android installs in the app's native library folder, the one place an app may run a program from. It starts with
// the activity (`--serve-only --host android`), listens on this device's loopback only, renders with every core and
// the processor's SIMD (NEON on ARM), and stops when the app is gone (its standard input closes). The page stays at the
// app's own origin and calls it across origins with the token this class hands it (`RepackshotAndroid.engine()`);
// when there is no engine (an x86 build without one, a launcher that failed) the page renders with its own, as before.

package app.repackshot;

import android.content.Context;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class Engine {
    private static final String TAG = "Repackshot";
    /** What the launcher prints first with --serve-only (server.rs `App::url`). */
    private static final Pattern URL = Pattern.compile("^(http://127\\.0\\.0\\.1:\\d{1,5})/#token=([0-9a-f]{32})$");

    private final Context context;
    private final Object lock = new Object();
    private Process process;
    /** `{"url","token"}` once the launcher answered; empty when it did not start or is gone. */
    private String answer = "";
    private boolean settled;

    Engine(Context context) {
        this.context = context.getApplicationContext();
    }

    /** Starts the launcher, unless it is running. Never throws: without it the page has its own engine. */
    void start() {
        synchronized (lock) {
            if (process != null) return;
            settled = false;
            answer = "";
        }
        File exe = new File(context.getApplicationInfo().nativeLibraryDir, "librepackshot.so");
        if (!exe.isFile()) {
            settle("", null);
            return;
        }
        File data = new File(context.getFilesDir(), "engine");
        if (!data.isDirectory() && !data.mkdirs()) Log.w(TAG, "engine: cannot make " + data);
        ProcessBuilder b = new ProcessBuilder(exe.getPath(), "--serve-only", "--host", "android", "--data-dir", data.getPath(), "--app-dir", new File(data, "app").getPath());
        b.redirectError(ProcessBuilder.Redirect.appendTo(new File(data, "launcher.err")));
        final Process p;
        try {
            p = b.start();
        } catch (IOException e) {
            Log.w(TAG, "engine: cannot start " + exe + ": " + e);
            settle("", null);
            return;
        }
        synchronized (lock) {
            process = p;
        }
        Thread reader = new Thread(() -> read(p), "repackshot-engine");
        reader.setDaemon(true);
        reader.start();
    }

    /** Reads the launcher's address, then keeps its output drained until it ends. */
    private void read(Process p) {
        try (BufferedReader in = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String first = in.readLine();
            Matcher m = first == null ? null : URL.matcher(first.trim());
            if (m != null && m.matches()) {
                settle("{\"url\":\"" + m.group(1) + "\",\"token\":\"" + m.group(2) + "\"}", p);
                Log.i(TAG, "engine: listening at " + m.group(1));
            } else {
                Log.w(TAG, "engine: unexpected first line " + first);
                settle("", p);
            }
            while (in.readLine() != null) {
                // The launcher prints nothing else; whatever it does is not left to fill the pipe.
            }
        } catch (IOException e) {
            Log.w(TAG, "engine: " + e);
        }
        int code = -1;
        try {
            code = p.waitFor();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        Log.w(TAG, "engine: the launcher ended (" + code + ")");
        synchronized (lock) {
            if (process == p) process = null;
            answer = "";
            settled = true;
            lock.notifyAll();
        }
    }

    private void settle(String value, Process p) {
        synchronized (lock) {
            if (p != null && process != p) return;
            answer = value;
            settled = true;
            lock.notifyAll();
        }
    }

    /** The launcher's address and token as JSON, waiting up to `waitMs` for it to start; empty without one. */
    String answer(long waitMs) {
        long until = System.currentTimeMillis() + waitMs;
        synchronized (lock) {
            while (!settled) {
                long left = until - System.currentTimeMillis();
                if (left <= 0) return "";
                try {
                    lock.wait(left);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return "";
                }
            }
            return answer;
        }
    }

    /** Stops the launcher: its input closes (it ends by itself); if it is still there a moment later, it is ended. */
    void stop() {
        final Process p;
        synchronized (lock) {
            p = process;
            process = null;
            answer = "";
            settled = true;
            lock.notifyAll();
        }
        if (p == null) return;
        try {
            p.getOutputStream().close();
        } catch (IOException ignored) {
            // Ended below.
        }
        Thread end = new Thread(() -> {
            try {
                Thread.sleep(2000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            p.destroy();
        }, "repackshot-engine-stop");
        end.setDaemon(true);
        end.start();
    }
}
