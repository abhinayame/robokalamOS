package com.robokalam.staff;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;

/**
 * Shares the phone's location with HR while the employee is checked in at work. Runs as a foreground service with a notification that
 * is always visible. Points are saved to a queue first and sent every interval, so nothing is lost without network. The server says
 * when to stop (checked out, working from home, agreement withdrawn, tracking switched off) and the service stops itself.
 */
public class TrackService extends Service implements LocationListener {
    static volatile boolean running = false;
    static final String CHANNEL = "duty";
    private HandlerThread thread; private Handler handler; private LocationManager lm;
    private long lastSaved = 0; private Location pending = null; private int ping = 60;
    private Boolean gpsWas = null; private boolean lowBatterySent = false; private BroadcastReceiver providers;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        running = true; ping = Store.ping(this);
        channel(this);
        Notification n = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_stat).setContentTitle("Sharing location with HR")
            .setContentText("Only while you are checked in at work. Check out to stop.").setOngoing(true).setContentIntent(openApp(this)).build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION); else startForeground(1, n);
        } catch (Exception e) { running = false; stopSelf(); return; }
        thread = new HandlerThread("rk-track"); thread.start(); handler = new Handler(thread.getLooper());
        lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        event("tracking_start", null);
        listen();
        providers = new BroadcastReceiver() { @Override public void onReceive(Context c, Intent i) { checkGps(); } };
        registerReceiver(providers, new IntentFilter(LocationManager.PROVIDERS_CHANGED_ACTION));
        checkGps();
        handler.postDelayed(tick, 5000);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) { return START_STICKY; }

    private void listen() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
            && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            event("permission_off", "The app has no location permission"); flushNow(); stopSelf(); return;
        }
        try {
            lm.removeUpdates(this);
            long every = Math.max(10, ping - 5) * 1000L;
            if (lm.getAllProviders().contains(LocationManager.GPS_PROVIDER)) lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, every, 0, this, thread.getLooper());
            if (lm.getAllProviders().contains(LocationManager.NETWORK_PROVIDER)) lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, every, 0, this, thread.getLooper());
        } catch (SecurityException e) { event("permission_off", "Location permission was taken away"); flushNow(); stopSelf(); }
    }

    /** Keep the best fix in each interval; save one point per interval. */
    @Override public void onLocationChanged(Location l) {
        if (pending == null || (l.hasAccuracy() && (!pending.hasAccuracy() || l.getAccuracy() < pending.getAccuracy())) || l.getTime() - pending.getTime() > ping * 1000L) pending = l;
        if (System.currentTimeMillis() - lastSaved >= ping * 900L) savePending();
    }
    @Override public void onProviderEnabled(String p) { checkGps(); }
    @Override public void onProviderDisabled(String p) { checkGps(); }
    @Override public void onStatusChanged(String p, int s, Bundle b) { }

    private void savePending() {
        Location l = pending; if (l == null) return; pending = null; lastSaved = System.currentTimeMillis();
        try {
            JSONObject o = new JSONObject();
            o.put("at", l.getTime() > 0 ? l.getTime() : System.currentTimeMillis());
            o.put("lat", l.getLatitude()); o.put("lng", l.getLongitude());
            if (l.hasAccuracy()) o.put("accuracy", Math.round(l.getAccuracy()));
            if (l.hasSpeed()) o.put("speed", l.getSpeed());
            boolean mock = Build.VERSION.SDK_INT >= 31 ? l.isMock() : l.isFromMockProvider();
            o.put("mock", mock);
            int[] bat = battery(); if (bat[0] >= 0) o.put("battery", bat[0]); o.put("charging", bat[1] == 1);
            if (bat[0] >= 0 && bat[0] <= 15 && bat[1] != 1 && !lowBatterySent) { lowBatterySent = true; event("battery_low", bat[0] + "%"); }
            if (bat[0] > 25) lowBatterySent = false;
            Store.add(this, "points", o);
        } catch (Exception ignored) { }
    }

    private void checkGps() {
        boolean on = Build.VERSION.SDK_INT >= 28 ? lm.isLocationEnabled() : lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        if (gpsWas == null || gpsWas != on) {
            if (gpsWas != null || !on) event(on ? "gps_on" : "gps_off", on ? null : "Location was switched off on the phone");
            gpsWas = on;
            if (handler != null) handler.post(this::flushNow);
        }
    }

    private int[] battery() {
        Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (b == null) return new int[] { -1, 0 };
        int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        int plugged = b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
        return new int[] { level < 0 ? -1 : Math.round(level * 100f / scale), plugged != 0 ? 1 : 0 };
    }

    void event(String kind, String detail) {
        try { JSONObject o = new JSONObject(); o.put("at", System.currentTimeMillis()); o.put("kind", kind); if (detail != null) o.put("detail", detail); Store.add(this, "events", o); }
        catch (Exception ignored) { }
    }

    private final Runnable tick = new Runnable() { @Override public void run() {
        if (pending != null && System.currentTimeMillis() - lastSaved >= ping * 900L) savePending();
        flushNow();
        if (running && handler != null) handler.postDelayed(this, ping * 1000L);
    } };

    /** Send what is waiting. The answer says whether to keep going and how often. */
    private void flushNow() {
        try {
            for (int round = 0; round < 20; round++) {
                List<String> pts = Store.peek(this, "points", 500); List<String> evs = Store.peek(this, "events", 100);
                JSONArray p = new JSONArray(); for (String s : pts) p.put(new JSONObject(s));
                JSONArray e = new JSONArray(); for (String s : evs) e.put(new JSONObject(s));
                JSONObject body = new JSONObject(); body.put("points", p); body.put("events", e); body.put("app_version", BuildInfo.VERSION);
                JSONObject r = Api.pings(this, body);
                Store.drop(this, "points", pts.size()); Store.drop(this, "events", evs.size());
                int newPing = r.optInt("ping_seconds", ping);
                if (newPing != ping && newPing >= 15) { ping = newPing; Store.setPing(this, newPing); listen(); }
                if (!r.optBoolean("track", true)) { stopSelf(); return; }
                if (pts.size() < 500 && evs.size() < 100) return;
            }
        } catch (Api.Unlinked u) { Store.unlink(this); stopSelf(); }
        catch (Exception offline) { /* no network: the queue is kept and sent next time */ }
    }

    @Override public void onDestroy() {
        running = false;
        try { if (lm != null) lm.removeUpdates(this); } catch (Exception ignored) { }
        try { if (providers != null) unregisterReceiver(providers); } catch (Exception ignored) { }
        if (Store.linked(this)) event("tracking_stop", null);
        if (handler != null) { handler.removeCallbacksAndMessages(null); final HandlerThread t = thread; handler.post(() -> { flushNow(); t.quitSafely(); }); }
        super.onDestroy();
    }

    // ---------------------------------------------------------------- helpers used by the app and the receivers
    static void channel(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) { NotificationChannel ch = new NotificationChannel(CHANNEL, "Duty location sharing", NotificationManager.IMPORTANCE_LOW); ch.setShowBadge(false); nm.createNotificationChannel(ch); }
        if (nm.getNotificationChannel("remind") == null) nm.createNotificationChannel(new NotificationChannel("remind", "Reminders", NotificationManager.IMPORTANCE_DEFAULT));
    }
    static PendingIntent openApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Ask HRMS SJ whether to share now, and start or stop. Call from a background thread. */
    static void check(Context c) {
        if (!Store.linked(c)) return;
        try {
            JSONObject s = Api.status(c);
            int p = s.optInt("ping_seconds", 60); if (p >= 15) Store.setPing(c, p);
            if (s.optBoolean("track") && !running) start(c);
            else if (!s.optBoolean("track") && running) c.stopService(new Intent(c, TrackService.class));
        } catch (Api.Unlinked u) { Store.unlink(c); if (running) c.stopService(new Intent(c, TrackService.class)); }
        catch (Exception offline) { /* try again later */ }
    }
    static void start(Context c) {
        try { c.startForegroundService(new Intent(c, TrackService.class)); }
        catch (Exception notAllowedFromBackground) {
            // Android does not let an app start location sharing from the background in some cases: ask the person to open the app.
            channel(c);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            nm.notify(2, new Notification.Builder(c, "remind").setSmallIcon(R.drawable.ic_stat).setContentTitle("You are checked in")
                .setContentText("Tap to start sharing your location with HR.").setAutoCancel(true).setContentIntent(openApp(c)).build());
        }
    }
}
