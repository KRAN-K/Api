package com.krank.apikeyvault;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class MainActivity extends Activity {
    // A private https origin served from the APK, so storage and WebCrypto work.
    private static final String HOST = "appassets.local";
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private static final String BIO_KEY = "vault-unlock";
    private static final int GOOGLE_REQUEST = 41;
    private String pendingGoogle;
    private static final int FILE_REQUEST = 42;
    private ValueCallback<Uri[]> pendingFile;
    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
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
        s.setAllowContentAccess(true); // needed to read a text file you pick
        web.setWebChromeClient(new WebChromeClient() { // also enables confirm() dialogs
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFile != null) pendingFile.onReceiveValue(null);
                pendingFile = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try {
                    startActivityForResult(pick, FILE_REQUEST);
                } catch (android.content.ActivityNotFoundException e) {
                    pendingFile = null;
                    return false;
                }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                String path = u.getPath() == null ? "" : u.getPath().substring(1);
                String type = path.endsWith(".js") ? "application/javascript" : path.endsWith(".css") ? "text/css" : path.endsWith(".png") ? "image/png" : "text/html";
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

    private void reply(String id, JSONObject out) {
        String js = "__androidReply(" + JSONObject.quote(id) + "," + JSONObject.quote(out.toString()) + ")";
        runOnUiThread(() -> web.evaluateJavascript(js, null));
    }

    private void reply(String id, String key, String value) {
        try {
            reply(id, new JSONObject().put(key, value));
        } catch (org.json.JSONException ignored) {
        }
    }

    // The master password or PIN is encrypted by a key in the Android Keystore that
    // the hardware releases only after a strong fingerprint or face match.
    private SharedPreferences bioPrefs() {
        return getSharedPreferences("bio", MODE_PRIVATE);
    }

    private void bioClear() {
        bioPrefs().edit().clear().apply();
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            ks.deleteEntry(BIO_KEY);
        } catch (Exception ignored) {
        }
    }

    private Cipher bioCipher(boolean encrypt) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (encrypt) {
            KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            gen.init(new KeyGenParameterSpec.Builder(BIO_KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(true)
                    .setInvalidatedByBiometricEnrollment(true)
                    .build());
            gen.generateKey();
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        SecretKey key = (SecretKey) ks.getKey(BIO_KEY, null);
        if (encrypt) {
            cipher.init(Cipher.ENCRYPT_MODE, key);
        } else {
            byte[] iv = Base64.decode(bioPrefs().getString("iv", ""), Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        }
        return cipher;
    }

    private void bioPrompt(String id, String secretToStore) {
        if (Build.VERSION.SDK_INT < 29) {
            reply(id, "error", "Needs Android 10 or newer");
            return;
        }
        boolean encrypt = secretToStore != null;
        try {
            Cipher cipher = bioCipher(encrypt);
            BiometricPrompt.Builder b = new BiometricPrompt.Builder(this)
                    .setTitle(encrypt ? "Turn on quick unlock" : "Unlock API Key Vault")
                    .setNegativeButton("Cancel", getMainExecutor(), (d, w) -> reply(id, "error", "cancelled"));
            if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
            b.build().authenticate(new BiometricPrompt.CryptoObject(cipher), new CancellationSignal(), getMainExecutor(),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            try {
                                Cipher c = result.getCryptoObject().getCipher();
                                if (encrypt) {
                                    byte[] data = c.doFinal(secretToStore.getBytes(StandardCharsets.UTF_8));
                                    bioPrefs().edit()
                                            .putString("iv", Base64.encodeToString(c.getIV(), Base64.NO_WRAP))
                                            .putString("data", Base64.encodeToString(data, Base64.NO_WRAP))
                                            .apply();
                                    reply(id, "ok", "1");
                                } else {
                                    byte[] data = Base64.decode(bioPrefs().getString("data", ""), Base64.NO_WRAP);
                                    reply(id, "secret", new String(c.doFinal(data), StandardCharsets.UTF_8));
                                }
                            } catch (Exception e) {
                                reply(id, "error", "Could not use the stored key");
                            }
                        }

                        @Override
                        public void onAuthenticationError(int code, CharSequence message) {
                            reply(id, "error", code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED ? "cancelled" : message.toString());
                        }
                    });
        } catch (KeyPermanentlyInvalidatedException e) {
            bioClear();
            reply(id, "error", "Your fingerprints or face changed. Enter your password or PIN, then turn quick unlock on again.");
        } catch (Exception e) {
            reply(id, "error", "No strong fingerprint or face is available on this phone");
        }
    }

    // Google's own account pop-up, through Google Play services.
    private void authorize(String id, boolean interactive) {
        authorize(id, interactive,
                new Scope("https://www.googleapis.com/auth/drive.appdata"),
                new Scope("https://www.googleapis.com/auth/userinfo.email"));
    }

    private void authorize(String id, boolean interactive, Scope... scopes) {
        AuthorizationRequest request = AuthorizationRequest.builder()
                .setRequestedScopes(Arrays.asList(scopes))
                .build();
        Identity.getAuthorizationClient(this).authorize(request)
                .addOnSuccessListener(result -> {
                    if (!result.hasResolution()) {
                        deliver(id, result);
                    } else if (!interactive) {
                        reply(id, "error", "Google needs you to sign in again. Sign out and sign in under Settings.");
                    } else {
                        if (pendingGoogle != null) reply(pendingGoogle, "error", "Sign-in restarted");
                        pendingGoogle = id;
                        try {
                            startIntentSenderForResult(result.getPendingIntent().getIntentSender(), GOOGLE_REQUEST, null, 0, 0, 0);
                        } catch (IntentSender.SendIntentException e) {
                            pendingGoogle = null;
                            reply(id, "error", "Could not open Google sign-in");
                        }
                    }
                })
                .addOnFailureListener(e -> reply(id, "error", googleError(e)));
    }

    @Override
    protected void onActivityResult(int code, int resultCode, Intent data) {
        super.onActivityResult(code, resultCode, data);
        if (code == FILE_REQUEST && pendingFile != null) {
            pendingFile.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            pendingFile = null;
            return;
        }
        if (code != GOOGLE_REQUEST || pendingGoogle == null) return;
        String id = pendingGoogle;
        pendingGoogle = null;
        try {
            deliver(id, Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(data));
        } catch (ApiException e) {
            reply(id, "error", googleError(e));
        }
    }

    private void deliver(String id, AuthorizationResult result) {
        if (result.getAccessToken() == null) reply(id, "error", "Google did not return access");
        else reply(id, "token", result.getAccessToken());
    }

    private String googleError(Exception e) {
        int code = e instanceof ApiException ? ((ApiException) e).getStatusCode() : 0;
        if (code == 10) return "Google sign-in is not set up for this app yet. See the README.";
        if (code == 16 || code == 12501) return "Google sign-in was cancelled";
        return "Google sign-in failed (code " + code + "). Check the Google setup in the README, or try again in a few minutes.";
    }

    private class Bridge {
        @JavascriptInterface
        public void googleToken(String id, boolean interactive) {
            runOnUiThread(() -> authorize(id, interactive));
        }

        @JavascriptInterface
        public void googleCloudToken(String id) {
            runOnUiThread(() -> authorize(id, true, new Scope("https://www.googleapis.com/auth/cloud-platform.read-only")));
        }

        @JavascriptInterface
        public String bioStatus() {
            if (Build.VERSION.SDK_INT < 29) return "unsupported";
            BiometricManager m = getSystemService(BiometricManager.class);
            if (m == null) return "unsupported";
            int r = Build.VERSION.SDK_INT >= 30 ? m.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) : m.canAuthenticate();
            if (r == BiometricManager.BIOMETRIC_SUCCESS) return "ready";
            return r == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ? "none" : "unsupported";
        }

        @JavascriptInterface
        public boolean bioEnabled() {
            return bioPrefs().contains("data");
        }

        @JavascriptInterface
        public void bioEnable(String id, String secret) {
            runOnUiThread(() -> bioPrompt(id, secret));
        }

        @JavascriptInterface
        public void bioUnlock(String id) {
            runOnUiThread(() -> bioPrompt(id, null));
        }

        @JavascriptInterface
        public void bioDisable() {
            bioClear();
        }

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
                reply(id, out);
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
