// The Android tablet app (phase P9): one full-screen WebView showing the interface, which the APK carries in its
// assets (dist/ of the web build, the engine's wasm included), served under an https origin of its own so the page
// works as it does in a browser (workers, wasm, storage) with no network at all. What a browser gives and a WebView
// does not is supplied here: the file chooser of <input type="file"> (import, open project, images), saving
// (`RepackshotAndroid`, which the page's downloadBlob uses: renders, projects and exports go to Downloads/Repackshot),
// links that leave the app (the system browser), a renderer that is restarted if Android stops it, and updating the
// app from inside it (Updater.java: the one thing the app uses the network for, besides what the page itself asks).
// P11: the native engine (Engine.java), started beside the page, which renders with it when it is there.

package app.repackshot;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

public class MainActivity extends Activity {
    private static final String TAG = "Repackshot";
    /** The page's origin: a host no network serves (Android's own convention for app assets), over https. */
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST;
    private static final int PICK_FILES = 1;
    /** The oldest WebView (Chromium) with what the interface uses: WebGL 2, wasm SIMD, module workers. */
    private static final int MIN_CHROMIUM = 105;

    private WebView web;
    private FrameLayout root;
    private Updater updater;
    private Engine engine;
    private ValueCallback<Uri[]> pending;
    private long backAt;
    /** When the page's renderer last went, and how many times in a row within a minute. */
    private long goneAt;
    private int goneCount;
    /** The WebView console's last warnings and errors (Chrome.onConsoleMessage), for the page's diagnosis. */
    private final java.util.ArrayDeque<String> consoleTail = new java.util.ArrayDeque<>();
    /** More restarts than this within a minute and the app stops trying (a page that cannot run here). */
    private static final int MAX_RESTARTS = 3;

    @Override
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        // Android 15 draws apps edge to edge: the page keeps clear of the status and navigation bars.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(root);
        updater = new Updater(this);
        // Started first: by the time the page asks for it, it is listening.
        engine = new Engine(this);
        engine.start();
        if (chromiumMajor() < MIN_CHROMIUM) {
            Toast.makeText(this, R.string.no_webview, Toast.LENGTH_LONG).show();
        }
        createWebView();
        if (state != null) web.restoreState(state);
        else web.loadUrl(ORIGIN + "/index.html");
    }

    private void createWebView() {
        // A debug build (the Android test bench's, tools/android-bench) lets a computer inspect the page over adb; the
        // published APK is not debuggable, so its page cannot be.
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        // The page never reads the device's files directly: only what the person picks.
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        // The interface sizes itself; the system's font scale and the page zoom stay out of it.
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        // The page's own viewport meta (width=device-width, user-scalable=no) decides the layout; no overview zoom-out.
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setDisplayZoomControls(false);
        s.setSupportMultipleWindows(false);
        // The page (https, the app's own origin) calls its engine on this device's loopback over plain http: allowed
        // here, and every other plain http request is refused in Client.shouldInterceptRequest.
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        web.addJavascriptInterface(new Bridge(), "RepackshotAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private int chromiumMajor() {
        try {
            android.content.pm.PackageInfo p = WebView.getCurrentWebViewPackage();
            if (p == null || p.versionName == null) return 0;
            return Integer.parseInt(p.versionName.split("\\.")[0]);
        } catch (RuntimeException e) {
            return 0;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Android's confirmation of an update that came while the app was behind is shown now (Updater.onForeground).
        updater.onForeground();
    }

    @Override
    protected void onPause() {
        updater.onBackground();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        updater.detach();
        engine.stop();
        super.onDestroy();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Back is the page's Escape (it closes a menu, a sheet, a window); twice within two seconds leaves the app.
        long now = System.currentTimeMillis();
        if (now - backAt < 2000) {
            super.onBackPressed();
            return;
        }
        backAt = now;
        web.evaluateJavascript("document.activeElement && document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true}))", null);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILES || pending == null) return;
        Uri[] uris = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int n = data.getClipData().getItemCount();
                uris = new Uri[n];
                for (int i = 0; i < n; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[] {data.getData()};
            }
        }
        pending.onReceiveValue(uris);
        pending = null;
    }

    /** The interface's files from the assets, under the page's own origin; anything else leaves the app. */
    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            // Plain http only to the engine on this device: the mixed content the page is allowed is that and nothing else.
            if ("http".equals(u.getScheme()) && !"127.0.0.1".equals(u.getHost())) return notFound();
            if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost())) return null;
            String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
            if (path.contains("..")) return notFound();
            try {
                InputStream in = getAssets().open("app" + path, AssetManager.ACCESS_STREAMING);
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-cache");
                headers.put("Cross-Origin-Resource-Policy", "same-origin");
                return new WebResourceResponse(mimeOf(path), mimeOf(path).startsWith("text/") || path.endsWith(".js") || path.endsWith(".json") ? "utf-8" : null, 200, "OK", headers, in);
            } catch (FileNotFoundException e) {
                return notFound();
            } catch (IOException e) {
                Log.w(TAG, "asset " + path + ": " + e);
                return notFound();
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, u));
            } catch (ActivityNotFoundException e) {
                Log.w(TAG, "nothing opens " + u);
            }
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Android stopped the page (memory): a new WebView takes its place; the project autosaved by the page
            // comes back as it does after any reload.
            if (view != web) return true;
            long now = System.currentTimeMillis();
            goneCount = now - goneAt < 60_000 ? goneCount + 1 : 1;
            goneAt = now;
            root.removeView(web);
            web.destroy();
            createWebView();
            if (goneCount > MAX_RESTARTS) {
                Log.e(TAG, "the page's renderer is gone " + goneCount + " times in a minute; not starting it again");
                web.loadDataWithBaseURL(ORIGIN + "/", "<body style='background:#000;color:#ddd;font:18px sans-serif;padding:32px'>" + android.text.Html.escapeHtml(getString(R.string.renderer_gone)) + "</body>", "text/html", "utf-8", null);
                return true;
            }
            Log.w(TAG, "the page's renderer is gone (crashed: " + detail.didCrash() + "); starting it again");
            web.loadUrl(ORIGIN + "/index.html");
            return true;
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), null);
    }

    /** The media type of a path inside the interface (the same table as the desktop launcher's). */
    static String mimeOf(String path) {
        int dot = path.lastIndexOf('.');
        String ext = dot < 0 ? "" : path.substring(dot + 1).toLowerCase(Locale.ROOT);
        switch (ext) {
            case "html": case "htm": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": case "map": return "application/json";
            case "webmanifest": return "application/manifest+json";
            case "wasm": return "application/wasm";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "gif": return "image/gif";
            case "ico": return "image/x-icon";
            case "txt": case "md": return "text/plain";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            case "ttf": return "font/ttf";
            case "glb": return "model/gltf-binary";
            case "gltf": return "model/gltf+json";
            case "xml": return "application/xml";
            default: return "application/octet-stream";
        }
    }

    /** The system's document picker for the page's file inputs (one file or several). */
    private final class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pending != null) pending.onReceiveValue(null);
            pending = callback;
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            // Every type: a model's extension (.stl, .3dm, .step...) has no MIME type Android knows.
            i.setType("*/*");
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(i, PICK_FILES);
            } catch (ActivityNotFoundException e) {
                pending = null;
                return false;
            }
            return true;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.e(TAG, m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
            // What the WebView says of a refused request (mixed content, CORS, cleartext...) is only in its console:
            // the last warnings and errors are kept for the page to show where the person can read them.
            if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR || m.messageLevel() == ConsoleMessage.MessageLevel.WARNING) {
                synchronized (consoleTail) {
                    consoleTail.addLast(m.message());
                    while (consoleTail.size() > 40) consoleTail.removeFirst();
                }
            }
            return true;
        }
    }

    /**
     * Saving for the page (src/ui/dom.ts `downloadBlob`): a file is sent in base64 pieces (`begin`, `append`...,
     * `finish`) and written to Downloads/Repackshot through MediaStore, which needs no permission. `finish` gives the
     * name it got (Android numbers a name that is taken), or throws.
     */
    private final class Bridge {
        private final AtomicInteger next = new AtomicInteger(1);
        private final Map<Integer, Pending> open = new HashMap<>();

        private final class Pending {
            final Uri uri;
            final OutputStream out;
            final String name;

            Pending(Uri uri, OutputStream out, String name) {
                this.uri = uri;
                this.out = out;
                this.name = name;
            }
        }

        /**
         * P11: the native engine's address and token for this page (src/io/native.ts `connectAndroidEngine`), as
         * JSON; empty when there is none. Waits a moment for a launcher that is still starting.
         */
        @JavascriptInterface
        public String engine() {
            return engine.answer(4000);
        }

        /** Whether the engine's process is still running and its log's last line, as JSON (src/io/native.ts). */
        @JavascriptInterface
        public String engineState() {
            return engine.state();
        }

        /** The WebView console's last warnings and errors that mention `needle`, newest last, as a JSON list of strings. */
        @JavascriptInterface
        public String console(String needle) {
            StringBuilder b = new StringBuilder("[");
            synchronized (consoleTail) {
                for (String line : consoleTail) {
                    if (needle != null && !needle.isEmpty() && !line.contains(needle)) continue;
                    if (b.length() > 1) b.append(',');
                    b.append(Engine.json(line.length() > 400 ? line.substring(0, 400) : line));
                }
            }
            return b.append(']').toString();
        }

        // Updating from inside the app (src/io/android-update.ts); each answers a JSON text.
        @JavascriptInterface
        public String updateStatus() {
            return updater.status();
        }

        @JavascriptInterface
        public String updateInstall(String tag, String assetUrl, String sumsUrl, double size) {
            return updater.install(tag, assetUrl, sumsUrl, size);
        }

        @JavascriptInterface
        public String updateCancel() {
            return updater.cancel();
        }

        @JavascriptInterface
        public int begin(String name, String mime) throws IOException {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.DISPLAY_NAME, safeName(name));
            v.put(MediaStore.Downloads.MIME_TYPE, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
            v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Repackshot");
            v.put(MediaStore.Downloads.IS_PENDING, 1);
            ContentResolver r = getContentResolver();
            Uri uri = r.insert(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
            if (uri == null) throw new IOException("MediaStore refused " + name);
            OutputStream out = r.openOutputStream(uri);
            if (out == null) throw new IOException("cannot write " + name);
            int id = next.getAndIncrement();
            synchronized (open) {
                open.put(id, new Pending(uri, out, name));
            }
            return id;
        }

        @JavascriptInterface
        public void append(int id, String base64) throws IOException {
            Pending p;
            synchronized (open) {
                p = open.get(id);
            }
            if (p == null) throw new IOException("no file " + id);
            p.out.write(Base64.decode(base64, Base64.DEFAULT));
        }

        @JavascriptInterface
        public String finish(int id) throws IOException {
            Pending p;
            synchronized (open) {
                p = open.remove(id);
            }
            if (p == null) throw new IOException("no file " + id);
            ContentResolver r = getContentResolver();
            try {
                p.out.close();
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                r.update(p.uri, done, null, null);
            } catch (IOException | RuntimeException e) {
                r.delete(p.uri, null, null);
                say(getString(R.string.save_failed, p.name));
                throw new IOException(e.getMessage());
            }
            String saved = p.name;
            try (android.database.Cursor c = r.query(p.uri, new String[] {MediaStore.Downloads.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) saved = c.getString(0);
            }
            say(getString(R.string.saved, saved));
            return saved;
        }

        @JavascriptInterface
        public void abort(int id) {
            Pending p;
            synchronized (open) {
                p = open.remove(id);
            }
            if (p == null) return;
            try {
                p.out.close();
            } catch (IOException ignored) {
                // Deleted below anyway.
            }
            getContentResolver().delete(p.uri, null, null);
            say(getString(R.string.save_failed, p.name));
        }
    }

    /** A file name Android accepts: no path separators or control characters, not empty. */
    static String safeName(String name) {
        String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return n.isEmpty() ? "repackshot" : n;
    }

    private void say(String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_SHORT).show());
    }
}
