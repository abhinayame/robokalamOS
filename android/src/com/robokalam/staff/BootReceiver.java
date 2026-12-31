package com.robokalam.staff;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After the phone restarts or the app is updated: keep the 15-minute check and resume sharing if the person is still checked in. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) return;
        final Context app = c.getApplicationContext(); if (!Store.linked(app)) return;
        CheckReceiver.schedule(app);
        final PendingResult r = goAsync();
        new Thread(() -> { try { TrackService.check(app); } finally { r.finish(); } }).start();
    }
}
