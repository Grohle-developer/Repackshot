// Updating the Android app from inside it: the app's side of the page's installer (src/io/android-update.ts). The
// page names a release's APK and its SHA256SUMS.txt, both downloads of the feed's repository and nothing else; this
// downloads them, checks the APK's SHA-256 against the sums, checks that the package is Repackshot's and newer than
// the one running, and hands it to Android's own installer (PackageInstaller), which asks the person, closes the app
// and puts the new version in place. Android only updates an app with a package signed by the same key: a release
// signed with another one is refused, and the page says how to get past it (uninstall once).
//
// The answers are JSON texts the page reads with core/updates.ts `parseInstallStatus`: `state` (IDLE, DOWNLOADING,
// VERIFYING, INSTALLING, FAILED), `tag`, `received`, `total`, `ready` (never true here: Android restarts nothing),
// `error` (the launcher's codes, and `signature`), `awaiting` (Android's confirmation is up to the person: the page
// offers to show it again) and `message`; or `{"refused": code, "message": …}`.
//
// What keeps an update from being cut short: the download goes on after a broken connection (Download.java: retries,
// resumes with a Range request, and keeps the partial file for the next tap); a package already downloaded and
// verified is not downloaded again; and Android's confirmation, which Android 10 and later refuse to open from a
// background app, waits for the app to come forward (`foreground`) and can be shown again.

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

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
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
    /** Android's confirmation for the session, once it has sent it; `shown` when it has been put in front of the person. */
    private Intent confirm;
    private boolean shown;
    /** The activity is in front: only then may it start Android's confirmation. */
    private boolean foreground;

    Updater(Activity activity) {
        this.activity = activity;
        current = this;
        // What an earlier update left, except a package (or the start of one) that can still be used: it is checked
        // against the release's sums before it is, and `run` clears what is of another version.
        File[] files = dir().listFiles();
        if (files != null) for (File f : files) if (!f.getName().endsWith(APK_SUFFIX) && !f.getName().endsWith(APK_SUFFIX + PART)) delete(f);
    }

    private static final String PART = ".part";

    /** The activity is going away: the installer's answers are no longer its business. */
    void detach() {
        if (current == this) current = null;
    }

    /**
     * The activity came to the front. Android's confirmation that arrived while it was behind is shown now; and if the
     * person had been shown it and left it (Back), the session is looked at: still open, the page offers the
     * confirmation again; gone, the update is over and the page offers Install again.
     */
    void onForeground() {
        synchronized (lock) {
            foreground = true;
            if (confirm == null) return;
            if (!shown) {
                showConfirm();
                return;
            }
            if (session >= 0 && !sessionOpen(session)) {
                // Nothing came of it: not installed, not refused. The package is still here for the next tap.
                session = -1;
                clearConfirm();
                reset();
            }
        }
    }

    void onBackground() {
        synchronized (lock) {
            foreground = false;
        }
    }

    private boolean sessionOpen(int id) {
        try {
            return activity.getPackageManager().getPackageInstaller().getSessionInfo(id) != null;
        } catch (RuntimeException e) {
            return false;
        }
    }

    private void clearConfirm() {
        confirm = null;
        shown = false;
    }

    /** Puts Android's confirmation in front of the person (called with the lock, in the foreground). */
    private void showConfirm() {
        try {
            activity.startActivity(confirm);
            shown = true;
        } catch (RuntimeException e) {
            fail("install", "cannot show Android's confirmation: " + e);
        }
    }

    private File dir() {
        return new File(activity.getCacheDir(), "update");
    }

    private static void delete(File f) {
        if (f.exists() && !f.delete()) Log.w(TAG, "cannot delete " + f);
    }

    private static void deleteAll(File dir) {
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) delete(f);
    }

    // ------------------------------------------------------------------ what the page asks

    String status() {
        synchronized (lock) {
            return json();
        }
    }

    String install(String tag, String assetUrl, String sumsUrl, double size) {
        synchronized (lock) {
            if (state.equals("INSTALLING") && confirm != null && tag != null && tag.equals(tagOf(assetUrl))) {
                // The person left Android's confirmation: Install shows it again, and does not answer "busy".
                if (foreground) showConfirm();
                else shown = false;
                return json();
            }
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
            clearConfirm();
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
            clearConfirm();
            reset();
        }
        if (t != null) t.interrupt();
        if (open >= 0) abandon(open);
        return status();
    }

    private void reset() {
        clearConfirm();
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
            o.put("awaiting", state.equals("INSTALLING") && confirm != null);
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

    /** The tag of a release download address (`<prefix><tag or v+tag>/<file>`), without the `v`; null when it is not one. */
    private static String tagOf(String url) {
        if (url == null || !url.startsWith(FEED_PREFIX)) return null;
        String[] rest = url.substring(FEED_PREFIX.length()).split("/", -1);
        if (rest.length != 2) return null;
        return rest[0].startsWith("v") ? rest[0].substring(1) : rest[0];
    }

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

    // ------------------------------------------------------------------ the work

    private void fail(String code, String why) {
        synchronized (lock) {
            if (cancelled) return;
            clearConfirm();
            state = "FAILED";
            error = code;
            message = why;
        }
        Log.w(TAG, "update failed (" + code + "): " + why);
    }

    private void set(String next) throws Download.Failure {
        synchronized (lock) {
            if (cancelled) throw new Download.Failure("cancelled", "cancelled");
            state = next;
        }
    }

    private void run(String tag, String assetUrl, String sumsUrl, String name) {
        File apk = new File(dir(), name);
        File part = new File(dir(), name + PART);
        try {
            if (!dir().isDirectory() && !dir().mkdirs()) throw new Download.Failure("disk-full", "cannot create " + dir());
            // Another version's package or half package is no use now.
            File[] old = dir().listFiles();
            if (old != null) for (File f : old) if (!f.getName().equals(name) && !f.getName().equals(name + PART)) delete(f);
            Download.Options options = new Download.Options();
            String sums = new String(Download.bytes(sumsUrl, MAX_SUMS, options, () -> cancelled), StandardCharsets.UTF_8);
            String want = Download.sumFor(sums, name);
            if (want == null) throw new Download.Failure("sums", SUMS_NAME + " has no line for " + name);
            if (Download.verified(apk, want)) {
                // A package an earlier tap downloaded and checked: not downloaded again.
                synchronized (lock) {
                    received = apk.length();
                    total = received;
                }
            } else {
                delete(apk);
                download(assetUrl, part, want, options);
                if (!part.renameTo(apk)) throw new Download.Failure("install", "cannot move " + part + " to " + apk);
            }
            set("VERIFYING");
            check(apk, tag);
            set("INSTALLING");
            hand(apk);
        } catch (Download.Failure f) {
            // A download that stopped keeps what it has (the next tap goes on from there), and so does a cancel.
            boolean keep = f.code.equals("download") || f.code.equals("cancelled");
            if (!keep) {
                delete(part);
                delete(apk);
            }
            if (!f.code.equals("cancelled")) fail(f.code, f.getMessage());
        } catch (RuntimeException e) {
            delete(part);
            delete(apk);
            fail("install", String.valueOf(e));
        }
    }

    /** The package into `part`, continuing what is there; checked against `want`. A half that does not check is thrown away once and fetched again whole. */
    private void download(String url, File part, String want, Download.Options options) throws Download.Failure {
        for (int pass = 0; ; pass++) {
            boolean resumed = part.length() > 0;
            String got = Download.file(url, part, MAX_APK, options, () -> cancelled, (done, size) -> {
                synchronized (lock) {
                    received = done;
                    if (size > 0) total = size;
                }
            });
            set("VERIFYING");
            if (got.equals(want)) return;
            delete(part);
            if (!resumed || pass > 0) throw new Download.Failure("checksum", "sha256 " + got + ", the release says " + want);
            set("DOWNLOADING");
        }
    }

    /** The package is Repackshot's and newer than the one running: nothing else is handed to the installer. */
    private void check(File apk, String tag) throws Download.Failure {
        PackageManager pm = activity.getPackageManager();
        PackageInfo info = pm.getPackageArchiveInfo(apk.getPath(), 0);
        if (info == null) throw new Download.Failure("extract", "the download is not an Android package");
        if (!activity.getPackageName().equals(info.packageName)) throw new Download.Failure("bad-asset", "the package is " + info.packageName);
        long newer = info.getLongVersionCode();
        long mine;
        try {
            PackageInfo own = pm.getPackageInfo(activity.getPackageName(), 0);
            mine = own.getLongVersionCode();
        } catch (PackageManager.NameNotFoundException e) {
            throw new Download.Failure("install", "this app is not installed");
        }
        if (newer <= mine) throw new Download.Failure("bad-asset", "the package (" + newer + ", " + tag + ") is not newer than this one (" + mine + ")");
    }

    /** Gives the package to Android's installer; its answer comes to [`Receiver`]. */
    private void hand(File apk) throws Download.Failure {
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
                if (cancelled) throw new Download.Failure("cancelled", "cancelled");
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
            throw new Download.Failure(text.contains("ENOSPC") || text.toLowerCase(Locale.ROOT).contains("space") ? "disk-full" : "install", String.valueOf(e));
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
        int id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        String text = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        synchronized (lock) {
            // The answer of a session that is not the one under way (one that was abandoned, say) is not this update's.
            if (session >= 0 ? id != session : !state.equals("IDLE")) return;
        }
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent ask = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class) : legacyExtra(intent);
            if (ask == null) {
                fail("install", "Android gave no confirmation to show");
                return;
            }
            synchronized (lock) {
                if (session < 0) {
                    // An answer to a session this copy of the updater did not start: the update goes on from here.
                    session = id;
                    state = "INSTALLING";
                }
                confirm = ask;
                shown = false;
                // From the background Android 10 and later start nothing: it waits for `onForeground`.
                if (foreground) showConfirm();
            }
            return;
        }
        synchronized (lock) {
            session = -1;
            clearConfirm();
        }
        // The person said no in Android's dialog: nothing failed, and the package stays for the next tap.
        if (status != PackageInstaller.STATUS_FAILURE_ABORTED) deleteAll(dir());
        if (status == PackageInstaller.STATUS_SUCCESS || status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            // Success is normally never seen: Android stops the app to replace it.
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
