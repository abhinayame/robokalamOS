package com.robokalam.staff;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * HRMS SJ in a WebView (the same website, same sign-in). The page talks to the phone through window.RKStaffApp only on the
 * Robokalam OS address; other links open in the browser.
 */
public class MainActivity extends Activity {
    private static final int REQ_LOCATION = 10, REQ_BACKGROUND = 11, REQ_FILE = 12, REQ_GEO = 13;
    private WebView web; private volatile String currentHost = "";
    private ValueCallback<Uri[]> fileCallback; private Uri cameraUri;
    private GeolocationPermissions.Callback geoCallback; private String geoOrigin;

    private String baseHost() { return Uri.parse(Store.base(this)).getHost(); }
    private boolean ours(String url) { try { Uri u = Uri.parse(url); return "https".equals(u.getScheme()) && baseHost() != null && baseHost().equalsIgnoreCase(u.getHost()); } catch (Exception e) { return false; } }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        TrackService.channel(this);
        web = new WebView(this); setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false); s.setAllowContentAccess(true); s.setMediaPlaybackRequiresUserGesture(true);
        s.setUserAgentString(s.getUserAgentString() + " RKStaffApp/" + BuildInfo.VERSION);
        CookieManager.getInstance().setAcceptCookie(true); CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.addJavascriptInterface(new Bridge(), "RKStaffApp");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String url = r.getUrl().toString(); if (ours(url)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (Exception ignored) { }
                return true;
            }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap f) { currentHost = ours(url) ? baseHost() : ""; }
            @Override public void onPageFinished(WebView v, String url) { currentHost = ours(url) ? baseHost() : ""; CookieManager.getInstance().flush(); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                if (!ours(origin + "/")) { cb.invoke(origin, false, false); return; }
                if (hasLocation()) cb.invoke(origin, true, false);
                else { geoCallback = cb; geoOrigin = origin; requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, REQ_GEO); }
            }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) { return chooseFile(cb, p); }
        });
        web.setDownloadListener((url, ua, cd, mime, len) -> { try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { } });
        if (saved != null) web.restoreState(saved); else web.loadUrl(Store.base(this) + "/hrms");
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
    @Override protected void onResume() { super.onResume(); new Thread(() -> TrackService.check(getApplicationContext())).start(); }
    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }

    private boolean hasLocation() { return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED; }
    private boolean hasBackground() { return Build.VERSION.SDK_INT < 29 || checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED; }

    // ---------------------------------------------------------------- permissions, step by step
    void askPermissions() {
        List<String> want = new ArrayList<>();
        if (!hasLocation()) { want.add(Manifest.permission.ACCESS_FINE_LOCATION); want.add(Manifest.permission.ACCESS_COARSE_LOCATION); }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!want.isEmpty()) { requestPermissions(want.toArray(new String[0]), REQ_LOCATION); return; }
        askBackground();
    }
    private void askBackground() {
        if (!hasLocation()) return;
        if (!hasBackground()) {
            new AlertDialog.Builder(this).setTitle("Allow location “All the time”")
                .setMessage("So the app can share your location while you are checked in at work, even with the screen off. It shares nothing after you check out. On the next screen choose “Allow all the time”.")
                .setPositiveButton("Continue", (d, w) -> requestPermissions(new String[] { Manifest.permission.ACCESS_BACKGROUND_LOCATION }, REQ_BACKGROUND))
                .setNegativeButton("Not now", null).show();
            return;
        }
        askBattery();
    }
    private void askBattery() {
        PowerManager pm = getSystemService(PowerManager.class);
        if (!pm.isIgnoringBatteryOptimizations(getPackageName())) {
            new AlertDialog.Builder(this).setTitle("Keep sharing while checked in")
                .setMessage("Some phones stop apps to save battery. Allow Robokalam Staff to run so your location keeps reaching HR while you are at work.")
                .setPositiveButton("Allow", (d, w) -> openSettings("battery")).setNegativeButton("Not now", null).show();
        }
    }
    @Override public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        if (req == REQ_GEO && geoCallback != null) { geoCallback.invoke(geoOrigin, hasLocation(), false); geoCallback = null; }
        if (req == REQ_LOCATION) askBackground();
        if (req == REQ_BACKGROUND) askBattery();
        new Thread(() -> TrackService.check(getApplicationContext())).start();
    }
    void openSettings(String kind) {
        try {
            if ("location".equals(kind)) startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
            else if ("battery".equals(kind)) startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
            else startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) { startActivity(new Intent(Settings.ACTION_SETTINGS)); }
    }

    // ---------------------------------------------------------------- photos for visits, bills and check-in
    private boolean chooseFile(ValueCallback<Uri[]> cb, WebChromeClient.FileChooserParams p) {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        fileCallback = cb; cameraUri = null;
        Intent camera = null;
        boolean images = false; for (String t : p.getAcceptTypes()) if (t != null && t.startsWith("image")) images = true;
        if (images) {
            try {
                ContentValues v = new ContentValues(); v.put(MediaStore.Images.Media.DISPLAY_NAME, "rk_" + System.currentTimeMillis() + ".jpg"); v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                cameraUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, cameraUri).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (Exception ignored) { camera = null; }
        }
        Intent pick = p.createIntent();
        Intent start = camera != null && p.isCaptureEnabled() ? camera : Intent.createChooser(pick, "Choose a file");
        if (camera != null && !p.isCaptureEnabled()) start.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { camera });
        try { startActivityForResult(start, REQ_FILE); } catch (Exception e) { fileCallback = null; return false; }
        return true;
    }
    @Override protected void onActivityResult(int req, int res, Intent data) {
        if (req != REQ_FILE || fileCallback == null) { super.onActivityResult(req, res, data); return; }
        Uri[] out = null;
        if (res == RESULT_OK) {
            if (data != null && data.getData() != null) out = new Uri[] { data.getData() };
            else if (data != null && data.getClipData() != null) { out = new Uri[data.getClipData().getItemCount()]; for (int i = 0; i < out.length; i++) out[i] = data.getClipData().getItemAt(i).getUri(); }
            else if (cameraUri != null) out = new Uri[] { cameraUri };
        } else if (cameraUri != null) { try { getContentResolver().delete(cameraUri, null, null); } catch (Exception ignored) { } }
        fileCallback.onReceiveValue(out); fileCallback = null;
    }

    // ---------------------------------------------------------------- what the page can ask the phone (Robokalam OS pages only)
    final class Bridge {
        private boolean allowed() { return baseHost() != null && baseHost().equalsIgnoreCase(currentHost); }
        @JavascriptInterface public boolean isLinked() { return allowed() && Store.linked(MainActivity.this); }
        @JavascriptInterface public String deviceName() { return allowed() ? (Build.MANUFACTURER + " " + Build.MODEL).trim() : ""; }
        @JavascriptInterface public void link(String key, String apiBase, int pingSeconds) {
            if (!allowed() || key == null || !key.startsWith("rktrk_") || !ours(apiBase + "/")) return;
            Store.link(MainActivity.this, key, apiBase.replaceAll("/+$", ""), pingSeconds);
            CheckReceiver.schedule(getApplicationContext());
            new Thread(() -> TrackService.check(getApplicationContext())).start();
        }
        @JavascriptInterface public void unlink() {
            if (!allowed()) return;
            stopService(new Intent(MainActivity.this, TrackService.class)); Store.unlink(MainActivity.this); CheckReceiver.cancel(getApplicationContext());
        }
        @JavascriptInterface public void dutyChanged() { if (allowed()) new Thread(() -> TrackService.check(getApplicationContext())).start(); }
        @JavascriptInterface public void requestPermissions() { if (allowed()) runOnUiThread(MainActivity.this::askPermissions); }
        @JavascriptInterface public void openSettings(String kind) { if (allowed()) runOnUiThread(() -> MainActivity.this.openSettings(kind)); }
        @JavascriptInterface public String status() {
            if (!allowed()) return "{}";
            try {
                LocationManager lm = getSystemService(LocationManager.class); PowerManager pm = getSystemService(PowerManager.class);
                boolean gps = Build.VERSION.SDK_INT >= 28 ? lm.isLocationEnabled() : lm.isProviderEnabled(LocationManager.GPS_PROVIDER);
                boolean notif = getSystemService(android.app.NotificationManager.class).areNotificationsEnabled();
                return new JSONObject().put("linked", Store.linked(MainActivity.this)).put("tracking", TrackService.running).put("permission", hasLocation()).put("background_permission", hasBackground())
                    .put("gps", gps).put("battery_optimized", !pm.isIgnoringBatteryOptimizations(getPackageName())).put("notifications", notif)
                    .put("queued", Store.count(MainActivity.this, "points")).put("version", BuildInfo.VERSION).toString();
            } catch (Exception e) { return "{}"; }
        }
    }
}
