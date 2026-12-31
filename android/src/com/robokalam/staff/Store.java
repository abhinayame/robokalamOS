package com.robokalam.staff;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** The phone's link to HRMS SJ (the per-phone key) and the queue of points and events waiting to be sent. */
final class Store {
    private Store() {}
    static final int MAX_QUEUE = 20000;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("rk_staff", Context.MODE_PRIVATE); }
    static String key(Context c) { return prefs(c).getString("key", null); }
    static boolean linked(Context c) { return key(c) != null; }
    static String base(Context c) { return prefs(c).getString("base", c.getString(R.string.base_url)); }
    static boolean baseConfirmed(Context c) { return prefs(c).getBoolean("base_ok", false); }
    static void confirmBase(Context c, String base) { prefs(c).edit().putString("base", base).putBoolean("base_ok", true).apply(); }
    static int ping(Context c) { return Math.max(15, prefs(c).getInt("ping", 60)); }
    static void setPing(Context c, int s) { prefs(c).edit().putInt("ping", s).apply(); }

    static void link(Context c, String key, String base, int ping) {
        prefs(c).edit().putString("key", key).putString("base", base).putBoolean("base_ok", true).putInt("ping", ping).apply();
    }
    static void unlink(Context c) {
        prefs(c).edit().remove("key").apply();
        clear(c, "points"); clear(c, "events");
    }

    // ---------------------------------------------------------------- queues (one JSON object per line)
    private static File file(Context c, String name) { return new File(c.getFilesDir(), name + ".jsonl"); }

    static synchronized void add(Context c, String name, JSONObject o) {
        try (OutputStreamWriter w = new OutputStreamWriter(new FileOutputStream(file(c, name), true), StandardCharsets.UTF_8)) {
            w.write(o.toString()); w.write('\n');
        } catch (Exception ignored) { }
        if (count(c, name) > MAX_QUEUE) drop(c, name, count(c, name) - MAX_QUEUE);   // keep the newest
    }

    static synchronized List<String> peek(Context c, String name, int max) {
        List<String> out = new ArrayList<>();
        File f = file(c, name); if (!f.exists()) return out;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line; while (out.size() < max && (line = r.readLine()) != null) if (!line.isEmpty()) out.add(line);
        } catch (Exception ignored) { }
        return out;
    }

    static synchronized int count(Context c, String name) {
        File f = file(c, name); if (!f.exists()) return 0; int n = 0;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line; while ((line = r.readLine()) != null) if (!line.isEmpty()) n++;
        } catch (Exception ignored) { }
        return n;
    }

    /** Remove the first n lines (they were sent). */
    static synchronized void drop(Context c, String name, int n) {
        File f = file(c, name); if (!f.exists() || n <= 0) return;
        List<String> keep = new ArrayList<>(); int i = 0;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line; while ((line = r.readLine()) != null) { if (line.isEmpty()) continue; if (i++ >= n) keep.add(line); }
        } catch (Exception ignored) { }
        try (OutputStreamWriter w = new OutputStreamWriter(new FileOutputStream(f, false), StandardCharsets.UTF_8)) {
            for (String s : keep) { w.write(s); w.write('\n'); }
        } catch (Exception ignored) { }
    }

    static synchronized void clear(Context c, String name) { File f = file(c, name); if (f.exists()) f.delete(); }
}
