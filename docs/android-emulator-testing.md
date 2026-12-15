# Android emulator testing

The **Android Emulator Test** workflow installs the exact signed APK from a
selected **Build Android** release run on an API 35 (`google_apis`, `x86_64`,
Pixel 6 profile) emulator. The default source is Build Android run
`49476420497`, which produced the signed version 1.2.2, version code 5 APK.

The workflow first checks the APK package, version and signing-certificate
fingerprint. It then drives the installed app with Android UIAutomator through
`tests/android/emulator_ui_test.py`. The suite covers, where the Android UI
allows it:

- installation, package/version, launcher icon/label, launch and first frame;
- all 11 tabs and Dashboard navigation;
- feeder switching, override prompt, manual records, Edit/Delete dialogs,
  availability calculation, session dialog and CSV export;
- Load zoom/readings, Generate/Clear Generated, Daily Report, archive, copy,
  print/PDF, Trends and Clear selected date;
- Consumption zoom, Monthly Report, archive, copy, print/PDF and Clear dialog;
- Archive search, View, TXT download and Delete dialog;
- Outage and Equipment add/search/export/Edit/Delete flows;
- Operational Alerts, alert settings and Android notification delivery;
- Settings saves, persistent-storage request, plain/encrypted backup download
  and restore through the Android file picker;
- Start New Day same-day guard and a full rollover after advancing the emulator
  clock, followed by Reset session;
- final process state and fatal-crash patterns in logcat.

Every run uploads `bedc-logbook-android-emulator-test`, containing:

- `report.md` and `report.json` with pass/fail/not-tested results;
- screenshots for each check and the notification shade;
- UI hierarchy text dumps for failures;
- `logcat.txt`, package dump, APK badging/signing details and SHA-256;
- notification permission and `dumpsys notification` evidence.

A failed feature fails the workflow. That is intentional: the report remains
available, and an Android-only defect is not hidden behind a green check.

## Running it

Open **Actions → Android Emulator Test → Run workflow**. Keep the default run
ID to retest signed 1.2.2, or enter a later signed Build Android run ID and its
artifact name. The workflow also runs on pull requests that change the app,
Android version/configuration, emulator driver or emulator workflow. In that
case it still tests the default signed artifact unless the default is updated,
so update the default run ID after a new signed release is built.

API 35 is newer than the user's Android 12 phone. It is useful for current
Android permission and WebView behaviour, including the Android 13+
notification permission path, but it does not replace a final install check on
the physical phone after a checked backup.
