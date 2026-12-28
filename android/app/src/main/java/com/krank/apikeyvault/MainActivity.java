package com.krank.apikeyvault;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    // A private https origin served from the APK, so storage and WebCrypto work.
    private static final String HOST = "appassets.local";
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        web = new WebView(this);
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        root.setOnApplyWindowInsetsListener((View v, WindowInsets in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
            }
            return in;
        });
        setContentView(root);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setWebChromeClient(new WebChromeClient()); // enables confirm() dialogs
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                String path = u.getPath() == null ? "" : u.getPath().substring(1);
                String type = path.endsWith(".js") ? "application/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
                try {
                    return new WebResourceResponse(type, "utf-8", getAssets().open(path));
                } catch (IOException e) {
                    return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true; // the app never navigates away from its own page
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.loadUrl("https://" + HOST + "/index.html");
    }

    @Override
    protected void onDestroy() {
        pool.shutdownNow();
        web.destroy();
        super.onDestroy();
    }

    private class Bridge {
        @JavascriptInterface
        public void http(String id, String json) {
            pool.execute(() -> {
                JSONObject out = new JSONObject();
                try {
                    try {
                        request(new JSONObject(json), out);
                    } catch (Exception e) {
                        out.put("error", "Network error: " + e.getClass().getSimpleName());
                    }
                } catch (Exception ignored) {
                    return;
                }
                String js = "__androidReply(" + JSONObject.quote(id) + "," + JSONObject.quote(out.toString()) + ")";
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            });
        }

        @JavascriptInterface
        public void openExternal(String url) {
            if (url.startsWith("https://")) {
                runOnUiThread(() -> {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (android.content.ActivityNotFoundException e) {
                        android.widget.Toast.makeText(MainActivity.this, "No browser found", android.widget.Toast.LENGTH_LONG).show();
                    }
                });
            }
        }

        @JavascriptInterface
        public void copy(String text) {
            runOnUiThread(() -> {
                ClipData clip = ClipData.newPlainText("API key", text);
                PersistableBundle extras = new PersistableBundle();
                extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
                ClipDescription d = clip.getDescription();
                d.setExtras(extras);
                ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(clip);
            });
        }
    }

    private static void request(JSONObject req, JSONObject out) throws Exception {
        URL url = new URL(req.getString("url"));
        if (!"https".equals(url.getProtocol())) throw new IOException("https only");
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(20000);
        c.setInstanceFollowRedirects(false); // never forward a key to another host
        c.setUseCaches(false);
        c.setRequestMethod(req.getString("method"));
        JSONObject headers = req.getJSONObject("headers");
        for (Iterator<String> it = headers.keys(); it.hasNext(); ) {
            String k = it.next();
            c.setRequestProperty(k, headers.getString(k));
        }
        if ("POST".equals(req.getString("method"))) {
            byte[] body = req.isNull("body") ? new byte[0] : req.getString("body").getBytes(StandardCharsets.UTF_8);
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body);
            }
        }
        int status = c.getResponseCode();
        JSONObject rh = new JSONObject();
        for (java.util.Map.Entry<String, java.util.List<String>> e : c.getHeaderFields().entrySet()) {
            if (e.getKey() != null) rh.put(e.getKey().toLowerCase(Locale.ROOT), String.join(", ", e.getValue()));
        }
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        if (in != null) {
            byte[] chunk = new byte[8192];
            for (int n; (n = in.read(chunk)) != -1; ) buf.write(chunk, 0, n);
            in.close();
        }
        c.disconnect();
        out.put("status", status).put("headers", rh).put("body", buf.toString("UTF-8"));
    }
}
