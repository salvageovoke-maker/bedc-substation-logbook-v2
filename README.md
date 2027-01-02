# BEDC Substation Logbook PWA

## Feeder schedule recovery after Isolator migration

The separate Isolator migration could leave an empty schedule history for the removed Isolator slot, which made the next load report damaged feeder schedules. This update repairs that exact migration shape automatically on load, preserving every actual 11kV schedule history entry and deleted-period tombstone and dropping only obsolete Isolator schedule entries. Genuinely malformed schedule data is still protected as damaged data. Older and newer backups with the same migration shape restore with the cleanup applied.

This web update uses PWA cache v104 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update until a later release and signed build are approved.

## Isolator cards without the schedule pill

The "No regimented schedule" pill has been removed completely from every 33kV Isolator feeder Log card, with no empty pill or spare space left behind. Each Isolator card still shows its name, "33kV Isolator feeder", live status, allowance donut and remaining allowance, and the depressing red ON and green OFF buttons in its approved distinct colour. Schedule pills on 11kV feeder cards are unchanged. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v103 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the separate 33kV Isolator feeder configuration, the menu arrows without white shapes, the diagram text clearance, the chronological operations log feeder filter, the lightest close top button shadow, the whitish Soft 3D feeder cards, the centred OFF breaker diagonal and conductors behind symbols, the bigger diagram availability text and tab clipping fix, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Separate 33kV Isolator feeder configuration

33kV Isolator feeders now have their own **33kV Isolator Feeder Configuration** section in Settings, separate from the 11kV feeder configuration. Configure zero to four Isolator feeders; each has only a name and an independent supply allowance in hours (a newly added Isolator feeder starts at 24 hours, editable before saving). Isolator feeders use the existing 33kV supply and have no 33kV name, incomer, transformer, band or regimented schedule. Names do not need to end with "Isolator", and reports use the exact configured name without adding "Feeder". Reducing the number hides the extra Isolator feeders and retains their names, allowances and records if the number is increased again.

Existing records migrate automatically: an Isolator feeder previously configured under an incomer named "Isolator" (such as Orogun Main Town Isolator under Incomer 2) moves into the new Isolator configuration with its name, allowance and allowance history, current state, operation events, consumption availability and report history preserved, and the old "Isolator" incomer and its outgoing entry are removed while the actual 11kV incomer and feeders stay unchanged. Older backups migrate the same way when restored, new backups include the separate Isolator configuration, and restoring a backup does not bring back the old arrangement.

Isolator feeders keep the same behaviour as before: 3D Log cards after the 11kV feeder cards, labelled "33kV Isolator feeder", with manual ON/OFF confirmation and breaker sounds, automatic OFF when the 33kV supply opens, an override reason to switch ON with no supply or an exhausted allowance, allowance countdown with automatic OFF and low-allowance alerts, Off Duty pause, the chronological log feeder filter, the Dashboard overview and one-line availability totals. Feeder card colours are now fixed by feeder type and slot, with no colour repeated between 11kV and Isolator feeders: 33kV supply blue, 11kV feeders green, purple, slate and olive, and Isolator feeders amber, rose, cyan and warm brown. The 3D gloss, strongest lift shadow, depressing ON (red) and OFF (green) buttons with the lightest close top shadow, and the red allowance donut are preserved.

Isolator feeders no longer appear in the Load table at all; any previously stored Isolator readings are retained hidden, excluded from reports and warnings, and Generate Missing Readings skips them. Daily reports show each Isolator feeder name and Availability only, monthly reports show Total Availability and Avg. Availability only, and the Consumption sheet shows availability only with no Previous, Present, Consumption or Energy values and no missing-energy warnings. In the single line diagram up to four Isolator feeders branch directly from the 33kV line with clear labels and availability, including alongside two actual incomers with four 11kV feeders; conductors still paint behind symbols and breaker operation is unchanged.

This web update used PWA cache v102 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the menu arrows without white shapes, the diagram text clearance, the chronological operations log feeder filter, the lightest close top button shadow, the whitish Soft 3D feeder cards, the centred OFF breaker diagonal and conductors behind symbols, the bigger diagram availability text and tab clipping fix, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Menu arrows without white shapes

The left and right arrows on the scrolling tab menu no longer sit on white pill shapes. The arrows themselves stay in the same reserved spaces at both edges with the same touch targets, tab text still fades as it approaches either edge and never passes under an arrow, the arrow on a finished side still goes faint and disabled, and swiping, tapping an arrow and keeping the active tab visible all work as before. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v101 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the diagram text clearance, the chronological operations log feeder filter, the lightest close top button shadow, the whitish Soft 3D feeder cards, the centred OFF breaker diagonal and conductors behind symbols, the bigger diagram availability text and tab clipping fix, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Diagram text clearance

The Dashboard single line diagram now gives its text more clearance. The 33kV supply status and availability stack higher at the top right, with "Availability" and the hours/minutes on separate lines ending well above the 33kV line and its junction dots, instead of sitting on them. The Isolator conductor and arrow end with a clear gap above the Isolator name, and the outgoing feeder arrows get the same gap above their feeder names. Availability text stays at the bigger 10.5px size, conductors still meet every symbol without gaps and paint behind transformers, junction points, breakers and Isolator contacts, and breaker operation is unchanged. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v100 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the chronological operations log feeder filter, the lightest close top button shadow, the whitish Soft 3D feeder cards, the centred OFF breaker diagonal and conductors behind symbols, the bigger diagram availability text and tab clipping fix, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Chronological operations log feeder filter

The Chronological operations log now has a **Filter by feeder** dropdown above the list. It starts on **All feeders** and also lists every configured feeder that can appear in the log, including the 33kV supply and any Isolator feeder, using the current names from Settings. Choosing a feeder shows only that feeder's operations, still in chronological order, with a count such as "2 of 7 shown"; a feeder with no operations shows "No operations recorded for this feeder today." Edit and Delete still act on the exact record shown. The selection is kept while moving between tabs in the same session, resets to All feeders if that feeder is removed from the configuration, and is not stored in backups. Filtering changes only what is displayed: records, reports, calculations, storage and backup format are unchanged.

This web update used PWA cache v99 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the lightest close top button shadow, the whitish Soft 3D feeder cards, the centred OFF breaker diagonal and conductors behind symbols, the bigger diagram availability text and tab clipping fix, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Darker pastel Soft 3D Log feeder cards with strongest lift and lightest close top button shadow

The feeder cards on the Log tab now have a soft raised 3D look with clearly distinct darker pastel colours: blue, green, purple and amber gradient cards, with slate for a fifth card, a darker strongest-lift shadow behind each card for more lift, a red allowance donut countdown arc, a raised state pill, and thick rounded ON (red, closed indication) and OFF (green, open indication) buttons with a bottom edge and a light close shadow hugging the top side of each button, balancing the darker underside without looking heavy. A subtle gloss adds a soft diagonal shine in each card background, behind the text and buttons and a light sheen on the top half of the buttons; it sits under the card text and never blocks touches, and disabled buttons keep a muted gloss. When an ON or OFF button is touched, it depresses by about 5px while the bottom-edge shadow shrinks and the top shadow tightens, then returns when released; disabled buttons stay flat and do not depress. With animations off or reduced motion, the depression still happens, just instantly without a transition. The style is scoped to the Log tab feeder cards, so other tabs and buttons are unchanged. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v98 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the whitish Soft 3D feeder cards, the centred OFF breaker diagonal and conductors behind symbols, the bigger diagram availability text and tab clipping fix, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Diagram polish

The diagonal inside an OFF breaker is now centred in the breaker square, and connecting lines and busbars are drawn behind transformers, junction points, breakers and Isolator contacts where they meet, so lines no longer appear on top of those symbols. The animated energy flow, diagram topology, labels, records, calculations, storage and backup format are unchanged.

This web update used PWA cache v92 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the bigger diagram availability text and tab clipping fix, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Bigger diagram availability text

The single line diagram availability labels and hours/minutes totals are larger, including the 33kV supply total, so they are easier to read on a phone. Label spacing was adjusted, and in the two-incomer layout neighbouring feeder availability labels are staggered so they do not overlap. The tab strip also gained small vertical padding so the top of the highlighted active menu button is no longer clipped on mobile. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v91 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the full animation package and greeting, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Full animation package

The logbook now has motion throughout the interface. Energised single line diagram conductors show animated amber energy flow and turn still grey when de-energised, breaker and Isolator blades move when their state changes, Dashboard and feeder cards enter in sequence with the allowance donut filling, tab panels fade and slide in, the Dashboard hero has a slow light sweep and a time-of-day greeting (Good morning from midnight to 11:59 AM, Good afternoon from 12:00 PM to 3:59 PM and Good evening from 4:00 PM, updating while the app stays open, with a Settings Greeting name field, default Emuejevoke, that can be edited or cleared to show the greeting without a name), confirmation boxes scale in, buttons press down, only critical alerts pulse, a saved-record message slides up after successful switching and settings saves, and a new Log record briefly glows. Settings has an Animations switch, on by default; turning it off stops the nonessential motion, including Start New Day confetti, and the phone reduced-motion setting is respected. Motion pauses while the app is hidden. Records, calculations and final displayed values are unchanged, and the animations preference and greeting name are stored with the existing alert settings in backups; older backups without them restore with animations on and the greeting name Emuejevoke.

This web update used PWA cache v90 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the scrollable tab menu arrows, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Scrollable tab menu arrows

The logbook tab menu now shows left and right arrows in reserved spaces at both edges to indicate that more tabs can be reached by scrolling, especially on mobile. Tab text scrolls only inside the middle area and fades as it approaches either edge, so it never passes underneath an arrow. The arrow on a finished side becomes faint and disabled, and tapping an arrow scrolls the tabs. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v89 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the single line diagram availability totals, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Single line diagram availability totals

The Dashboard single line diagram now shows total availability beside the 33kV supply, every outgoing feeder and every Isolator feeder. Each total uses the same calculation as Calculate availability for the current operational day, from 00:00 to the present time, and is shown in hours and minutes such as 5hrs 00mins. A feeder that is OFF keeps showing the availability it accumulated earlier in the day, and the totals update as time passes and after switching or record changes. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v88 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the instant-open fix, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Instant open and restore reload screen

The logbook now opens immediately from the copy saved on the device instead of waiting for the network first, so slow mobile data no longer leaves a blank screen on the first open attempt. The newest page is fetched in the background, and the update notice still appears before a newer version takes over; after a future update is published, the first open may briefly show the previous version until the update is accepted. After a backup restore completes, a "Restore complete — reloading…" screen locks the old view while the logbook reloads to show the restored records, with a "Tap to reload" button if the automatic reload takes more than a few seconds. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v87 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the header subtitle removal, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Header subtitle removal

The shared header no longer shows the subtitle "33kV / 11kV feeder control, supply tracking and availability records". The eyebrow, title, bold present date, digital clock and analog 24-hour clock remain visible on all tabs. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v86 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the header digital clock, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Header digital clock

The shared header above every tab now shows a bold 24-hour digital clock with hours, minutes and seconds under the bold present date, beside the existing analog 24-hour gradient clock. It updates every second, including across midnight, and remains visible on all tabs. Records, calculations, storage and backup format are unchanged.

This web update used PWA cache v85 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the Dashboard single line diagram, the dashboard switchgear hero, the larger phone header clock, the header date and analog clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Dashboard single line diagram

The Dashboard Feeder Availability and Latest Load Readings sections have been replaced by a substation single line diagram. Each actual incomer is supplied by its own transformer connected directly to the configured 33kV supply. Transformer names and MVA ratings are editable in feeder configuration Settings. An incomer named Isolator has no transformer, incomer breaker or bus section in the diagram, and every outgoing Isolator feeder branches directly from the 33kV supply. When two actual incomers are configured, each feeds its own bus section and a bus sectionalizing breaker connects the sections.

The 33kV supply, outgoing feeder breakers and Isolator feeders follow Log states and are not tappable in the diagram. Incomer and bus sectionalizing breakers can be tapped directly; after confirmation, only their present positions are saved for the diagram, with no Log record created. Closed breakers are red, energised conductors are amber, labels are stacked for mobile, and diagram settings and breaker positions are included in backups. Older backups restore with Transformer 1 and Transformer 2 at 7.5MVA, incomers closed and the sectionalizer open. Existing operation, load, consumption and report records are unchanged.

This web update used PWA cache v84 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the dashboard switchgear hero, the larger phone header clock, the header date and clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Unreleased dashboard switchgear hero

The Dashboard hero now uses a generated control-room switchgear corridor image as its full background, with a navy and teal shade strongest on the left so the substation name, live-operations badge, heading, description and action buttons stay readable while the switchgear panels show on the right. The image is compressed and embedded in `index.html`, so it appears offline in the PWA and will be included in a future Android build without a separate image file. If the image cannot be decoded, the previous navy-to-teal gradient remains as the fallback. Records, calculations and backup format are unchanged.

This web update uses PWA cache v83 while app version remains 1.4.6. The signed Android APK remains 1.4.6 without this update, the larger phone header clock, the header date and clock, the month-end Present energy transfer or the Start New Day confetti until a later release and signed build are approved.

## Larger phone header clock

The 24-hour header clock is now 112px on phone screens, matching the desktop size, with the title and bold present date beside it. Header text, spacing and padding adjust on narrow screens to prevent horizontal overflow. Records, calculations and backup format are unchanged.

This web update used PWA cache v82 while app version remained 1.4.6.

## Header date and 24-hour clock

The shared header above every tab now shows the present calendar date in bold and a 24-hour clock face. The clock has one hour hand that makes a full turn in 24 hours, with 0 at the top, 6 at the right, 12 at the bottom and 18 at the left. A blue, green, yellow and pink gradient trail fills the hours already passed today behind the hand. The date and clock update every second, including across midnight. Records, calculations and backup format are unchanged.

This web update used PWA cache v81 while app version remained 1.4.6.

## Month-end Present energy transfer

When Start New Day rollover completes the last day of a month, the final Energy reading from that day's daily report data is entered as that month's Present energy in the Consumption table: Incomer Energy goes to the 33kV column and each outgoing feeder's Energy goes to its own column, excluding Isolators. The latest valid hourly Energy reading for the last day is used, including a generated estimate already stored, and it overwrites a manually entered Present reading. A feeder with no valid final reading, or a final reading of zero, keeps its Present reading. The existing carry-over then copies Present readings above zero into the next month's Previous row during the same rollover, including late rollovers crossing more than one month. Records, calculations and backup format are otherwise unchanged.

This web update used PWA cache v80 while app version remained 1.4.6.

## Start New Day confetti

After Start New Day completes successfully, full-screen confetti spreads across the logbook for about 2.5 seconds. The confetti does not block taps or the completion message, respects reduced-motion settings, and does not appear when rollover is cancelled or fails. Records and calculations are unchanged.

This web update used PWA cache v79 while app version remained 1.4.6.

## Release 1.4.6

Android version name **1.4.6**, version code **20**. This release prepares the update made since the signed 1.4.5 build for a signed Android APK and AAB build:

Manual feeder and 33kV ON/OFF operations now play a short recording of a real breaker closing or opening after the operation is confirmed and recorded. Current automatic schedule operations also play the matching sound when they occur while the app is open. Backdated automatic operations reconstructed after reopening the app stay silent, as do cancelled or blocked manual operations and Log record edits or deletions. Settings has a **Breaker Operation Sounds** switch and ON/OFF test buttons. The setting is included in backups, and older backups without it restore with sounds on. Records and calculations are unchanged.

Sound source: “switch big breaker metal click on, off” by kyles on Freesound, Creative Commons 0, https://freesound.org/people/kyles/sounds/451933/ . The ON and OFF sections were trimmed, faded and embedded in the app for offline use.

This release uses PWA cache v78. The signed Android APK will contain this update after this release is merged and a signed build is approved.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records. Android app records are stored separately from PWA records, so a checked backup is also needed before switching from the PWA to the APK.

## Release 1.4.5

Android version name **1.4.5**, version code **19**. This release prepares the update made since the signed 1.4.4 build for a signed Android APK and AAB build:

Pressing ON or OFF on a feeder card now opens an in-app confirmation box naming the feeder and action before the manual operation is recorded. This includes the 33kV incomer. Cancelling records nothing. The operation time is the confirmation time, and the feeder state is rechecked before saving. An override ON uses the override-reason box as its confirmation, so only one box appears. Automatic schedule operations, 33kV trip records, allowance-exhaustion OFF records and Off Duty resume do not ask for confirmation. Adding or editing a past Log record is unchanged.

This release uses PWA cache v76. The signed Android APK will contain this update after this release is merged and a signed build is approved.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records. Android app records are stored separately from PWA records, so a checked backup is also needed before switching from the PWA to the APK.

## Release 1.4.4

Android version name **1.4.4**, version code **18**. This release prepares the update made since the signed 1.4.3 build for a signed Android APK and AAB build:

Phase current readings now count in the daily report, Dashboard peak, Trends and related alerts when supply and feeder are in service at the exact reading time, matching the Load table and Generate Missing Readings. An OFF event earlier in the preceding hour no longer removes a reading taken after restoration before the reading time. Readings remain excluded when the feeder is Trip, Open or Off Duty at the exact reading time. Stored readings and energy values are unchanged.

This release uses PWA cache v74. The signed Android APK will contain this update after this release is merged and a signed build is approved.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records. Android app records are stored separately from PWA records, so a checked backup is also needed before switching from the PWA to the APK.

## Release 1.4.3

Android version name **1.4.3**, version code **17**. This release prepares the update made since the signed 1.4.2 build for a signed Android APK and AAB build:

Automatic schedule operation still happens once for a scheduled period when the automatic record is deleted or edited, or when the feeder is manually operated during that period. The exception is a 33kV trip: if a feeder was ON, goes OFF because the 33kV supply trips, and supply returns while the feeder is still scheduled ON, the feeder switches back ON automatically at the supply return time. This can repeat after another 33kV trip and return in the same scheduled ON period, provided allowance remains and Off Duty is not on. A manual OFF during scheduled ON prevents restoration after a later trip and return. Scheduled OFF behaviour is unchanged. Records, calculations and backups are otherwise unchanged.

This release uses PWA cache v72. The signed Android APK will contain this update after this release is merged and a signed build is approved.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records. Android app records are stored separately from PWA records, so a checked backup is also needed before switching from the PWA to the APK.

## Release 1.4.2

Android version name **1.4.2**, version code **16**. This release prepares the update made since the signed 1.4.1 build for a signed Android APK and AAB build:

Override events are no longer included in the daily report or shown under Supply availability on the Log tab. The override tag and reason remain on the Log record, an override reason is still required when recording an override ON, and the CSV log export keeps its Override and Override Reason columns. Records, calculations, availability and backups are unchanged.

This release uses PWA cache v70. The signed Android APK will contain this update after this release is merged and a signed build is approved.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records. Android app records are stored separately from PWA records, so a checked backup is also needed before switching from the PWA to the APK.

## Release 1.4.1

Android version name **1.4.1**, version code **15**. This release prepares the updates made since the signed 1.4.0 build for a signed Android APK and AAB build:

- Settings includes a manual **Off Duty** pause switch, with a paused banner on Dashboard and Log. While paused, automatic schedule records, alert notifications and rollover warnings stop, feeder switching and manual record creation are disabled, and the paused period is excluded from availability and feeder allowance use. Records, reports, settings and backups remain available. Resuming asks for the current 33kV supply and feeder states, records changed states at the resume time, requires an override reason where the confirmed state is an override, and does not backfill automatic operations for the off duty period. Pause history is included in backups; older backups restore with no pause history.
- PWA notifications post through the service worker for all active operational alerts while the PWA is open, with duplicate prevention, a one minute check, focus and visibility checks, visible delivery errors and a Send test notification button in Alerts. The PWA cannot reliably schedule future local notifications while closed without a push server. The Android app continues to schedule selected future alerts on the device.
- Feeder cards show clear white semibold schedule text on a dark pill background. Isolator feeder cards no longer show an empty schedule pill. Records, schedule rules and calculations are unchanged by this display fix.

This release uses PWA cache v68. The signed Android APK will contain these updates after this release is merged and a signed build is approved.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records. Android app records are stored separately from PWA records, so a checked backup is also needed before switching from the PWA to the APK.

## Release 1.4.0

Android version name **1.4.0**, version code **14**. This release prepares the regimented load schedule update made since the signed 1.3.3 build for a signed Android APK and AAB build:

Settings now includes a regimented load schedule for each configured non Isolator 11kV feeder. Band A to E and the 24 hourly ON/OFF toggles are editable, with the scheduled ON total and band range shown for reference. Fed. Polytechnic defaults to Band B with ON periods 00:00 to 06:00, 09:00 to 13:00 and 18:00 to 00:00. Orhoerha/Emonu defaults to updated Band E with ON periods 00:00 to 03:00, 07:00 to 09:00 and 13:00 to 16:00. Other configured feeders have schedule controls but automatic operation stays off until set and enabled.

The separately configured feeder allowance still controls automatic ON; band and scheduled hours do not replace it. During a scheduled ON period, the feeder switches ON once when 33kV supply is present and allowance remains, including at the recorded supply return time. It does not switch ON with no supply or exhausted allowance, and a missed ON period is not carried over. During a scheduled OFF period, it switches OFF once when supply is present; no schedule OFF record is created when there is no supply. If the app was closed, missed automatic operations are reconstructed and backdated to their due times when it is reopened. Automatic schedule records can be edited or deleted, and deleting one prevents that period from operating again. Manual OFF during scheduled ON suppresses automatic ON for that period. Manual ON during scheduled OFF requires an override reason and suppresses automatic OFF for that period. Schedule edits apply from the next hour boundary. Schedule settings, history and deleted-period protection are included in backups; older backups restore with default schedules from restore time.

This release uses PWA cache v63. The signed Android APK will contain the schedule update after this release is merged and a signed build is approved.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.3.3

Android version name **1.3.3**, version code **13**. This release prepares the update made since the signed 1.3.2 build for a signed Android APK and AAB build:

- In the daily report, a normal feeder with no load readings now shows **Max Load = Nil**, **Total Load = Nil** and **Megawatts = Nil**, without false time or units. Normal load values keep their time and units. Energy and Incomer Energy cannot be Nil: if a normal feeder or reportable incomer has no valid energy reading for the report date, the daily report is not prepared and the app names the feeder and asks for at least one energy reading first. Copy, share, print and archive regeneration use the same check. The Isolator feeder remains availability only and is not asked for an energy reading. Records, calculations, storage and backup format are unchanged.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.3.2

Android version name **1.3.2**, version code **12**. This release prepares the update made since the signed 1.3.1 build for a signed Android APK and AAB build:

- In the monthly report, the 33kV incomer section labels its Previous, Present and Consumption values **Incomer Energy**. Outgoing feeder sections keep the **Energy** label. Records, calculations, storage and backup format are unchanged.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.3.1

Android version name **1.3.1**, version code **11**. This release prepares the update made since version 1.3.0 for a signed Android APK and AAB build:

- In-app boxes are now centred vertically and horizontally on small screens instead of sitting against the top edge. Tall boxes stay inside the screen and scroll internally, so their buttons remain reachable. Records, calculations, storage and backup format are unchanged.
- When an incomer is named **Isolator** and its outgoing feeder name ends with **Isolator**, that incomer's and feeder's Load energy and current cells are disabled because those readings cannot be entered. Daily and monthly reports show availability only for the isolator, without energy, load or consumption lines, and report warnings do not ask for the missing isolator readings. Existing stored readings are preserved but are not shown in those report sections. Other feeders are unchanged.
- In the monthly report, the 33kV incomer section now labels its Previous, Present and Consumption values **Incomer Energy**. Outgoing feeder sections keep the **Energy** label, and no values or calculations change.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.3.0

Android version name **1.3.0**, version code **10**. This release prepares the updates made since version 1.2.6 for a signed Android APK and AAB build:

- Every browser alert, confirmation and prompt box is replaced with an accessible in-app box. Destructive actions focus Cancel first, Escape and backdrop taps cancel, dialogs queue in order, and the override reason is entered in an in-app form. Restore safety-backup choices and the three Start New Day steps use clear action labels. Records, backup format and calculations are unchanged.
- A feeder at exactly zero allowance now shows only the allowance-exhausted alert, not both low-allowance and exhausted alerts.
- PWA update confirmation now checks for and waits briefly for a successor worker, then activates the newest waiting worker with one consent. Slow activation reposts the activation request instead of reloading into the same prompt. The update banner names the update cache version when the worker reports it. Offline fallback and local records are preserved.
- Daily and monthly reports now show advisory pre-report warnings for report date/month mismatch, blank past Load cells while supply was ON at the reading time, partial R/Y/B entries, decreasing entered energy readings, invalid Consumption entries, Present below Previous, and missing or old backups. Warnings link to the related page and never fill, correct or block the report. Trip, Open, future and generated-estimate values are handled to avoid false warnings.
- Daily and monthly reports have Share report buttons using the phone share sheet where available. The user chooses the destination; Copy report remains the fallback and the app does not send automatically.
- Android local notifications are scheduled for low allowance at the saved threshold, allowance exhausted, operational day rollover overdue at midnight, and inspection due dates. Notifications are deduplicated, cancelled when the condition clears or changes, and the in-app Alerts page remains the detailed record. Permission is requested from Enable notifications; Android 12 exact-alarm and battery settings can still delay delivery. In a browser, active selected alerts use browser notifications only after permission is granted. Notification delivery state is device-specific and is not included in backups.
- Trends wording now states that dated readings are stored by operational date and that the view uses the selected date without combining previous days or months.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.2.6

Android version name **1.2.6**, version code **9**. This release prepares the update made since version 1.2.5 for a signed Android APK and AAB build:

- Generate Missing Readings now uses the supply state at the exact reading time. If 33kV and the feeder are ON at that time, the missing reading is generated even when an OFF event occurred earlier in the preceding hour and supply returned before the reading time. Trip, Open and future hours are still skipped.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.2.5

Android version name **1.2.5**, version code **8**. This release prepares the update made since version 1.2.4 for a signed Android APK and AAB build:

- Month energy carry-over now copies only Present (MWh) readings above zero into the next month’s Previous (MWh) row. Blank, invalid or zero Present readings leave Previous unchanged, so a zero cannot overwrite a manually entered opening reading.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.2.4

Android version name **1.2.4**, version code **7**. This release prepares the update made since version 1.2.3 for a signed Android APK and AAB build:

- Load table rows now activate automatically when an hour becomes due or a feeder becomes available, without refreshing the app. A Refresh button above the Load table rebuilds the rows manually. Automatic or manual refresh waits while a Load value is being typed, so an uncommitted entry is not erased.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.2.3

Android version name **1.2.3**, version code **6**. This release prepares the update made since version 1.2.2 for a signed Android APK and AAB build:

- When Start New Day rollover crosses into a new month, each feeder’s valid Present (MWh) energy reading is copied into the same feeder’s Previous (MWh) row for the new month, overwriting a manually entered Previous value. A blank or invalid Present reading leaves Previous unchanged. Late multi-month rollovers carry the readings sequentially, including systems with up to four outgoing feeders.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.2.2

Android version name **1.2.2**, version code **5**. This release prepares the updates made since version 1.2.1 for a signed Android APK and AAB build:

- Outage edit start and restoration times now round-trip without a timezone shift.
- Trends highest energy entry now uses outgoing feeder energy only and excludes incomer energy.
- Manual log, Outage Register and Equipment validation errors now appear inside the app and focus the relevant field.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.2.1

Android version name **1.2.1**, version code **4**. This release prepares the updates made since version 1.2.0 for a signed Android APK and AAB build:

- Monthly report Total Availability now displays cumulative totals above 24 hours instead of Nil, while individual daily entries remain limited to 24:00. Total, Average, Previous, Present and Consumption remain aligned to the correct feeder column and bottom rows for months with 28, 29, 30 or 31 days.
- App icons use the approved transformer artwork with the lightning bolt restored to its original size and kept centered in the transformer body.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Release 1.2.0

Android version name **1.2.0**, version code **3**. This release prepares the updates made since version 1.1.0 for a signed Android APK and AAB build:

- New transformer and lightning bolt app icon.
- Fixes for the live app error, repeating PWA update prompt, in-app update confirmation, Start New Day rollover error, false Allowance exhausted labels, Daily Report date handling, log Edit and Delete selection, and retained phase currents showing Trip or Open according to feeder state.
- Separate zoom controls for the Load and Consumption tables, from 50% to 200%, with percentage reset and remembered device-local levels.
- Automatic Consumption availability during Start New Day rollover for completed days on or after 15 December 2026. Final Time ON is entered in the correct month, day row and feeder Availability column, including systems with up to four outgoing feeders. Earlier dates are not backfilled. When rollover crosses into a new month, each feeder’s valid Present energy reading is copied to the next month’s Previous row, overwriting a manually entered Previous value; a blank Present reading leaves Previous unchanged.
- Version 1 backup files from the original app remain accepted. Version 2 backups also remain restorable, and new plain backups use backup version 3 with optional password encryption.

Before installing the signed release over an existing app, export a backup from the current app and check that the backup file was saved. Do not uninstall the existing app first unless that checked backup is available, because uninstalling can delete local records.

## Deploy to GitHub Pages

1. Create or open a GitHub repository.
2. Upload **all files and folders in this package** to the repository root. Keep `index.html`, `manifest.webmanifest`, and `service-worker.js` together.
3. Commit the files to the branch you want to publish.
4. Open **Settings → Pages** in the repository.
5. Under **Build and deployment**, choose **Deploy from a branch**.
6. Select your publishing branch (usually `main`) and folder `/ (root)`, then save.
7. Wait for GitHub Pages to publish the site. Open the published HTTPS URL in Chrome.
8. In Chrome, use **Install app** or **Add to Home screen**.

## Included

- `index.html`: the supplied application with PWA metadata added. Existing app layout, styles, controls and application logic are retained.
- `manifest.webmanifest`: install name, display mode, scope and icon declarations.
- `service-worker.js`: app-shell caching for offline launch after the first successful visit.
- `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, `assets/icon.png`, `assets/splash.png`: approved transformer icon artwork with the original-size lightning bolt centered in the transformer body on a full-bleed navy background. Matching SVG files embed the same PNG artwork for text-based repository updates, and `icon-maskable-512.svg` pads the artwork inside the adaptive-icon safe zone.

## Data storage

The application continues to use the browser's local storage as implemented in the original HTML. Records remain on the device/browser profile. Use the app's Backup and Restore page before changing devices or clearing browser data.

## Operational days and hourly readings

Operational days run from local midnight to local midnight. Feeder and 33kV ON state carries across midnight, while each outgoing feeder's used supply allowance resets for the new day. If rollover is late, the app warns that completed days are overdue for archiving. **Start New Day** downloads a backup, archives a daily report for each completed day, preserves events and readings already recorded for today, and clears only the archived days from the current session. For completed days on or after 15 December 2026, rollover also enters each active feeder’s final Time ON in H:MM format into the correct month, day row and Availability column of the Consumption sheet. Earlier dates are not backfilled. When rollover completes the last day of a month, each reportable feeder’s final daily Energy reading is entered as that month’s Present energy, excluding Isolators and overwriting a manually entered Present value; a missing or zero final reading leaves Present unchanged. Each feeder’s valid Present energy reading is then copied to the next month’s Previous row, overwriting a manually entered Previous value; a blank Present reading leaves Previous unchanged. Late rollovers crossing more than one month fill and carry the readings sequentially.

Hourly readings are stored by operational date. The 00:00 row is midnight at the end of the selected date. Future time slots cannot be entered and future-dated readings are not counted as current. Legacy undated readings are assigned to the stored operational date when that date is reliable. If no reliable date exists, they are preserved separately as undated until the user assigns them to a selected date without overwriting existing values.

New plain backups use backup version 3, with the app version, record counts and a checksum that are checked before restore. Version 1 and version 2 backups remain restorable; version 1 flat hourly readings migrate after restore. Password encryption is optional and uses AES-GCM with a PBKDF2-derived key. A plain backup remains available when no password is entered. An encrypted backup cannot be restored without its password.

## Archive and storage protection

Archived daily and monthly reports are immutable snapshots. They keep the substation and feeder names used when saved, even if those names change later. The Backup page shows local storage use, the browser storage estimate and persistent-storage status where available, and reminds the user when no backup download has been recorded or the last recorded download is at least seven days old.

## Switching and supply allowances

Control-panel and manual switching use the same validation. An outgoing feeder recorded ON while the 33kV supply is OFF or its daily supply allowance is exhausted is an override: a reason is required, and the event is marked in the operations log, availability reports and CSV export. Duplicate or impossible ON/OFF sequences are rejected, including retroactive entries that would create a duplicate or make a later ON an override without a reason.

Each allowance change is stored with its effective time. Calculations use the allowance in force at each moment, so changing an allowance does not rewrite earlier hours. If an allowance is increased after exhaustion, the feeder stays OFF until an explicit ON event or an enabled scheduled ON period makes automatic ON due with allowance available. Legacy flat allowance settings and version 1/version 2 backups remain restorable; legacy allowances are treated as the baseline until the first recorded change.

## Readings and calculations

Generated missing readings use interpolation only between actual readings in past, in-service hours. Outage and future hours are skipped, values are not extrapolated beyond actual readings, and generated values are included in daily report totals without a mark. Stored phase currents for an hour that is later found to be an outage are preserved but excluded from current-load calculations. Phase imbalance is the difference between the highest and lowest phase currents divided by the three-phase average. Actual zero energy and load values are shown as zero rather than Nil.

The consumption sheet stores a selected month and preserves other months when switching. It shows the actual number of days in the selected month, average availability divides by calendar days, durations over 24:00 are invalid, and invalid stored entries are surfaced and excluded from totals. Fault and equipment inspection dates cannot be in the future; equipment due dates use local calendar dates.

## Performance, accessibility and mobile use

The one-second live timer updates the clock, feeder timers, dashboard values and visible availability report in place. It rebuilds the log and dashboard only when the event timeline changes, so typing, focus and mobile keyboard state are not interrupted by the timer. Dialogs trap keyboard focus, close with Escape, and return focus to the control that opened them. Main controls use at least 44px touch targets where practical, form controls have labels, and outage/equipment tables become labelled cards on narrow screens instead of requiring sideways scrolling.

## Important

- GitHub Pages must serve the app over HTTPS for PWA installation and service-worker features.
- Do not open `index.html` directly as a local file. Test through the GitHub Pages URL or a local HTTP server.
- Keep the repository path and the app files together at the published root. The relative URLs in this package also support a GitHub Pages project site.

## Android builds and signing

The GitHub Actions workflow has two build types:

- **Debug:** built on pushes to `main` and when manually selected. It is for testing only and is **not update-safe**. Do not install a debug APK over an existing app as an update. Uninstalling the existing app first can delete its local records.
- **Release:** built only when manually selected in **Actions → Build Android → Run workflow**. It produces a signed release APK and a signed Android App Bundle (AAB) for a possible Play Store release.

### Version numbers

`android-version.json` is the single source for Android version numbers:

- `versionName` is the user-visible version, in `MAJOR.MINOR.PATCH` form.
- `versionCode` is a positive integer. Increase it by at least 1 for every release that users may install over an earlier release. Never reuse or reduce it.

The workflow injects both values into the generated Android project. The generated `android/` project is not committed.

### Permanent signing key

Android updates must be signed with the same key as the installed app. Create one permanent release keystore, keep an offline backup of the keystore and its passwords, and never commit the keystore or passwords to this repository. Losing the key can prevent future updates from installing over the existing app. For Play Store distribution, also follow Google Play App Signing requirements when the app is first uploaded.

Add these repository secrets in **Settings → Secrets and variables → Actions**:

- `ANDROID_KEYSTORE_BASE64`: the release keystore file encoded as base64
- `ANDROID_KEYSTORE_PASSWORD`: the keystore password
- `ANDROID_KEY_ALIAS`: the key alias inside the keystore
- `ANDROID_KEY_PASSWORD`: the password for that key

The workflow decodes the keystore only into the GitHub runner temporary directory, reads passwords from environment variables, and deletes the decoded keystore after the build. If a release build is requested and any secret is missing, the workflow fails before building instead of producing an unsigned or debug substitute.

Before installing any test APK over an existing app, export a backup from the app and check that the backup file was saved.
