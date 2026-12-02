// Updating the Android app from inside it: the app's side of the page's installer (src/io/android-update.ts). The
// page names a release's APK and its SHA256SUMS.txt, both downloads of the feed's repository and nothing else; this
// downloads them, checks the APK's SHA-256 against the sums, checks that the package is Repackshot's and newer than
// the one running, and hands it to Android's own installer (PackageInstaller), which asks the person, closes the app
// and puts the new version in place. Android only updates an app with a package signed by the same key: a release
// signed with another one is refused, and the page says how to get past it (uninstall once).
//
// The answers are JSON texts the page reads with core/updates.ts `parseInstallStatus`: `state` (IDLE, DOWNLOADING,
// VERIFYING, INSTALLING, FAILED), `tag`, `received`, `total`, `ready` (never true here: Android restarts nothing),
// `error` (the launcher's codes, and `signature`) and `message`; or `{"refused": code, "message": …}`.

package app.repackshot;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;

final class Updater {
    private static final String TAG = "Repackshot";
    /** The only place a package may come from: the releases of the feed's repository (src/data/update-feed.ts). */
    static final String FEED_PREFIX = "https://github.com/Grohle-developer/Repackshot/releases/download/";
    static final String SUMS_NAME = "SHA256SUMS.txt";
    static final String APK_SUFFIX = "-android-tablet.apk";
    /** The largest SHA256SUMS.txt read, and the largest package downloaded. */
    private static final int MAX_SUMS = 64 * 1024;
    private static final long MAX_APK = 512L * 1024 * 1024;

    /** The updater of the running activity, for the installer's answer ([`Receiver`]). */
    private static volatile Updater current;

    private final Activity activity;
    private final Object lock = new Object();
    private String state = "IDLE";
    private String tag;
    private long received;
    private long total;
    private String error;
    private String message;
    private Thread worker;
    private volatile boolean cancelled;
    private int session = -1;

    Updater(Activity activity) {
        this.activity = activity;
        current = this;
        // What an earlier update left (a package that was installed, or one that was not).
        deleteAll(dir());
    }

    private File dir() {
        return new File(activity.getCacheDir(), "update");
    }

    private static void deleteAll(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) if (!f.delete()) Log.w(TAG, "cannot delete " + f);
    }

    // ------------------------------------------------------------------ what the page asks

    String status() {
        synchronized (lock) {
            return json();
        }
    }

    String install(String tag, String assetUrl, String sumsUrl, double size) {
        synchronized (lock) {
            if (state.equals("DOWNLOADING") || state.equals("VERIFYING") || state.equals("INSTALLING")) return refused("busy", "an update is already under way");
            if (!validTag(tag)) return refused("bad-tag", "not a version: " + tag);
            String apk = fileOf(assetUrl, tag);
            String sums = fileOf(sumsUrl, tag);
            if (apk == null || sums == null) return refused("bad-url", "not a download of the feed's releases");
            if (!apk.equals("Repackshot-" + tag + APK_SUFFIX) || !sums.equals(SUMS_NAME)) return refused("bad-asset", "not the Android package of " + tag + " and its sums");
            state = "DOWNLOADING";
            this.tag = tag;
            received = 0;
            total = size > 0 && size < MAX_APK ? (long) size : 0;
            error = null;
            message = null;
            cancelled = false;
            worker = new Thread(() -> run(tag, assetUrl, sumsUrl, apk), "update");
            worker.start();
            return json();
        }
    }

    String cancel() {
        Thread t;
        int open;
        synchronized (lock) {
            // While Android asks, too: a confirmation that never comes back must not leave the row stuck.
            cancelled = true;
            t = worker;
            open = session;
            session = -1;
            reset();
        }
        if (t != null) t.interrupt();
        if (open >= 0) abandon(open);
        return status();
    }

    private void reset() {
        state = "IDLE";
        tag = null;
        received = 0;
        total = 0;
        error = null;
        message = null;
    }

    private String json() {
        try {
            JSONObject o = new JSONObject();
            o.put("state", state);
            o.put("tag", tag == null ? JSONObject.NULL : tag);
            o.put("received", received);
            o.put("total", total);
            o.put("ready", false);
            o.put("error", error == null ? JSONObject.NULL : error);
            o.put("message", message == null ? JSONObject.NULL : message);
            return o.toString();
        } catch (JSONException e) {
            return "{\"state\":\"FAILED\",\"error\":\"other\"}";
        }
    }

    private static String refused(String code, String message) {
        try {
            return new JSONObject().put("refused", code).put("message", message).toString();
        } catch (JSONException e) {
            return "{\"refused\":\"other\"}";
        }
    }

    // ------------------------------------------------------------------ what may be downloaded

    /** `0.1.32`, `1.0.0-beta.2`: what a tag of the feed looks like (and safe in a file name). */
    static boolean validTag(String tag) {
        return tag != null && tag.length() <= 64 && tag.matches("[0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9}(-[0-9A-Za-z.-]+)?");
    }

    /**
     * The file a URL names when it is `<FEED_PREFIX><tag or v+tag>/<file>` and nothing more (no query, no fragment,
     * no escape, no other path); else null. The same rule as core/updates.ts `downloadUrlAllowed`.
     */
    static String fileOf(String url, String tag) {
        if (url == null || url.length() > 2048 || url.length() <= FEED_PREFIX.length()) return null;
        if (!url.substring(0, FEED_PREFIX.length()).toLowerCase(Locale.ROOT).equals(FEED_PREFIX.toLowerCase(Locale.ROOT))) return null;
        String[] rest = url.substring(FEED_PREFIX.length()).split("/", -1);
        if (rest.length != 2) return null;
        if (!rest[0].equals(tag) && !rest[0].equals("v" + tag)) return null;
        String file = rest[1];
        if (!file.matches("[A-Za-z0-9_][A-Za-z0-9._-]*") || file.contains("..")) return null;
        return file;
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

    static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(Character.forDigit((b >> 4) & 15, 16)).append(Character.forDigit(b & 15, 16));
        return sb.toString();
    }

    // ------------------------------------------------------------------ the work

    private static final class Failure extends Exception {
        private static final long serialVersionUID = 1L;
        final String code;

        Failure(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    private void fail(String code, String why) {
        synchronized (lock) {
            if (cancelled) return;
            state = "FAILED";
            error = code;
            message = why;
        }
        Log.w(TAG, "update failed (" + code + "): " + why);
    }

    private void set(String next) throws Failure {
        synchronized (lock) {
            if (cancelled) throw new Failure("cancelled", "cancelled");
            state = next;
        }
    }

    private void run(String tag, String assetUrl, String sumsUrl, String name) {
        File apk = new File(dir(), name);
        try {
            if (!dir().isDirectory() && !dir().mkdirs()) throw new Failure("disk-full", "cannot create " + dir());
            String sums = new String(download(sumsUrl, null, MAX_SUMS, false), StandardCharsets.UTF_8);
            String want = sumFor(sums, name);
            if (want == null) throw new Failure("sums", SUMS_NAME + " has no line for " + name);
            String got = hex(download(assetUrl, apk, MAX_APK, true));
            set("VERIFYING");
            if (!got.equals(want)) throw new Failure("checksum", "sha256 " + got + ", the release says " + want);
            check(apk, tag);
            set("INSTALLING");
            hand(apk);
        } catch (Failure f) {
            if (!apk.delete() && apk.exists()) Log.w(TAG, "cannot delete " + apk);
            if (!f.code.equals("cancelled")) fail(f.code, f.getMessage());
        } catch (RuntimeException e) {
            if (!apk.delete() && apk.exists()) Log.w(TAG, "cannot delete " + apk);
            fail("install", String.valueOf(e));
        }
    }

    /**
     * Downloads `url` (https, redirects followed: GitHub sends a release's files from another host). Into `to` when
     * given, counting the progress, and answers the SHA-256; else answers the bytes themselves.
     */
    private byte[] download(String url, File to, long limit, boolean progress) throws Failure {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15_000);
            c.setReadTimeout(30_000);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("Accept", "application/octet-stream");
            c.setRequestProperty("User-Agent", "Repackshot-Android");
            int code = c.getResponseCode();
            if (code != 200) throw new Failure("download", url + " answered " + code);
            if (!"https".equals(c.getURL().getProtocol())) throw new Failure("download", "the download left https");
            long length = c.getContentLengthLong();
            if (length > limit) throw new Failure("download", "the file is larger than expected: " + length);
            if (progress && length > 0) {
                synchronized (lock) {
                    total = length;
                }
            }
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            ByteArrayOutputStream memory = to == null ? new ByteArrayOutputStream() : null;
            try (InputStream in = c.getInputStream(); OutputStream out = to == null ? memory : new FileOutputStream(to)) {
                byte[] buf = new byte[64 * 1024];
                long done = 0;
                for (int n; (n = in.read(buf)) > 0; ) {
                    if (cancelled || Thread.currentThread().isInterrupted()) throw new Failure("cancelled", "cancelled");
                    done += n;
                    if (done > limit) throw new Failure("download", "the file is larger than expected");
                    out.write(buf, 0, n);
                    sha.update(buf, 0, n);
                    if (progress) {
                        synchronized (lock) {
                            received = done;
                        }
                    }
                }
                if (length > 0 && done != length) throw new Failure("download", "the download stopped at " + done + " of " + length);
            }
            return to == null ? memory.toByteArray() : sha.digest();
        } catch (IOException e) {
            if (cancelled) throw new Failure("cancelled", "cancelled");
            String text = String.valueOf(e.getMessage());
            throw new Failure(text.contains("ENOSPC") ? "disk-full" : "download", url + ": " + e);
        } catch (NoSuchAlgorithmException e) {
            throw new Failure("install", "no SHA-256 on this device");
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** The package is Repackshot's and newer than the one running: nothing else is handed to the installer. */
    private void check(File apk, String tag) throws Failure {
        PackageManager pm = activity.getPackageManager();
        PackageInfo info = pm.getPackageArchiveInfo(apk.getPath(), 0);
        if (info == null) throw new Failure("extract", "the download is not an Android package");
        if (!activity.getPackageName().equals(info.packageName)) throw new Failure("bad-asset", "the package is " + info.packageName);
        long newer = info.getLongVersionCode();
        long mine;
        try {
            PackageInfo own = pm.getPackageInfo(activity.getPackageName(), 0);
            mine = own.getLongVersionCode();
        } catch (PackageManager.NameNotFoundException e) {
            throw new Failure("install", "this app is not installed");
        }
        if (newer <= mine) throw new Failure("bad-asset", "the package (" + newer + ", " + tag + ") is not newer than this one (" + mine + ")");
    }

    /** Gives the package to Android's installer; its answer comes to [`Receiver`]. */
    private void hand(File apk) throws Failure {
        PackageInstaller installer = activity.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(activity.getPackageName());
        params.setSize(apk.length());
        // Android 12 and later update an app without asking when it updates itself and installed its last
        // version too; where that does not hold, Android asks as always.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = -1;
        try {
            id = installer.createSession(params);
            synchronized (lock) {
                if (cancelled) throw new Failure("cancelled", "cancelled");
                session = id;
            }
            try (PackageInstaller.Session s = installer.openSession(id)) {
                try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite("repackshot.apk", 0, apk.length())) {
                    byte[] buf = new byte[64 * 1024];
                    for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                    s.fsync(out);
                }
                Intent answer = new Intent(activity, Receiver.class).setAction(Receiver.ACTION);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
                s.commit(PendingIntent.getBroadcast(activity, id, answer, flags).getIntentSender());
            }
        } catch (IOException | SecurityException e) {
            if (id >= 0) abandon(id);
            String text = String.valueOf(e.getMessage());
            throw new Failure(text.contains("ENOSPC") || text.toLowerCase(Locale.ROOT).contains("space") ? "disk-full" : "install", String.valueOf(e));
        }
    }

    private void abandon(int id) {
        try {
            activity.getPackageManager().getPackageInstaller().abandonSession(id);
        } catch (RuntimeException e) {
            // Gone already.
        }
    }

    // ------------------------------------------------------------------ the installer's answer

    /** What Android's installer says of the session: it asks the person, it failed, or (the app is gone by then) it is done. */
    private void answered(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        String text = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class) : legacyExtra(intent);
            if (confirm == null) {
                fail("install", "Android gave no confirmation to show");
                return;
            }
            try {
                activity.startActivity(confirm);
            } catch (RuntimeException e) {
                fail("install", "cannot show Android's confirmation: " + e);
            }
            return;
        }
        synchronized (lock) {
            session = -1;
        }
        deleteAll(dir());
        if (status == PackageInstaller.STATUS_SUCCESS) {
            // Normally never seen: Android stops the app to replace it.
            synchronized (lock) {
                reset();
            }
            return;
        }
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            // The person said no in Android's dialog: nothing failed.
            synchronized (lock) {
                reset();
            }
            return;
        }
        String lower = text == null ? "" : text.toLowerCase(Locale.ROOT);
        boolean signature = lower.contains("signature") || lower.contains("update_incompatible") || lower.contains("inconsistent_certificates");
        String code = signature ? "signature" : status == PackageInstaller.STATUS_FAILURE_STORAGE ? "disk-full" : "install";
        fail(code, "Android's installer: " + status + (text == null ? "" : " " + text));
    }

    @SuppressWarnings("deprecation")
    private static Intent legacyExtra(Intent intent) {
        return intent.getParcelableExtra(Intent.EXTRA_INTENT);
    }

    /** Receives the installer's answer for a session this app committed (not exported: only Android reaches it). */
    public static final class Receiver extends BroadcastReceiver {
        static final String ACTION = "app.repackshot.UPDATE_STATUS";

        @Override
        public void onReceive(Context context, Intent intent) {
            Updater u = current;
            if (u == null || !ACTION.equals(intent.getAction())) return;
            u.activity.runOnUiThread(() -> u.answered(context, intent));
        }
    }
}
