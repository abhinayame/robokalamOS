# Phase 58: Live tracking of field staff

Live location, routes, distance, client visits and travel allowance for staff who work in the field. It is part of HRMS SJ and uses the same users, roles, permissions, attendance and sign-in. Nothing was replaced. New tables and columns come from `server/migrations/065_hr_live_tracking.sql`.

It has two parts:

1. **The website.** HR's live map and reports, and each employee's own tracking page.
2. **The RKemploy Android app** (named Robokalam Staff before 1.0.2) (`android/`). This is HRMS SJ inside an app, plus a background service. The service keeps sending the phone's location while the employee is checked in at work, even with the screen off.

## The rules it follows

- Tracking is **off for everyone** until HR switches it on for a person (People & settings).
- That person is then told, and **nothing is recorded until they agree** on their own page. They can withdraw at any time. HR is told when they withdraw, and their phones are unlinked.
- Location is recorded **only while the person is checked in for office/field work**. It stops at check-out. It never runs while working from home, on leave or off duty. The server also refuses points from outside a work session, so a phone with wrong settings cannot add off-duty points.
- History is deleted automatically after a set number of days (default 90).
- Every time HR opens someone's route, it is written to the audit log (`hr.route_viewed`).

## Where things are

| Menu (HRMS SJ) | Who | What |
|---|---|---|
| Live tracking | HR (`hr:read`) | **Live map:** everyone on duty, coloured by status, refreshed every 30 s. **Route by day:** route with start, end, stops and visits, plus playback and a timeline. **Travel report:** km by person and day, with CSV. **Visits:** list, map, photos and CSV. **People & settings:** who is tracked, agreement, phones, and settings. |
| My tracking & visits | Everyone (`hr:self`) | Explanation and agreement, whether sharing is on right now, linked phones, app download, today's route, and visits (start, photo, end with outcome) |
| My HR → check-in | Everyone | Optional selfie at office check-in, and a banner while location is shared |

### Live map statuses

| Status | Meaning |
|---|---|
| Moving / Stopped | A point arrived recently. Moving means it covered 60 m+ recently or the speed is above 4 km/h. |
| No signal | Checked in, a phone is linked, but nothing has arrived for longer than the alert time (default 15 min). HR gets one alert until points arrive again. |
| Location off | The phone reported that location was switched off, or that the location permission was removed. HR is alerted (at most once an hour per person). |
| App not linked | Checked in and tracking is on, but no phone has sent anything |
| Not checked in / Working from home / Not agreed yet / Tracking off | Nothing is recorded |

A **fake-location** point (the phone says it came from a mock-location app) is kept and shown, but not counted in km. HR is alerted.

### Distance

Km is a **GPS estimate**. The server adds up the moves between points and ignores:
- points less accurate than 100 m;
- moves under 25 m (GPS wobble);
- fake-location points;
- jumps faster than 200 km/h.

A stop is 10+ minutes within 80 m. The CSV column is called "Km (GPS estimate)".

### Travel allowance

Set a rate per km in settings. Then **Travel report → Make claims** creates one pending expense claim per person for the month (km × rate). It goes through the normal approval in Claims, advances & exits and is paid with the salary. Each person can get only one such claim per month.

## The Android app

- Plain Java with only built-in Android APIs: no Google Play services and no extra libraries. The APK is about 30 KB and needs Android 8.0 or newer.
- On first start it asks for the address of your Robokalam OS (the one staff open in the browser). It checks that the address really is Robokalam OS with HRMS before saving it, by calling the staff-app endpoint, which must answer with a JSON 401. Then it opens `<address>/hrms` in a WebView, so it uses the same login and screens. If the page cannot load later, the same screen appears again so the address can be fixed. Changing the address unlinks the phone, because a phone key belongs to one server.
- **My tracking & visits → Link this phone** creates a key for that one phone. Only a hash of the key is stored on the server, and each person can link at most 3 phones. The app then asks, step by step, for:
  - location;
  - location "All the time";
  - notifications;
  - permission to ignore battery optimisation.
- While the person is checked in, a foreground service with a notification that cannot be hidden records the best fix every ping interval (default 60 s). Points are queued on the phone and sent when there is network, so nothing is lost offline. Each point carries battery, charging, speed and the mock flag. Location being switched off or on, permission being removed, low battery, and start and stop are sent as events.
- The server tells the app when to stop (checked out, working from home, agreement withdrawn, tracking switched off, phone unlinked), and it stops.
- If the person checks in on a computer, the app picks it up within 15 minutes. It also picks it up when the app is opened, and after a phone restart.
- Only pages on the Robokalam OS address can use the app bridge (`window.RKStaffApp`). Other links open in the browser.
- The download is at `/downloads/robokalam-staff.apk` (linked from My tracking & visits).

### Building the app

```bash
KEYSTORE=/safe/place/robokalam-staff.jks KEYSTORE_PASS=... ./android/build.sh
BASE_URL=https://your-os-address.in ./android/build.sh   # pre-fill the address on first start
```

The script downloads Google's Android platform 34 and build-tools 36 into `android/.tools` once. Then it compiles, signs and writes `android/out/robokalam-staff.apk`. Copy that file to `web/public/downloads/`. **Keep the keystore and its password safe and out of git.** Android only installs an update if it is signed with the same key.

Without the app, an employee can still share from the browser while My tracking & visits stays open with the screen on.

## Server

| Endpoint | Who | What |
|---|---|---|
| `GET /api/public/hr-track/status` | App (header `X-Track-Key`) | Whether to track now, and the interval |
| `POST /api/public/hr-track/pings` | App | Up to 1000 points and 100 events. Resends are ignored (one point per person per moment). |
| `/api/hr/track-me/*` | `hr:self` | Agreement, phones, browser pings, own day, check-in selfie, visits |
| `/api/hr/tracking/*` | `hr:read` / `hr:manage` | Live, day route, report (CSV), visits (CSV), switch per person, settings, allowance claims |

A worker runs every minute. It sends the no-signal alerts and deletes points and events older than the keep-days setting.

## Limits to know

- **iPhones are not covered by an app.** An iPhone user can only share from the browser while the page is open.
- **Phones can still stop the app.** Some brands (Xiaomi, Oppo, Vivo, Samsung and others) kill background apps unless battery optimisation is turned off for the app, and sometimes "auto-start" too. The app asks for this, but the brand's own settings may need a manual change. Gaps then show as "No signal" and as gaps in the report.
- **Fake locations** are flagged only when the phone reports them (Android's mock flag). A rooted phone can hide this.
- **Play Store:** apps that use background location must pass Google's background-location review, which includes a declaration and a video. Installing the APK directly avoids this but needs "install unknown apps".
- **Battery:** recording every 60 s with GPS uses noticeable battery over a working day. A longer interval saves battery but gives less route detail.
- **Map tiles** come from OpenStreetMap's public tile server, which is fine for light use under its tile policy. For heavy use, switch `TileMap` to a paid or self-hosted tile provider.
- **Privacy law:** location is personal data under India's DPDP Act. This system collects it only with recorded consent, only on duty, and for a limited time, and every route view is logged. Tell staff in writing why it is used, and keep the retention period short.
