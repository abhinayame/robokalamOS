package com.robokalam.staff;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Calls to HRMS SJ with the phone's key. Only the two staff-app endpoints are used; call from a background thread. */
final class Api {
    private Api() {}
    static final class Unlinked extends Exception { Unlinked() { super("unlinked"); } }

    static JSONObject status(Context c) throws Exception { return call(c, "GET", "/api/public/hr-track/status", null); }
    static JSONObject pings(Context c, JSONObject body) throws Exception { return call(c, "POST", "/api/public/hr-track/pings", body); }

    private static JSONObject call(Context c, String method, String path, JSONObject body) throws Exception {
        String key = Store.key(c); if (key == null) throw new Unlinked();
        HttpURLConnection h = (HttpURLConnection) new URL(Store.base(c) + path).openConnection();
        try {
            h.setRequestMethod(method); h.setConnectTimeout(15000); h.setReadTimeout(30000);
            h.setRequestProperty("X-Track-Key", key); h.setRequestProperty("Accept", "application/json");
            h.setRequestProperty("User-Agent", "RKStaffApp/" + BuildInfo.VERSION);
            if (body != null) {
                byte[] b = body.toString().getBytes(StandardCharsets.UTF_8);
                h.setDoOutput(true); h.setRequestProperty("Content-Type", "application/json"); h.setFixedLengthStreamingMode(b.length);
                try (OutputStream o = h.getOutputStream()) { o.write(b); }
            }
            int code = h.getResponseCode();
            if (code == 401) throw new Unlinked();
            InputStream in = code >= 400 ? h.getErrorStream() : h.getInputStream();
            String text = read(in);
            if (code >= 400) throw new Exception("HTTP " + code + " " + text);
            JSONObject j = new JSONObject(text);
            return j.optJSONObject("data") != null ? j.getJSONObject("data") : j;
        } finally { h.disconnect(); }
    }

    private static String read(InputStream in) throws Exception {
        if (in == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buf = new byte[8192]; int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close(); return out.toString("UTF-8");
    }
}
