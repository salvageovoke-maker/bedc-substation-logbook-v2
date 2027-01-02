import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const indexHtml = read('index.html');
const sampleBackupText = read('tests/fixtures/sample-backup.json');
const sampleBackup = JSON.parse(sampleBackupText);

// Characterization harness: extract selected function declarations from the
// single-file app and run only those declarations in a small VM context.
// This avoids changing app structure while locking down current behaviour.
function extractFunction(source, name) {
  const marker = `function ${name}(`;
  let start = source.indexOf(marker);
  if (start >= 6 && source.slice(start - 6, start) === 'async ') start -= 6;
  assert.notEqual(start, -1, `missing function ${name}`);

  let depth = 0;
  let state = 'code';
  let templateDepth = [];
  let previousSignificant = '';

  for (let i = start; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1] || '';

    if (state === 'lineComment') {
      if (char === '\n') state = 'code';
      continue;
    }
    if (state === 'blockComment') {
      if (char === '*' && next === '/') {
        state = 'code';
        i += 1;
      }
      continue;
    }
    if (state === 'singleQuote' || state === 'doubleQuote') {
      if (char === '\\') {
        i += 1;
      } else if (
        (state === 'singleQuote' && char === "'") ||
        (state === 'doubleQuote' && char === '"')
      ) {
        state = 'code';
        previousSignificant = char;
      }
      continue;
    }
    if (state === 'template') {
      if (char === '\\') {
        i += 1;
      } else if (char === '`') {
        state = 'code';
        previousSignificant = char;
      } else if (char === '$' && next === '{') {
        templateDepth.push(depth);
        depth += 1;
        state = 'code';
        i += 1;
        previousSignificant = '{';
      }
      continue;
    }
    if (state === 'regex') {
      if (char === '\\') {
        i += 1;
      } else if (char === '[') {
        state = 'regexClass';
      } else if (char === '/') {
        state = 'code';
        previousSignificant = '/';
      }
      continue;
    }
    if (state === 'regexClass') {
      if (char === '\\') {
        i += 1;
      } else if (char === ']') {
        state = 'regex';
      }
      continue;
    }

    if (char === '/' && next === '/') {
      state = 'lineComment';
      i += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      state = 'blockComment';
      i += 1;
      continue;
    }
    if (char === "'") {
      state = 'singleQuote';
      continue;
    }
    if (char === '"') {
      state = 'doubleQuote';
      continue;
    }
    if (char === '`') {
      state = 'template';
      continue;
    }
    if (
      char === '/' &&
      (previousSignificant === '' || '(,=:[!&|?{};+-*%<>'.includes(previousSignificant))
    ) {
      state = 'regex';
      continue;
    }
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (templateDepth.length && depth === templateDepth[templateDepth.length - 1]) {
        templateDepth.pop();
        state = 'template';
      } else if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
    if (!/\s/.test(char)) previousSignificant = char;
  }

  assert.fail(`unterminated function ${name}`);
}

function loadAppFunctions(loadData = {}, options = {}) {
  const poolMatch = indexHtml.match(/const LOAD_FIELD_POOL=(\[[^\]]+\]);/);
  assert.ok(poolMatch, 'LOAD_FIELD_POOL declaration not found');
  const slotDefsMatch = indexHtml.match(/const SLOT_DEFS=(\[[\s\S]*?\n\]);/);
  assert.ok(slotDefsMatch, 'SLOT_DEFS declaration not found');
  const consumptionColumnsMatch = indexHtml.match(/const CONS_COL_IDS=(\[[^\]]+\]);/);
  const isolatorDefsMatch = indexHtml.match(/const ISOLATOR_DEFS=(\[[\s\S]*?\n\]);/);
  assert.ok(isolatorDefsMatch, 'ISOLATOR_DEFS declaration not found');
  const isolatorLoadMapMatch = indexHtml.match(/const ISOLATOR_LOAD_MAP=(\{[\s\S]*?\n\});/);
  assert.ok(isolatorLoadMapMatch, 'ISOLATOR_LOAD_MAP declaration not found');
  assert.ok(consumptionColumnsMatch, 'CONS_COL_IDS declaration not found');
  const scheduleBandRangesMatch = indexHtml.match(/const SCHEDULE_BAND_RANGES=(\{[^\n]+\});/);
  assert.ok(scheduleBandRangesMatch, 'SCHEDULE_BAND_RANGES declaration not found');
  const scheduleDefaultsMatch = indexHtml.match(/const SCHEDULE_DEFAULTS=(\{[\s\S]*?\n\});/);
  assert.ok(scheduleDefaultsMatch, 'SCHEDULE_DEFAULTS declaration not found');
  const selectedLoadDate = options.selectedLoadDate || '2026-01-01';
  const datedLoadData = loadData && loadData.version === 2
    ? loadData
    : { version: 2, days: { [selectedLoadDate]: loadData }, undated: {} };

  const sandbox = {
    console,
    loadData: datedLoadData,
    selectedLoadDate,
    operationsDateReliable: options.operationsDateReliable ?? true,
    data: options.data || { start: new Date(2026, 0, 1).getTime(), operationalDate: '2026-01-01', events: [] },
    BACKUP_VERSION: 3,
    LOAD_FIELD_POOL: vm.runInNewContext(poolMatch[1]),
    isPlainObject: (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    now: options.now || (() => Date.now()),
    uid: () => 'test-carry-id',
    SLOT_DEFS: vm.runInNewContext(slotDefsMatch[1]),
    feederNames: options.feederNames || {},
    feederAllowances: options.feederAllowances || { '11a': 5, '11b': 16, '11c': 5, '11d': 5, iso1: 24, iso2: 24, iso3: 24, iso4: 24 },
    feederAllowanceHistory: options.feederAllowanceHistory || [],
    SCHEDULE_BAND_RANGES: vm.runInNewContext(`(${scheduleBandRangesMatch[1]})`),
    SCHEDULE_DEFAULTS: vm.runInNewContext(`(${scheduleDefaultsMatch[1]})`),
    feederSchedules: options.feederSchedules || null,
    scheduleAutomationReady: options.scheduleAutomationReady || false,
    scheduleReconcileCache: { signature: '', nextDue: 0 },
    KEY: 'bedc_injection_logbook_v1',
    TOPOLOGY_KEY: 'bedc_substation_feeder_topology_v1',
    FEEDER_NAMES_KEY: 'bedc_substation_feeder_names_v1',
    FEEDER_ALLOWANCES_KEY: 'bedc_substation_feeder_allowances_v1',
    SCHEDULE_KEY: 'bedc_substation_feeder_schedules_v1',
    OFF_DUTY_KEY: 'bedc_substation_off_duty_v1',
    DIAGRAM_SETTINGS_KEY: 'bedc_substation_single_line_diagram_v1',
    diagramSettings: options.diagramSettings || { version: 1, transformers: [{ name: 'Transformer 1', mva: 7.5 }, { name: 'Transformer 2', mva: 7.5 }], breakers: { incomer1: true, incomer2: true, sectionalizer: false } },
    diagramSettingsReady: true,
    offDutyData: options.offDutyData || { version: 1, periods: [] },
    offDutyReady: options.offDutyReady ?? true,
    storageBlocked: options.storageBlocked || new Map(),
    storageStale: options.storageStale || new Map(),
    readStoredJson: options.readStoredJson || (() => ({ missing: true, ok: true, raw: null, value: null })),
    writeStored: options.writeStored || (() => true),
    rejectStoredShape: options.rejectStoredShape || (() => false),
    currentAllowance: (id) => (options.feederAllowances || { '11a': 5, '11b': 16, '11c': 5, '11d': 5, iso1: 24, iso2: 24, iso3: 24, iso4: 24 })[id] ?? 24,
    LEGACY_ALLOWANCES: { '11a': 5, '11b': 16 },
    LEGACY_LOAD_MAP: {
      '11a': { R: 'orhoR', Y: 'orhoY', B: 'orhoB', energy: 'orhoEnergy' },
      '11b': { R: 'fedR', Y: 'fedY', B: 'fedB', energy: 'fedEnergy' },
      '11c': { R: 'out2aR', Y: 'out2aY', B: 'out2aB', energy: 'out2aEnergy' },
      '11d': { R: 'out2bR', Y: 'out2bY', B: 'out2bB', energy: 'out2bEnergy' },
    },
    topology: options.topology || {
      incomerCount: 1,
      incomers: [
        { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
        { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
      ],
      isolators: { count: 0 },
    },
    ISOLATOR_DEFS: vm.runInNewContext(isolatorDefsMatch[1]),
    ISOLATOR_LOAD_MAP: vm.runInNewContext(`(${isolatorLoadMapMatch[1]})`),
    OPERATIONAL_FEEDER_IDS: ['11a', '11b', '11c', '11d', 'iso1', 'iso2', 'iso3', 'iso4'],
    ALL_FEEDER_IDS: ['33', '11a', '11b', '11c', '11d', 'iso1', 'iso2', 'iso3', 'iso4'],
    DEFAULT_FEEDER_NAMES: { '33': 'Abraka 33kV feeder', '11a': 'Orhoerha/Emonu feeder', '11b': 'Fed. Polytechnic feeder' },
    AUTO_CONSUMPTION_AVAILABILITY_START_DATE: '2026-12-15',
    CONS_COL_IDS: vm.runInNewContext(consumptionColumnsMatch[1]),
    consumptionData: options.consumptionData || {
      monthKey: '2026-12', months: {},
      durations: Array.from({ length: 31 }, () => Array(9).fill('')),
      previous: Array(9).fill(''), present: Array(9).fill(''),
    },
    outgoingTableOrder: () => [{ id: '11b' }, { id: '11a' }],
    activeIncomers: () => [{ name: '11kV Incomer 1' }],
    feederBaseName: (id) => {
      const names = {
        '33': 'Abraka 33kV feeder', '11a': 'Orhoerha/Emonu feeder',
        '11b': 'Fed. Polytechnic feeder', '11c': '11kV Feeder 3', '11d': '11kV Feeder 4',
        iso1: 'Isolator Feeder 1', iso2: 'Isolator Feeder 2', iso3: 'Isolator Feeder 3', iso4: 'Isolator Feeder 4',
      };
      return String((options.feederNames || {})[id] || names[id] || id).replace(/\s+feeder$/i, '').trim();
    },
    feederName: (id) => {
      const names = {
        '33': 'Abraka 33kV feeder', '11a': 'Orhoerha/Emonu feeder',
        '11b': 'Fed. Polytechnic feeder', '11c': '11kV Feeder 3', '11d': '11kV Feeder 4',
        iso1: 'Isolator Feeder 1', iso2: 'Isolator Feeder 2', iso3: 'Isolator Feeder 3', iso4: 'Isolator Feeder 4',
      };
      return (options.feederNames || {})[id] || names[id] || id;
    },
    substationShortName: () => 'Orogun ISS',
    BACKUP_REMINDER_DAYS: 7,
    alertSettings: options.alertSettings || { lowAllowanceMinutes: 60, phaseImbalancePercent: 20, breakerSounds: true, animations: true },
    lastDiagramBreakerStates: {},
    dashboardEntrancePending: true,
    logEntrancePending: true,
    highlightLogEventId: '',
    logFeederFilter: 'all',
    logFeederFilterSignature: '',
    appToastTimer: null,
    document: undefined,
    BREAKER_SOUND_SOURCES: { ON: 'data:audio/mpeg;base64,AA==', OFF: 'data:audio/mpeg;base64,AA==' },
    operationSoundsReady: false,
    automaticBreakerSoundsSuppressed: false,
    pendingAutomaticBreakerSounds: [],
    nextBreakerSoundAt: 0,
    breakerSoundPlayers: {},
    setTimeout,
    clearTimeout,
    equipmentRecords: options.equipmentRecords || [],
    faultRecords: options.faultRecords || [],
    NOTIFICATION_STATE_KEY: 'bedc_substation_notification_state_v1',
    notificationState: options.notificationState || { delivered: {}, scheduled: {} },
    notificationSyncInFlight: null,
    lastNotificationSyncSignature: '',
    window: options.window || {},
    navigator: options.navigator || {},
    $: options.$ || (() => ({ textContent: '' })),
    Notification: options.Notification,
    localStorage: options.localStorage || (() => {
      const values = new Map();
      return {
        getItem: (key) => values.has(key) ? values.get(key) : null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
      };
    })(),
    lastBackupExportAt: () => null,
    lastLoadActivationSignature: '',
    pendingLoadActivationRefresh: false,
  };
  sandbox.LOAD_CURRENT_FIELD_FEEDERS = Object.fromEntries(
    Object.entries(sandbox.LEGACY_LOAD_MAP).flatMap(([id, map]) => [[map.R, id], [map.Y, id], [map.B, id]]),
  );
  sandbox.addEvent = (feeder, action, time, source = 'manual') => {
    sandbox.data.events.push({ id: `auto-${sandbox.data.events.length}`, feeder, action, time, source, order: time });
    sandbox.data.events.sort((a, b) => a.time - b.time || a.order - b.order);
  };
  vm.createContext(sandbox);

  const names = [
    'localDateKey', 'isValidDateKey', 'timestampForDateKey', 'addDaysToDateKey',
    'localMidnightTimestamp', 'nextLocalMidnightTimestamp', 'formatDateKey',
    'operationalDateForData', 'completedOperationalDates',
    'fmtDuration', 'dateTime', 'durationSeconds', 'normalizeDurationEntry', 'numericReading', 'nilIfZero',
    'inputDate', 'showFormValidation', 'clearFormValidation', 'compareEvents', 'sortedEvents', 'sorted', 'ensureEventOrders',
    'nextEventOrder', 'isGeneratedEvent', 'isUsableEventId', 'uniqueEventId', 'repairEventIds', 'addEvent', 'overrideReasonLabel', 'overrideReasonLabels',
    'eventSourceLabel', 'replayRange', 'replay', 'operationalDayRange', 'replayOperationalDay',
    'simulateTimeline', 'scheduleBandRange', 'scheduleHoursTotal', 'normalizeScheduleHours', 'normalizeScheduleEntry',
    'normalizeDeletedSchedulePeriods', 'defaultScheduleRecord', 'normalizeFeederSchedules', 'repairFeederSchedules', 'defaultScheduleDataset', 'loadFeederSchedules', 'saveFeederSchedules',
    'scheduleHistory', 'scheduleVersionAt', 'schedulePendingVersion', 'scheduleStateAt', 'nextScheduleHourBoundary',
    'scheduleHourLabel', 'scheduleSummaryText', 'renderScheduleSettings', 'saveScheduleSettings', 'suspendIneligibleSchedules', 'normalizeOffDutyData', 'loadOffDutyData', 'saveOffDutyData', 'currentOffDutyPeriod', 'isOffDutyPaused', 'isOffDutyAt', 'offDutyIntervals', 'offDutyOverlapMs', 'activeDurationMs', 'offDutyBannerText', 'renderOffDutyControls', 'resumeOverrideReasons', 'scheduleSegmentsForDate', 'scheduleSegments',
    'isScheduleIntervention', 'scheduleCandidateForSegment', 'animationsEnabled', 'applyAnimationSettings', 'showToast', 'normalizeGreetingName', 'greetingName', 'timeOfDayGreeting', 'diagramStateChanged', 'diagramConductorClass', 'breakerSoundsEnabled', 'playBreakerSound', 'queueAutomaticBreakerSound', 'flushPendingAutomaticBreakerSounds', 'reconcileScheduleAutomation', 'normalizeTimeline',
    'duplicateEventPairs', 'eventIsBeforeCandidate',
    'stateBeforeEvent', 'allowanceUsedBeforeEvent', 'overrideRequirementsForEvents',
    'validateTimelineChange', 'validateSwitchEvent', 'validateEventDeletion',
    'overrideEventsForDate', 'currentState', 'defaultFeederAllowances', 'normalizeFeederAllowances', 'allowanceAt', 'feederAllowanceDataset',
    'blankLoadData', 'isLoadRowMap', 'normalizeLoadData', 'loadDayRows', 'loadRow',
    'countLoadReadings', 'assignUndatedReadings',
    'loadSlotTimestamp', 'loadSlotFeederStatus', 'loadFieldFeederId', 'loadSlotInServiceAtReadingTime', 'effectiveLoadValues', 'readingValueError', 'formatReadingNumber', 'planMissingReadings', 'trendRows', 'trendHas', 'trendNum', 'phaseImbalance', 'imbalanceStats', 'feederLoadSummary', 'latestLoadValue', 'latestValidEnergyReading', 'missingDailyReportEnergy', 'dashboardEnergy', 'isValidMonthKey', 'previousMonthKey', 'daysInMonth', 'monthKeyLabel', 'faultDuration', 'faultDateInputValue', 'equipmentDueDateLabel',
    'defaultDiagramSettings', 'validTransformerMva', 'normalizeDiagramSettings', 'isDiagramIsolatorFeederName', 'defaultTopology', 'normalizeTopology', 'activeIsolators', 'isIsolatorFeeder', 'legacyIsolatorPairs', 'migrateLegacyIsolatorRecords', 'diagramTopology', 'diagramEnergisation', 'diagramLabelLines', 'diagramText', 'diagramBreaker', 'fmtAvailability', 'diagramAvailabilityTotals', 'diagramAvailabilityText', 'buildSingleLineDiagramSvg', 'activeOutgoing', 'activeIncomers', 'outgoingTableOrder', 'allOperationalFeeders', 'isIsolatorNamePair', 'isolatorOutgoingFeeders', 'isIsolatorOutgoing', 'isIsolatorIncomer', 'isolatorLoadFields', 'isIsolatorLoadField',
    'renderIsolatorSettings', 'saveIsolatorSettings', 'printAvailabilityReport', 'buildDailyReport', 'renderDailyReport', 'copyDailyReport', 'durationText', 'monthlyReportDurationSeconds', 'monthlyReportEnergy', 'monthlyReportValues', 'renderMonthlyReport', 'blankConsumptionSheet', 'normalizeConsumptionSheet',
    'activeLoadColumns', 'activeConsumptionCols', 'consumptionInvalidEntries',
    'reportQualityTime', 'reportBackupQualityWarning', 'reportQualityWarnings', 'renderReportQuality', 'shareReport',
    'latestHourlyReading', 'faultFeederName', 'activeIsolators', 'isIsolatorFeeder', 'collectOperationalAlerts', 'loadNotificationState', 'saveNotificationState', 'notificationIdForKey',
    'plannedNotifications', 'notificationSignature', 'localNotificationsPlugin',
    'showWebNotification', 'syncOperationalNotifications', 'enableOperationalNotifications', 'sendTestNotification',
    'consumptionAvailabilityText', 'consumptionAvailabilityTotals', 'monthEndEnergyReadings', 'planConsumptionAvailabilityFill',
    'planOperationalDayRollover', 'loadActivationSignature', 'loadInputNeedsProtection', 'refreshLoadRowsIfActivationChanged', 'refreshLoadRowsManually', 'renderLoadRows', 'switchFeeder', 'feederCard', 'syncLogFeederFilter', 'render', 'renderReport', 'openModal', 'deleteEvent',
    'menuTabsScrollState', 'canonicalBackupText', 'backupChecksumText', 'backupRecordCounts', 'backupChecksumPayload', 'isEncryptedBackup', 'validateBackup', 'feederEscape', 'csvCell', 'csvText', 'backupDownloadMessage',
  ];
  const code = names.map((name) => extractFunction(indexHtml, name)).join('\n');
  vm.runInContext(code, sandbox, { filename: 'extracted-index-functions.js' });
  return sandbox;
}

test('required app files and manifest basics are present', () => {
  for (const path of [
    'index.html',
    'README.md',
    'service-worker.js',
    'manifest.webmanifest',
    'capacitor.config.ts',
    'package.json',
    'icon-192.png',
    'icon-512.png',
    '.github/workflows/build-android.yml',
  ]) {
    assert.equal(existsSync(join(root, path)), true, `${path} should exist`);
  }

  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'BEDC Substation Logbook');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.deepEqual(
    manifest.icons.filter((icon) => icon.purpose === 'any').map((icon) => icon.sizes).sort(),
    ['192x192', '512x512'],
  );
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable' && icon.sizes === '512x512'));
  for (const icon of manifest.icons) {
    assert.equal(existsSync(join(root, icon.src.replace(/^\.\//, ''))), true);
  }

  assert.match(indexHtml, /manifest\.webmanifest/);
  assert.match(indexHtml, /serviceWorker/);
  assert.match(read('service-worker.js'), /CACHE_NAME/);
});

test('sample backup matches the current version 1 structure', () => {
  const app = loadAppFunctions();
  assert.equal(sampleBackup.format, 'BEDC_SUBSTATION_LOGBOOK_BACKUP');
  assert.equal(sampleBackup.version, 1);
  assert.equal(app.validateBackup(structuredClone(sampleBackup)), true);

  assert.deepEqual(Object.keys(sampleBackup.records).sort(), [
    'alertSettings',
    'archive',
    'consumption',
    'equipment',
    'feederAllowances',
    'feederNames',
    'load',
    'operations',
    'outages',
    'substationName',
    'topology',
  ]);
  assert.equal(sampleBackup.records.consumption.durations.length, 31);
  assert.equal(sampleBackup.records.operations.events.length, 3);
});

test('sample backup contains only synthetic example values', () => {
  assert.doesNotMatch(sampleBackupText, /@/);
  assert.doesNotMatch(sampleBackupText, /gmail|outlook|yahoo/i);
  assert.doesNotMatch(
    sampleBackupText,
    /Abraka|Orhoerha|Emonu|Fed\. Polytechnic|Orogun/i,
  );
  assert.match(sampleBackup.records.substationName, /^Example /);
  for (const name of Object.values(sampleBackup.records.feederNames)) {
    assert.match(name, /^Example /);
  }
  for (const event of sampleBackup.records.operations.events) {
    assert.match(event.id, /^example-/);
  }
});

test('validateBackup rejects unsupported or invalid backups', () => {
  const app = loadAppFunctions();

  const wrongVersion = structuredClone(sampleBackup);
  wrongVersion.version = 4;
  assert.throws(() => app.validateBackup(wrongVersion), /not a supported/);

  const invalidEvent = structuredClone(sampleBackup);
  invalidEvent.records.operations.events[0].action = 'MAYBE';
  assert.throws(() => app.validateBackup(invalidEvent), /invalid event/);

  const invalidLoadField = structuredClone(sampleBackup);
  invalidLoadField.records.load['00'].unexpectedField = 1;
  assert.throws(() => app.validateBackup(invalidLoadField), /invalid reading/);
});

test('duration formatting and parsing keep current behaviour', () => {
  const app = loadAppFunctions();

  assert.equal(app.fmtDuration(0), '0hrs 0mins');
  assert.equal(app.fmtDuration(90 * 60 * 1000), '1hrs 30mins');
  assert.equal(app.fmtDuration(59 * 1000), '0hrs 0mins');
  assert.equal(app.fmtDuration(-1000), '0hrs 0mins');

  assert.equal(app.durationSeconds(''), null);
  assert.equal(app.durationSeconds('7:30'), 27000);
  assert.equal(app.durationSeconds('7:30:15'), 27015);
  assert.equal(app.durationSeconds('7:60'), null);
  assert.equal(app.durationSeconds('24:00'), 86400);
  assert.equal(app.durationSeconds('24:00:01'), null);
  assert.equal(app.durationSeconds('25:00'), null);
  assert.equal(app.durationSeconds('not a duration'), null);

  assert.equal(app.normalizeDurationEntry('7:30:59'), '7:30');
  assert.equal(app.normalizeDurationEntry(' 7:05 '), '7:05');
  assert.equal(app.normalizeDurationEntry(''), '');
});

test('total load and MW formula use hourly highest phase divided by 60', () => {
  const loadData = {};
  for (let hour = 0; hour < 24; hour += 1) {
    loadData[String(hour).padStart(2, '0')] = {
      orhoR: 60,
      orhoY: 50,
      orhoB: 40,
      orhoEnergy: hour === 23 ? 123.4 : 100 + hour,
    };
  }

  const start = new Date(2026, 0, 1).getTime();
  const app = loadAppFunctions(loadData, { data: { start, operationalDate: '2026-01-01', events: [
    { id: 'on33', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'on11a', feeder: '11a', action: 'ON', time: start, order: 2 },
  ] } });
  const summary = app.feederLoadSummary(
    'Example',
    ['orhoR', 'orhoY', 'orhoB'],
    'orhoEnergy',
    4 * 60 * 60 * 1000,
  );

  assert.equal(
    summary,
    [
      '*Example Feeder*',
      'Availability = 4hrs 0mins',
      'Energy = 123.4MWh',
      'Max Load @00:00hrs = 60A',
      'Total Load = 1440A',
      'Megawatts = 24.0MW',
    ].join('\n'),
  );
});

test('total load picks the highest phase independently each hour', () => {
  const loadData = structuredClone(sampleBackup.records.load);
  const start = new Date(2026, 0, 1).getTime();
  const app = loadAppFunctions(loadData, { data: { start, operationalDate: '2026-01-01', events: [
    { id: 'on33', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'on11a', feeder: '11a', action: 'ON', time: start, order: 2 },
  ] } });
  const summary = app.feederLoadSummary(
    'Example',
    ['orhoR', 'orhoY', 'orhoB'],
    'orhoEnergy',
    0,
  );

  // Hourly maxima are 60 + 65 + 70 = 195; 195 / 60 = 3.25, shown as 3.3.
  assert.match(summary, /Total Load = 195A/);
  assert.match(summary, /Megawatts = 3\.3MW/);
  assert.match(summary, /Max Load @03:00hrs = 70A/);
});


test('legacy hourly readings migrate to the reliable operational date', () => {
  const app = loadAppFunctions();
  const legacy = { '00': { orhoR: '60', _estimated: { orhoR: true } }, '23': { incomer: 12 } };
  const migrated = app.normalizeLoadData(structuredClone(legacy), '2026-12-13');
  assert.equal(migrated.version, 2);
  assert.deepEqual(structuredClone(migrated.days['2026-12-13']), legacy);
  assert.deepEqual(structuredClone(migrated.undated), {});
  assert.deepEqual(structuredClone(app.countLoadReadings(legacy, '2026-12-13')),
    { days: 1, readings: 2, undated: 0 });
});

test('legacy readings without a reliable date are preserved as undated', () => {
  const app = loadAppFunctions();
  const legacy = { '00': { orhoR: 60, orhoY: 50 } };
  const migrated = app.normalizeLoadData(structuredClone(legacy), null);
  assert.deepEqual(structuredClone(migrated.days), {});
  assert.deepEqual(structuredClone(migrated.undated), legacy);
  assert.equal(app.countLoadReadings(migrated).undated, 2);
});

test('assigning undated readings does not overwrite dated values', () => {
  const app = loadAppFunctions();
  const value = {
    version: 2,
    days: { '2026-12-13': { '00': { orhoR: 61 } } },
    undated: { '00': { orhoR: 60, orhoY: 50 }, '01': { incomer: 10 } },
  };
  const result = app.assignUndatedReadings(structuredClone(value), '2026-12-13');
  assert.equal(result.moved, 2);
  assert.equal(result.remaining, 1);
  assert.equal(result.data.days['2026-12-13']['00'].orhoR, 61);
  assert.equal(result.data.days['2026-12-13']['00'].orhoY, 50);
  assert.equal(result.data.undated['00'].orhoR, 60);
});

test('availability and feeder state split at midnight', () => {
  const start = new Date(2026, 11, 13, 20).getTime();
  const data = {
    start,
    operationalDate: '2026-12-13',
    events: [
      { id: 'a', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'b', feeder: '11a', action: 'ON', time: new Date(2026, 11, 13, 22).getTime(), order: 2 },
      { id: 'c', feeder: '11a', action: 'OFF', time: new Date(2026, 11, 14, 2).getTime(), order: 3 },
    ],
  };
  const app = loadAppFunctions({}, { data });
  const day13 = app.replayOperationalDay('2026-12-13', new Date(2026, 11, 14, 3).getTime());
  const day14 = app.replayOperationalDay('2026-12-14', new Date(2026, 11, 14, 3).getTime());
  assert.equal(day13.totals['11a'].on, 2 * 3600000);
  assert.equal(day13.totals['33'].on, 4 * 3600000);
  assert.equal(day14.totals['11a'].on, 2 * 3600000);
  assert.equal(day14.totals['11a'].off, 3600000);
  assert.equal(day14.states['33'], true);
});

test('allowance resets at midnight while ON state carries over', () => {
  const start = new Date(2026, 11, 13, 20).getTime();
  const data = {
    start,
    operationalDate: '2026-12-13',
    events: [
      { id: 'a', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'b', feeder: '11a', action: 'ON', time: new Date(2026, 11, 13, 22).getTime(), order: 2 },
    ],
  };
  const app = loadAppFunctions({}, {
    data,
    now: () => new Date(2026, 11, 14, 6).getTime(),
  });
  app.normalizeTimeline();
  const exhaustion = data.events.filter((e) => e.source === 'automatic-exhaustion');
  assert.equal(exhaustion.length, 1);
  assert.equal(exhaustion[0].time, new Date(2026, 11, 14, 5).getTime(),
    'five-hour allowance starts again at midnight, not at 03:00');
});

test('multi-day rollover archives completed dates and preserves today', () => {
  const app = loadAppFunctions();
  const currentData = {
    start: new Date(2026, 11, 12).getTime(),
    operationalDate: '2026-12-12',
    created: 123,
    events: [
      { id: 'old', feeder: '33', action: 'ON', time: new Date(2026, 11, 12, 1).getTime(), order: 1 },
      { id: 'today', feeder: '11a', action: 'OFF', time: new Date(2026, 11, 14, 1).getTime(), order: 2 },
    ],
  };
  const currentLoad = {
    version: 2,
    days: {
      '2026-12-12': { '00': { orhoR: 10 } },
      '2026-12-13': { '00': { orhoR: 20 } },
      '2026-12-14': { '00': { orhoR: 30 } },
    },
    undated: { '01': { incomer: 5 } },
  };
  let nextId = 0;
  const plan = app.planOperationalDayRollover(
    structuredClone(currentData),
    structuredClone(currentLoad),
    { '33': true, '11a': true, '11b': false, '11c': false, '11d': false },
    '2026-12-14',
    () => `carry-${++nextId}`,
  );
  assert.deepEqual([...plan.completedDates], ['2026-12-12', '2026-12-13']);
  assert.equal(plan.newData.start, new Date(2026, 11, 14).getTime());
  assert.equal(plan.newData.operationalDate, '2026-12-14');
  assert.deepEqual([...plan.newData.events.map((e) => e.id)], ['carry-1', 'carry-2', 'today']);
  assert.equal(plan.newData.events[0].source, 'operational-day-carryover');
  assert.deepEqual(Object.keys(plan.newLoad.days), ['2026-12-14']);
  assert.equal(plan.newLoad.days['2026-12-14']['00'].orhoR, 30);
  assert.equal(plan.newLoad.undated['01'].incomer, 5);
});

test('consumption availability fill starts on 15 Dec and uses correct columns', () => {
  const app = loadAppFunctions();
  const hour = 3600000;
  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const current = {
    monthKey: '2026-12',
    months: {},
    ...blankSheet(),
    previous: [100, 90, 80, '', ''],
    present: [130, 111, 95, '', ''],
  };
  current.durations[13] = ['4:00', '5:00', '6:00', '', ''];
  current.durations[14] = ['1:00', '2:00', '3:00', '', ''];
  const totals = {
    '2026-12-14': {
      '33': { on: 12 * hour }, '11b': { on: 11 * hour }, '11a': { on: 10 * hour },
    },
    '2026-12-15': {
      '33': { on: 24 * hour },
      '11b': { on: 7 * hour + 30 * 60000 + 45000 },
      '11a': { on: 0 },
    },
  };

  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-14', '2026-12-15'],
    totals,
    ['33', '11b', '11a'],
  );

  assert.deepEqual([...plan.filledDates], ['2026-12-15']);
  assert.deepEqual([...plan.data.durations[13]], ['4:00', '5:00', '6:00', '', '', '', '', '', ''],
    '14 Dec is not backfilled');
  assert.deepEqual([...plan.data.durations[14]], ['24:00', '7:30', '0:00', '', '', '', '', '', ''],
    '33kV, Fed. Polytechnic and Orhoerha/Emonu use their mapped columns; seconds floor and zero is explicit');
  assert.deepEqual([...plan.data.previous], [100, 90, 80, '', '', '', '', '', '']);
  assert.deepEqual([...plan.data.present], [130, 111, 95, '', '', '', '', '', '']);
  assert.deepEqual(current.durations[14], ['1:00', '2:00', '3:00', '', ''],
    'planning does not mutate the current sheet before rollover confirmation');

  const beforeStart = app.planConsumptionAvailabilityFill(
    structuredClone(current), ['2026-12-14'], totals, ['33', '11b', '11a'],
  );
  assert.deepEqual([...beforeStart.filledDates], []);
  assert.deepEqual(JSON.parse(JSON.stringify(beforeStart.data)), current);
});

test('consumption availability fill supports four outgoing feeders', () => {
  const start = new Date(2026, 11, 15).getTime();
  const at = (hour, minute = 0) => new Date(2026, 11, 15, hour, minute).getTime();
  const data = {
    start,
    operationalDate: '2026-12-15',
    events: [
      { id: 'supply-on', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'feeder-1-on', feeder: '11b', action: 'ON', time: start, order: 2 },
      { id: 'feeder-2-on', feeder: '11a', action: 'ON', time: start, order: 3 },
      { id: 'feeder-3-on', feeder: '11c', action: 'ON', time: start, order: 4 },
      { id: 'feeder-3-off', feeder: '11c', action: 'OFF', time: at(3, 15), order: 5 },
      { id: 'feeder-2-off', feeder: '11a', action: 'OFF', time: at(5), order: 6 },
      { id: 'feeder-1-off', feeder: '11b', action: 'OFF', time: at(16), order: 7 },
      // 11d has no ON event, so its completed-day availability is 0:00.
    ],
  };
  const app = loadAppFunctions({}, {
    data,
    topology: {
      incomerCount: 2,
      incomers: [
        { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
        { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
      ],
    },
  });

  assert.deepEqual(
    [...app.outgoingTableOrder().map((feeder) => feeder.id)],
    ['11b', '11a', '11c', '11d'],
    'maximum topology exposes all four outgoing feeders',
  );
  assert.deepEqual(
    [...app.activeConsumptionCols().map(({ id, col }) => [id, col])],
    [['33', 0], ['11b', 1], ['11a', 2], ['11c', 3], ['11d', 4]],
    '33kV and all four outgoing feeders map to separate Consumption columns',
  );

  const current = {
    monthKey: '2026-12',
    months: {},
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: [100, 90, 80, 70, 60],
    present: [130, 111, 95, 88, 75],
  };
  current.durations[14] = ['1:00', '2:00', '3:00', '4:00', '5:00'];

  const feederIds = ['33', ...app.outgoingTableOrder().map((feeder) => feeder.id)];
  const totals = app.consumptionAvailabilityTotals(['2026-12-15']);
  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-15'],
    totals,
    feederIds,
  );

  assert.deepEqual([...plan.filledDates], ['2026-12-15']);
  assert.deepEqual(
    [...plan.data.durations[14]],
    ['24:00', '16:00', '5:00', '3:15', '0:00', '', '', '', ''],
    'row 15 receives each feeder availability in its mapped column',
  );
  assert.deepEqual([...plan.data.previous], [100, 90, 80, 70, 60, '', '', '', '']);
  assert.deepEqual([...plan.data.present], [130, 111, 95, 88, 75, '', '', '', '']);
});

test('consumption availability totals use the completed operational day', () => {
  const start = new Date(2026, 11, 15).getTime();
  const data = {
    start,
    operationalDate: '2026-12-15',
    events: [
      { id: 'a', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'b', feeder: '33', action: 'OFF', time: new Date(2026, 11, 15, 7, 30, 45).getTime(), order: 2 },
      { id: 'c', feeder: '11b', action: 'ON', time: new Date(2026, 11, 15, 1).getTime(), order: 3 },
      { id: 'd', feeder: '11b', action: 'OFF', time: new Date(2026, 11, 15, 3, 0, 59).getTime(), order: 4 },
    ],
  };
  const app = loadAppFunctions({}, { data });
  const totals = app.consumptionAvailabilityTotals(['2026-12-14', '2026-12-15']);
  assert.deepEqual(Object.keys(totals), ['2026-12-15']);
  assert.equal(app.consumptionAvailabilityText(totals['2026-12-15']['33'].on), '7:30');
  assert.equal(app.consumptionAvailabilityText(totals['2026-12-15']['11b'].on), '2:00');
  assert.equal(app.consumptionAvailabilityText(totals['2026-12-15']['11a'].on), '0:00');
  assert.equal(app.consumptionAvailabilityText(25 * 3600000), '24:00');
});

test('consumption availability fill crosses months without changing selected month', () => {
  const app = loadAppFunctions();
  const hour = 3600000;
  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const december = {
    ...blankSheet(),
    previous: [200, 190, 180, '', ''],
    present: [240, 220, 205, '', ''],
  };
  const current = {
    monthKey: '2027-01',
    months: { '2026-12': december },
    ...blankSheet(),
    previous: [240, 220, 205, '', ''],
    present: ['', '', '', '', ''],
  };
  current.durations[0] = ['9:00', '9:00', '9:00', '', ''];
  const totals = {
    '2026-12-31': {
      '33': { on: 20 * hour }, '11b': { on: 16 * hour }, '11a': { on: 5 * hour },
    },
    '2027-01-01': {
      '33': { on: 18 * hour + 15 * 60000 },
      '11b': { on: 12 * hour + 5 * 60000 },
      '11a': { on: 4 * hour + 59 * 60000 },
    },
  };

  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-31', '2027-01-01'],
    totals,
    ['33', '11b', '11a'],
  );

  assert.deepEqual([...plan.filledDates], ['2026-12-31', '2027-01-01']);
  assert.equal(plan.data.monthKey, '2027-01', 'selected month stays selected');
  assert.deepEqual([...plan.data.months['2026-12'].durations[30]], ['20:00', '16:00', '5:00', '', '', '', '', '', '']);
  assert.deepEqual([...plan.data.durations[0]], ['18:15', '12:05', '4:59', '', '', '', '', '', '']);
  assert.deepEqual([...plan.data.months['2026-12'].previous], [200, 190, 180, '', '', '', '', '', '']);
  assert.deepEqual([...plan.data.months['2026-12'].present], [240, 220, 205, '', '', '', '', '', '']);
  assert.deepEqual([...plan.data.previous], [240, 220, 205, '', '', '', '', '', '']);
  assert.deepEqual([...plan.data.present], ['', '', '', '', '', '', '', '', '']);

  const otherSelected = {
    monthKey: '2026-11',
    months: {},
    ...blankSheet(),
    previous: [10, 20, 30, '', ''],
    present: [40, 50, 60, '', ''],
  };
  const decemberPlan = app.planConsumptionAvailabilityFill(
    structuredClone(otherSelected),
    ['2026-12-15'],
    { '2026-12-15': totals['2026-12-31'] },
    ['33', '11b', '11a'],
  );
  assert.equal(decemberPlan.data.monthKey, '2026-11');
  assert.deepEqual([...decemberPlan.data.months['2026-12'].durations[14]], ['20:00', '16:00', '5:00', '', '', '', '', '', '']);
  assert.deepEqual([...decemberPlan.data.previous], [10, 20, 30, '', '', '', '', '', '']);
  assert.deepEqual([...decemberPlan.data.present], [40, 50, 60, '', '', '', '', '', '']);
});

test('month rollover copies Present energy to next month Previous and overwrites manual values', () => {
  const app = loadAppFunctions();
  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const current = {
    monthKey: '2026-12',
    months: {
      '2027-01': {
        ...blankSheet(),
        previous: [1, 2, 3, 4, 5],
        present: [500, 400, 300, 200, 100],
      },
    },
    ...blankSheet(),
    previous: [100, 90, 80, 70, 60],
    present: [240, '', 'invalid', 88, 75],
  };

  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-31'],
    { '2026-12-31': {} },
    ['33', '11b', '11a', '11c', '11d'],
  );

  assert.deepEqual(
    [...plan.carriedMonths].map(({ fromMonth, toMonth }) => [fromMonth, toMonth]),
    [['2026-12', '2027-01']],
  );
  assert.deepEqual(
    [...plan.data.months['2027-01'].previous],
    [240, 2, 3, 88, 75, '', '', '', ''],
    'valid Present readings overwrite manual Previous in mapped columns, including 11c and 11d; blank or invalid Present preserves manual Previous',
  );
  assert.deepEqual([...plan.data.present], [240, '', 'invalid', 88, 75, '', '', '', '']);
  assert.deepEqual([...current.months['2027-01'].previous], [1, 2, 3, 4, 5],
    'planning does not mutate current records before confirmation');
});

test('month rollover does not carry blank, invalid or zero Present energy readings', () => {
  const app = loadAppFunctions();
  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const current = {
    monthKey: '2026-12',
    months: {
      '2027-01': {
        ...blankSheet(),
        previous: [11, 22, 33, 44, 55],
      },
    },
    ...blankSheet(),
    previous: [100, 90, 80, 70, 60],
    present: [0, '0', '0.00', ' 0e3 ', 75],
  };

  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-31'],
    { '2026-12-31': {} },
    ['33', '11b', '11a', '11c', '11d'],
  );

  assert.deepEqual(
    [...plan.data.months['2027-01'].previous],
    [11, 22, 33, 44, 75, '', '', '', ''],
    'numeric and string zero forms preserve manual Previous, while a positive Present reading overwrites it',
  );

  const zeroOnly = structuredClone(current);
  zeroOnly.present = ['', 'invalid', 0, '0.000', null];
  const zeroOnlyPlan = app.planConsumptionAvailabilityFill(
    zeroOnly,
    ['2026-12-31'],
    { '2026-12-31': {} },
    ['33', '11b', '11a', '11c', '11d'],
  );
  assert.deepEqual([...zeroOnlyPlan.carriedMonths], []);
  assert.deepEqual([...zeroOnlyPlan.data.months['2027-01'].previous], [11, 22, 33, 44, 55]);
});

test('late multi-month rollover carries Present energy sequentially through archived and selected sheets', () => {
  const app = loadAppFunctions();
  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const current = {
    monthKey: '2027-02',
    months: {
      '2026-12': { ...blankSheet(), previous: [100, 90, 80, '', ''], present: [240, 220, 205, '', ''] },
      '2027-01': { ...blankSheet(), previous: [1, 2, 3, '', ''], present: [300, '', 260, '', ''] },
    },
    ...blankSheet(),
    previous: [9, 8, 7, '', ''],
    present: ['', '', '', '', ''],
  };

  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-31', '2027-01-31'],
    { '2026-12-31': {}, '2027-01-31': {} },
    ['33', '11b', '11a'],
  );

  assert.deepEqual(
    [...plan.carriedMonths].map(({ fromMonth, toMonth }) => [fromMonth, toMonth]),
    [['2026-12', '2027-01'], ['2027-01', '2027-02']],
  );
  assert.deepEqual([...plan.data.months['2027-01'].previous], [240, 220, 205, '', '', '', '', '', '']);
  assert.deepEqual(
    [...plan.data.previous],
    [300, 8, 260, '', '', '', '', '', ''],
    'selected February Previous comes from January Present; blank January Present preserves manual February Previous',
  );
  assert.equal(plan.data.monthKey, '2027-02', 'selected month does not change');
});


test('month-end rollover transfers final daily Energy readings to Present then Previous', () => {
  const loadData = {
    version: 2,
    days: {
      '2026-12-31': {
        '22': { incomer: 1111, fedEnergy: 222, orhoEnergy: 333 },
        '23': { incomer: 1234.5, fedEnergy: 'invalid', orhoEnergy: 345 },
      },
    },
    undated: {},
  };
  const app = loadAppFunctions(loadData, {
    selectedLoadDate: '2026-12-31',
    now: () => new Date(2027, 0, 1, 9).getTime(),
    feederNames: {
      '33': 'Abraka 33kV feeder',
      '11b': 'Fed. Polytechnic feeder',
      '11a': 'Orhoerha/Emonu feeder',
    },
  });
  const readings = app.monthEndEnergyReadings(['2026-12-30', '2026-12-31']);
  assert.deepEqual(JSON.parse(JSON.stringify(readings)), {
    '2026-12-31': { '33': 1234.5, '11b': 222, '11a': 345 },
  }, 'only the month-end date is used; Incomer Energy and each feeder Energy take the latest valid daily-report reading, skipping a later invalid entry');

  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const current = {
    monthKey: '2026-11',
    months: {
      '2026-12': { ...blankSheet(), previous: [1000, 200, 300, '', ''], present: [1, 2, 3, '', ''] },
      '2027-01': { ...blankSheet(), previous: [9, 9, 9, '', ''] },
    },
    ...blankSheet(),
    previous: [10, 20, 30, '', ''],
    present: [40, 50, 60, '', ''],
  };
  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-31'],
    { '2026-12-31': {} },
    ['33', '11b', '11a'],
    readings,
  );
  assert.deepEqual(
    [...plan.presentMonths].map(({ monthKey, dateKey }) => [monthKey, dateKey]),
    [['2026-12', '2026-12-31']],
  );
  assert.deepEqual([...plan.data.months['2026-12'].present], [1234.5, 222, 345, '', '', '', '', '', ''],
    'December Present is overwritten in the Abraka 33kV, Fed. Polytechnic and Orhoerha/Emonu columns');
  assert.deepEqual([...plan.data.months['2027-01'].previous], [1234.5, 222, 345, '', '', '', '', '', ''],
    'the same rollover then copies the filled December Present values to January Previous');
  assert.equal(plan.data.monthKey, '2026-11', 'selected Consumption month is preserved');
  assert.deepEqual([...plan.data.present], [40, 50, 60, '', '', '', '', '', ''], 'selected sheet is unchanged');
  assert.deepEqual([...current.months['2026-12'].present], [1, 2, 3, '', ''],
    'planning does not mutate current records before confirmation');
});

test('month-end Energy transfer excludes Isolators and preserves Present for zero, blank or invalid finals', () => {
  const loadData = {
    version: 2,
    days: {
      '2026-12-31': {
        '23': { incomer: 999, fedEnergy: 0, orhoEnergy: 888, iso1Energy: 777 },
      },
    },
    undated: {},
  };
  const app = loadAppFunctions(loadData, {
    selectedLoadDate: '2026-12-31',
    now: () => new Date(2027, 0, 1, 9).getTime(),
    topology: {
      incomerCount: 1,
      incomers: [
        { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
        { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
      ],
      isolators: { count: 1 },
    },
    feederNames: {
      '11b': 'Fed. Polytechnic feeder',
      '11a': 'Orhoerha/Emonu feeder',
      iso1: 'Orogun Main Town Isolator',
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(app.monthEndEnergyReadings(['2026-12-31']))),
    { '2026-12-31': { '33': 999, '11a': 888 } },
    'hidden Isolator readings are excluded and a zero final reading is not transferred');

  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const current = {
    monthKey: '2026-12',
    months: { '2027-01': { ...blankSheet(), previous: [11, 22, 33, 44, 55] } },
    ...blankSheet(),
    present: [100, 200, '', 400, 500],
  };
  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-31'],
    { '2026-12-31': {} },
    ['33', '11b', '11a', '11c', '11d', 'iso1'],
    { '2026-12-31': { '33': 0, '11b': 'invalid', '11a': '', '11c': 888, iso1: 777 } },
  );
  assert.deepEqual([...plan.data.present], [100, 200, '', 888, 500, '', '', '', ''],
    'zero, invalid and blank finals and a feeder with no final reading keep manual Present; a positive final overwrites it');
  assert.deepEqual([...plan.data.months['2027-01'].previous], [100, 200, 33, 888, 500, '', '', '', ''],
    'existing Present-to-Previous carry still applies after the transfer');
});

test('late multi-month rollover fills each month Present before carrying to the next Previous', () => {
  const app = loadAppFunctions();
  const blankSheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });
  const current = {
    monthKey: '2027-02',
    months: {
      '2026-12': { ...blankSheet(), present: [1, 2, 3, '', ''] },
      '2027-01': { ...blankSheet(), previous: [9, 9, 9, '', ''], present: [4, 5, 260, '', ''] },
    },
    ...blankSheet(),
    previous: [8, 8, 8, '', ''],
  };
  const plan = app.planConsumptionAvailabilityFill(
    structuredClone(current),
    ['2026-12-31', '2027-01-31'],
    { '2026-12-31': {}, '2027-01-31': {} },
    ['33', '11b', '11a'],
    {
      '2026-12-31': { '33': 1000, '11b': 500, '11a': 300 },
      '2027-01-31': { '33': 1100, '11b': 550 },
    },
  );
  assert.deepEqual(
    [...plan.presentMonths].map(({ monthKey }) => monthKey),
    ['2026-12', '2027-01'],
  );
  assert.deepEqual([...plan.data.months['2026-12'].present], [1000, 500, 300, '', '', '', '', '', '']);
  assert.deepEqual([...plan.data.months['2027-01'].previous], [1000, 500, 300, '', '', '', '', '', ''],
    'January Previous comes from the filled December Present');
  assert.deepEqual([...plan.data.months['2027-01'].present], [1100, 550, 260, '', '', '', '', '', ''],
    'January Present is filled from 31 January; the feeder with no final reading keeps manual Present');
  assert.deepEqual([...plan.data.previous], [1100, 550, 260, '', '', '', '', '', ''],
    'selected February Previous comes from January Present in the same rollover');
  assert.equal(plan.data.monthKey, '2027-02', 'selected month does not change');

  const february = {
    monthKey: '2027-02',
    months: {},
    ...blankSheet(),
    present: [7, '', '', '', ''],
  };
  const februaryPlan = app.planConsumptionAvailabilityFill(
    structuredClone(february),
    ['2027-02-28'],
    { '2027-02-28': {} },
    ['33'],
    { '2027-02-28': { '33': 42 } },
  );
  assert.deepEqual([...februaryPlan.data.present], [42, '', '', '', '', '', '', '', ''],
    '28 February is treated as month end in a non-leap year');
  assert.deepEqual([...februaryPlan.data.months['2027-03'].previous], [42, '', '', '', '', '', '', '', '']);
});

test('daily report uses the selected date for availability and readings', () => {
  const start = new Date(2026, 11, 13).getTime();
  const data = {
    start,
    operationalDate: '2026-12-13',
    events: [
      { id: 'a', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'b', feeder: '11a', action: 'ON', time: new Date(2026, 11, 13, 1).getTime(), order: 2 },
      { id: 'c', feeder: '11a', action: 'OFF', time: new Date(2026, 11, 13, 3).getTime(), order: 3 },
    ],
  };
  const loadData = {
    version: 2,
    days: {
      '2026-12-13': { '00': { incomer: 10, orhoR: 60, orhoY: 50, orhoB: 40, orhoEnergy: 100, fedEnergy: 90 } },
      '2026-12-14': { '00': { incomer: 99, orhoR: 999, orhoEnergy: 999 } },
    },
    undated: {},
  };
  const app = loadAppFunctions(loadData, {
    data,
    selectedLoadDate: '2026-12-13',
    now: () => new Date(2026, 11, 14, 8).getTime(),
  });
  const report = app.buildDailyReport('2026-12-13');
  assert.match(report, /\*13\/12\/2026\*/);
  assert.match(report, /Orhoerha\/Emonu Feeder\*\nAvailability = 2hrs 0mins/);
  assert.match(report, /Total Load = 60A/);
  assert.match(report, /Incomer Energy = 10MWh/);
  assert.doesNotMatch(report, /999/);
});

test('Daily Report button uses the selected date instead of the tap event', async () => {
  const start = new Date(2026, 11, 13).getTime();
  const app = loadAppFunctions({ '00': { incomer: 10, fedEnergy: 90, orhoEnergy: 100 } }, {
    data: { start, operationalDate: '2026-12-13', events: [] },
    selectedLoadDate: '2026-12-13',
    now: () => new Date(2026, 11, 14, 8).getTime(),
  });
  const classes = new Set();
  const elements = {
    dailyReportBtn: {},
    dailyReportContent: { textContent: '', dataset: {} },
    dailyReportQuality: { innerHTML: '', hidden: true, appendChild() {} },
    dailyReportBox: {
      classList: {
        add: (name) => classes.add(name),
        contains: (name) => classes.has(name),
        remove: (name) => classes.delete(name),
      },
    },
  };
  const alerts = [];
  app.$ = (id) => elements[id];
  app.showAppAlert = async (message) => alerts.push(message);
  app.lastBackupExportAt = () => new Date(2026, 11, 14, 7).getTime();

  const handler = indexHtml.match(/\$\('dailyReportBtn'\)\.onclick=[^;]+;/);
  assert.ok(handler, 'Daily Report button handler not found');
  vm.runInContext(handler[0], app);
  assert.equal(typeof elements.dailyReportBtn.onclick, 'function');

  // Browsers pass the click/tap event to onclick. It must not be treated as
  // the report date; the selected Load date controls the report.
  elements.dailyReportBtn.onclick({ type: 'click' });
  assert.deepEqual(alerts, []);
  assert.match(elements.dailyReportContent.textContent, /\*13\/12\/2026\*/);
  assert.equal(elements.dailyReportContent.dataset.reportDate, '2026-12-13');
  assert.equal(elements.dailyReportBox.classList.contains('show'), true);

  // The render function itself also guards against a non-date argument, while
  // an explicitly future date string is still rejected.
  elements.dailyReportContent.textContent = '';
  elements.dailyReportContent.dataset.reportDate = '';
  elements.dailyReportBox.classList.remove('show');
  app.renderDailyReport({ type: 'click' });
  assert.deepEqual(alerts, []);
  assert.match(elements.dailyReportContent.textContent, /\*13\/12\/2026\*/);
  assert.equal(elements.dailyReportContent.dataset.reportDate, '2026-12-13');

  await app.renderDailyReport('2999-01-01');
  assert.deepEqual(alerts, ['Select today or an earlier date for the daily report.']);
});


test('daily report Nil load lines and required Energy readings', async () => {
  const dateKey = '2026-12-18';
  const start = new Date(2026, 11, 18).getTime();
  const makeApp = (row, options = {}) => loadAppFunctions(
    { version: 2, days: { [dateKey]: { '00': row } }, undated: {} },
    {
      data: {
        start,
        operationalDate: dateKey,
        events: [
          { id: 'on33', feeder: '33', action: 'ON', time: start, order: 1 },
          { id: 'onfed', feeder: '11b', action: 'ON', time: start, order: 2 },
        ],
      },
      selectedLoadDate: dateKey,
      now: () => new Date(2026, 11, 19, 8).getTime(),
      ...options,
    },
  );

  // Exact Nil example: Orhoerha/Emonu has Energy but no current readings,
  // while Fed. Polytechnic keeps the normal timed/unit load format.
  const app = makeApp({
    incomer: 209,
    fedR: 3.9, fedY: 3.5, fedB: 3.1, fedEnergy: 90,
    orhoEnergy: 101,
  });
  const report = app.buildDailyReport(dateKey);
  assert.ok(report.includes(
    '*Orhoerha/Emonu Feeder*\nAvailability = Nil\nEnergy = 101MWh\nMax Load = Nil\nTotal Load = Nil\nMegawatts = Nil',
  ));
  assert.doesNotMatch(report, /@Nilhrs|Load = NilA|Megawatts = NilMW|Energy = Nil|Incomer Energy = Nil/);
  assert.match(report, /\*Fed\. Polytechnic Feeder\*[\s\S]*?Max Load @01:00hrs = 3\.9A\nTotal Load = 3\.9A\nMegawatts = 0\.1MW/);
  assert.match(report, /Incomer Energy = 209MWh/);

  // Missing or invalid feeder Energy blocks generation and names the feeder.
  const missingFeeder = makeApp({ incomer: 209, fedEnergy: 90 });
  assert.throws(
    () => missingFeeder.buildDailyReport(dateKey),
    /Enter at least one energy reading for Orhoerha\/Emonu feeder for 18\/12\/2026 before preparing the daily report\. Energy cannot be Nil\./,
  );
  const invalidFeeder = makeApp({ incomer: 209, fedEnergy: 90, orhoEnergy: 'bad' });
  assert.throws(() => invalidFeeder.buildDailyReport(dateKey), /Orhoerha\/Emonu feeder/);

  // Missing Incomer Energy blocks generation and names the 33kV incomer.
  const missingIncomer = makeApp({ fedEnergy: 90, orhoEnergy: 101 });
  assert.throws(
    () => missingIncomer.buildDailyReport(dateKey),
    /Abraka 33kV feeder \(Incomer Energy\)/,
  );
  const missingBoth = makeApp({ fedEnergy: 90 });
  assert.throws(
    () => missingBoth.buildDailyReport(dateKey),
    /Orhoerha\/Emonu feeder, Abraka 33kV feeder \(Incomer Energy\)/,
  );

  // Zero is a real reading, a generated estimate present in the data counts,
  // and an invalid later entry does not hide an earlier valid reading.
  const zero = makeApp({ incomer: 0, fedEnergy: 0, orhoEnergy: 0 });
  assert.match(zero.buildDailyReport(dateKey), /Energy = 0MWh/);
  assert.match(zero.buildDailyReport(dateKey), /Incomer Energy = 0MWh/);
  const estimated = loadAppFunctions(
    { version: 2, days: { [dateKey]: { '00': { incomer: 209, fedEnergy: 90, orhoEnergy: 101, _estimated: { orhoEnergy: true } } } }, undated: {} },
    { data: { start, operationalDate: dateKey, events: [] }, selectedLoadDate: dateKey, now: () => new Date(2026, 11, 19, 8).getTime() },
  );
  assert.match(estimated.buildDailyReport(dateKey), /Energy = 101MWh/);
  const invalidLatest = loadAppFunctions(
    { version: 2, days: { [dateKey]: { '00': { incomer: 209, fedEnergy: 90, orhoEnergy: 100 }, '01': { incomer: 'bad', orhoEnergy: 'bad' } } }, undated: {} },
    { data: { start, operationalDate: dateKey, events: [] }, selectedLoadDate: dateKey, now: () => new Date(2026, 11, 19, 8).getTime() },
  );
  assert.match(invalidLatest.buildDailyReport(dateKey), /Energy = 100MWh/);
  assert.match(invalidLatest.buildDailyReport(dateKey), /Incomer Energy = 209MWh/);

  // Separately configured Isolator feeder is exempt and remains availability only.
  const isolator = makeApp(
    { incomer: 209, fedEnergy: 90, orhoEnergy: 101 },
    {
      topology: {
        incomerCount: 1,
        incomers: [
          { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
          { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
        ],
        isolators: { count: 1 },
      },
      feederNames: {
        '33': 'Abraka 33kV Feeder',
        '11a': 'Orhoerha/Emonu Feeder',
        '11b': 'Fed. Polytechnic Feeder',
        iso1: 'Orogun Main Town Isolator',
      },
    },
  );
  const isolatorReport = isolator.buildDailyReport(dateKey);
  assert.ok(isolatorReport.includes('*Orogun Main Town Isolator*\nAvailability = Nil'));
  assert.doesNotMatch(isolatorReport, /\*Orogun Main Town Isolator\*\nAvailability = Nil\nEnergy/);

  // Regeneration paths cannot reuse a stale report after Energy is removed:
  // render clears it, and copy/share/print/archive all abort with the request.
  const blocked = makeApp({ incomer: 209, fedEnergy: 90 });
  const classes = new Set(['show']);
  let archiveHandler;
  const elements = {
    dailyReportContent: { textContent: '*Stale Daily Report*', dataset: { reportDate: dateKey } },
    dailyReportQuality: { innerHTML: 'old', hidden: false, appendChild() {} },
    dailyReportBox: {
      classList: {
        add: (name) => classes.add(name),
        contains: (name) => classes.has(name),
        remove: (name) => classes.delete(name),
      },
    },
    copyDailyReportBtn: { textContent: 'Copy report' },
    dailyArchiveStatus: { textContent: '' },
    saveDailyArchiveBtn: {
      dataset: {},
      disabled: false,
      addEventListener: (type, handler) => { archiveHandler = handler; },
    },
    monthlyReportContent: { textContent: '' },
    monthlyReportQuality: { innerHTML: '', hidden: true, appendChild() {} },
    monthlyReportBox: { classList: { add() {}, remove() {} } },
  };
  const alerts = [];
  const copied = [];
  const shared = [];
  const printed = [];
  const archived = [];
  blocked.$ = (id) => elements[id];
  blocked.showAppAlert = async (message, options) => alerts.push({ message, options });
  blocked.lastBackupExportAt = () => new Date(2026, 11, 19, 7).getTime();
  blocked.navigator = {
    clipboard: { writeText: async (text) => copied.push(text) },
    canShare: () => true,
    share: async (data) => shared.push(data),
  };
  blocked.window = { open: (...args) => { printed.push(args); return null; } };
  blocked.setTimeout = () => 0;
  blocked.saveReportToArchive = (...args) => { archived.push(args); return { duplicate: false }; };
  blocked.renderArchive = () => {};

  assert.equal(await blocked.renderDailyReport(dateKey, { forceAlert: true }), false);
  assert.equal(elements.dailyReportContent.textContent, '');
  assert.equal(elements.dailyReportContent.dataset.reportDate, '');
  assert.match(alerts.at(-1).message, /Orhoerha\/Emonu feeder/);
  assert.equal(alerts.at(-1).options.title, 'Daily report not generated');

  elements.dailyReportContent.textContent = '*Stale Daily Report*';
  elements.dailyReportContent.dataset.reportDate = dateKey;
  assert.equal(await blocked.copyDailyReport(), false);
  assert.deepEqual(copied, []);
  assert.equal(elements.dailyReportContent.textContent, '');

  elements.dailyReportContent.textContent = '*Stale Daily Report*';
  elements.dailyReportContent.dataset.reportDate = dateKey;
  assert.equal(await blocked.shareReport('daily'), false);
  assert.deepEqual(shared, []);

  elements.dailyReportContent.textContent = '*Stale Daily Report*';
  elements.dailyReportContent.dataset.reportDate = dateKey;
  assert.equal(await blocked.printAvailabilityReport('daily'), false);
  assert.deepEqual(printed, []);

  elements.dailyReportContent.textContent = '*Stale Daily Report*';
  elements.dailyReportContent.dataset.reportDate = dateKey;
  const handlerStart = indexHtml.indexOf("$('saveDailyArchiveBtn').addEventListener");
  const handlerEnd = indexHtml.indexOf("$('saveMonthlyArchiveBtn').addEventListener");
  assert.ok(handlerStart !== -1 && handlerEnd > handlerStart);
  vm.runInContext(indexHtml.slice(handlerStart, handlerEnd), blocked);
  assert.equal(typeof archiveHandler, 'function');
  await archiveHandler({ preventDefault() {}, stopPropagation() {}, isTrusted: true });
  assert.deepEqual(archived, []);
  assert.equal(elements.dailyReportContent.textContent, '');

  // Monthly generation is unchanged and may still show Nil energy values.
  blocked.renderMonthlyReport();
  assert.match(elements.monthlyReportContent.textContent, /Previous = NilMWh/);
  // Archived reports remain viewable/copyable as stored snapshots.
  assert.match(indexHtml, /archiveCopy\(item\.body\)/);
});

test('pre-report quality check warns only with exact-time and estimate exclusions', async () => {
  const start = new Date(2026, 11, 13).getTime();
  const at = (hour, minute = 0) => new Date(2026, 11, 13, hour, minute).getTime();
  const loadData = {
    version: 2,
    days: {
      '2026-12-13': {
        '00': { incomer: 100, fedR: 10, fedY: 11, fedEnergy: 50 },
        '01': { incomer: 101, fedR: 12, fedY: 12, fedB: 12, fedEnergy: 49 },
        '02': { incomer: 90, fedR: 13, fedY: 13, fedB: 13, fedEnergy: 50, _estimated: { incomer: true } },
        '03': { incomer: 103, fedR: 14, fedY: 14, fedB: 14, fedEnergy: 51 },
      },
    },
    undated: {},
  };
  const app = loadAppFunctions(loadData, {
    data: {
      start, operationalDate: '2026-12-14',
      events: [
        { id: 'on33', feeder: '33', action: 'ON', time: start, order: 1 },
        { id: 'onfed', feeder: '11b', action: 'ON', time: start, order: 2 },
        { id: 'trip33', feeder: '33', action: 'OFF', time: at(4, 30), order: 3 },
      ],
    },
    selectedLoadDate: '2026-12-13',
    now: () => new Date(2026, 11, 14, 8).getTime(),
    consumptionData: {
      monthKey: '2026-11', months: {},
      durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
      previous: [100, 111, 80, '', ''], present: [130, 90, 'bad', '', ''],
    },
  });
  app.consumptionData.durations[1][1] = '25:00';

  const daily = app.reportQualityWarnings('daily', {
    dateKey: '2026-12-13',
    operationalDate: '2026-12-14',
    nowMs: new Date(2026, 11, 14, 8).getTime(),
    lastBackupAt: new Date(2026, 11, 1, 8).getTime(),
  });
  assert.deepEqual([...daily.map((x) => x.code)], [
    'report-date', 'blank-load', 'partial-phases', 'energy-decrease', 'backup-old',
  ]);
  assert.match(daily[1].message, /Fed\. Polytechnic feeder B\(A\): blank at 01:00/);
  assert.match(daily[2].message, /partial R\/Y\/B.*01:00 \(2 of 3 phases\)/);
  assert.match(daily[3].message, /Fed\. Polytechnic feeder Energy.*50 MWh at 01:00 to 49 MWh at 02:00/);
  assert.doesNotMatch(daily.map((x) => x.message).join('\n'), /Orhoerha|incomer Energy.*decreases|05:00/);
  assert.ok(daily.every((x) => x.target && x.targetLabel));

  const monthly = app.reportQualityWarnings('monthly', {
    monthKey: '2026-11',
    operationalDate: '2026-12-14',
    nowMs: new Date(2026, 11, 14, 8).getTime(),
    lastBackupAt: null,
  });
  assert.deepEqual([...monthly.map((x) => x.code)], [
    'report-date', 'invalid-consumption', 'present-below-previous',
    'invalid-consumption', 'backup-missing',
  ]);
  assert.match(monthly[1].message, /invalid duration entries excluded: day 2 \(25:00\)/);
  assert.match(monthly[2].message, /Present energy \(90 MWh\) is below Previous energy \(111 MWh\)/);
  assert.match(monthly[3].message, /invalid energy entries excluded: Present \(bad\)/);
  assert.match(indexHtml, /id="dailyReportQuality"/);
  assert.match(indexHtml, /id="monthlyReportQuality"/);
  assert.match(indexHtml, /Warnings only\. The report was still generated; nothing was filled, corrected or blocked\./);
});

test('separate Isolator configuration removes Load columns and reports availability only', () => {
  const dateKey = '2026-12-17';
  const start = new Date(2026, 11, 17).getTime();
  const at = (hour, minute = 0) => new Date(2026, 11, 17, hour, minute).getTime();
  const topology = {
    incomerCount: 1,
    incomers: [
      { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
      { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
    ],
    isolators: { count: 1 },
  };
  const feederNames = {
    '33': 'Abraka 33kV Feeder',
    '11a': 'Orhoerha/Emonu Feeder',
    '11b': 'Fed. Polytechnic Feeder',
    iso1: 'Orogun Main Town Isolator',
  };
  const stored = {
    '00': {
      incomer: '200', fedR: '3', fedY: '3', fedB: '3', fedEnergy: '100',
      orhoR: '12', orhoY: '12', orhoB: '12', orhoEnergy: '108',
      legacyIsolatorIncomer2Energy: '999', iso1R: '44', iso1Energy: '888',
    },
    '01': {
      incomer: '209', fedR: '3.9', fedY: '3', fedB: '3', fedEnergy: '101',
      orhoR: '12.2', orhoY: '12', orhoB: '12', orhoEnergy: '109',
      legacyIsolatorIncomer2Energy: '900', iso1Energy: '800',
    },
    '02': { legacyIsolatorIncomer2Energy: '901', iso1R: '45', iso1Y: '45', iso1B: '45', iso1Energy: '801' },
  };
  const consumptionData = {
    monthKey: '2026-12', months: {},
    durations: Array.from({ length: 31 }, () => Array(9).fill('')),
    previous: [178, 86, 93, '', '', 500, '', '', ''], present: [180, 90, 100, '', '', 400, '', '', ''],
  };
  consumptionData.durations[0] = ['24:00', '24:00', '24:00', '', '', '24:00', '', '', ''];
  consumptionData.durations[1] = ['24:00', '24:00', '4:08', '', '', '3:30', '', '', ''];
  const app = loadAppFunctions(stored, {
    selectedLoadDate: dateKey,
    topology,
    feederNames,
    consumptionData,
    data: {
      start, operationalDate: '2026-12-18',
      events: [
        { id: 'on33', feeder: '33', action: 'ON', time: start, order: 1 },
        { id: 'onfed', feeder: '11b', action: 'ON', time: start, order: 2 },
        { id: 'onorho', feeder: '11a', action: 'ON', time: start, order: 3 },
        { id: 'oniso', feeder: 'iso1', action: 'ON', time: start, order: 4 },
        { id: 'offorho', feeder: '11a', action: 'OFF', time: at(3, 33), order: 5 },
        { id: 'offiso', feeder: 'iso1', action: 'OFF', time: at(3, 18), order: 6 },
        { id: 'offfed', feeder: '11b', action: 'OFF', time: at(12, 31), order: 7 },
        { id: 'off33', feeder: '33', action: 'OFF', time: at(12, 32), order: 8 },
      ],
    },
    now: () => new Date(2026, 11, 18, 8).getTime(),
  });

  // Predicate: exact incomer name and outgoing ending word, trim/case safe.
  assert.equal(app.isIsolatorNamePair(' Isolator ', 'Orogun Main Town isolator '), true);
  assert.equal(app.isIsolatorNamePair('Isolator 1', 'Orogun Main Town Isolator'), false);
  assert.equal(app.isIsolatorNamePair('Isolator', 'Orogun Isolator Feeder'), false);
  assert.equal(app.isIsolatorNamePair('Isolator', 'Orogun MainIsolator'), false);
  assert.equal(app.isIsolatorNamePair('11kV Incomer 2', 'Orogun Main Town Isolator'), false);
  assert.deepEqual(plain(app.isolatorOutgoingFeeders().map((f) => f.id)), ['iso1']);
  assert.equal(app.isIsolatorIncomer(0), false);
  assert.equal(app.isIsolatorIncomer(1), false);
  assert.deepEqual(
    plain(app.activeLoadColumns().map((c) => c.field)),
    ['incomer', 'fedR', 'fedY', 'fedB', 'fedEnergy', 'orhoR', 'orhoY', 'orhoB', 'orhoEnergy'],
    'Isolator columns are removed entirely from the Load table',
  );

  // Load rendering: no Isolator cells at all, even with stored hidden values;
  // normal cells stay editable.
  const elements = { loadHead: { innerHTML: '' }, loadRows: { innerHTML: '' } };
  app.$ = (id) => elements[id];
  app.document = { querySelectorAll: () => [] };
  app.renderLoadDateControls = () => {};
  app.renderLoadRows();
  const input = (timeKey, field) => {
    const match = elements.loadRows.innerHTML.match(
      new RegExp(`<input[^>]*data-load-time="${timeKey}" data-load-field="${field}"[^>]*>`),
    );
    assert.ok(match, `missing ${field} at ${timeKey}`);
    return match[0];
  };
  for (const field of ['incomer2', 'legacyIsolatorIncomer2Energy', 'iso1R', 'iso1Y', 'iso1B', 'iso1Energy']) {
    assert.doesNotMatch(elements.loadRows.innerHTML, new RegExp(`data-load-field="${field}"`));
    assert.doesNotMatch(elements.loadHead.innerHTML, /Orogun Main Town Isolator/);
  }
  assert.doesNotMatch(input('00', 'fedR'), / disabled /);
  assert.match(input('00', 'fedR'), / value="3"/);
  assert.deepEqual(plain(app.loadData.days[dateKey]), stored, 'stored isolator readings are preserved');

  // Generate Missing Readings eligibility/plans skip isolator fields.
  const rows = Array.from({ length: 24 }, (_, i) => app.loadRow(i, dateKey));
  const fields = app.activeLoadColumns().filter((c) => !c.isolator).map((c) => c.field);
  const plans = app.planMissingReadings(rows, fields, 0, 2,
    (index, field) => !app.isIsolatorLoadField(field));
  assert.ok(plans.every((plan) => !app.isIsolatorLoadField(plan.field)));
  assert.match(indexHtml, /activeLoadColumns\(\)\.filter\(c=>!c\.isolator\)/);

  // Daily report: exact isolator and Abraka sections; other feeders unchanged.
  const daily = app.buildDailyReport(dateKey);
  assert.match(daily, /\*Fed\. Polytechnic Feeder\*\nAvailability = 12hrs 31mins\nEnergy = 101MWh/);
  assert.match(daily, /\*Orhoerha\/Emonu Feeder\*\nAvailability = 3hrs 33mins\nEnergy = 109MWh/);
  assert.ok(daily.includes('*Orogun Main Town Isolator*\nAvailability = 3hrs 18mins\n\n*Abraka 33kV Feeder*\nAvailability = 12hrs 32mins\nIncomer Energy = 209MWh'));
  assert.doesNotMatch(daily, /Orogun Main Town Isolator Feeder|Isolator Energy|888MWh|900MWh|44A/);

  // Daily warnings ignore blank/partial/decreasing isolator readings.
  const dailyWarnings = app.reportQualityWarnings('daily', {
    dateKey, operationalDate: dateKey,
    nowMs: new Date(2026, 11, 18, 8).getTime(),
    lastBackupAt: new Date(2026, 11, 18, 8).getTime(),
  });
  assert.doesNotMatch(dailyWarnings.map((w) => w.message).join('\n'), /Isolator|Orogun Main Town/);

  // Monthly report: isolator availability only; other sections keep energy.
  const monthlyElements = {
    monthlyReportContent: { textContent: '' },
    monthlyReportBox: { classList: { add() {}, remove() {} } },
  };
  app.$ = (id) => monthlyElements[id];
  app.renderReportQuality = () => {};
  app.renderMonthlyReport();
  const monthly = monthlyElements.monthlyReportContent.textContent;
  assert.ok(monthly.includes('*OROGUN MAIN TOWN ISOLATOR*\nTotal Availability = 27hrs 30mins\nAvg. Availability = 0hrs 53mins'));
  assert.doesNotMatch(monthly, /Previous = 500MWh|Present = 400MWh|Consumption\* = -100MWh/);
  assert.match(monthly, /\*ABRAKA 33KV FEEDER\*[\s\S]*\*Incomer Energy\*\nPrevious = 178MWh\nPresent = 180MWh\n\*Consumption\* = 2MWh/);
  assert.match(monthly, /\*FED\. POLYTECHNIC FEEDER\*[\s\S]*\*Consumption\* = 4MWh/);

  // Monthly warnings suppress isolator energy warnings but keep invalid
  // availability-duration warnings; other feeders still warn.
  app.consumptionData.durations[2][5] = '25:00';
  app.consumptionData.present[1] = 80;
  const monthlyWarnings = app.reportQualityWarnings('monthly', {
    monthKey: '2026-12', operationalDate: '2026-12-18',
    nowMs: new Date(2026, 11, 18, 8).getTime(),
    lastBackupAt: new Date(2026, 11, 18, 8).getTime(),
  });
  const monthlyMessages = monthlyWarnings.map((w) => w.message).join('\n');
  assert.match(monthlyMessages, /Orogun Main Town Isolator: invalid duration entries excluded: day 3 \(25:00\)/);
  assert.doesNotMatch(monthlyMessages, /Orogun Main Town Isolator:.*(Present energy|invalid energy)/);
  assert.match(monthlyMessages, /Fed\. Polytechnic Feeder: Present energy \(80 MWh\) is below Previous energy \(86 MWh\)/);
  app.consumptionData.present[5] = 'bad';
  const invalidEnergyWarnings = app.reportQualityWarnings('monthly', {
    monthKey: '2026-12', operationalDate: '2026-12-18',
    nowMs: new Date(2026, 11, 18, 8).getTime(),
    lastBackupAt: new Date(2026, 11, 18, 8).getTime(),
  });
  assert.doesNotMatch(invalidEnergyWarnings.map((w) => w.message).join('\n'), /invalid energy entries excluded: Present \(bad\)/);

  // No configured Isolator, no special behaviour.
  const normal = loadAppFunctions({}, {
    topology: {
      incomerCount: 2,
      incomers: [
        { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
        { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 1 },
      ],
      isolators: { count: 0 },
    },
    feederNames,
  });
  assert.deepEqual(plain(normal.isolatorOutgoingFeeders()), []);
  assert.ok(normal.activeLoadColumns().every((c) => !c.isolator));
});

test('monthly report labels only the 33kV section Incomer Energy', () => {
  const feederNames = {
    '33': 'Abraka 33kV Feeder',
    '11a': 'Orhoerha/Emonu Feeder',
    '11b': 'Fed. Polytechnic Feeder',
    iso1: 'Orogun Main Town Isolator',
  };
  const consumptionData = {
    monthKey: '2026-12', months: {},
    durations: Array.from({ length: 31 }, () => Array(9).fill('')),
    previous: [178, 86, 93, '', '', 500, '', '', ''], present: [180, 90, 100, '', '', 400, '', '', ''],
  };
  // Column order is 33kV, Fed. Polytechnic, Orhoerha/Emonu, Isolator.
  for (let day = 0; day < 10; day += 1) consumptionData.durations[day][0] = '24:00';
  consumptionData.durations[10][0] = '1:06';
  for (let day = 0; day < 5; day += 1) consumptionData.durations[day][1] = '24:00';
  consumptionData.durations[5][1] = '5:55';
  consumptionData.durations[0][2] = '24:00';
  consumptionData.durations[1][2] = '4:08';
  consumptionData.durations[0][5] = '24:00';
  consumptionData.durations[1][5] = '3:30';
  const app = loadAppFunctions({}, {
    topology: {
      incomerCount: 1,
      incomers: [
        { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
        { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
      ],
      isolators: { count: 1 },
    },
    feederNames,
    consumptionData,
  });
  const elements = {
    monthlyReportContent: { textContent: '' },
    monthlyReportBox: { classList: { add() {}, remove() {} } },
  };
  app.$ = (id) => elements[id];
  app.renderReportQuality = () => {};
  app.renderMonthlyReport();
  const monthly = elements.monthlyReportContent.textContent;
  assert.ok(monthly.includes(
    '*ABRAKA 33KV FEEDER*\nTotal Availability = 241hrs 06mins\nAvg. Availability = 7hrs 47mins\n*Incomer Energy*\nPrevious = 178MWh\nPresent = 180MWh\n*Consumption* = 2MWh',
  ));
  assert.ok(monthly.includes(
    '*FED. POLYTECHNIC FEEDER*\nTotal Availability = 125hrs 55mins\nAvg. Availability = 4hrs 04mins\n*Energy*\nPrevious = 86MWh\nPresent = 90MWh\n*Consumption* = 4MWh',
  ));
  assert.ok(monthly.includes(
    '*ORHOERHA/EMONU FEEDER*\nTotal Availability = 28hrs 08mins\nAvg. Availability = 0hrs 54mins\n*Energy*\nPrevious = 93MWh\nPresent = 100MWh\n*Consumption* = 7MWh',
  ));
  assert.ok(monthly.includes(
    '*OROGUN MAIN TOWN ISOLATOR*\nTotal Availability = 27hrs 30mins\nAvg. Availability = 0hrs 53mins',
  ));
  assert.doesNotMatch(monthly, /OROGUN MAIN TOWN ISOLATOR\*[\s\S]*?(Incomer Energy|Previous = 500MWh|Present = 400MWh)/);
  assert.equal((monthly.match(/\*Incomer Energy\*/g) || []).length, 1);

  // The label follows the 33kV section id, not the Abraka name.
  feederNames['33'] = 'Main Supply Feeder';
  app.renderMonthlyReport();
  assert.match(elements.monthlyReportContent.textContent, /\*MAIN SUPPLY FEEDER\*[\s\S]*?\*Incomer Energy\*/);
});

test('direct report sharing uses share sheet and copy fallback message', async () => {
  const app = loadAppFunctions();
  const elements = {
    dailyReportContent: { textContent: '*Distinct Daily Report*', dataset: { reportDate: '2026-01-01' } },
    dailyArchiveStatus: { textContent: '' },
    monthlyReportContent: { textContent: '*Distinct Monthly Report*' },
    monthlyArchiveStatus: { textContent: '' },
  };
  const alerts = [];
  const shared = [];
  app.$ = (id) => elements[id];
  app.renderDailyReport = async () => { elements.dailyReportContent.textContent = '*Distinct Daily Report*'; return true; };
  app.renderMonthlyReport = () => { elements.monthlyReportContent.textContent = '*Distinct Monthly Report*'; };
  app.showAppAlert = async (message, options) => alerts.push({ message, options });
  app.navigator = {
    canShare: () => true,
    share: async (data) => shared.push(data),
  };
  assert.equal(await app.shareReport('daily'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(shared)), [{ title: 'Daily Availability Report', text: '*Distinct Daily Report*' }]);
  assert.match(elements.dailyArchiveStatus.textContent, /Share sheet closed/);

  app.navigator.share = async () => { const error = new Error('cancelled'); error.name = 'AbortError'; throw error; };
  assert.equal(await app.shareReport('monthly'), false);
  assert.match(elements.monthlyArchiveStatus.textContent, /Sharing cancelled\. The app did not send/);
  assert.deepEqual(alerts, []);

  app.navigator = {};
  assert.equal(await app.shareReport('daily'), false);
  assert.match(alerts[0].message, /Use Copy report/);
  assert.match(indexHtml, /id="shareDailyReportBtn">Share report/);
  assert.match(indexHtml, /id="shareMonthlyReportBtn">Share report/);
});

test('future dated readings are not counted as current', () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const pad = (n) => String(n).padStart(2, '0');
  const tomorrowKey = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
  const loadData = {
    version: 2,
    days: { [tomorrowKey]: { '00': { orhoR: 60, orhoEnergy: 100 } } },
    undated: {},
  };
  const app = loadAppFunctions(loadData, { selectedLoadDate: tomorrowKey });
  const summary = app.feederLoadSummary('Example', ['orhoR', 'orhoY', 'orhoB'], 'orhoEnergy', 0, tomorrowKey);
  assert.match(summary, /Energy = NilMWh/);
  assert.match(summary, /Max Load = Nil\nTotal Load = Nil\nMegawatts = Nil/);
  assert.doesNotMatch(summary, /@Nilhrs|Load = NilA|Megawatts = NilMW/);
  assert.equal(app.latestLoadValue('orhoEnergy', tomorrowKey), null);
  assert.throws(() => app.buildDailyReport(tomorrowKey), /today or an earlier date/);
});

test('backup version 2 accepts dated readings and version 1 remains valid', () => {
  const app = loadAppFunctions();
  assert.equal(app.validateBackup(structuredClone(sampleBackup)), true);
  const dated = structuredClone(sampleBackup);
  dated.version = 2;
  dated.records.operations.operationalDate = '2026-01-01';
  dated.records.load = {
    version: 2,
    days: { '2026-01-01': structuredClone(sampleBackup.records.load) },
    undated: { '00': { incomer: 1 } },
  };
  assert.equal(app.validateBackup(dated), true);

  const invalidDate = structuredClone(dated);
  invalidDate.records.load.days['2026-02-31'] = { '00': { incomer: 1 } };
  assert.throws(() => app.validateBackup(invalidDate), /invalid date/);

  const invalidOperationalDate = structuredClone(dated);
  invalidOperationalDate.records.operations.operationalDate = '2026-02-31';
  assert.throws(() => app.validateBackup(invalidOperationalDate), /operational date is invalid/);
});

test('outgoing ON during 33kV OFF requires and records an override reason', () => {
  const start = new Date(2026, 11, 14).getTime();
  const data = { start, operationalDate: '2026-12-14', events: [] };
  const app = loadAppFunctions({}, { data, now: () => new Date(2026, 11, 14, 2).getTime() });
  const candidate = {
    feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 1).getTime(), source: 'manual',
  };
  const rejected = app.validateSwitchEvent(candidate, data.events);
  assert.equal(rejected.ok, false);
  assert.deepEqual([...rejected.overrideReasons], ['33kv-off']);
  assert.match(rejected.error, /Override reason required/);

  const accepted = app.validateSwitchEvent(
    { ...candidate, overrideReason: 'Recorded from breaker indication' },
    data.events,
  );
  assert.equal(accepted.ok, true);
  assert.equal(accepted.event.override, true);
  assert.equal(accepted.event.overrideReason, 'Recorded from breaker indication');
  assert.deepEqual([...accepted.event.overrideReasons], ['33kv-off']);
});

test('retroactive ON after allowance exhaustion requires an override reason', () => {
  const start = new Date(2026, 11, 14).getTime();
  const events = [
    { id: 'supply', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'on', feeder: '11a', action: 'ON', time: start, order: 2 },
  ];
  const data = { start, operationalDate: '2026-12-14', events };
  const app = loadAppFunctions({}, { data, now: () => new Date(2026, 11, 14, 8).getTime() });
  const candidate = {
    feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 6).getTime(), source: 'manual',
  };
  const rejected = app.validateSwitchEvent(candidate, events);
  assert.equal(rejected.ok, false);
  assert.deepEqual([...rejected.overrideReasons], ['allowance-exhausted']);

  const accepted = app.validateSwitchEvent(
    { ...candidate, overrideReason: 'Approved emergency supply' },
    events,
  );
  assert.equal(accepted.ok, true);
  const simulated = app.simulateTimeline(
    [...events, { ...accepted.event, id: 'override-on' }],
    start,
    new Date(2026, 11, 14, 8).getTime(),
    [],
    app.feederAllowances,
  );
  assert.equal(simulated.filter((e) => e.source === 'automatic-exhaustion').length, 1,
    'override ON does not create a second exhaustion OFF');
  assert.equal(app.stateBeforeEvent(simulated, '11a', new Date(2026, 11, 14, 8).getTime()), true);
});

test('allowance history applies from its effective time without rewriting past hours', () => {
  const start = new Date(2026, 11, 14).getTime();
  const events = [
    { id: 'supply', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'on', feeder: '11a', action: 'ON', time: start, order: 2 },
  ];
  const history = [
    { id: 'base', feeder: '11a', allowance: 5, effectiveAt: 0, order: 1 },
    { id: 'increase', feeder: '11a', allowance: 8, effectiveAt: new Date(2026, 11, 14, 4).getTime(), order: 2 },
  ];
  const app = loadAppFunctions({}, {
    data: { start, operationalDate: '2026-12-14', events },
    feederAllowanceHistory: history,
  });
  assert.equal(app.allowanceAt('11a', new Date(2026, 11, 14, 3).getTime(), history, app.feederAllowances), 5);
  assert.equal(app.allowanceAt('11a', new Date(2026, 11, 14, 4).getTime(), history, app.feederAllowances), 8);
  const simulated = app.simulateTimeline(events, start, new Date(2026, 11, 14, 9).getTime(), history, app.feederAllowances);
  const exhaustion = simulated.filter((e) => e.source === 'automatic-exhaustion');
  assert.equal(exhaustion.length, 1);
  assert.equal(exhaustion[0].time, new Date(2026, 11, 14, 8).getTime(),
    'increase while ON extends exhaustion from 05:00 to 08:00');
});

test('allowance decrease while ON exhausts at the effective time', () => {
  const start = new Date(2026, 11, 14).getTime();
  const events = [
    { id: 'supply', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'on', feeder: '11a', action: 'ON', time: start, order: 2 },
  ];
  const history = [
    { id: 'base', feeder: '11a', allowance: 5, effectiveAt: 0, order: 1 },
    { id: 'decrease', feeder: '11a', allowance: 2, effectiveAt: new Date(2026, 11, 14, 3).getTime(), order: 2 },
  ];
  const app = loadAppFunctions({}, { data: { start, operationalDate: '2026-12-14', events } });
  const simulated = app.simulateTimeline(events, start, new Date(2026, 11, 14, 6).getTime(), history, app.feederAllowances);
  const exhaustion = simulated.filter((e) => e.source === 'automatic-exhaustion');
  assert.equal(exhaustion.length, 1);
  assert.equal(exhaustion[0].time, new Date(2026, 11, 14, 3).getTime());
});

test('allowance increase after exhaustion does not switch feeder ON automatically', () => {
  const start = new Date(2026, 11, 14).getTime();
  const events = [
    { id: 'supply', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'on', feeder: '11a', action: 'ON', time: start, order: 2 },
  ];
  const history = [
    { id: 'base', feeder: '11a', allowance: 5, effectiveAt: 0, order: 1 },
    { id: 'increase', feeder: '11a', allowance: 8, effectiveAt: new Date(2026, 11, 14, 6).getTime(), order: 2 },
  ];
  const data = { start, operationalDate: '2026-12-14', events };
  const app = loadAppFunctions({}, {
    data,
    feederAllowanceHistory: history,
    now: () => new Date(2026, 11, 14, 7).getTime(),
  });
  const simulated = app.simulateTimeline(events, start, new Date(2026, 11, 14, 7).getTime(), history, app.feederAllowances);
  assert.equal(app.stateBeforeEvent(simulated, '11a', new Date(2026, 11, 14, 7).getTime()), false,
    'feeder remains OFF after the increase');
  const explicitOn = app.validateSwitchEvent({
    feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 7).getTime(), source: 'control',
  }, events);
  assert.equal(explicitOn.ok, true);
  assert.equal(explicitOn.override, false, 'explicit ON after increase is within the new allowance');
});

test('duplicate and impossible switching sequences are rejected', () => {
  const start = new Date(2026, 11, 14).getTime();
  const events = [
    { id: 'supply', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'on', feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 1).getTime(), order: 2 },
    { id: 'off', feeder: '11a', action: 'OFF', time: new Date(2026, 11, 14, 2).getTime(), order: 3 },
  ];
  const app = loadAppFunctions({}, {
    data: { start, operationalDate: '2026-12-14', events },
    now: () => new Date(2026, 11, 14, 4).getTime(),
  });
  const duplicateOn = app.validateSwitchEvent({
    feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 1, 30).getTime(), source: 'manual',
  }, events);
  assert.equal(duplicateOn.ok, false);
  assert.match(duplicateOn.error, /Impossible switching sequence/);

  const duplicateOff = app.validateSwitchEvent({
    feeder: '11a', action: 'OFF', time: new Date(2026, 11, 14, 3).getTime(), source: 'manual',
  }, events);
  assert.equal(duplicateOff.ok, false);
  assert.match(duplicateOff.error, /recorded OFF twice/);

  const deletion = app.validateEventDeletion('off', [
    ...events,
    { id: 'on-again', feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 3).getTime(), order: 4 },
  ]);
  assert.equal(deletion.ok, false, 'deleting the intervening OFF would create ON followed by ON');
});

test('retroactive 33kV OFF cannot make a later ON an unexplained override', () => {
  const start = new Date(2026, 11, 14).getTime();
  const events = [
    { id: 'supply', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'feeder-on', feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 2).getTime(), order: 2 },
  ];
  const app = loadAppFunctions({}, {
    data: { start, operationalDate: '2026-12-14', events },
    now: () => new Date(2026, 11, 14, 4).getTime(),
  });
  const result = app.validateSwitchEvent({
    feeder: '33', action: 'OFF', time: new Date(2026, 11, 14, 1).getTime(), source: 'manual',
  }, events);
  assert.equal(result.ok, false);
  assert.match(result.error, /later .* ON event .* override/);
});

test('same-timestamp ordering is stable and manual input preserves seconds', () => {
  const app = loadAppFunctions();
  const time = new Date(2026, 11, 14, 1, 2, 3).getTime();
  assert.equal(app.inputDate(time), '2026-12-14T01:02:03');
  const events = [
    { id: 'third', feeder: '11a', action: 'OFF', time, order: 3 },
    { id: 'first', feeder: '33', action: 'ON', time, order: 1 },
    { id: 'second', feeder: '11a', action: 'ON', time, order: 2 },
  ];
  assert.deepEqual([...app.sortedEvents(events).map((e) => e.id)], ['first', 'second', 'third']);
  assert.match(indexHtml, /id="mTime" type="datetime-local" step="1"/);
  assert.match(indexHtml, /id="mOverrideReason"/);
});

test('legacy flat allowances migrate to baseline history', () => {
  const app = loadAppFunctions();
  const migrated = app.normalizeFeederAllowances({ '11a': 7, '11b': 16 });
  assert.equal(migrated.version, 2);
  assert.equal(migrated.current['11a'], 7);
  assert.equal(migrated.history.find((x) => x.feeder === '11a').effectiveAt, 0);
  assert.equal(app.allowanceAt('11a', new Date(2026, 0, 1).getTime(), migrated.history, migrated.current), 7);
});

test('backup validation accepts allowance history and override events', () => {
  const app = loadAppFunctions();
  const backup = structuredClone(sampleBackup);
  backup.version = 2;
  backup.records.feederAllowances = {
    version: 2,
    current: { '11a': 8, '11b': 16, '11c': 5, '11d': 5 },
    history: [
      { id: 'base-11a', feeder: '11a', allowance: 5, effectiveAt: 0, order: 1 },
      { id: 'increase-11a', feeder: '11a', allowance: 8, effectiveAt: 123456, order: 2 },
    ],
  };
  backup.records.operations.events.push({
    id: 'override-event', feeder: '11a', action: 'ON', time: 123457, source: 'manual', order: 99,
    override: true, overrideReason: 'Approved emergency supply', overrideReasons: ['allowance-exhausted'],
  });
  assert.equal(app.validateBackup(backup), true);

  const invalidReason = structuredClone(backup);
  invalidReason.records.operations.events.at(-1).overrideReason = '';
  assert.throws(() => app.validateBackup(invalidReason), /invalid event/);

  const duplicateHistory = structuredClone(backup);
  duplicateHistory.records.feederAllowances.history[1].id = 'base-11a';
  assert.throws(() => app.validateBackup(duplicateHistory), /allowance history contains duplicate/);
});

test('overrides stay in the log and CSV but not in reports', () => {
  const start = new Date(2026, 11, 14).getTime();
  const data = {
    start,
    operationalDate: '2026-12-14',
    events: [{
      id: 'override', feeder: '11a', action: 'ON', time: new Date(2026, 11, 14, 1).getTime(),
      source: 'manual', order: 1, override: true,
      overrideReason: 'Breaker indication confirmed', overrideReasons: ['33kv-off'],
    }],
  };
  const app = loadAppFunctions({ '00': { incomer: 10, fedEnergy: 90, orhoEnergy: 100 } }, {
    data,
    selectedLoadDate: '2026-12-14',
    now: () => new Date(2026, 11, 14, 2).getTime(),
  });
  const report = app.buildDailyReport('2026-12-14');
  assert.doesNotMatch(report, /Overrides/);
  assert.doesNotMatch(report, /Breaker indication confirmed/);
  assert.doesNotMatch(indexHtml, /<h3>Overrides<\/h3>/);
  assert.match(indexHtml, /\['Date and Time','Feeder','Action','Event Source','Override','Override Reason'\]/);
  assert.match(indexHtml, /Override: \$\{feederEscape\(overrideReasonLabels\(e\.overrideReasons\)\)\}/);
});

test('operational day controls and overdue warning are present', () => {
  assert.match(indexHtml, /id="loadDateInput"/);
  assert.match(indexHtml, /id="assignUndatedReadingsBtn"/);
  assert.match(indexHtml, /id="operationalDayWarning"/);
  assert.match(indexHtml, /Rollover overdue/);
  assert.match(indexHtml, /planOperationalDayRollover/);
  assert.match(indexHtml, /buildDailyReport\(dateKey\)/);
});

test('validateBackup rejects markup and invalid numeric readings', () => {
  const app = loadAppFunctions();
  const payload = '"><img src=x onerror=alert(1)>';

  const loadMarkup = structuredClone(sampleBackup);
  loadMarkup.records.load['00'].incomer = payload;
  assert.throws(() => app.validateBackup(loadMarkup), /invalid reading/);

  const consumptionMarkup = structuredClone(sampleBackup);
  consumptionMarkup.records.consumption.previous[0] = payload;
  assert.throws(() => app.validateBackup(consumptionMarkup), /invalid energy reading/);

  const negativeLoad = structuredClone(sampleBackup);
  negativeLoad.records.load['00'].orhoR = -1;
  assert.throws(() => app.validateBackup(negativeLoad), /invalid reading/);

  const textEnergy = structuredClone(sampleBackup);
  textEnergy.records.consumption.present[0] = '12 MWh';
  assert.throws(() => app.validateBackup(textEnergy), /invalid energy reading/);

  const numericStrings = structuredClone(sampleBackup);
  numericStrings.records.load['00'].incomer = '12.5';
  numericStrings.records.consumption.previous[0] = '';
  numericStrings.records.consumption.present[0] = '36.25';
  assert.equal(app.validateBackup(numericStrings), true);
});

test('validateBackup rejects duplicate record IDs', () => {
  const app = loadAppFunctions();

  const duplicateEvent = structuredClone(sampleBackup);
  duplicateEvent.records.operations.events[1].id =
    duplicateEvent.records.operations.events[0].id;
  assert.throws(() => app.validateBackup(duplicateEvent), /duplicate event IDs/);

  const duplicateArchive = structuredClone(sampleBackup);
  duplicateArchive.records.archive.push(structuredClone(duplicateArchive.records.archive[0]));
  assert.throws(() => app.validateBackup(duplicateArchive), /duplicate record IDs/);

  const duplicateOutage = structuredClone(sampleBackup);
  duplicateOutage.records.outages.push(structuredClone(duplicateOutage.records.outages[0]));
  assert.throws(() => app.validateBackup(duplicateOutage), /duplicate record IDs/);

  const duplicateEquipment = structuredClone(sampleBackup);
  duplicateEquipment.records.equipment.push(
    structuredClone(duplicateEquipment.records.equipment[0]),
  );
  assert.throws(() => app.validateBackup(duplicateEquipment), /duplicate record IDs/);

  const blankId = structuredClone(sampleBackup);
  blankId.records.operations.events[0].id = '   ';
  assert.throws(() => app.validateBackup(blankId), /invalid event/);

  const longId = structuredClone(sampleBackup);
  longId.records.archive[0].id = 'x'.repeat(129);
  assert.throws(() => app.validateBackup(longId), /archive section is invalid/);
});

test('validateBackup type-checks restored text while allowing legitimate names', () => {
  const app = loadAppFunctions();

  const legitimateNames = structuredClone(sampleBackup);
  legitimateNames.records.feederNames['11a'] = 'Example North/South feeder (main)';
  legitimateNames.records.topology.incomers[0].name = 'Example Incomer 1 (main)';
  assert.equal(app.validateBackup(legitimateNames), true);

  const invalidIncomerName = structuredClone(sampleBackup);
  invalidIncomerName.records.topology.incomers[0].name = { text: 'Example' };
  assert.throws(() => app.validateBackup(invalidIncomerName), /feeder configuration/);

  const longIncomerName = structuredClone(sampleBackup);
  longIncomerName.records.topology.incomers[0].name = 'x'.repeat(101);
  assert.throws(() => app.validateBackup(longIncomerName), /feeder configuration/);

  const invalidFaultReference = structuredClone(sampleBackup);
  invalidFaultReference.records.outages[0].reference = ['EXAMPLE'];
  assert.throws(() => app.validateBackup(invalidFaultReference), /outage\/fault/);

  const invalidEquipmentInspector = structuredClone(sampleBackup);
  invalidEquipmentInspector.records.equipment[0].inspector = 123;
  assert.throws(() => app.validateBackup(invalidEquipmentInspector), /equipment inspection/);

  const invalidDuration = structuredClone(sampleBackup);
  invalidDuration.records.consumption.durations[0][0] = '"><svg onload=alert(1)>';
  assert.throws(() => app.validateBackup(invalidDuration), /invalid duration/);
});

test('restored markup-like text is escaped in rendering paths', () => {
  const app = loadAppFunctions();
  const payload = 'x"><img src=x onerror=alert(1)>';
  assert.equal(
    app.feederEscape(payload),
    'x&quot;&gt;&lt;img src=x onerror=alert(1)&gt;',
  );
  assert.equal(
    app.feederEscape('</title><svg onload=alert(1)>'),
    '&lt;/title&gt;&lt;svg onload=alert(1)&gt;',
  );

  // Rendering is embedded in the single-file app, so lock down the escaped
  // interpolation points that handle restored IDs, readings, and labels.
  for (const escapedSink of [
    'data-edit="${feederEscape(e.id)}"',
    'data-delete="${feederEscape(e.id)}"',
    'value="${feederEscape(displayValue)}"',
    'aria-label="${feederEscape(c.label)} day ${label}"',
    'aria-label="${feederEscape(c.label)} ${label}"',
    'value="${feederEscape(values[c.col]??\'\')}"',
    '<title>${feederEscape(s.label)}',
  ]) {
    assert.ok(indexHtml.includes(escapedSink), `missing escaped sink: ${escapedSink}`);
  }
  assert.doesNotMatch(indexHtml, /data-(?:edit|delete)="\$\{e\.id\}"/);
  assert.doesNotMatch(indexHtml, /value="\$\{displayValue\}"/);
  assert.doesNotMatch(indexHtml, /<title>\$\{s\.label\}/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});

// Storage protection harness: run the storage guard functions against a
// synthetic localStorage and a minimal fake DOM for the warning banner.
function loadStorageFunctions(initial = {}, { failSetFor = null, confirmResult = false } = {}) {
  const store = new Map(Object.entries(initial));
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      if (failSetFor && failSetFor(key, value)) throw new Error('QuotaExceededError');
      store.set(key, String(value));
    },
    removeItem: (key) => store.delete(key),
  };
  const makeElement = () => ({
    id: '', textContent: '', hidden: false, style: {}, children: [],
    setAttribute() {},
    appendChild(child) { this.children.push(child); return child; },
    prepend(child) { this.children.unshift(child); },
    remove() { this.removed = true; },
  });
  const main = makeElement();
  const findById = (el, id) => {
    if (!el || el.removed) return null;
    if (el.id === id) return el;
    for (const child of el.children) { const hit = findById(child, id); if (hit) return hit; }
    return null;
  };
  const document = {
    querySelector: (sel) => (sel === 'main' ? main : null),
    getElementById: (id) => findById(main, id),
    createElement: () => makeElement(),
  };
  const labelsMatch = indexHtml.match(/const STORAGE_LABELS=(\{[\s\S]*?\n\});/);
  assert.ok(labelsMatch, 'STORAGE_LABELS declaration not found');
  const listeners = {};
  let reloadCount = 0;
  const sandbox = {
    console, localStorage, document,
    showAppConfirm: async () => confirmResult,
    navigator: {},
    crypto: globalThis.crypto,
    TextEncoder, TextDecoder, btoa, atob,
    location: { reload() { reloadCount += 1; } },
    window: { addEventListener: (type, fn) => { listeners[type] = fn; } },
  };
  vm.createContext(sandbox);
  const names = [
    'storageLabel', 'snapshotKnownStorage', 'markStorageStale', 'checkStoredCurrent',
    'handleStorageEvent', 'reloadLatestStorage', 'renderStorageWarning', 'preserveDamagedStorage',
    'readStoredJson', 'rejectStoredShape', 'isPlainObject', 'writeStored', 'removeStored', 'save',
    'clearStorageBlocks', 'discardDamagedStorage', 'archiveSignature', 'readReportArchive', 'writeReportArchive', 'saveReportToArchive',
    'localDateKey', 'isValidDateKey', 'timestampForDateKey', 'addDaysToDateKey', 'formatDateKey', 'operationalDateForData', 'blankLoadData', 'isLoadRowMap', 'normalizeLoadData', 'countLoadReadings', 'isValidMonthKey', 'previousMonthKey', 'daysInMonth', 'monthKeyLabel', 'blankConsumptionSheet', 'normalizeConsumptionSheet', 'blankConsumption', 'loadConsumption', 'switchConsumptionMonth', 'durationSeconds', 'durationText', 'readingValueError', 'formatReadingNumber', 'consumptionInvalidEntries', 'monthlyReportDurationSeconds', 'monthlyReportEnergy', 'monthlyReportValues', 'defaultFeederAllowances', 'normalizeFeederAllowances', 'allowanceAt', 'feederAllowanceDataset', 'isIsolatorNamePair', 'defaultTopology', 'normalizeTopology', 'activeIsolators', 'isIsolatorFeeder', 'legacyIsolatorPairs', 'migrateLegacyIsolatorRecords', 'scheduleBandRange', 'scheduleHoursTotal', 'normalizeScheduleHours', 'normalizeScheduleEntry', 'normalizeDeletedSchedulePeriods', 'defaultScheduleRecord', 'normalizeFeederSchedules', 'repairFeederSchedules', 'defaultScheduleDataset', 'loadFeederSchedules', 'saveFeederSchedules', 'normalizeOffDutyData', 'defaultDiagramSettings', 'validTransformerMva', 'normalizeDiagramSettings', 'canonicalBackupText', 'backupChecksumText', 'backupRecordCounts', 'backupChecksumPayload', 'buildBackup', 'bytesToBase64', 'base64ToBytes', 'backupCrypto', 'deriveBackupKey', 'encryptBackup', 'isEncryptedBackup', 'decryptBackup', 'backupReminderText', 'formatStorageBytes', 'storageProtectionSummary', 'isGeneratedEvent', 'isUsableEventId', 'uniqueEventId', 'repairEventIds', 'normalizeGreetingName', 'validateBackup', 'restoreDatasetPlan', 'restoreByteLength', 'restoreStoragePreflight', 'restoreStorageEstimate', 'restorePreviewText', 'performRestore',
  ];
  const code = [
    `const STORAGE_LABELS=${labelsMatch[1]};`,
    "const ARCHIVE_KEY='bedc_substation_report_archive_v1';",
    "const CONSUMPTION_KEY='bedc_injection_consumption_records_v1';",
    "const LOAD_KEY='bedc_injection_load_records_v1';",
    "const FAULT_KEY='bedc_substation_outage_fault_register_v1';",
    "const EQUIPMENT_KEY='bedc_substation_equipment_inspections_v1';",
    "const ALERT_SETTINGS_KEY='bedc_substation_alert_settings_v1';",
    "const SUBSTATION_SETTINGS_KEY='bedc_substation_identity_v1';",
    "const FEEDER_NAMES_KEY='bedc_substation_feeder_names_v1';",
    "const FEEDER_ALLOWANCES_KEY='bedc_substation_feeder_allowances_v1';",
    "const TOPOLOGY_KEY='bedc_substation_feeder_topology_v1';",
    "const SCHEDULE_KEY='bedc_substation_feeder_schedules_v1';",
    "const OFF_DUTY_KEY='bedc_substation_off_duty_v1';",
    "const DIAGRAM_SETTINGS_KEY='bedc_substation_single_line_diagram_v1';",
    'let offDutyData={version:1,periods:[]}; let offDutyReady=true;',
    "const SCHEDULE_BAND_RANGES={A:[20,24],B:[16,20],C:[12,16],D:[8,12],E:[4,8]};",
    "const SCHEDULE_DEFAULTS={'fed. polytechnic':{band:'B',hours:[1,1,1,1,1,1,0,0,0,1,1,1,1,0,0,0,0,0,1,1,1,1,1,1]},'orhoerha/emonu':{band:'E',hours:[1,1,1,0,0,0,0,1,1,0,0,0,0,1,1,1,0,0,0,0,0,0,0,0]}};",
    'let feederSchedules=null; let scheduleAutomationReady=false;',
    "const LOAD_FIELD_POOL=['incomer','incomer2','orhoR','orhoY','orhoB','orhoEnergy','fedR','fedY','fedB','fedEnergy','out2aR','out2aY','out2aB','out2aEnergy','out2bR','out2bY','out2bB','out2bEnergy','iso1R','iso1Y','iso1B','iso1Energy','iso2R','iso2Y','iso2B','iso2Energy','iso3R','iso3Y','iso3B','iso3Energy','iso4R','iso4Y','iso4B','iso4Energy','legacyIsolatorIncomer1Energy','legacyIsolatorIncomer2Energy'];",
    'let restoreWriteLock=false;',
    'let backupRestoreReloadPending=false;',
    'const BACKUP_VERSION=3;',
    "const APP_VERSION='1.4.6';",
    "const BACKUP_META_KEY='bedc_substation_backup_meta_v1';",
    'const BACKUP_REMINDER_DAYS=7;',
    'let consumptionData;',
    'let __uidCounter=0; const uid=()=>\'restored-event-\'+(++__uidCounter);',
    'let data={start:1,events:[]}; let storageAvailable=true; const KEY=\'bedc_injection_logbook_v1\'; const loadData={version:2,days:{},undated:{}}; const faultRecords=[]; const equipmentRecords=[];',
    "const alertSettings={lowAllowanceMinutes:60,phaseImbalancePercent:20}; const substationName='Example Substation'; const feederNames={};",
    'const LEGACY_ALLOWANCES={\'11a\':5,\'11b\':16}; const SLOT_DEFS=[{id:\'11a\',incomer:1,slot:1,defaultName:\'Orhoerha/Emonu feeder\',defaultAllowance:5},{id:\'11b\',incomer:1,slot:2,defaultName:\'Fed. Polytechnic feeder\',defaultAllowance:16},{id:\'11c\',incomer:2,slot:1,defaultName:\'11kV Feeder 3\',defaultAllowance:5},{id:\'11d\',incomer:2,slot:2,defaultName:\'11kV Feeder 4\',defaultAllowance:5}]; const feederAllowances={}; let feederAllowanceHistory=[]; const topology={incomerCount:1,incomers:[{id:\'inc1\',name:\'11kV Incomer 1\',outgoingCount:2},{id:\'inc2\',name:\'11kV Incomer 2\',outgoingCount:2}],isolators:{count:0}}; const ISOLATOR_DEFS=[{id:\'iso1\',slot:1,defaultName:\'Isolator Feeder 1\',defaultAllowance:24},{id:\'iso2\',slot:2,defaultName:\'Isolator Feeder 2\',defaultAllowance:24},{id:\'iso3\',slot:3,defaultName:\'Isolator Feeder 3\',defaultAllowance:24},{id:\'iso4\',slot:4,defaultName:\'Isolator Feeder 4\',defaultAllowance:24}]; const ISOLATOR_LOAD_MAP={iso1:{R:\'iso1R\',Y:\'iso1Y\',B:\'iso1B\',energy:\'iso1Energy\'},iso2:{R:\'iso2R\',Y:\'iso2Y\',B:\'iso2B\',energy:\'iso2Energy\'},iso3:{R:\'iso3R\',Y:\'iso3Y\',B:\'iso3B\',energy:\'iso3Energy\'},iso4:{R:\'iso4R\',Y:\'iso4Y\',B:\'iso4B\',energy:\'iso4Energy\'}}; const LEGACY_LOAD_MAP={\'11a\':{R:\'orhoR\',Y:\'orhoY\',B:\'orhoB\',energy:\'orhoEnergy\'},\'11b\':{R:\'fedR\',Y:\'fedY\',B:\'fedB\',energy:\'fedEnergy\'},\'11c\':{R:\'out2aR\',Y:\'out2aY\',B:\'out2aB\',energy:\'out2aEnergy\'},\'11d\':{R:\'out2bR\',Y:\'out2bY\',B:\'out2bB\',energy:\'out2bEnergy\'}}; const OPERATIONAL_FEEDER_IDS=[\'11a\',\'11b\',\'11c\',\'11d\',\'iso1\',\'iso2\',\'iso3\',\'iso4\']; const ALL_FEEDER_IDS=[\'33\',...OPERATIONAL_FEEDER_IDS]; const DEFAULT_FEEDER_NAMES={\'33\':\'Abraka 33kV feeder\',\'11a\':\'Orhoerha/Emonu feeder\',\'11b\':\'Fed. Polytechnic feeder\'}; const CONS_COL_IDS=[\'33\',\'11b\',\'11a\',\'11c\',\'11d\',\'iso1\',\'iso2\',\'iso3\',\'iso4\'];',
    'const storageBlocked=new Map();',
    'const storageKnownRaw=new Map();',
    'const storageStale=new Map();',
    'let storageSaveError=null;',
    ...names.map((name) => extractFunction(indexHtml, name)),
    'snapshotKnownStorage();',
    "if(typeof window!=='undefined'&&window.addEventListener)window.addEventListener('storage',handleStorageEvent);",
    'globalThis.__storageState=()=>({blocked:[...storageBlocked.keys()],stale:[...storageStale.keys()],saveError:storageSaveError,restoreLocked:restoreWriteLock,reloadPending:backupRestoreReloadPending,scheduleReady:scheduleAutomationReady,feederSchedules});',
    'globalThis.__setConsumption=(value)=>{consumptionData=value;};',
    'globalThis.__setOffDuty=(value)=>{offDutyData=value;};',
  ].join('\n');
  vm.runInContext(code, sandbox, { filename: 'extracted-storage-functions.js' });
  return {
    sandbox, store, main, listeners, reloads: () => reloadCount,
    state: () => { const st = sandbox.__storageState(); return { blocked: [...st.blocked], stale: [...st.stale], saveError: st.saveError, restoreLocked: st.restoreLocked, reloadPending: st.reloadPending, scheduleReady: st.scheduleReady, feederSchedules: st.feederSchedules }; },
  };
}

const OPS_KEY = 'bedc_injection_logbook_v1';

test('corrupt JSON is preserved in a recovery copy and blocked from overwrite', () => {
  const { sandbox, store, main, state } = loadStorageFunctions({ [OPS_KEY]: '{broken json' });
  const stored = sandbox.readStoredJson(OPS_KEY);
  assert.equal(stored.ok, false);
  assert.equal(store.get(`${OPS_KEY}__recovery`), '{broken json');
  assert.deepEqual(state().blocked, [OPS_KEY]);
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 1, events: [] }), false);
  assert.equal(store.get(OPS_KEY), '{broken json', 'damaged original must not be overwritten');
  const bannerText = main.children[0].children[0].textContent;
  assert.match(bannerText, /feeder operations/);
  assert.match(bannerText, /recovery copy/);
  assert.match(bannerText, /restore a known-good backup/);
});

test('wrong-shape stored data is preserved and blocked', () => {
  const key = 'bedc_substation_outage_fault_register_v1';
  const { sandbox, store, state } = loadStorageFunctions({ [key]: '{"not":"an array"}' });
  const stored = sandbox.readStoredJson(key);
  assert.equal(stored.ok, true);
  sandbox.rejectStoredShape(key, stored.raw);
  assert.equal(store.get(`${key}__recovery`), '{"not":"an array"}');
  assert.deepEqual(state().blocked, [key]);
  assert.equal(sandbox.writeStored(key, []), false);
  assert.equal(store.get(key), '{"not":"an array"}');
});

test('an existing different recovery copy is never overwritten', () => {
  const { sandbox, store } = loadStorageFunctions({
    [OPS_KEY]: '{newer damage',
    [`${OPS_KEY}__recovery`]: '{older damage',
  });
  sandbox.readStoredJson(OPS_KEY);
  assert.equal(store.get(`${OPS_KEY}__recovery`), '{older damage');
  const recoveryValues = [...store.entries()]
    .filter(([key]) => key.startsWith(`${OPS_KEY}__recovery`))
    .map(([, value]) => value);
  assert.ok(recoveryValues.includes('{newer damage'), 'new damaged value kept under another recovery key');
});

test('archive cleanup write failure still returns the parsed archive', () => {
  const archiveKey = 'bedc_substation_report_archive_v1';
  const item = { id: 'r1', type: 'daily', title: 'Example report', body: 'Example body' };
  const { sandbox, state } = loadStorageFunctions(
    { [archiveKey]: JSON.stringify([item, { ...item, id: 'r2' }]) },
    { failSetFor: (key) => key === archiveKey },
  );
  const archive = sandbox.readReportArchive();
  assert.equal(archive.length, 1, 'duplicate removed in memory, archive not hidden');
  assert.equal(archive[0].title, 'Example report');
  assert.match(state().saveError, /could not be saved/);
});

test('save failure is reported in the persistent warning', () => {
  const { sandbox, main, state } = loadStorageFunctions({}, { failSetFor: () => true });
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 1, events: [] }), false);
  assert.match(state().saveError, /could not be saved/);
  assert.match(state().saveError, /Export a backup/);
  assert.match(main.children[0].children[0].textContent, /could not be saved/);
});

test('valid stored data loads and saves normally', () => {
  const { sandbox, store, state } = loadStorageFunctions({ [OPS_KEY]: '{"start":1,"events":[]}' });
  const stored = sandbox.readStoredJson(OPS_KEY);
  assert.equal(stored.ok, true);
  assert.equal(stored.value.start, 1);
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 2, events: [] }), true);
  assert.equal(JSON.parse(store.get(OPS_KEY)).start, 2);
  assert.deepEqual(state().blocked, []);
  assert.equal(state().saveError, null);
});

test('clearing blocks after a restore allows saving again', () => {
  const { sandbox, store, state } = loadStorageFunctions({ [OPS_KEY]: '{broken' });
  sandbox.readStoredJson(OPS_KEY);
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 1, events: [] }), false);
  sandbox.clearStorageBlocks();
  assert.deepEqual(state().blocked, []);
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 1, events: [] }), true);
  assert.equal(JSON.parse(store.get(OPS_KEY)).start, 1);
  assert.equal(store.get(`${OPS_KEY}__recovery`), '{broken', 'recovery copy retained');
});


const CONSUMPTION_KEY = 'bedc_injection_consumption_records_v1';
const plain = (value) => JSON.parse(JSON.stringify(value));
const blankSheetShape = {
  durations: Array.from({ length: 31 }, () => Array(9).fill('')),
  previous: Array(9).fill(''),
  present: Array(9).fill(''),
};
const blankShapeFor = (sandbox) => ({
  monthKey: sandbox.previousMonthKey(),
  months: {},
  ...structuredClone(blankSheetShape),
});

test('missing consumption data starts blank with no sample values', () => {
  const { sandbox } = loadStorageFunctions();
  assert.deepEqual(plain(sandbox.loadConsumption()), blankShapeFor(sandbox));
  assert.doesNotMatch(indexHtml, /SAMPLE_CONSUMPTION|cloneSample/);
  assert.doesNotMatch(indexHtml, /previous:\[96,54,42\]/);
});

test('clearing consumption uses a fresh blank record', () => {
  const { sandbox } = loadStorageFunctions();
  const first = sandbox.blankConsumption();
  first.durations[0][0] = '1:00';
  first.previous[0] = 10;
  assert.deepEqual(plain(sandbox.blankConsumption()), blankShapeFor(sandbox));
  assert.match(indexHtml, /clearConsumptionBtn'\)\.onclick=async\(\)=>\{const monthKey=consumptionData\.monthKey;[\s\S]*?consumptionData=blankConsumption\(monthKey\)/);
});

test('existing stored consumption values are preserved exactly', () => {
  const existing = {
    durations: Array.from({ length: 31 }, () => ['11:00:00', '0:00:00', '0:00:00']),
    previous: [96, 54, 42],
    present: [130, 68, 63],
  };
  const raw = JSON.stringify(existing);
  const { sandbox, store } = loadStorageFunctions({ [CONSUMPTION_KEY]: raw });
  const loaded = plain(sandbox.loadConsumption());
  assert.deepEqual(loaded.durations[0], ['11:00:00', '0:00:00', '0:00:00', '', '', '', '', '', '']);
  assert.deepEqual(loaded.previous, [96, 54, 42, '', '', '', '', '', '']);
  assert.deepEqual(loaded.present, [130, 68, 63, '', '', '', '', '', '']);
  assert.equal(store.get(CONSUMPTION_KEY), raw, 'loading must not rewrite stored values');
});

test('damaged consumption starts blank while recovery protection remains', () => {
  for (const raw of ['{broken json', '{"unexpected":true}']) {
    const { sandbox, store, state } = loadStorageFunctions({ [CONSUMPTION_KEY]: raw });
    assert.deepEqual(plain(sandbox.loadConsumption()), blankShapeFor(sandbox));
    assert.equal(store.get(`${CONSUMPTION_KEY}__recovery`), raw);
    assert.deepEqual(state().blocked, [CONSUMPTION_KEY]);
    assert.equal(sandbox.writeStored(CONSUMPTION_KEY, sandbox.blankConsumption()), false);
    assert.equal(store.get(CONSUMPTION_KEY), raw);
  }
});

test('blank consumption produces blank monthly values and a valid blank backup section', () => {
  const { sandbox } = loadStorageFunctions();
  const blank = sandbox.blankConsumption();
  sandbox.__setConsumption(blank);
  const monthly = plain(sandbox.monthlyReportValues(0));
  assert.equal(monthly.total, '0:00:00');
  assert.equal(monthly.average, '0:00:00', 'average divides by calendar days, including blank days');
  assert.equal(monthly.previous, '');
  assert.equal(monthly.present, '');
  assert.equal(monthly.consumption, '');
  assert.deepEqual(monthly.invalidEntries, []);
  assert.equal(monthly.days, sandbox.daysInMonth(blank.monthKey));
  assert.equal(sandbox.monthlyReportEnergy(monthly.previous), 'Nil');
  assert.equal(sandbox.monthlyReportEnergy(monthly.consumption), 'Nil');

  const backup = plain(sandbox.buildBackup());
  assert.deepEqual(backup.records.consumption, blankShapeFor(sandbox));

  const restored = structuredClone(sampleBackup);
  restored.records.consumption = plain(blank);
  assert.equal(loadAppFunctions().validateBackup(restored), true);
});


test('estimates interpolate only past in-service hours and stay bounded', () => {
  const app = loadAppFunctions();
  const rows = Array.from({ length: 24 }, () => ({}));
  rows[0].orhoR = '10';
  rows[4].orhoR = '50';
  rows[0].fedR = '100';
  rows[4].fedR = '0';
  // Hour 2 is an outage hour; hours after 4 would need extrapolation.
  const plans = app.planMissingReadings(rows, ['orhoR', 'fedR'], 0, 23,
    (index) => index !== 2 && index <= 10);
  assert.deepEqual(plain(plans), [
    { index: 1, field: 'orhoR', value: 20 },
    { index: 3, field: 'orhoR', value: 40 },
    { index: 1, field: 'fedR', value: 75 },
    { index: 3, field: 'fedR', value: 25 },
  ]);
  assert.doesNotMatch(indexHtml, /estimate-mark|marked with an asterisk/);
  assert.match(indexHtml, /loadSlotTimestamp\(index,selectedLoadDate\)<=now\(\)&&loadSlotInServiceAtReadingTime/);
});

test('missing-reading generation uses supply state at the exact reading time', () => {
  const dateKey = '2026-12-16';
  const at = (hour, minute = 0) => new Date(2026, 11, 16, hour, minute).getTime();
  const fields = ['incomer', 'fedR', 'fedY', 'fedB', 'fedEnergy'];
  const event = (id, feeder, action, hour, minute, order) => ({
    id, feeder, action, time: at(hour, minute), order,
  });
  const app = loadAppFunctions({}, {
    selectedLoadDate: dateKey,
    data: {
      start: at(0),
      operationalDate: dateKey,
      events: [
        event('incomer-on', '33', 'ON', 0, 0, 1),
        event('feeder-on', '11b', 'ON', 0, 0, 2),
        event('incomer-off-before-02', '33', 'OFF', 1, 20, 3),
        event('incomer-on-before-02', '33', 'ON', 1, 50, 4),
        event('feeder-off-before-05', '11b', 'OFF', 4, 20, 5),
        event('feeder-on-before-05', '11b', 'ON', 4, 50, 6),
      ],
    },
  });
  const rows = Array.from({ length: 24 }, () => ({}));
  rows[0] = { incomer: '206', fedR: '1.5', fedY: '1.6', fedB: '1.6', fedEnergy: '100' };
  rows[5] = { incomer: '206', fedR: '3.1', fedY: '2.7', fedB: '2.4', fedEnergy: '100' };

  for (const index of [1, 4]) {
    for (const field of fields) {
      assert.equal(app.loadSlotInServiceAtReadingTime(index, field, dateKey), true,
        `${field} is in service at the exact ${index + 1}:00 reading time`);
    }
  }

  const plans = app.planMissingReadings(rows, fields, 0, 5, (index, field) =>
    app.loadSlotTimestamp(index, dateKey) <= at(6) &&
    app.loadSlotInServiceAtReadingTime(index, field, dateKey));
  assert.equal(plans.length, 20, 'four missing rows across five fields generate in one run');
  assert.deepEqual([...new Set(plans.map((plan) => plan.index))].sort(), [1, 2, 3, 4]);
  for (const field of fields) {
    assert.equal(plans.filter((plan) => plan.field === field).length, 4);
  }
  assert.equal(plans.find((plan) => plan.index === 1 && plan.field === 'fedR').value, 1.82);
  assert.equal(plans.find((plan) => plan.index === 4 && plan.field === 'fedR').value, 2.78);
  assert.equal(plans.find((plan) => plan.index === 1 && plan.field === 'incomer').value, 206);

  const futurePlans = app.planMissingReadings(rows, fields, 0, 5, (index, field) =>
    app.loadSlotTimestamp(index, dateKey) <= at(5, 30) &&
    app.loadSlotInServiceAtReadingTime(index, field, dateKey));
  assert.equal(futurePlans.length, 0, 'a future reference reading is not used for interpolation');

  const exactStatePlans = (events) => {
    const stateApp = loadAppFunctions({}, {
      selectedLoadDate: dateKey,
      data: { start: at(0), operationalDate: dateKey, events },
    });
    const stateRows = Array.from({ length: 24 }, () => ({}));
    stateRows[0] = { incomer: '100', fedR: '10', fedY: '10', fedB: '10', fedEnergy: '50' };
    stateRows[3] = { incomer: '103', fedR: '13', fedY: '13', fedB: '13', fedEnergy: '53' };
    return {
      app: stateApp,
      plans: stateApp.planMissingReadings(stateRows, fields, 0, 3, (index, field) =>
        stateApp.loadSlotTimestamp(index, dateKey) <= at(4) &&
        stateApp.loadSlotInServiceAtReadingTime(index, field, dateKey)),
    };
  };

  const trip = exactStatePlans([
    event('trip-incomer-on', '33', 'ON', 0, 0, 1),
    event('trip-feeder-on', '11b', 'ON', 0, 0, 2),
    event('trip-incomer-off', '33', 'OFF', 1, 30, 3),
    event('trip-incomer-restored', '33', 'ON', 2, 30, 4),
  ]);
  assert.equal(trip.app.loadSlotFeederStatus(1, '11b', dateKey).text, 'Trip');
  assert.equal(trip.app.loadSlotInServiceAtReadingTime(1, 'incomer', dateKey), false);
  assert.deepEqual([...new Set(trip.plans.map((plan) => plan.index))], [2],
    'Trip at the exact reading time is skipped for incomer and feeder fields');

  const open = exactStatePlans([
    event('open-incomer-on', '33', 'ON', 0, 0, 1),
    event('open-feeder-on', '11b', 'ON', 0, 0, 2),
    event('open-feeder-off', '11b', 'OFF', 1, 30, 3),
    event('open-feeder-restored', '11b', 'ON', 2, 30, 4),
  ]);
  assert.equal(open.app.loadSlotFeederStatus(1, '11b', dateKey).text, 'Open');
  assert.equal(open.app.loadSlotInServiceAtReadingTime(1, 'incomer', dateKey), true);
  assert.equal(open.app.loadSlotInServiceAtReadingTime(1, 'fedEnergy', dateKey), false);
  assert.equal(open.plans.filter((plan) => plan.index === 1).length, 1,
    'Open skips feeder current and energy but not the incomer energy field');
  assert.equal(open.plans.find((plan) => plan.index === 1).field, 'incomer');
  assert.equal(open.plans.filter((plan) => plan.index === 2).length, 5);
});

test('daily report counts current restored before the exact reading time', () => {
  const dateKey = '2026-12-23';
  const at = (hour, minute = 0) => new Date(2026, 11, 23, hour, minute).getTime();
  const loadData = { version: 2, days: { [dateKey]: {
    '21': { orhoR: '10.0', orhoY: '10.0', orhoB: '8.4', orhoEnergy: '113' },
    '22': { orhoR: '9.3', orhoY: '9.4', orhoB: '8.2', orhoEnergy: '113' },
  } }, undated: {} };
  const app = loadAppFunctions(loadData, {
    selectedLoadDate: dateKey,
    now: () => new Date(2026, 11, 24, 0, 39).getTime(),
    data: {
      start: at(0),
      operationalDate: dateKey,
      events: [
        { id: 'supply-on', feeder: '33', action: 'ON', time: at(20), order: 1 },
        { id: 'orho-on', feeder: '11a', action: 'ON', time: at(20), order: 2 },
        { id: 'supply-trip', feeder: '33', action: 'OFF', time: at(21, 20), order: 3 },
        { id: 'supply-return', feeder: '33', action: 'ON', time: at(21, 50), order: 4 },
        { id: 'orho-restore', feeder: '11a', action: 'ON', time: at(21, 50), order: 5 },
      ],
    },
  });
  assert.equal(app.effectiveLoadValues(21, dateKey).orhoR, '10.0',
    'OFF and restoration inside the preceding hour do not remove the 22:00 reading');
  const summary = app.feederLoadSummary('Orhoerha/Emonu', ['orhoR', 'orhoY', 'orhoB'], 'orhoEnergy', 161 * 60000, dateKey);
  assert.match(summary, /Max Load @22:00hrs = 10A/);
  assert.match(summary, /Total Load = 19\.4A/);
  assert.match(summary, /Megawatts = 0\.3MW/);

  const exactOff = loadAppFunctions(loadData, {
    selectedLoadDate: dateKey,
    now: () => new Date(2026, 11, 24, 0, 39).getTime(),
    data: {
      start: at(0),
      operationalDate: dateKey,
      events: [
        { id: 'supply-on', feeder: '33', action: 'ON', time: at(20), order: 1 },
        { id: 'orho-on', feeder: '11a', action: 'ON', time: at(20), order: 2 },
        { id: 'orho-off-exact', feeder: '11a', action: 'OFF', time: at(22), order: 3 },
        { id: 'orho-on-again', feeder: '11a', action: 'ON', time: at(22, 30), order: 4 },
      ],
    },
  });
  assert.equal(exactOff.effectiveLoadValues(21, dateKey).orhoR, undefined,
    'Open at the exact 22:00 reading time still excludes the stored current');
  assert.equal(exactOff.effectiveLoadValues(22, dateKey).orhoR, '9.3');
});

test('manual feeder switching requires confirmation but override uses one box', async () => {
  const dateKey = '2026-12-24';
  const at = (hour, minute = 0) => new Date(2026, 11, 24, hour, minute).getTime();
  const makeApp = (events, currentTime) => {
    const app = loadAppFunctions({}, {
      selectedLoadDate: dateKey,
      now: () => currentTime.value,
      data: { start: at(0), operationalDate: dateKey, events },
    });
    app.save = () => {};
    app.render = () => {};
    app.showAppAlert = async () => {};
    app.playedBreakerSounds = [];
    app.playBreakerSound = (action) => { app.playedBreakerSounds.push(action); return Promise.resolve(true); };
    return app;
  };

  const cancelTime = { value: at(10) };
  const cancelled = makeApp([
    { id: 'supply-on', feeder: '33', action: 'ON', time: at(9), order: 1 },
  ], cancelTime);
  let confirmOptions = null;
  cancelled.showAppConfirm = async (message, options) => { confirmOptions = { message, options }; return false; };
  await cancelled.switchFeeder('11b', 'ON');
  assert.equal(confirmOptions.options.title, 'Switch Fed. Polytechnic feeder ON?');
  assert.equal(confirmOptions.options.confirmLabel, 'Switch ON');
  assert.equal(cancelled.data.events.length, 1, 'cancelling records no manual operation');
  assert.deepEqual(cancelled.playedBreakerSounds, [], 'cancelling plays no breaker sound');

  const confirmTime = { value: at(10) };
  const confirmed = makeApp([
    { id: 'supply-on', feeder: '33', action: 'ON', time: at(9), order: 1 },
    { id: 'fed-on', feeder: '11b', action: 'ON', time: at(9, 5), order: 2 },
  ], confirmTime);
  confirmed.showAppConfirm = async () => { confirmTime.value = at(10, 2); return true; };
  await confirmed.switchFeeder('11b', 'OFF');
  const manualOff = confirmed.data.events.find((event) => event.feeder === '11b' && event.action === 'OFF');
  assert.equal(manualOff.time, at(10, 2), 'manual operation uses confirmation time');
  assert.equal(manualOff.source, 'control');
  assert.deepEqual(confirmed.playedBreakerSounds, ['OFF']);

  const overrideTime = { value: at(11) };
  const override = makeApp([], overrideTime);
  let normalConfirmCalls = 0;
  let promptOptions = null;
  override.showAppConfirm = async () => { normalConfirmCalls += 1; return true; };
  override.showAppPrompt = async (message, options) => {
    promptOptions = { message, options };
    overrideTime.value = at(11, 1);
    return 'Emergency supply required';
  };
  await override.switchFeeder('11b', 'ON');
  assert.equal(normalConfirmCalls, 0, 'override reason box is the only confirmation');
  assert.equal(promptOptions.options.title, 'Confirm override ON for Fed. Polytechnic feeder?');
  const overrideEvent = override.data.events.find((event) => event.feeder === '11b' && event.action === 'ON');
  assert.equal(overrideEvent.time, at(11, 1));
  assert.equal(overrideEvent.override, true);
  assert.equal(overrideEvent.overrideReason, 'Emergency supply required');
  assert.deepEqual(override.playedBreakerSounds, ['ON']);
});

test('reading validation rejects negative, invalid and excessive values', () => {
  const app = loadAppFunctions();
  assert.equal(app.readingValueError(''), '');
  assert.equal(app.readingValueError('0'), '');
  assert.equal(app.readingValueError('12.5'), '');
  assert.match(app.readingValueError('-1'), /valid number/);
  assert.match(app.readingValueError('12 MWh'), /valid number/);
  assert.match(app.readingValueError('1000000000001'), /valid number/);
  assert.equal(app.formatReadingNumber(0.30000000000004), '0.3');
  assert.equal(app.formatReadingNumber(-0.0001), '0');
  assert.match(indexHtml, /The invalid value was not saved/);
});

test('retroactive trip removes stored currents from effective values only', () => {
  const start = new Date(2026, 11, 14).getTime();
  const data = { start, operationalDate: '2026-12-14', events: [
    { id: 'a', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'b', feeder: '11a', action: 'ON', time: start, order: 2 },
    { id: 'c', feeder: '33', action: 'OFF', time: new Date(2026, 11, 14, 2, 30).getTime(), order: 3 },
  ] };
  const loadData = { version: 2, days: { '2026-12-14': {
    '01': { orhoR: 60, orhoY: 50, orhoB: 40, orhoEnergy: 100 },
    '02': { orhoR: 70, orhoY: 60, orhoB: 50, orhoEnergy: 101 },
  } }, undated: {} };
  const app = loadAppFunctions(loadData, { data, selectedLoadDate: '2026-12-14' });
  assert.equal(app.effectiveLoadValues(1, '2026-12-14').orhoR, 60);
  const outage = app.effectiveLoadValues(2, '2026-12-14');
  assert.equal(outage.orhoR, undefined, 'current during the trip hour is not effective');
  assert.equal(outage.orhoEnergy, 101, 'cumulative energy remains effective');
  assert.equal(loadData.days['2026-12-14']['02'].orhoR, 70, 'stored reading is preserved');
});

test('imbalance uses one formula in stats and alerts, including a zero phase', () => {
  const start = new Date(2026, 0, 1).getTime();
  const data = { start, operationalDate: '2026-01-01', events: [
    { id: 'a', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'b', feeder: '11a', action: 'ON', time: start, order: 2 },
  ] };
  const app = loadAppFunctions(
    { '00': { orhoR: 60, orhoY: 30, orhoB: 0 } },
    { data, now: () => new Date(2026, 0, 2).getTime() },
  );
  // (60 - 0) / 30 * 100 = 200%.
  assert.equal(app.phaseImbalance([60, 30, 0]), 200);
  const stats = app.imbalanceStats(['orhoR', 'orhoY', 'orhoB']);
  assert.equal(stats.max.pct, 200);
  assert.equal(stats.count, 1);
  assert.equal(app.phaseImbalance([0, 0, 0]), null);
  assert.equal(app.phaseImbalance([60, -1, 30]), null);
});

test('actual zero energy and load are shown as zero, not Nil', () => {
  const start = new Date(2026, 0, 1).getTime();
  const data = { start, operationalDate: '2026-01-01', events: [
    { id: 'a', feeder: '33', action: 'ON', time: start, order: 1 },
    { id: 'b', feeder: '11a', action: 'ON', time: start, order: 2 },
  ] };
  const app = loadAppFunctions(
    { '00': { orhoR: 0, orhoY: 0, orhoB: 0, orhoEnergy: 0 } },
    { data },
  );
  const summary = app.feederLoadSummary('Example', ['orhoR', 'orhoY', 'orhoB'], 'orhoEnergy', 0);
  assert.match(summary, /Energy = 0MWh/);
  assert.match(summary, /Max Load @01:00hrs = 0A/);
  assert.match(summary, /Total Load = 0A/);
  assert.match(summary, /Megawatts = 0\.0MW/);
});

test('monthly sheet uses selected month, actual days and calendar average', () => {
  const { sandbox } = loadStorageFunctions();
  assert.equal(sandbox.daysInMonth('2026-02'), 28);
  assert.equal(sandbox.daysInMonth('2024-02'), 29);
  assert.equal(sandbox.monthKeyLabel('2026-02'), 'February 2026');
  const data = sandbox.blankConsumption('2026-02');
  data.durations[0][0] = '24:00';
  data.durations[1][0] = '25:00';
  data.durations[27][0] = '4:00';
  data.durations[28][0] = '24:00'; // 1 March slot in storage; must not count for February
  data.previous[0] = 10;
  data.present[0] = 10;
  sandbox.__setConsumption(data);
  const values = plain(sandbox.monthlyReportValues(0));
  assert.equal(values.days, 28);
  assert.equal(values.total, '28:00:00');
  assert.equal(values.average, '1:00:00', '28 hours divided by 28 calendar days');
  assert.deepEqual(values.invalidEntries, [{ day: 2, value: '25:00' }]);
  assert.equal(values.consumption, '0');
  assert.equal(sandbox.monthlyReportEnergy(values.consumption), '0');
  assert.equal(sandbox.monthlyReportDurationSeconds(values.averageSeconds), '1hrs 00mins');
});

test('monthly report totals above 24 hours and dynamic bottom rows stay aligned', () => {
  const elements = new Map();
  const elementFor = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, value: '', textContent: '', innerHTML: '',
        classList: { add() {}, remove() {} },
      });
    }
    return elements.get(id);
  };
  const cols = [
    { id: '33', label: 'Abraka 33kV Feeder Availability', col: 0 },
    { id: '11b', label: 'Fed. Polytechnic feeder Availability', col: 1 },
    { id: '11a', label: 'Orhoerha/Emonu feeder Availability', col: 2 },
  ];
  const sandbox = {
    console,
    consumptionData: null,
    document: { querySelectorAll: () => [] },
    $: elementFor,
    activeConsumptionCols: () => cols,
    feederName: (id) => cols.find((c) => c.id === id).label.replace(/ Availability$/, ''),
    substationShortName: () => 'Orogun ISS',
    saveConsumption: () => true,
    autoFitConsumptionColumns: () => {},
    reportQualityWarnings: () => [],
    renderReportQuality: () => {},
    isIsolatorOutgoing: () => false,
    isIsolatorFeeder: () => false,
  };
  vm.createContext(sandbox);
  vm.runInContext([
    'isValidMonthKey', 'previousMonthKey', 'daysInMonth', 'monthKeyLabel',
    'durationSeconds', 'normalizeDurationEntry', 'durationText', 'feederEscape',
    'readingValueError', 'formatReadingNumber', 'consumptionInvalidEntries',
    'renderConsumption', 'updateConsumptionCalcs', 'monthlyReportDurationSeconds',
    'monthlyReportEnergy', 'monthlyReportValues', 'renderMonthlyReport',
  ].map((name) => extractFunction(indexHtml, name)).join('\n'), sandbox, {
    filename: 'extracted-monthly-report-functions.js',
  });

  const blankData = (monthKey) => ({
    monthKey,
    months: {},
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: ['', '', '', '', ''],
    present: ['', '', '', '', ''],
  });

  const december = blankData('2026-12');
  for (let day = 0; day < 7; day += 1) december.durations[day][0] = '24:00';
  december.durations[7][0] = '18:30';
  for (let day = 0; day < 4; day += 1) december.durations[day][1] = '24:00';
  december.durations[4][1] = '9:23';
  december.durations[0][2] = '23:08';
  december.previous = [100, 90, 80, '', ''];
  december.present = [130.5, 111, 95, '', ''];
  sandbox.consumptionData = december;
  sandbox.renderConsumption();
  sandbox.renderMonthlyReport();

  assert.equal(elementFor('consCalc0_0').textContent, '186:30:00');
  assert.equal(elementFor('consCalc0_1').textContent, '105:23:00');
  assert.equal(elementFor('consCalc0_2').textContent, '23:08:00');
  assert.equal(elementFor('consCalc1_0').textContent, '6:00:58');
  assert.equal(elementFor('consCalc1_1').textContent, '3:23:58');
  assert.equal(elementFor('consCalc2_0').textContent, '30.5');
  assert.equal(elementFor('consCalc2_1').textContent, '21');
  assert.equal(elementFor('consCalc2_2').textContent, '15');

  const report = elementFor('monthlyReportContent').textContent;
  assert.match(report, /\*ABRAKA 33KV FEEDER\*\nTotal Availability = 186hrs 30mins\nAvg\. Availability = 6hrs 01mins\n\*Incomer Energy\*\nPrevious = 100MWh\nPresent = 130\.5MWh\n\*Consumption\* = 30\.5MWh/);
  assert.match(report, /\*FED\. POLYTECHNIC FEEDER\*\nTotal Availability = 105hrs 23mins\nAvg\. Availability = 3hrs 24mins\n\*Energy\*\nPrevious = 90MWh\nPresent = 111MWh\n\*Consumption\* = 21MWh/);
  assert.match(report, /\*ORHOERHA\/EMONU FEEDER\*\nTotal Availability = 23hrs 08mins\nAvg\. Availability = 0hrs 45mins\n\*Energy\*\nPrevious = 80MWh\nPresent = 95MWh\n\*Consumption\* = 15MWh/);
  assert.doesNotMatch(report, /Total Availability = Nil/);

  for (const [monthKey, days] of [
    ['2026-02', 28], ['2024-02', 29], ['2026-04', 30], ['2026-12', 31],
  ]) {
    const data = blankData(monthKey);
    for (let day = 0; day < days; day += 1) data.durations[day][0] = '2:00';
    if (days < 31) data.durations[days][0] = '24:00';
    data.previous[0] = 10;
    data.present[0] = 25;
    sandbox.consumptionData = data;
    elements.clear();
    sandbox.renderConsumption();

    const rows = elementFor('consumptionRows').innerHTML;
    assert.match(rows, new RegExp(`<th class="rownum">${days + 2}</th><th class="col-a">Total Availability \\(Hrs\\)</th><td class="calc-cell data-cell" id="consCalc0_0">`));
    assert.match(rows, new RegExp(`<th class="rownum">${days + 3}</th><th class="col-a">Average Availability \\(Hrs\\)</th><td class="calc-cell data-cell" id="consCalc1_0">`));
    assert.match(rows, new RegExp(`<th class="rownum">${days + 4}</th><th class="col-a">Previous \\(MWh\\)</th><td class="energy-cell data-cell"><input[^>]*data-energy-row="0" data-energy-col="0" value="10">`));
    assert.match(rows, new RegExp(`<th class="rownum">${days + 5}</th><th class="col-a">Present \\(MWh\\)</th><td class="energy-cell data-cell"><input[^>]*data-energy-row="1" data-energy-col="0" value="25">`));
    assert.match(rows, new RegExp(`<th class="rownum">${days + 6}</th><th class="col-a">Consumption \\(MWh\\)</th><td class="calc-cell data-cell" id="consCalc2_0">`));
    assert.equal(elementFor('consCalc0_0').textContent, `${days * 2}:00:00`);
    assert.equal(elementFor('consCalc1_0').textContent, '2:00:00');
    assert.equal(elementFor('consCalc2_0').textContent, '15');

    const values = sandbox.monthlyReportValues(0);
    assert.equal(values.days, days);
    assert.equal(values.totalSeconds, days * 2 * 3600);
    assert.equal(values.averageSeconds, 2 * 3600);
    assert.equal(sandbox.monthlyReportDurationSeconds(values.totalSeconds), `${days * 2}hrs 00mins`);
    assert.equal(sandbox.monthlyReportDurationSeconds(values.averageSeconds), '2hrs 00mins');
    assert.equal(values.previous, 10);
    assert.equal(values.present, 25);
    assert.equal(values.consumption, '15');
  }

  const zeroAndInvalid = blankData('2026-12');
  sandbox.consumptionData = zeroAndInvalid;
  let values = sandbox.monthlyReportValues(0);
  assert.equal(values.totalSeconds, 0);
  assert.equal(sandbox.monthlyReportDurationSeconds(values.totalSeconds), '0hrs 00mins');
  assert.equal(sandbox.monthlyReportDurationSeconds(values.averageSeconds), '0hrs 00mins');
  assert.equal(sandbox.monthlyReportEnergy(values.previous), 'Nil');
  assert.equal(sandbox.monthlyReportEnergy(0), '0');

  zeroAndInvalid.durations[0][0] = '1:00';
  zeroAndInvalid.durations[1][0] = '25:00';
  values = sandbox.monthlyReportValues(0);
  assert.equal(values.totalSeconds, 3600, 'invalid daily duration is excluded');
  assert.deepEqual(plain(values.invalidEntries), [{ day: 2, value: '25:00' }]);
  assert.equal(sandbox.durationSeconds('25:00'), null, 'daily duration limit remains 24:00');
  for (const invalid of [null, undefined, '', '186:30:00', -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(sandbox.monthlyReportDurationSeconds(invalid), 'Nil');
  }
});

test('switching consumption month preserves each month sheet', () => {
  const { sandbox } = loadStorageFunctions();
  const data = sandbox.blankConsumption('2026-01');
  data.durations[0][0] = '10:00';
  sandbox.__setConsumption(data);
  assert.equal(sandbox.switchConsumptionMonth('2026-02'), true);
  assert.equal(data.monthKey, '2026-02');
  assert.equal(data.durations[0][0], '');
  data.durations[0][0] = '8:00';
  assert.equal(sandbox.switchConsumptionMonth('2026-01'), true);
  assert.equal(data.durations[0][0], '10:00');
  assert.equal(data.months['2026-02'].durations[0][0], '8:00');
  assert.equal(sandbox.switchConsumptionMonth('2026-13'), false);
});

test('backup validation rejects over-24h durations and invalid month data', () => {
  const app = loadAppFunctions();
  const over = structuredClone(sampleBackup);
  over.records.consumption.durations[0][0] = '24:01';
  assert.throws(() => app.validateBackup(over), /must not exceed 24:00/);
  const badMonth = structuredClone(sampleBackup);
  badMonth.records.consumption.monthKey = '2026-13';
  assert.throws(() => app.validateBackup(badMonth), /month is invalid/);
  const withMonths = structuredClone(sampleBackup);
  withMonths.records.consumption.monthKey = '2026-01';
  withMonths.records.consumption.months = {
    '2025-12': structuredClone(sampleBackup.records.consumption),
  };
  assert.equal(app.validateBackup(withMonths), true);
  const badFault = structuredClone(sampleBackup);
  badFault.records.outages[0].restoredAt = badFault.records.outages[0].startAt - 1;
  assert.throws(() => app.validateBackup(badFault), /outage\/fault/);
  const badDue = structuredClone(sampleBackup);
  badDue.records.equipment[0].nextDue = '2026-02-31';
  assert.throws(() => app.validateBackup(badDue), /equipment inspection/);
});

test('fault and equipment future dates are rejected and due dates are local', () => {
  const app = loadAppFunctions();
  assert.equal(app.faultDuration(Date.now() + 3600000, null), 'Invalid date');
  assert.match(indexHtml, /Outage start time cannot be in the future/);
  assert.match(indexHtml, /Restoration time cannot be in the future/);
  assert.match(indexHtml, /Inspection date and time cannot be in the future/);
  assert.match(indexHtml, /Next inspection due date cannot be earlier than the inspection date/);
  assert.match(indexHtml, /const today=localDateKey\(\);equipmentRecords/);
  assert.match(app.equipmentDueDateLabel('2026-01-05'), /05 Jan 2026/);
  assert.equal(app.equipmentDueDateLabel('2026-02-31'), 'Invalid date');
});

// Cross-view protection: a second tab/view writing the same dataset must not
// be overwritten by this older view's whole-dataset save.
test('external change blocks a stale whole-dataset save', () => {
  const { sandbox, store, main, state } = loadStorageFunctions({
    [OPS_KEY]: '{"start":1,"events":[]}',
  });
  sandbox.readStoredJson(OPS_KEY);
  // Another view saves newer records directly to shared storage.
  store.set(OPS_KEY, '{"start":1,"events":[{"id":"newer"}]}');
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 1, events: [] }), false);
  assert.equal(store.get(OPS_KEY), '{"start":1,"events":[{"id":"newer"}]}',
    'newer stored records must not be overwritten');
  assert.deepEqual(state().stale, [OPS_KEY]);
  const banner = main.children[0];
  assert.match(banner.children[0].textContent, /changed in another tab or view/);
  assert.match(banner.children[0].textContent, /feeder operations/);
  assert.match(banner.children[0].textContent, /Reload the latest records/);
  assert.equal(banner.children[2].hidden, false, 'reload button visible');
  assert.equal(banner.children[2].textContent, 'Reload latest records');
});

test('own saves and identical writes do not false-block', () => {
  const { sandbox, store, state } = loadStorageFunctions({
    [OPS_KEY]: '{"start":1,"events":[]}',
  });
  sandbox.readStoredJson(OPS_KEY);
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 2, events: [] }), true);
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 3, events: [] }), true,
    'second own save allowed because known value was updated');
  // Another view writes exactly what this view is about to save.
  store.set(OPS_KEY, '{"start":4,"events":[]}');
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 4, events: [] }), true);
  assert.deepEqual(state().stale, []);
  // Another view rewrites the identical current value.
  store.set(OPS_KEY, '{"start":4,"events":[]}');
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 5, events: [] }), true);
  assert.equal(JSON.parse(store.get(OPS_KEY)).start, 5);
});

test('storage event warns, and an identical event does not', () => {
  const { sandbox, store, main, listeners, state } = loadStorageFunctions({
    [OPS_KEY]: '{"start":1,"events":[]}',
  });
  sandbox.readStoredJson(OPS_KEY);
  assert.equal(typeof listeners.storage, 'function', 'storage listener registered');
  listeners.storage({ key: OPS_KEY, newValue: '{"start":1,"events":[]}' });
  assert.deepEqual(state().stale, [], 'identical value is not a conflict');
  store.set(OPS_KEY, '{"start":1,"events":[{"id":"other-view"}]}');
  listeners.storage({ key: OPS_KEY, newValue: store.get(OPS_KEY) });
  assert.deepEqual(state().stale, [OPS_KEY]);
  assert.match(main.children[0].children[0].textContent, /another tab or view/);
  assert.equal(sandbox.writeStored(OPS_KEY, { start: 9, events: [] }), false);
  assert.match(store.get(OPS_KEY), /other-view/);
});

test('reload action reloads latest records after confirmation', async () => {
  const declined = loadStorageFunctions(
    { [OPS_KEY]: '{"start":1,"events":[]}' }, { confirmResult: false },
  );
  declined.sandbox.readStoredJson(OPS_KEY);
  declined.store.set(OPS_KEY, '{"start":2,"events":[]}');
  declined.sandbox.writeStored(OPS_KEY, { start: 3, events: [] });
  await declined.sandbox.reloadLatestStorage();
  assert.equal(declined.reloads(), 0, 'declining keeps the older view open');

  const accepted = loadStorageFunctions(
    { [OPS_KEY]: '{"start":1,"events":[]}' }, { confirmResult: true },
  );
  accepted.sandbox.readStoredJson(OPS_KEY);
  accepted.store.set(OPS_KEY, '{"start":2,"events":[]}');
  accepted.sandbox.writeStored(OPS_KEY, { start: 3, events: [] });
  await accepted.sandbox.reloadLatestStorage();
  assert.equal(accepted.reloads(), 1);

  // A freshly reloaded view reads the newer value and can save again.
  const fresh = loadStorageFunctions({ [OPS_KEY]: accepted.store.get(OPS_KEY) });
  fresh.sandbox.readStoredJson(OPS_KEY);
  assert.deepEqual(fresh.state().stale, []);
  assert.equal(fresh.sandbox.writeStored(OPS_KEY, { start: 4, events: [] }), true);
});

test('operations autosave path cannot overwrite external changes', () => {
  const { sandbox, store, state } = loadStorageFunctions({
    [OPS_KEY]: '{"start":1,"events":[]}',
  });
  sandbox.readStoredJson(OPS_KEY);
  store.set(OPS_KEY, '{"start":1,"events":[{"id":"newer"}]}');
  // save() is what the one-second autosave interval calls.
  assert.equal(sandbox.save(), false);
  assert.match(store.get(OPS_KEY), /newer/);
  assert.deepEqual(state().stale, [OPS_KEY]);
  assert.match(indexHtml, /setInterval\(\(\)=>\{if\(backupRestoreReloadPending\)return;try\{const beforeSignature=liveEventSignature\(\);normalizeTimeline\(\);save\(\);/);
});

test('fresh archive read adopts latest records and cleanup does not false-block', () => {
  const archiveKey = 'bedc_substation_report_archive_v1';
  const item = { id: 'r1', type: 'daily', title: 'Example report', body: 'Example body' };
  const { sandbox, store, state } = loadStorageFunctions({
    [archiveKey]: JSON.stringify([item]),
  });
  sandbox.readReportArchive();
  // Another view archives a report, including a duplicate to clean up.
  const newer = { id: 'r2', type: 'daily', title: 'Newer report', body: 'Newer body' };
  store.set(archiveKey, JSON.stringify([newer, item, { ...item, id: 'r3' }]));
  const archive = sandbox.readReportArchive();
  assert.equal(archive.length, 2, 'latest archive read, duplicate cleaned');
  assert.deepEqual(state().stale, [], 'fresh read clears stale state for archive');
  assert.equal(JSON.parse(store.get(archiveKey)).length, 2, 'cleanup write allowed');
  sandbox.writeReportArchive(archive);
  assert.equal(JSON.parse(store.get(archiveKey)).length, 2);
});

test('guarded removal cannot delete externally changed records', () => {
  const { sandbox, store, state } = loadStorageFunctions({
    [OPS_KEY]: '{"start":1,"events":[]}',
  });
  sandbox.readStoredJson(OPS_KEY);
  store.set(OPS_KEY, '{"start":2,"events":[]}');
  assert.equal(sandbox.removeStored(OPS_KEY), false);
  assert.equal(store.get(OPS_KEY), '{"start":2,"events":[]}');
  assert.deepEqual(state().stale, [OPS_KEY]);
});


// Restore clarity and safety: complete preview, storage preflight, locked
// writes, verified rollback, and accurate partial-failure reporting.
const RESTORE_KEYS = {
  operations: OPS_KEY,
  load: 'bedc_injection_load_records_v1',
  consumption: CONSUMPTION_KEY,
  archive: 'bedc_substation_report_archive_v1',
  outages: 'bedc_substation_outage_fault_register_v1',
  equipment: 'bedc_substation_equipment_inspections_v1',
  alertSettings: 'bedc_substation_alert_settings_v1',
  substationName: 'bedc_substation_identity_v1',
  feederNames: 'bedc_substation_feeder_names_v1',
  feederAllowances: 'bedc_substation_feeder_allowances_v1',
  topology: 'bedc_substation_feeder_topology_v1',
  feederSchedules: 'bedc_substation_feeder_schedules_v1',
};
const oldRestoreStore = () => Object.fromEntries(
  Object.entries(RESTORE_KEYS).map(([id, key]) => [key, JSON.stringify({ old: id })]),
);
const olderBackup = () => {
  const backup = structuredClone(sampleBackup);
  for (const id of ['archive', 'outages', 'equipment', 'alertSettings', 'substationName', 'feederNames', 'feederAllowances', 'topology', 'feederSchedules']) {
    delete backup.records[id];
  }
  return backup;
};

test('restore preview lists every section, counts, and missing sections to clear', () => {
  const { sandbox, store } = loadStorageFunctions(oldRestoreStore());
  const backup = olderBackup();
  assert.equal(sandbox.validateBackup(structuredClone(backup)), true,
    'older missing-section backup remains valid after explicit confirmation');
  const plan = sandbox.restoreDatasetPlan(backup);
  assert.equal(plan.length, 14);
  assert.deepEqual([...plan.map((x) => x.id)], [
    'operations', 'load', 'consumption', 'archive', 'outages', 'equipment',
    'alertSettings', 'substationName', 'feederNames', 'feederAllowances', 'topology', 'feederSchedules', 'offDuty', 'diagramSettings',
  ]);
  const snapshot = new Map(plan.map((item) => [item.key, store.get(item.key) ?? null]));
  const preflight = sandbox.restoreStoragePreflight(plan, snapshot, null);
  const preview = sandbox.restorePreviewText(backup, plan, preflight);
  for (const label of [
    'Feeder operations', 'Hourly load readings', 'Monthly consumption',
    'Historical report archive', 'Outage and fault register', 'Equipment inspections',
    'Alert settings', 'Substation name', 'Feeder names', 'Feeder allowances',
    'Feeder configuration', 'Feeder schedules', 'Off duty pause history', 'Single line diagram settings',
  ]) assert.match(preview, new RegExp(label));
  assert.match(preview, /Feeder operations: present in backup, 3 event\(s\) — REPLACE/);
  assert.match(preview, /Hourly load readings: present in backup, 1 dated day\(s\), 27 reading\(s\)/);
  assert.match(preview, /Historical report archive: MISSING from backup — CLEAR.*archive will be emptied/);
  assert.match(preview, /Alert settings: MISSING from backup — CLEAR.*default settings/);
  assert.match(preview, /WARNING: This older backup is missing 11 section\(s\)/);
  assert.match(preview, /Available storage could not be estimated/);
  assert.match(indexHtml, /showAppConfirm\(restorePreviewText\(parsed,plan,preflight\),\{title:'Restore this backup\?',confirmLabel:'Restore records',destructive:true\}\)/);
  assert.match(indexHtml, /downloadBackup\('_SAFETY_BEFORE_RESTORE'\)/,
    'safety backup offer is preserved');
});

test('restore storage preflight blocks clearly insufficient storage and handles unknown estimates', () => {
  const { sandbox, store } = loadStorageFunctions(oldRestoreStore());
  const plan = sandbox.restoreDatasetPlan(structuredClone(sampleBackup));
  const snapshot = new Map(plan.map((item) => [item.key, store.get(item.key) ?? null]));
  const unknown = sandbox.restoreStoragePreflight(plan, snapshot, null);
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.available, null);
  assert.ok(unknown.newBytes > 0);
  assert.ok(unknown.requiredBytes >= unknown.additionalBytes);
  const insufficient = sandbox.restoreStoragePreflight(plan, snapshot, { usage: 999, quota: 1000 });
  assert.equal(insufficient.status, 'insufficient');
  assert.equal(insufficient.available, 1);
  const enough = sandbox.restoreStoragePreflight(plan, snapshot, { usage: 0, quota: 100 * 1024 * 1024 });
  assert.equal(enough.status, 'ok');
  assert.match(indexHtml, /navigator\.storage\.estimate/);
  assert.match(indexHtml, /Restore stopped before writing\. Estimated available storage/);
});

test('successful restore writes and verifies every dataset and clears damaged blocks', () => {
  const initial = oldRestoreStore();
  initial[OPS_KEY] = '{broken operations';
  initial[`${OPS_KEY}__recovery`] = '{broken operations';
  const { sandbox, store, state } = loadStorageFunctions(initial);
  sandbox.readStoredJson(OPS_KEY);
  assert.deepEqual(state().blocked, [OPS_KEY]);
  const result = sandbox.performRestore(structuredClone(sampleBackup));
  assert.equal(result.status, 'restored');
  assert.match(result.message, /Restore completed successfully/);
  for (const item of result.plan) assert.equal(store.get(item.key), item.raw, item.label);
  assert.deepEqual(state().blocked, []);
  assert.deepEqual(state().stale, []);
  assert.equal(state().restoreLocked, true, 'saving stays locked until reload');
  assert.equal(store.get(`${OPS_KEY}__recovery`), '{broken operations',
    'damaged-data recovery copy is preserved');
});

test('older backup restore clears missing sections only through the explicit plan', () => {
  const { sandbox, store } = loadStorageFunctions(oldRestoreStore());
  const result = sandbox.performRestore(olderBackup());
  assert.equal(result.status, 'restored');
  assert.equal(store.get(RESTORE_KEYS.archive), '[]');
  assert.equal(store.get(RESTORE_KEYS.outages), '[]');
  assert.equal(store.get(RESTORE_KEYS.equipment), '[]');
  assert.deepEqual(JSON.parse(store.get(RESTORE_KEYS.alertSettings)),
    { lowAllowanceMinutes: 60, phaseImbalancePercent: 20, breakerSounds: true, animations: true, greetingName: 'Emuejevoke' });
  for (const id of ['substationName', 'feederNames', 'feederAllowances', 'topology']) {
    assert.equal(store.has(RESTORE_KEYS[id]), false, `${id} cleared to default`);
  }
  const restoredSchedules = JSON.parse(store.get(RESTORE_KEYS.feederSchedules));
  assert.equal(restoredSchedules.version, 1);
  assert.ok(restoredSchedules.activatedAt > 0, 'older backup schedules activate at restore time');
  assert.equal(restoredSchedules.feeders['11b'].history[0].band, 'B');
  assert.equal(restoredSchedules.feeders['11a'].history[0].band, 'E');
});

test('restore write failure rolls back previous records and verifies them', () => {
  const initial = oldRestoreStore();
  let failedOnce = false;
  const { sandbox, store, state } = loadStorageFunctions(initial, {
    failSetFor: (key, value) => {
      if (!failedOnce && key === RESTORE_KEYS.archive && value.includes('example-archive-1')) {
        failedOnce = true;
        return true;
      }
      return false;
    },
  });
  const result = sandbox.performRestore(structuredClone(sampleBackup));
  assert.equal(result.status, 'failed-rolled-back');
  assert.match(result.message, /previous records were restored and verified/);
  assert.doesNotMatch(result.message, /partly completed/);
  for (const [key, value] of Object.entries(initial)) assert.equal(store.get(key), value, key);
  assert.equal(state().restoreLocked, false, 'lock released after verified rollback');
  assert.equal(state().reloadPending, false);
});

test('rollback failure reports partial restore with affected sections and stays locked', () => {
  const initial = oldRestoreStore();
  const { sandbox, store, state } = loadStorageFunctions(initial, {
    failSetFor: (key, value) => (
      (key === RESTORE_KEYS.archive && value.includes('example-archive-1')) ||
      (key === OPS_KEY && value === initial[OPS_KEY])
    ),
  });
  const result = sandbox.performRestore(structuredClone(sampleBackup));
  assert.equal(result.status, 'partial');
  assert.deepEqual([...result.affected], ['Feeder operations']);
  assert.match(result.message, /only partly completed/);
  assert.match(result.message, /Mixed old and restored records remain in: Feeder operations/);
  assert.doesNotMatch(result.message, /have not been changed/);
  assert.match(store.get(OPS_KEY), /example-event-1/, 'operations remain restored');
  assert.equal(store.get(RESTORE_KEYS.archive), initial[RESTORE_KEYS.archive]);
  assert.equal(state().restoreLocked, true, 'saving paused after partial restore');
  assert.match(state().saveError, /only partly completed/);
  assert.equal(sandbox.save(), false, 'autosave cannot overwrite mixed records');
});

test('restore success overlay locks the stale screen and offers a manual reload fallback', () => {
  const makeElement = () => {
    const el = {
      id: '', textContent: '', className: '', style: {}, children: [], attributes: {},
      listeners: {}, hidden: false, disabled: false, tabIndex: 0, inert: false, removed: false,
      setAttribute(name, value) { this.attributes[name] = value; },
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(type, handler) { this.listeners[type] = handler; },
      focus() { document.activeElement = this; },
      remove() { this.removed = true; },
    };
    return el;
  };
  const header = makeElement();
  const main = makeElement();
  const body = makeElement();
  const staleButton = makeElement(); staleButton.id = 'staleButton';
  const staleInput = makeElement(); staleInput.id = 'staleInput';
  const findById = (el, id) => {
    if (!el || el.removed) return null;
    if (el.id === id) return el;
    for (const child of el.children) { const hit = findById(child, id); if (hit) return hit; }
    return null;
  };
  const timers = [];
  let reloads = 0;
  const document = {
    body,
    activeElement: null,
    createElement: makeElement,
    getElementById: (id) => findById(body, id),
    querySelector: (selector) => (selector === 'header' ? header : selector === 'main' ? main : null),
    querySelectorAll: () => {
      const overlay = findById(body, 'restoreReloadOverlay');
      const reloadBtn = findById(body, 'restoreReloadBtn');
      return [staleButton, staleInput, ...(reloadBtn ? [reloadBtn] : []), ...(overlay ? [] : [])];
    },
  };
  const sandbox = {
    console, document,
    location: { reload() { reloads += 1; } },
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
  };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(indexHtml, 'showRestoreReloadOverlay'), sandbox, { filename: 'restore-overlay.js' });

  const overlay = sandbox.showRestoreReloadOverlay();
  assert.ok(overlay, 'overlay is shown');
  assert.equal(sandbox.showRestoreReloadOverlay(), null, 'overlay is not duplicated');
  const dialog = overlay.children[0];
  assert.equal(dialog.attributes.role, 'alertdialog');
  assert.equal(dialog.attributes['aria-modal'], 'true');
  assert.equal(dialog.children[0].textContent, 'Restore complete — reloading…');
  assert.match(dialog.children[1].textContent, /restored records are saved/);
  assert.equal(document.activeElement.id, 'restoreReloadTitle', 'heading receives focus');
  for (const region of [header, main]) {
    assert.equal(region.inert, true, 'stale region is inert');
    assert.equal(region.attributes['aria-hidden'], 'true');
  }
  assert.equal(staleButton.disabled, true, 'stale controls are disabled');
  assert.equal(staleInput.disabled, true);
  assert.equal(staleButton.attributes.tabindex, '-1');

  const reloadBtn = findById(body, 'restoreReloadBtn');
  assert.equal(reloadBtn.textContent, 'Tap to reload');
  assert.equal(reloadBtn.hidden, true, 'manual reload stays hidden while automatic reload is pending');
  assert.equal(reloadBtn.disabled, false, 'manual reload itself stays usable');
  assert.deepEqual(timers.map((t) => t.delay), [4000], 'fallback appears after a few seconds');
  timers[0].fn();
  assert.equal(reloadBtn.hidden, false, 'fallback button appears if reload has not happened');
  assert.equal(document.activeElement.id, 'restoreReloadBtn', 'fallback button receives focus');
  reloadBtn.onclick();
  assert.equal(reloads, 1, 'fallback button reloads the logbook');
  assert.equal(reloadBtn.disabled, true, 'fallback button cannot be tapped twice');

  // Only a completed restore shows the overlay and schedules the reload;
  // failed and partial restores keep their existing messages with no overlay.
  assert.match(indexHtml, /if\(result\.status==='restored'\)\{showRestoreReloadOverlay\(\);setTimeout\(\(\)=>location\.reload\(\),900\);\}/);
  assert.doesNotMatch(indexHtml, /status==='partial'\)\{showRestoreReloadOverlay/);
  assert.doesNotMatch(indexHtml, /failed-rolled-back'\)\{showRestoreReloadOverlay/);
});

test('autosave and other saves are locked during restore', () => {
  const initial = oldRestoreStore();
  const { sandbox, store } = loadStorageFunctions(initial);
  sandbox.readStoredJson(OPS_KEY);
  let autosaveResult;
  let removeResult;
  const result = sandbox.performRestore(structuredClone(sampleBackup), {
    onLocked: () => {
      autosaveResult = sandbox.save();
      removeResult = sandbox.removeStored(RESTORE_KEYS.archive);
      assert.equal(store.get(OPS_KEY), initial[OPS_KEY],
        'locked autosave did not write before restore commit');
    },
  });
  assert.equal(autosaveResult, false);
  assert.equal(removeResult, false);
  assert.equal(result.status, 'restored');
  assert.match(indexHtml, /if\(backupRestoreReloadPending\)return;try\{const beforeSignature=liveEventSignature\(\);normalizeTimeline\(\);save\(\);/);
});

test('restore stops before writing if another view changed records after preview', () => {
  const initial = oldRestoreStore();
  const { sandbox, store } = loadStorageFunctions(initial);
  const plan = sandbox.restoreDatasetPlan(structuredClone(sampleBackup));
  const expectedSnapshot = new Map(plan.map((item) => [item.key, store.get(item.key) ?? null]));
  store.set(OPS_KEY, '{"newer":"other view"}');
  const result = sandbox.performRestore(structuredClone(sampleBackup), { expectedSnapshot });
  assert.equal(result.status, 'failed-before-write');
  assert.deepEqual([...result.affected], ['Feeder operations']);
  assert.match(result.message, /No restore writes were attempted/);
  assert.equal(store.get(OPS_KEY), '{"newer":"other view"}');
  assert.equal(store.get(RESTORE_KEYS.archive), initial[RESTORE_KEYS.archive]);
});


test('CSV cells neutralise spreadsheet formula triggers', () => {
  const app = loadAppFunctions();
  for (const value of [
    '=2+2',
    '+2+2',
    '-2+2',
    '@SUM(A1:A2)',
    '\t=2+2',
    '\r=2+2',
    '\tplain text',
    '\rplain text',
    ' =2+2',
    '  +2+2',
    '\t-2+2',
    '\r@SUM(A1:A2)',
    '\n=2+2',
  ]) {
    assert.equal(app.csvCell(value), `"'${value}"`, JSON.stringify(value));
  }
});

test('CSV cells preserve normal text, genuine numbers, and quoting', () => {
  const app = loadAppFunctions();
  assert.equal(app.csvCell('Example Feeder'), '"Example Feeder"');
  assert.equal(app.csvCell('ON'), '"ON"');
  assert.equal(app.csvCell('2026-12-14 17:00'), '"2026-12-14 17:00"');
  assert.equal(app.csvCell(-12.5), '"-12.5"');
  assert.equal(app.csvCell('-12.5'), '"-12.5"');
  assert.equal(app.csvCell('+3'), '"+3"');
  assert.equal(app.csvCell(' -2e3 '), '" -2e3 "');
  assert.equal(app.csvCell('Say "hi", then continue'), '"Say ""hi"", then continue"');
  assert.equal(app.csvCell('="quoted"'), `"'=""quoted"""`);
  assert.equal(
    app.csvText([['Feeder', '=cmd'], ['Example', -1]]),
    '"Feeder","\'=cmd"\r\n"Example","-1"',
  );
  assert.equal((indexHtml.match(/csvText\(\[header,\.\.\.rows\]\)/g) || []).length, 2,
    'fault and equipment CSV exports use the safe CSV builder');
  assert.match(indexHtml, /const csv=csvText\(rows\);/,
    'operations CSV export uses the safe CSV builder');
});

test('backup export wording says download started, not saved', () => {
  const app = loadAppFunctions();
  assert.equal(
    app.backupDownloadMessage('BEDC_Substation_Logbook_Backup_example.json'),
    'Backup download started: BEDC_Substation_Logbook_Backup_example.json. Check your Downloads folder or file manager to confirm the file was saved.',
  );
  assert.equal(
    app.backupDownloadMessage('safety.json', 'Safety backup'),
    'Safety backup download started: safety.json. Check your Downloads folder or file manager to confirm the file was saved.',
  );
  assert.doesNotMatch(indexHtml, /Full backup downloaded successfully/);
  assert.doesNotMatch(indexHtml, /session backup was downloaded/);
  assert.match(indexHtml, /backupStatus'\)\.textContent=backupDownloadMessage\(result\.filename\)/);
  assert.match(indexHtml, /backupDownloadMessage\(safetyBackup\.filename,'Safety backup'\)/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});


// PWA update harness: run service-worker.js against synthetic Cache Storage
// and fetch responses. No real records or network are involved.
function loadServiceWorker({ fetchImpl, initialCaches = {} } = {}) {
  const listeners = {};
  const cacheStore = new Map();
  const makeResponse = (body) => ({
    body,
    ok: true,
    type: 'basic',
    clone() { return makeResponse(body); },
  });
  const keyOf = (request) => typeof request === 'string' ? request : request.url;
  const openCache = async (name) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const entries = cacheStore.get(name);
    return {
      async addAll(requests) {
        for (const request of requests) entries.set(keyOf(request), makeResponse(`shell:${keyOf(request)}`));
      },
      async put(request, response) { entries.set(keyOf(request), response); },
      async match(request) { return entries.get(keyOf(request)); },
    };
  };
  for (const [name, entries] of Object.entries(initialCaches)) {
    cacheStore.set(name, new Map(Object.entries(entries).map(([key, body]) => [key, makeResponse(body)])));
  }
  const caches = {
    open: openCache,
    async has(name) { return cacheStore.has(name); },
    async keys() { return [...cacheStore.keys()]; },
    async delete(name) { return cacheStore.delete(name); },
    async match(request, options = {}) {
      let key = keyOf(request);
      for (const entries of cacheStore.values()) {
        if (entries.has(key)) return entries.get(key);
        if (options.ignoreSearch) {
          const bare = key.split('?')[0];
          for (const [candidate, response] of entries) {
            if (candidate.split('?')[0] === bare) return response;
          }
        }
      }
      return undefined;
    },
  };
  class FakeRequest {
    constructor(url, options = {}) {
      this.url = typeof url === 'string' ? url : url.url;
      this.method = options.method || 'GET';
      this.mode = options.mode || 'cors';
      this.cache = options.cache;
    }
  }
  const self = {
    location: { origin: 'https://example.test', href: 'https://example.test/app/service-worker.js' },
    registration: { scope: 'https://example.test/app/' },
    clients: { async claim() { self.claimed = true; } },
    skipWaitingCalls: 0,
    async skipWaiting() { self.skipWaitingCalls += 1; },
    addEventListener(type, handler) { listeners[type] = handler; },
  };
  const sandbox = { self, caches, fetch: fetchImpl, Request: FakeRequest, URL, console };
  vm.createContext(sandbox);
  vm.runInContext(read('service-worker.js'), sandbox, { filename: 'service-worker.js' });

  function dispatchFetchRaw(request) {
    let responsePromise = null;
    const waits = [];
    listeners.fetch({
      request,
      respondWith(promise) { responsePromise = Promise.resolve(promise); },
      waitUntil(promise) { waits.push(Promise.resolve(promise)); },
    });
    return { responsePromise, waits };
  }
  async function dispatchFetch(request) {
    const { responsePromise, waits } = dispatchFetchRaw(request);
    const response = responsePromise ? await responsePromise : null;
    await Promise.all(waits);
    return response;
  }
  async function dispatchLifecycle(type, event = {}) {
    const waits = [];
    listeners[type]({ ...event, waitUntil(promise) { waits.push(Promise.resolve(promise)); } });
    await Promise.all(waits);
  }
  return { listeners, cacheStore, makeResponse, self, dispatchFetch, dispatchFetchRaw, dispatchLifecycle };
}

test('service worker opens instantly from cache and refreshes the page in background', async () => {
  const indexUrl = 'https://example.test/app/index.html';
  let releaseFetch;
  const delayed = loadServiceWorker({
    fetchImpl: () => new Promise((resolve) => { releaseFetch = () => resolve(delayed.makeResponse('new page')); }),
    initialCaches: { 'bedc-substation-logbook-pwa-v104': { [indexUrl]: 'cached page' } },
  });
  const { responsePromise, waits } = delayed.dispatchFetchRaw({ url: indexUrl, method: 'GET', mode: 'navigate' });
  const instant = await Promise.race([
    responsePromise,
    new Promise((resolve) => setTimeout(() => resolve('timed out'), 250)),
  ]);
  assert.equal(instant.body, 'cached page', 'cached shell is served without waiting for the network');
  releaseFetch();
  await Promise.all(waits);
  assert.equal(
    delayed.cacheStore.get('bedc-substation-logbook-pwa-v104').get(indexUrl).body,
    'new page',
    'background refresh updates the cached shell for the next open',
  );

  const failing = loadServiceWorker({
    fetchImpl: async () => { throw new Error('offline'); },
    initialCaches: { 'bedc-substation-logbook-pwa-v104': { [indexUrl]: 'cached page' } },
  });
  const fallback = await failing.dispatchFetch({
    url: 'https://example.test/app/?from=home', method: 'GET', mode: 'navigate',
  });
  assert.equal(fallback.body, 'cached page', 'failed background fetch still opens from cache');
});

test('service worker first install without cache waits for network and then caches the shell', async () => {
  const indexUrl = 'https://example.test/app/index.html';
  const fresh = loadServiceWorker({
    fetchImpl: async () => fresh.makeResponse('first page'),
    initialCaches: {},
  });
  const response = await fresh.dispatchFetch({ url: indexUrl, method: 'GET', mode: 'navigate' });
  assert.equal(response.body, 'first page');
  assert.equal(
    fresh.cacheStore.get('bedc-substation-logbook-pwa-v104').get(indexUrl).body,
    'first page',
    'awaited first-install response populates the shell cache',
  );

  const offlineFresh = loadServiceWorker({
    fetchImpl: async () => { throw new Error('offline'); },
    initialCaches: {},
  });
  await assert.rejects(
    offlineFresh.dispatchFetch({ url: indexUrl, method: 'GET', mode: 'navigate' }),
    /offline/,
    'no cache and no network cannot invent a page',
  );
});

test('service worker background refresh cannot overwrite a newer shell or recreate a deleted cache', async () => {
  const indexUrl = 'https://example.test/app/index.html';
  const releases = [];
  const sw = loadServiceWorker({
    fetchImpl: () => new Promise((resolve) => {
      const body = releases.length === 0 ? 'slow older page' : 'fast newer page';
      releases.push(() => resolve(sw.makeResponse(body)));
    }),
    initialCaches: { 'bedc-substation-logbook-pwa-v104': { [indexUrl]: 'cached page' } },
  });
  const first = sw.dispatchFetchRaw({ url: indexUrl, method: 'GET', mode: 'navigate' });
  const second = sw.dispatchFetchRaw({ url: indexUrl, method: 'GET', mode: 'navigate' });
  assert.equal((await first.responsePromise).body, 'cached page');
  assert.equal((await second.responsePromise).body, 'cached page');
  releases[1]();
  await Promise.all(second.waits);
  assert.equal(sw.cacheStore.get('bedc-substation-logbook-pwa-v104').get(indexUrl).body, 'fast newer page');
  releases[0]();
  await Promise.all(first.waits);
  assert.equal(
    sw.cacheStore.get('bedc-substation-logbook-pwa-v104').get(indexUrl).body,
    'fast newer page',
    'slow earlier refresh does not overwrite the newer shell',
  );

  let releaseDeleted;
  const deleted = loadServiceWorker({
    fetchImpl: () => new Promise((resolve) => { releaseDeleted = () => resolve(deleted.makeResponse('late page')); }),
    initialCaches: { 'bedc-substation-logbook-pwa-v104': { [indexUrl]: 'cached page' } },
  });
  const pending = deleted.dispatchFetchRaw({ url: indexUrl, method: 'GET', mode: 'navigate' });
  assert.equal((await pending.responsePromise).body, 'cached page');
  // A newer worker activated and deleted this cache while the refresh ran.
  deleted.cacheStore.delete('bedc-substation-logbook-pwa-v104');
  releaseDeleted();
  await Promise.all(pending.waits);
  assert.equal(
    deleted.cacheStore.has('bedc-substation-logbook-pwa-v104'),
    false,
    'background refresh does not recreate a cache deleted by a newer worker',
  );
});

test('service worker refreshes static assets in background and guards requests', async () => {
  const iconUrl = 'https://example.test/app/icon-192.png';
  const sw = loadServiceWorker({
    fetchImpl: async () => sw.makeResponse('new icon'),
    initialCaches: { 'bedc-substation-logbook-pwa-v104': { [iconUrl]: 'old icon' } },
  });
  const response = await sw.dispatchFetch({ url: iconUrl, method: 'GET', mode: 'cors' });
  assert.equal(response.body, 'old icon', 'cached asset is served immediately');
  assert.equal(
    sw.cacheStore.get('bedc-substation-logbook-pwa-v104').get(iconUrl).body,
    'new icon',
    'background refresh updates the cache',
  );

  assert.equal(await sw.dispatchFetch({
    url: 'https://other.example.test/app/index.html', method: 'GET', mode: 'navigate',
  }), null, 'cross-origin requests are left alone');
  assert.equal(await sw.dispatchFetch({
    url: 'https://example.test/app/index.html', method: 'POST', mode: 'navigate',
  }), null, 'non-GET requests are left alone');
});

test('service worker waits for user update and deletes only old app caches', async () => {
  const sw = loadServiceWorker({
    fetchImpl: async () => sw.makeResponse('unused'),
    initialCaches: {
      'bedc-substation-logbook-pwa-v18': {},
      'bedc-substation-logbook-pwa-v19': {},
      'another-app-cache': {},
    },
  });
  await sw.dispatchLifecycle('install');
  assert.equal(sw.self.skipWaitingCalls, 0, 'updated worker waits for the update notice');
  assert.ok(sw.cacheStore.get('bedc-substation-logbook-pwa-v104').size >= 6);

  await sw.dispatchLifecycle('activate');
  assert.deepEqual([...sw.cacheStore.keys()].sort(), [
    'another-app-cache',
    'bedc-substation-logbook-pwa-v104',
  ]);
  assert.equal(sw.self.claimed, true);

  const versionReplies = [];
  await sw.dispatchLifecycle('message', { data: { type: 'GET_VERSION' }, ports: [{ postMessage: (data) => versionReplies.push(data) }] });
  assert.deepEqual(JSON.parse(JSON.stringify(versionReplies)), [{ type: 'VERSION', cacheName: 'bedc-substation-logbook-pwa-v104' }]);
  await sw.dispatchLifecycle('message', { data: { type: 'SKIP_WAITING' } });
  assert.equal(sw.self.skipWaitingCalls, 1);
});

function loadPwaFunctions({ capacitor = null } = {}) {
  const makeElement = () => {
    const classes = new Set();
    return {
      id: '', textContent: '', className: '', style: {}, children: [], removed: false,
      attributes: {}, listeners: {}, disabled: false, isConnected: true,
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { this.attributes[name] = value; },
      appendChild(child) { this.children.push(child); return child; },
      append(...children) { children.forEach((child) => this.appendChild(child)); },
      prepend(child) { this.children.unshift(child); },
      remove() { this.removed = true; this.isConnected = false; },
      addEventListener(type, handler) { this.listeners[type] = handler; },
      focus() { document.activeElement = this; },
    };
  };
  const main = makeElement();
  const body = makeElement();
  const findById = (element, id) => {
    if (!element || element.removed) return null;
    if (element.id === id) return element;
    for (const child of element.children || []) {
      const found = findById(child, id);
      if (found) return found;
    }
    return null;
  };
  const documentListeners = {};
  const windowListeners = {};
  const intervals = [];
  const timeouts = [];
  const modalState = { backdrop: null, close: null, returnFocus: null };
  const document = {
    readyState: 'complete',
    visibilityState: 'visible',
    body,
    activeElement: null,
    createElement: makeElement,
    querySelector: (selector) => selector === 'main' ? main : null,
    getElementById: (id) => findById(main, id) || findById(body, id),
    addEventListener(type, handler) { documentListeners[type] = handler; },
  };
  const window = {
    Capacitor: capacitor,
    addEventListener(type, handler) { windowListeners[type] = handler; },
  };
  const sandbox = {
    console,
    window,
    document,
    navigator: {},
    location: { reloadCalls: 0, reload() { this.reloadCalls += 1; } },
    confirm() { throw new Error('native confirm must not be used for PWA updates'); },
    openModalDialog(backdrop, initialFocus, close) {
      modalState.returnFocus = document.activeElement;
      modalState.backdrop = backdrop;
      modalState.close = close;
      backdrop.classList.add('show');
      if (initialFocus) initialFocus.focus();
    },
    closeModalDialog(backdrop, restoreFocus = true) {
      backdrop.classList.remove('show');
      if (modalState.backdrop === backdrop) {
        modalState.backdrop = null;
        modalState.close = null;
      }
      if (restoreFocus && modalState.returnFocus?.isConnected) modalState.returnFocus.focus();
      if (restoreFocus) modalState.returnFocus = null;
    },
    setInterval(handler, delay) { intervals.push({ handler, delay }); return intervals.length; },
    setTimeout(handler, delay) { timeouts.push({ handler, delay }); return timeouts.length; },
    clearTimeout() {},
    MessageChannel: class {
      constructor() {
        this.port1 = { onmessage: null };
        this.port2 = { postMessage: (data) => this.port1.onmessage?.({ data }) };
      }
    },
  };
  vm.createContext(sandbox);
  const names = [
    'isNativeCapacitorApp',
    'pwaWorkerVersionLabel', 'requestPwaWorkerVersion', 'updatePwaBannerVersion',
    'waitForPwaWorkerToSettle', 'withPwaTimeout', 'newestPwaWaitingWorker',
    'schedulePwaUpdateFallback', 'handlePwaUpdateFallback',
    'showPwaUpdateNotice',
    'reloadPwaOnce',
    'closePwaUpdateConfirmation',
    'showPwaUpdateConfirmation',
    'applyPwaUpdate',
    'confirmPwaUpdate',
    'watchPwaRegistration',
    'clearNativeWebCache',
    'registerPwaServiceWorker',
  ];
  const code = 'let pwaWaitingWorker=null;let pwaRegistration=null;let pwaUpdateDismissedWorker=null;let pwaUpdateReloadRequested=false;let pwaReloading=false;let pwaUpdateFallbackTimer=null;let pwaUpdateControllerAtConfirm=null;let pwaUpdateFallbackAttempts=0;\n' +
    names.map((name) => extractFunction(indexHtml, name)).join('\n');
  vm.runInContext(code, sandbox, { filename: 'extracted-pwa-functions.js' });
  const confirmation = () => document.getElementById('pwaUpdateConfirmModal');
  const confirmationButton = (id) => document.getElementById(id);
  const clickUpdateAndConfirm = async (banner) => {
    const updateButton = banner.children.find((child) => child.id === 'pwaUpdateBtn');
    updateButton.focus();
    updateButton.onclick();
    const confirmButton = confirmationButton('pwaUpdateConfirmBtn');
    assert.ok(confirmButton, 'in-app update confirmation opens');
    await confirmButton.onclick();
    return updateButton;
  };
  return {
    sandbox, main, body, document, documentListeners, windowListeners,
    intervals, timeouts, modalState, confirmation, confirmationButton,
    clickUpdateAndConfirm,
  };
}

test('PWA update notice activates waiting worker and reloads only once', async () => {
  const pwa = loadPwaFunctions();
  const messages = [];
  const waitingWorker = { state: 'installed', postMessage(message, ports) { messages.push(message); if (message.type === 'GET_VERSION' && ports?.[0]) ports[0].postMessage({ cacheName: 'bedc-substation-logbook-pwa-v104' }); } };
  let updateCalls = 0;
  const registrationListeners = {};
  const registration = {
    waiting: waitingWorker,
    installing: null,
    async update() { updateCalls += 1; },
    addEventListener(type, handler) { registrationListeners[type] = handler; },
  };
  const serviceWorkerListeners = {};
  pwa.sandbox.navigator.serviceWorker = {
    controller: {},
    addEventListener(type, handler) { serviceWorkerListeners[type] = handler; },
    async register(url, options) {
      assert.equal(url, './service-worker.js');
      assert.equal(options.updateViaCache, 'none');
      return registration;
    },
  };

  pwa.sandbox.registerPwaServiceWorker();
  await new Promise((resolve) => setImmediate(resolve));

  const banner = pwa.main.children.find((child) => child.id === 'pwaUpdateBanner');
  assert.ok(banner, 'waiting worker shows an update notice');
  assert.match(banner.children[0].textContent, /newer version.*update v104/);
  assert.equal(updateCalls, 1, 'checks for updates on load');
  assert.equal(pwa.intervals[0].delay, 60 * 60 * 1000, 'checks hourly');
  pwa.documentListeners.visibilitychange();
  pwa.windowListeners.online();
  assert.equal(updateCalls, 3, 'checks when visible again and when back online');

  const updateButton = banner.children.find((child) => child.id === 'pwaUpdateBtn');
  updateButton.focus();
  updateButton.onclick();
  assert.equal(messages.filter((m) => m.type === 'SKIP_WAITING').length, 0, 'worker waits for in-app confirmation');
  const confirmation = pwa.confirmation();
  assert.ok(confirmation, 'in-app confirmation opens');
  assert.equal(confirmation.children[0].attributes.role, 'alertdialog');
  assert.equal(confirmation.children[0].attributes['aria-modal'], 'true');
  assert.match(pwa.document.getElementById('pwaUpdateConfirmNote').textContent, /Unsaved edits/);
  assert.equal(pwa.document.activeElement.id, 'pwaUpdateCancelBtn', 'Cancel receives initial focus');
  await pwa.confirmationButton('pwaUpdateConfirmBtn').onclick();
  assert.equal(messages.filter((m) => m.type === 'SKIP_WAITING').length, 1);
  assert.equal(updateButton.disabled, true, 'update button disabled while updating');
  serviceWorkerListeners.controllerchange();
  serviceWorkerListeners.controllerchange();
  assert.equal(pwa.sandbox.location.reloadCalls, 1, 'reloads once after activation');
  assert.equal(banner.removed, true, 'prompt is removed after activation');
});

async function setupPwaUpdate() {
  const pwa = loadPwaFunctions();
  const messages = [];
  const waitingWorker = { state: 'installed', postMessage(message, ports) { messages.push(message); if (message.type === 'GET_VERSION' && ports?.[0]) ports[0].postMessage({ cacheName: 'bedc-substation-logbook-pwa-v104' }); } };
  const registration = {
    waiting: waitingWorker,
    installing: null,
    async update() {},
    addEventListener() {},
  };
  const serviceWorkerListeners = {};
  pwa.sandbox.navigator.serviceWorker = {
    controller: {},
    addEventListener(type, handler) { serviceWorkerListeners[type] = handler; },
    async register() { return registration; },
  };
  pwa.sandbox.registerPwaServiceWorker();
  await new Promise((resolve) => setImmediate(resolve));
  const banner = pwa.main.children.find((child) => child.id === 'pwaUpdateBanner' && !child.removed);
  assert.ok(banner, 'waiting worker shows an update notice');
  return { pwa, messages, waitingWorker, registration, serviceWorkerListeners, banner };
}

test('PWA update prompt does not repeat when the waiting worker already activated', async () => {
  const { pwa, messages, registration, banner } = await setupPwaUpdate();
  // The worker captured when the banner appeared has since activated, so the
  // registration no longer has a waiting worker. Messaging the stale worker
  // would do nothing and leave the prompt up through every reload.
  registration.waiting = null;
  const updateButton = await pwa.clickUpdateAndConfirm(banner);
  assert.equal(messages.filter((m) => m.type === 'SKIP_WAITING').length, 0, 'stale worker is not messaged');
  assert.equal(pwa.sandbox.location.reloadCalls, 1, 'reloads once onto the activated version');
  assert.equal(banner.removed, true, 'prompt is cleared');
  updateButton.onclick();
  assert.equal(pwa.confirmation(), null, 'confirmation does not reopen while reloading');
  assert.equal(pwa.sandbox.location.reloadCalls, 1, 'no reload loop');
});

test('PWA update fallback reposts while waiting, then reloads once', async () => {
  const { pwa, messages, registration, serviceWorkerListeners, banner } = await setupPwaUpdate();
  const updateButton = await pwa.clickUpdateAndConfirm(banner);
  updateButton.onclick();
  const skipCount = () => messages.filter((m) => m.type === 'SKIP_WAITING').length;
  assert.equal(skipCount(), 1, 'one SKIP_WAITING is sent at confirm');
  let fallbacks = pwa.timeouts.filter((t) => t.delay === 4000);
  assert.equal(fallbacks.length, 1, 'a fallback check is armed');
  fallbacks[0].handler();
  assert.equal(skipCount(), 2, 'slow activation reposts instead of reloading into same prompt');
  assert.equal(pwa.sandbox.location.reloadCalls, 0);
  assert.equal(banner.removed, false);
  fallbacks = pwa.timeouts.filter((t) => t.delay === 4000);
  fallbacks.at(-1).handler();
  assert.equal(skipCount(), 3, 'second bounded repost');
  registration.waiting = null;
  fallbacks = pwa.timeouts.filter((t) => t.delay === 4000);
  fallbacks.at(-1).handler();
  assert.equal(pwa.sandbox.location.reloadCalls, 1, 'reloads once when no worker remains waiting');
  assert.equal(banner.removed, true, 'prompt is cleared');
  serviceWorkerListeners.controllerchange();
  assert.equal(pwa.sandbox.location.reloadCalls, 1, 'no reload loop after fallback');
});

test('PWA update confirm coalesces a successor worker into one consent', async () => {
  const { pwa, messages, waitingWorker, registration, banner } = await setupPwaUpdate();
  const successorMessages = [];
  const successor = {
    state: 'installing',
    listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    postMessage(message, ports) {
      successorMessages.push(message);
      if (message.type === 'GET_VERSION' && ports?.[0]) ports[0].postMessage({ cacheName: 'bedc-substation-logbook-pwa-v104' });
    },
  };
  registration.installing = successor;
  registration.update = async () => {
    successor.state = 'installed';
    registration.waiting = successor;
    registration.installing = null;
    successor.listeners.statechange?.();
  };
  await pwa.clickUpdateAndConfirm(banner);
  assert.equal(messages.filter((m) => m.type === 'SKIP_WAITING').length, 0, 'intermediate worker is not activated');
  assert.equal(successorMessages.filter((m) => m.type === 'SKIP_WAITING').length, 1, 'newest worker receives the single consent');
  assert.equal(waitingWorker.state, 'installed');
});

test('PWA update confirm does not hang when installing worker never settles', async () => {
  const { pwa, messages, registration, banner } = await setupPwaUpdate();
  registration.installing = { state: 'installing', addEventListener() {} };
  registration.update = async () => {};
  const updateButton = banner.children.find((child) => child.id === 'pwaUpdateBtn');
  updateButton.focus(); updateButton.onclick();
  const confirming = pwa.confirmationButton('pwaUpdateConfirmBtn').onclick();
  await new Promise((resolve) => setImmediate(resolve));
  let settleTimers = pwa.timeouts.filter((t) => t.delay === 3000);
  assert.ok(settleTimers.length, 'bounded update wait is armed');
  settleTimers.at(-1).handler();
  await new Promise((resolve) => setImmediate(resolve));
  settleTimers = pwa.timeouts.filter((t) => t.delay === 3000);
  settleTimers.at(-1).handler();
  await confirming;
  assert.equal(messages.filter((m) => m.type === 'SKIP_WAITING').length, 1, 'falls back to current waiting worker');
});

test('PWA update Later stays dismissed until a different worker waits', async () => {
  const { pwa, registration, banner } = await setupPwaUpdate();
  const laterButton = banner.children.find((child) => child.id === 'pwaUpdateLaterBtn');
  laterButton.onclick();
  assert.equal(banner.removed, true);
  pwa.documentListeners.visibilitychange();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    pwa.main.children.filter((child) => child.id === 'pwaUpdateBanner' && !child.removed).length,
    0,
    'periodic update check does not undo Later for the same worker',
  );
  registration.waiting = { state: 'installed', postMessage() {} };
  pwa.documentListeners.visibilitychange();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    pwa.main.children.filter((child) => child.id === 'pwaUpdateBanner' && !child.removed).length,
    1,
    'a newer waiting worker shows the prompt again',
  );
});

test('PWA update keeps the prompt when the in-app warning is cancelled', async () => {
  const { pwa, messages, banner } = await setupPwaUpdate();
  const updateButton = banner.children.find((child) => child.id === 'pwaUpdateBtn');

  updateButton.focus();
  updateButton.onclick();
  assert.ok(pwa.confirmation(), 'confirmation opens inside the app');
  pwa.confirmationButton('pwaUpdateCancelBtn').onclick();
  assert.equal(pwa.confirmation(), null, 'Cancel closes the confirmation');
  assert.equal(pwa.document.activeElement, updateButton, 'focus returns to Update now');
  assert.equal(messages.filter((m) => m.type === 'SKIP_WAITING').length, 0);
  assert.equal(pwa.sandbox.location.reloadCalls, 0);
  assert.equal(banner.removed, false, 'prompt stays so the user can update later');
  assert.notEqual(updateButton.disabled, true, 'prompt remains usable after Cancel');

  updateButton.onclick();
  const backdrop = pwa.confirmation();
  backdrop.listeners.click({ target: backdrop });
  assert.equal(pwa.confirmation(), null, 'backdrop click cancels');
  assert.equal(pwa.document.activeElement, updateButton, 'focus returns after backdrop cancel');
  assert.equal(banner.removed, false);

  updateButton.onclick();
  assert.ok(pwa.confirmation(), 'confirmation can reopen after cancelling');
  pwa.modalState.close();
  assert.equal(pwa.confirmation(), null, 'Escape close handler cancels');
  assert.equal(pwa.document.activeElement, updateButton, 'focus returns after Escape');
  assert.equal(messages.filter((m) => m.type === 'SKIP_WAITING').length, 0);
  assert.equal(pwa.sandbox.location.reloadCalls, 0);
  assert.equal(banner.removed, false);
});

test('Capacitor Android skips service worker and clears leftover web cache', async () => {
  const pwa = loadPwaFunctions({
    capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  });
  let registerCalls = 0;
  let unregisterCalls = 0;
  const deletedCaches = [];
  pwa.sandbox.navigator.serviceWorker = {
    async register() { registerCalls += 1; },
    async getRegistrations() {
      return [{ async unregister() { unregisterCalls += 1; return true; } }];
    },
  };
  pwa.sandbox.caches = {
    async keys() { return ['bedc-substation-logbook-pwa-v17', 'another-app-cache']; },
    async delete(key) { deletedCaches.push(key); return true; },
  };
  pwa.sandbox.window.caches = pwa.sandbox.caches;

  assert.equal(pwa.sandbox.isNativeCapacitorApp(), true);
  pwa.sandbox.registerPwaServiceWorker();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(registerCalls, 0);
  assert.equal(unregisterCalls, 1);
  assert.deepEqual(deletedCaches, ['bedc-substation-logbook-pwa-v17']);
  assert.doesNotMatch(indexHtml, /localStorage\.clear\(\)/);
});

test('Android dependencies are exact and locked for npm ci', () => {
  const packageJson = JSON.parse(read('package.json'));
  const packageLock = JSON.parse(read('package-lock.json'));
  const declared = { ...packageJson.dependencies, ...packageJson.devDependencies };

  for (const [name, version] of Object.entries(declared)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name} must use an exact version`);
    assert.equal(packageLock.packages[''].dependencies?.[name] || packageLock.packages[''].devDependencies?.[name], version);
    assert.equal(packageLock.packages[`node_modules/${name}`].version, version);
  }
  assert.equal(declared['@capacitor/android'], declared['@capacitor/core']);
  assert.equal(declared['@capacitor/android'], declared['@capacitor/cli']);
});

test('Android workflow is pinned, read-only, and signing-ready', () => {
  const workflow = read('.github/workflows/build-android.yml');
  const uses = [...workflow.matchAll(/uses:\s*([^\s#]+)(?:\s*#\s*(v[^\s]+))?/g)];

  assert.ok(uses.length >= 5);
  for (const [, action, versionComment] of uses) {
    assert.match(action, /@[0-9a-f]{40}$/, `${action} must be pinned to a full commit SHA`);
    assert.ok(versionComment, `${action} must keep a version comment`);
  }
  assert.match(workflow, /permissions:\s*\n\s+contents: read/);
  assert.match(workflow, /run: npm ci/);
  assert.doesNotMatch(workflow, /run: npm install/);
  assert.match(workflow, /node-version: 22\.14\.0/);
  assert.match(workflow, /java-version: 21\.0\.5/);
  assert.match(workflow, /platforms;android-35 build-tools;35\.0\.0/);
  for (const secret of [
    'ANDROID_KEYSTORE_BASE64',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
  ]) {
    assert.match(workflow, new RegExp(`secrets\\.${secret}`));
  }
  assert.match(workflow, /assembleRelease bundleRelease/);
  assert.match(workflow, /debug-apk-not-update-safe/);
  assert.match(workflow, /RUNNER_TEMP\/bedc-release\.keystore/);
});

test('Android version source and ignore rules protect releases and secrets', () => {
  const version = JSON.parse(read('android-version.json'));
  const gitignore = read('.gitignore');

  assert.match(version.versionName, /^\d+\.\d+\.\d+$/);
  assert.ok(Number.isInteger(version.versionCode) && version.versionCode >= 1);
  assert.equal(version.versionName, '1.4.6');
  assert.equal(version.versionCode, 20);
  assert.equal(JSON.parse(read('package.json')).version, version.versionName);
  const packageLock = JSON.parse(read('package-lock.json'));
  assert.equal(packageLock.version, version.versionName);
  assert.equal(packageLock.packages[''].version, version.versionName);
  assert.match(indexHtml, new RegExp(`const APP_VERSION='${version.versionName.replaceAll('.', '\\.')}'`));
  for (const pattern of ['node_modules/', 'www/', 'android/', '*.jks', '*.keystore', '.env']) {
    assert.ok(gitignore.split(/\r?\n/).includes(pattern), `.gitignore must include ${pattern}`);
  }
  assert.equal(existsSync(join(root, 'android')), false, 'generated Android project must not be committed');
});

test('Android configure script injects version and env-based release signing', () => {
  const temp = mkdtempSync(join(tmpdir(), 'bedc-android-config-'));
  const gradlePath = join(temp, 'build.gradle');
  const template = `android {
    defaultConfig {
        versionCode 1
        versionName "1.0"
    }
    buildTypes {
        release {
            minifyEnabled false
        }
    }
}
`;
  try {
    writeFileSync(gradlePath, template);
    mkdirSync(join(temp, 'src/main'), { recursive: true });
    const manifestPath = join(temp, 'src/main/AndroidManifest.xml');
    writeFileSync(manifestPath, '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="BEDC" />\n</manifest>\n');
    execFileSync(process.execPath, [join(root, 'scripts/configure-android.mjs'), gradlePath], {
      env: {
        ...process.env,
        BUILD_TYPE: 'release',
        ANDROID_KEYSTORE_PATH: '/tmp/example.keystore',
        ANDROID_KEYSTORE_PASSWORD: 'not-a-real-password',
        ANDROID_KEY_ALIAS: 'example',
        ANDROID_KEY_PASSWORD: 'not-a-real-key-password',
      },
      encoding: 'utf8',
    });
    const configured = readFileSync(gradlePath, 'utf8');
    const version = JSON.parse(read('android-version.json'));
    assert.match(configured, new RegExp(`versionCode ${version.versionCode}`));
    assert.match(configured, new RegExp(`versionName "${version.versionName.replaceAll('.', '\\.')}"`));
    assert.match(configured, /signingConfigs \{/);
    assert.match(configured, /System\.getenv\('ANDROID_KEYSTORE_PATH'\)/);
    assert.match(configured, /signingConfig signingConfigs\.release/);
    assert.doesNotMatch(configured, /not-a-real-password/);
    const manifest = readFileSync(manifestPath, 'utf8');
    assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
    assert.match(manifest, /android\.permission\.SCHEDULE_EXACT_ALARM/);
    execFileSync(process.execPath, [join(root, 'scripts/configure-android.mjs'), gradlePath], {
      env: { ...process.env, BUILD_TYPE: 'debug' },
      encoding: 'utf8',
    });
    const manifestAgain = readFileSync(manifestPath, 'utf8');
    assert.equal((manifestAgain.match(/POST_NOTIFICATIONS/g) || []).length, 1);
    assert.equal((manifestAgain.match(/SCHEDULE_EXACT_ALARM/g) || []).length, 1);

    writeFileSync(gradlePath, template);
    assert.throws(
      () => execFileSync(process.execPath, [join(root, 'scripts/configure-android.mjs'), gradlePath], {
        env: { ...process.env, BUILD_TYPE: 'release', ANDROID_KEYSTORE_PATH: '', ANDROID_KEYSTORE_PASSWORD: '', ANDROID_KEY_ALIAS: '', ANDROID_KEY_PASSWORD: '' },
        encoding: 'utf8',
        stdio: 'pipe',
      }),
      /Release signing is not configured/,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('backup version 3 includes counts and checksum and rejects tampering', () => {
  const { sandbox } = loadStorageFunctions();
  sandbox.__setConsumption(sandbox.blankConsumption());
  const backup = plain(sandbox.buildBackup());
  assert.equal(backup.version, 3);
  assert.equal(backup.appVersion, '1.4.6');
  assert.equal(backup.counts.operationsEvents, 0);
  assert.equal(backup.counts.archiveReports, 0);
  assert.match(backup.checksum, /^cyrb53:[0-9a-f]{16}$/);
  assert.equal(sandbox.validateBackup(structuredClone(backup)), true);

  const tampered = structuredClone(backup);
  tampered.records.substationName = 'Changed after export';
  assert.throws(() => sandbox.validateBackup(tampered), /checksum does not match/);

  const wrongCounts = structuredClone(backup);
  wrongCounts.counts.archiveReports = 99;
  assert.throws(() => sandbox.validateBackup(wrongCounts), /record counts do not match/);

  // Older plain backups remain valid without counts or checksum.
  assert.equal(loadAppFunctions().validateBackup(structuredClone(sampleBackup)), true);
  const v2 = structuredClone(sampleBackup);
  v2.version = 2;
  assert.equal(loadAppFunctions().validateBackup(v2), true);
});

test('optional encrypted backup round-trips and wrong password fails safely', async () => {
  const { sandbox } = loadStorageFunctions();
  sandbox.__setConsumption(sandbox.blankConsumption());
  const backup = plain(sandbox.buildBackup());
  const encrypted = plain(await sandbox.encryptBackup(backup, 'correct horse battery'));
  assert.equal(encrypted.encrypted, true);
  assert.equal(encrypted.encryption.algorithm, 'AES-GCM');
  assert.equal(encrypted.encryption.kdf, 'PBKDF2');
  assert.equal(encrypted.records, undefined, 'plaintext records are not present');
  assert.equal(sandbox.isEncryptedBackup(encrypted), true);

  const decrypted = plain(await sandbox.decryptBackup(encrypted, 'correct horse battery'));
  assert.deepEqual(decrypted, backup);
  assert.equal(sandbox.validateBackup(decrypted), true);
  await assert.rejects(
    () => sandbox.decryptBackup(encrypted, 'wrong password'),
    /password is incorrect or the encrypted backup file is damaged/,
  );
  await assert.rejects(() => sandbox.encryptBackup(backup, 'short'), /at least 8 characters/);
  assert.match(indexHtml, /leave the password blank for a plain backup/i);
  assert.match(indexHtml, /decryptBackup\(parsed,password\)/);
  assert.match(indexHtml, /id="restoreBackupPassword" type="password"/);
});

test('archived reports are immutable snapshots under later renames', () => {
  const { sandbox, store } = loadStorageFunctions();
  const result = sandbox.saveReportToArchive(
    'daily',
    'Daily Availability Report · 14 Dec 2026',
    '*Example Substation Daily Report*\nExample feeder availability = 1:00',
  );
  assert.equal(result.duplicate, false);
  assert.equal(result.record.snapshot.substationName, 'Example Substation');
  assert.equal(result.record.snapshot.appVersion, '1.4.6');
  const saved = JSON.parse(store.get('bedc_substation_report_archive_v1'));
  assert.equal(saved[0].body.includes('Example Substation'), true);
  // Renaming settings must not rewrite archived title/body.
  assert.doesNotMatch(indexHtml, /renameArchivedReport/);
  assert.match(indexHtml, /Archived reports keep the substation and feeder names used when they were saved/);
});

test('storage protection summary and backup reminder are clear', () => {
  const { sandbox } = loadStorageFunctions();
  const nowMs = new Date(2026, 11, 14, 12).getTime();
  assert.match(sandbox.backupReminderText(null, nowMs), /No backup download has been recorded/);
  assert.match(
    sandbox.backupReminderText(nowMs - 8 * 86400000, nowMs),
    /last recorded backup download was 8 day\(s\) ago/,
  );
  assert.match(sandbox.backupReminderText(nowMs - 86400000, nowMs), /Last recorded backup download/);
  const lines = [...sandbox.storageProtectionSummary({
    localBytes: 2048,
    estimate: { usage: 90, quota: 100 },
    persisted: false,
    lastBackupAt: null,
    nowMs,
  })];
  assert.match(lines.join('\n'), /2\.0 KB/);
  assert.match(lines.join('\n'), /90%/);
  assert.match(lines.join('\n'), /Storage is nearly full/);
  assert.match(lines.join('\n'), /Persistent storage is not granted/);
  assert.match(indexHtml, /requestPersistentStorageBtn/);
  assert.match(indexHtml, /navigator\.storage\.persist\(\)/);
});


test('phase 7 timer updates live values without rebuilding the page every second', () => {
  assert.match(indexHtml, /function renderLive\(\)/);
  assert.match(indexHtml, /data-feeder-card=/);
  assert.match(indexHtml, /data-live-remaining/);
  assert.match(indexHtml, /data-dashboard-status/);
  assert.match(indexHtml, /data-report-on=/);
  assert.match(indexHtml, /if\(afterSignature!==beforeSignature\|\|afterSignature!==lastLiveEventSignature\)render\(\{preserveLoad:true\}\);else renderLive\(\);refreshLoadRowsIfActivationChanged\(\);/);
  assert.doesNotMatch(indexHtml, /setInterval\(\(\)=>\{if\(backupRestoreReloadPending\)return;try\{const beforeSignature=liveEventSignature\(\);normalizeTimeline\(\);save\(\);\s*render\(\{preserveLoad:true\}\);/);
});

test('phase 7 dialogs trap focus, close with Escape and restore focus', () => {
  assert.match(indexHtml, /role="dialog" aria-modal="true" aria-labelledby="modalTitle"/);
  assert.match(indexHtml, /role="dialog" aria-modal="true" aria-labelledby="sessionModalTitle"/);
  assert.match(indexHtml, /dialog\.setAttribute\('aria-modal','true'\)/);
  assert.match(indexHtml, /function openModalDialog\(backdrop,initialFocus,close\)/);
  assert.match(indexHtml, /function closeModalDialog\(backdrop,restoreFocus=true\)/);
  assert.match(indexHtml, /event\.key==='Escape'/);
  assert.match(indexHtml, /event\.key!=='Tab'/);
  assert.match(indexHtml, /entry\.returnFocus\.focus\(\)/);
  assert.match(indexHtml, /modalDialogStack/);
  assert.match(indexHtml, /openModalDialog\(\$\('modal'\),\$\('mFeeder'\)/);
  assert.match(indexHtml, /openModalDialog\(\$\('sessionModal'\),\$\('sessionStartInput'\)/);
  assert.match(indexHtml, /openModalDialog\(modal,area/);
});


test('all in-app boxes stay centred with tall content constrained to the viewport', () => {
  // Generic dialogs, manual/session modals and the PWA update confirmation
  // share .modal-backdrop; archive copy fallback has its own backdrop.
  assert.match(indexHtml, /\.modal-backdrop\{[^}]*position:fixed;inset:0;[^}]*align-items:center;justify-content:center;padding:16px\}/);
  assert.match(indexHtml, /\.archive-copy-modal\{[^}]*position:fixed;inset:0;[^}]*display:flex;align-items:center;justify-content:center;padding:16px\}/);

  const mobileStart = indexHtml.indexOf('@media(max-width:700px)');
  assert.notEqual(mobileStart, -1);
  const mobileCss = indexHtml.slice(mobileStart, indexHtml.indexOf('@media(prefers-reduced-motion:reduce)', mobileStart));
  assert.match(mobileCss, /\.modal-backdrop,\.archive-copy-modal\{padding:10px;align-items:center;justify-content:center;overflow:auto;overscroll-behavior:contain\}/);
  assert.doesNotMatch(mobileCss, /\.modal-backdrop,\.archive-copy-modal\{[^}]*align-items:flex-start/);
  assert.match(mobileCss, /\.modal,\.archive-copy-dialog\{max-height:calc\(100dvh - 20px\);overflow:auto;overscroll-behavior:contain\}/);
});


test('all browser boxes are replaced with queued accessible in-app dialogs', async () => {
  assert.doesNotMatch(indexHtml, /\b(?:alert|confirm|prompt)\s*\(/);
  assert.doesNotMatch(indexHtml, /\bwindow\.(?:alert|confirm|prompt)\b/);
  assert.match(indexHtml, /function showAppAlert\(/);
  assert.match(indexHtml, /function showAppConfirm\(/);
  assert.match(indexHtml, /function showAppPrompt\(/);
  assert.match(indexHtml, /function showAppChoice\(/);

  const makeElement = (tagName = 'div') => {
    const classes = new Set();
    const element = {
      tagName: tagName.toUpperCase(), id: '', className: '', textContent: '', value: '',
      hidden: false, disabled: false, removed: false, isConnected: true, offsetParent: {},
      children: [], attributes: {}, listeners: {}, style: {}, dataset: {},
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { this.attributes[name] = value; },
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      append(...children) { children.forEach((child) => this.appendChild(child)); },
      addEventListener(type, handler) { this.listeners[type] = handler; },
      querySelectorAll(selector) {
        const found = [];
        const visit = (node) => {
          for (const child of node.children || []) {
            if (/button|input|select|textarea/.test(selector) && ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(child.tagName)) found.push(child);
            visit(child);
          }
        };
        visit(this);
        return found;
      },
      contains(node) {
        if (node === this) return true;
        return (this.children || []).some((child) => child.contains?.(node));
      },
      focus() { document.activeElement = this; },
      remove() {
        this.removed = true; this.isConnected = false;
        if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
      },
    };
    return element;
  };
  const body = makeElement('body');
  const documentListeners = {};
  const document = {
    body,
    activeElement: null,
    createElement: makeElement,
    addEventListener(type, handler) { documentListeners[type] = handler; },
    getElementById(id) {
      const visit = (node) => {
        if (node.id === id && !node.removed) return node;
        for (const child of node.children || []) { const hit = visit(child); if (hit) return hit; }
        return null;
      };
      return visit(body);
    },
  };
  const opener = makeElement('button');
  opener.id = 'opener'; opener.textContent = 'Open';
  body.appendChild(opener);
  opener.focus();
  const sandbox = { console, document, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  const keydownStart = indexHtml.indexOf("document.addEventListener('keydown'");
  assert.notEqual(keydownStart, -1);
  const keydownEnd = indexHtml.indexOf('\n});', keydownStart) + 4;
  const code = [
    'let appDialogQueue=[]; let appDialogActive=false; let appDialogSequence=0;',
    'let activeModalBackdrop=null; let activeModalClose=null; let modalReturnFocus=null; let modalDialogStack=[];',
    ...['queueAppDialog', 'processAppDialogQueue', 'showAppAlert', 'showAppConfirm', 'showAppChoice', 'showAppPrompt',
      'modalFocusableElements', 'syncActiveModalDialog', 'openModalDialog', 'closeModalDialog']
      .map((name) => extractFunction(indexHtml, name)),
    indexHtml.slice(keydownStart, keydownEnd),
  ].join('\n');
  vm.runInContext(code, sandbox, { filename: 'extracted-app-dialogs.js' });
  const dialogButtons = () => body.children.at(-1).children[0].children.at(-1).children;

  // Destructive confirmation focuses Cancel; Escape dismisses and restores focus.
  const destructive = sandbox.showAppConfirm('This cannot be undone.', {
    title: 'Delete record?', confirmLabel: 'Delete record', destructive: true,
  });
  assert.equal(body.children.at(-1).children[0].attributes.role, 'alertdialog');
  assert.deepEqual(dialogButtons().map((b) => b.textContent), ['Cancel', 'Delete record']);
  assert.equal(document.activeElement.textContent, 'Cancel');
  documentListeners.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(await destructive, false);
  assert.equal(document.activeElement, opener);

  // Dialogs queue instead of stacking over each other.
  const first = sandbox.showAppAlert('First message', { title: 'First' });
  const second = sandbox.showAppAlert('Second message', { title: 'Second' });
  assert.equal(body.children.filter((x) => x.className.includes('app-dialog-backdrop')).length, 1);
  assert.match(body.children.at(-1).children[0].children[1].textContent, /First message/);
  dialogButtons()[0].onclick();
  assert.equal(await first, undefined);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(body.children.at(-1).children[0].children[1].textContent, /Second message/);
  const secondBackdrop = body.children.at(-1);
  secondBackdrop.listeners.click({ target: secondBackdrop });
  assert.equal(await second, undefined);

  // Required prompt stays open on blank input, then returns trimmed text.
  const promptPromise = sandbox.showAppPrompt('Allowance exhausted.', {
    title: 'Override reason required', label: 'Override reason', required: true,
    errorMessage: 'Enter the override reason before switching ON.',
    confirmLabel: 'Switch ON with override',
  });
  const promptDialog = body.children.at(-1).children[0];
  const textarea = promptDialog.children[2].children[1];
  assert.equal(document.activeElement, textarea);
  dialogButtons()[1].onclick();
  assert.equal(promptDialog.children[3].hidden, false);
  assert.match(promptDialog.children[3].textContent, /Enter the override reason/);
  textarea.value = '  Approved by control  ';
  dialogButtons()[1].onclick();
  assert.equal(await promptPromise, 'Approved by control');

  // Restore safety choice uses explicit labels rather than OK/Cancel meanings.
  const choice = sandbox.showAppChoice('Choose before restoring.', {
    title: 'Safety backup before restore?', dismissValue: false,
    actions: [
      { label: 'Continue without safety backup', value: false, className: 'btn-light' },
      { label: 'Download safety backup', value: true, className: 'btn-primary', initialFocus: true },
    ],
  });
  assert.deepEqual(dialogButtons().map((b) => b.textContent), ['Continue without safety backup', 'Download safety backup']);
  assert.equal(document.activeElement.textContent, 'Download safety backup');
  dialogButtons()[0].onclick();
  assert.equal(await choice, false);

  // A dialog over an existing modal closes alone and returns focus into it.
  const underlying = makeElement('div');
  underlying.className = 'modal-backdrop';
  const underlyingButton = makeElement('button');
  underlyingButton.textContent = 'Save start time';
  underlying.appendChild(underlyingButton);
  body.appendChild(underlying);
  let underlyingClosed = false;
  sandbox.openModalDialog(underlying, underlyingButton, () => {
    underlyingClosed = true;
    sandbox.closeModalDialog(underlying);
  });
  const overModal = sandbox.showAppAlert('Check the date.', { title: 'Check session start' });
  documentListeners.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(await overModal, undefined);
  assert.equal(underlyingClosed, false);
  assert.equal(underlying.classList.contains('show'), true);
  assert.equal(document.activeElement, underlyingButton);
  documentListeners.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(underlyingClosed, true);
});

test('zero allowance produces only exhausted alert and Trends wording is current', () => {
  const sandbox = {
    console,
    alertSettings: { lowAllowanceMinutes: 60, phaseImbalancePercent: 20 },
    operationalDateForData: () => '2026-12-17',
    localDateKey: () => '2026-12-17',
    completedOperationalDates: () => [],
    formatDateKey: (value) => value,
    loadData: { version: 2, days: {}, undated: {} },
    countLoadReadings: () => ({ undated: 0 }),
    activeOutgoing: () => [{ id: '11a', name: 'Distinct Feeder' }],
    activeIsolators: () => [],
    allowanceAt: () => 5,
    now: () => 1000,
    fmtDuration: (ms) => `${Math.round(ms / 60000)} mins`,
    LEGACY_LOAD_MAP: { '11a': { R: 'r', Y: 'y', B: 'b' } },
    latestHourlyReading: () => null,
    phaseImbalance: () => null,
    currentState: () => ({ states: { '11a': true }, used: { '11a': 5 * 3600000 } }),
    isOffDutyPaused: () => false,
  };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(indexHtml, 'collectOperationalAlerts'), sandbox);
  assert.deepEqual([...sandbox.collectOperationalAlerts().map((x) => x.title)], ['Distinct Feeder: allowance exhausted']);
  sandbox.currentState = () => ({ states: { '11a': true }, used: { '11a': 4.5 * 3600000 } });
  assert.deepEqual([...sandbox.collectOperationalAlerts().map((x) => x.title)], ['Distinct Feeder: low supply allowance']);
  assert.doesNotMatch(indexHtml, /does not (?:yet )?store dated daily load history/);
  assert.match(indexHtml, /Dated readings are stored by operational date/);
});


test('Android notifications plan selected future alerts and PWA posts all active alerts through service worker', async () => {
  let currentNow = new Date(2026, 11, 17, 9, 30).getTime();
  const at = (hour, minute = 0) => new Date(2026, 11, 17, hour, minute).getTime();
  const events = [
    { id: 'n33', feeder: '33', action: 'ON', time: at(0), order: 1, source: 'manual' },
    { id: 'nalpha', feeder: '11a', action: 'ON', time: at(6), order: 2, source: 'manual' },
    { id: 'nbeta', feeder: '11b', action: 'ON', time: at(8), order: 3, source: 'manual' },
  ];
  const equipment = [
    { id: 'equip-due', name: 'Distinct Breaker', nextDue: '2026-12-17', status: 'open' },
    { id: 'equip-future', name: 'Distinct Transformer', nextDue: '2026-12-20', status: 'monitor' },
    { id: 'equip-closed', name: 'Closed Item', nextDue: '2026-12-17', status: 'closed' },
  ];
  const scheduledCalls = [];
  const cancelledCalls = [];
  const plugin = {
    checkPermissions: async () => ({ display: 'granted' }),
    requestPermissions: async () => ({ display: 'granted' }),
    checkExactNotificationSetting: async () => ({ exact_alarm: 'granted' }),
    schedule: async (options) => scheduledCalls.push(options),
    cancel: async (options) => cancelledCalls.push(options),
  };
  const app = loadAppFunctions({}, {
    data: { start: at(0), operationalDate: '2026-12-17', events: structuredClone(events) },
    now: () => currentNow,
    feederNames: { '11a': 'Distinct Alpha feeder', '11b': 'Distinct Beta feeder' },
    feederAllowances: { '11a': 5, '11b': 2, '11c': 5, '11d': 5 },
    equipmentRecords: structuredClone(equipment),
    window: {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: { LocalNotifications: plugin },
      },
    },
  });

  const plans = app.plannedNotifications(currentNow);
  const byKey = new Map(plans.map((plan) => [plan.key, plan]));
  assert.equal(byKey.get('low-allowance:11a:2026-12-17').at, at(10));
  assert.equal(byKey.get('allowance-exhausted:11a:2026-12-17').at, at(11));
  assert.equal(byKey.get('low-allowance:11b:2026-12-17').active, true);
  assert.equal(byKey.get('allowance-exhausted:11b:2026-12-17').at, at(10));
  assert.equal(byKey.get('rollover-overdue:2026-12-17').at, new Date(2026, 11, 18).getTime());
  assert.equal(byKey.get('inspection-due:equip-due:2026-12-17').active, true);
  assert.equal(byKey.get('inspection-due:equip-future:2026-12-20').at, new Date(2026, 11, 20).getTime());
  assert.equal(byKey.has('inspection-due:equip-closed:2026-12-17'), false);
  assert.ok(plans.every((plan) => Number.isInteger(plan.id) && plan.id > 0));

  const first = await app.syncOperationalNotifications();
  assert.equal(first.ok, true, first.error?.stack || JSON.stringify(first));
  assert.equal(scheduledCalls.length, 1);
  assert.equal(scheduledCalls[0].notifications.length, plans.length);
  assert.ok(scheduledCalls[0].notifications.every((item) => item.schedule.allowWhileIdle === true));
  const second = await app.syncOperationalNotifications();
  assert.equal(second.unchanged, true);
  assert.equal(scheduledCalls.length, 1, 'repeated sync must not schedule duplicates');

  app.equipmentRecords = [];
  app.data.events.push({ id: 'nbeta-off', feeder: '11b', action: 'OFF', time: currentNow, order: 4, source: 'manual' });
  const third = await app.syncOperationalNotifications();
  assert.equal(third.ok, true);
  assert.equal(cancelledCalls.length, 1);
  const cancelledIds = cancelledCalls[0].notifications.map((item) => item.id);
  assert.ok(cancelledIds.includes(app.notificationIdForKey('allowance-exhausted:11b:2026-12-17')));
  assert.ok(cancelledIds.includes(app.notificationIdForKey('inspection-due:equip-future:2026-12-20')));
  assert.equal(app.notificationState.delivered['low-allowance:11b:2026-12-17'], undefined);

  const browserNotes = [];
  class FakeNotification {
    static permission = 'granted';
    constructor(title, options) { browserNotes.push({ title, options }); }
  }
  const serviceWorkerNotes = [];
  const webEquipment = structuredClone(equipment);
  webEquipment.push(
    { id: 'equip-defect', name: 'Defective Breaker', condition: 'defect', status: 'open', category: 'Breaker', observations: 'Trip coil failed.' },
    { id: 'equip-attention', name: 'Warm Transformer', condition: 'attention', status: 'monitor', category: 'Transformer', observations: 'Temperature rising.' },
  );
  const webApp = loadAppFunctions({}, {
    data: { start: at(0), operationalDate: '2026-12-17', events: structuredClone(events) },
    now: () => currentNow,
    feederNames: { '11a': 'Distinct Alpha feeder', '11b': 'Distinct Beta feeder' },
    feederAllowances: { '11a': 5, '11b': 2, '11c': 5, '11d': 5 },
    equipmentRecords: webEquipment,
    faultRecords: [{ id: 'fault-open', feeder: '11a', cause: 'Earth fault', description: 'Patrol requested.', startAt: at(9), restoredAt: null }],
    window: {},
    navigator: { serviceWorker: { ready: Promise.resolve({ showNotification: async (title, options) => serviceWorkerNotes.push({ title, options }) }) } },
    Notification: FakeNotification,
  });
  await webApp.syncOperationalNotifications();
  await webApp.syncOperationalNotifications();
  assert.deepEqual(browserNotes, []);
  assert.deepEqual(serviceWorkerNotes.map((item) => item.title).sort(), [
    'Distinct Beta feeder: low supply allowance',
    'Equipment defect: Defective Breaker',
    'Equipment requires attention: Warm Transformer',
    'Inspection due: Distinct Breaker',
    'Inspection due: Distinct Transformer',
    'Ongoing outage: Distinct Alpha feeder',
    'Operational day rollover overdue',
  ]);
  assert.ok(serviceWorkerNotes.every((item) => item.options.icon === 'icon-192.png' && item.options.tag));
  await webApp.sendTestNotification();
  assert.equal(serviceWorkerNotes.at(-1).title, 'BEDC Logbook test notification');

  const lateNow = new Date(2026, 11, 17, 23, 30).getTime();
  const lateApp = loadAppFunctions({}, {
    data: { start: at(0), operationalDate: '2026-12-17', events: [
      { id: 'late33', feeder: '33', action: 'ON', time: at(0), order: 1, source: 'manual' },
      { id: 'latealpha', feeder: '11a', action: 'ON', time: at(23), order: 2, source: 'manual' },
    ] },
    now: () => lateNow,
    feederAllowances: { '11a': 5, '11b': 2, '11c': 5, '11d': 5 },
  });
  const lateKeys = lateApp.plannedNotifications(lateNow).map((plan) => plan.key);
  assert.equal(lateKeys.some((key) => key.startsWith('low-allowance:11a:')), false);
  assert.equal(lateKeys.some((key) => key.startsWith('allowance-exhausted:11a:')), false);
  assert.ok(lateKeys.includes('rollover-overdue:2026-12-17'));

  const packageJson = JSON.parse(read('package.json'));
  const packageLock = JSON.parse(read('package-lock.json'));
  assert.equal(packageJson.dependencies['@capacitor/local-notifications'], '7.0.7');
  assert.equal(packageLock.packages['node_modules/@capacitor/local-notifications'].version, '7.0.7');
  assert.equal(packageLock.packages['node_modules/@capacitor/local-notifications'].peerDependencies['@capacitor/core'], '>=7.0.0');
  assert.match(read('capacitor.config.ts'), /LocalNotifications/);
  assert.match(indexHtml, /id="enableBrowserAlertsBtn" type="button">Enable notifications/);
  assert.match(indexHtml, /id="testNotificationBtn" type="button">Send test notification/);
  assert.match(indexHtml, /\.schedule-card-text\{[^}]*color:#fff[^}]*font-weight:700/);
  assert.match(indexHtml, /scheduleText\?`<div class="schedule-card-text" data-live-schedule/);
  assert.match(indexHtml, /\.schedule-card-text:empty\{display:none\}/);
  assert.match(read('service-worker.js'), /notificationclick/);
});

test('phase 7 labels, touch targets and mobile tables are present', () => {
  for (const label of [
    'for="missingReadingsStart"', 'for="missingReadingsEnd"',
    'aria-label="Search outage and fault records"',
    'aria-label="Filter outage records by status"',
    'aria-label="Search equipment inspection records"',
    'aria-label="Filter inspections by follow-up status"',
    'for="pdfPreparedBy"', 'for="settingIncName_${i+1}"',
    'for="settingAllowance_${d.id}"',
  ]) assert.ok(indexHtml.includes(label), `missing label ${label}`);
  assert.match(indexHtml, /button\{min-height:44px\}/);
  assert.match(indexHtml, /\.log-actions button,\.fault-row-actions button,\.equipment-row-actions button/);
  assert.match(indexHtml, /@media\(max-width:700px\)\{[\s\S]*\.fault-table td:before,\.equipment-table td:before\{content:attr\(data-label\)/);
  assert.match(indexHtml, /<td data-label="Feeder">/);
  assert.match(indexHtml, /<td data-label="Inspection date">/);
  assert.match(indexHtml, /aria-label="Outage and fault records"/);
  assert.match(indexHtml, /aria-label="Equipment inspection records"/);
});

test('phase 7 static IDs are unique and banners are deduplicated', () => {
  const ids = [...indexHtml.matchAll(/\bid="([^"$]+)"/g)].map((match) => match[1]);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual([...new Set(duplicates)], []);
  assert.match(indexHtml, /id="refreshTrendsDynamicBtn"/);
  assert.match(indexHtml, /id="trendSummaryDynamic"/);
  assert.match(indexHtml, /id="trendEnergyDynamic"/);
  assert.match(indexHtml, /function showAppErrorBanner\(message\)/);
  assert.match(indexHtml, /document\.getElementById\('appErrorBanner'\)/);
  assert.match(indexHtml, /existingBanner\.dataset\.alertCount!==bannerKey/);
  assert.match(indexHtml, /warningEl\.textContent!==warningText/);
  assert.match(indexHtml, /document\.getElementById\('pwaUpdateBanner'\)/);
});

test('phase 7 manifest includes a padded maskable icon in the app shell', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  const maskable = manifest.icons.find((icon) => icon.purpose === 'maskable');
  assert.equal(maskable.src, './icon-maskable-512.svg');
  assert.equal(existsSync(join(root, 'icon-maskable-512.svg')), true);
  assert.match(read('service-worker.js'), /icon-maskable-512\.svg/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
  assert.match(indexHtml, /apple-touch-icon\.png" sizes="180x180"/);
});


test('approved transformer icon assets have expected dimensions and references', () => {
  const pngSize = (path) => {
    const bytes = readFileSync(join(root, path));
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${path} is a PNG`);
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  };
  assert.deepEqual(pngSize('icon-192.png'), [192, 192]);
  assert.deepEqual(pngSize('icon-512.png'), [512, 512]);
  assert.deepEqual(pngSize('apple-touch-icon.png'), [180, 180]);
  assert.deepEqual(pngSize('assets/icon.png'), [512, 512]);
  assert.deepEqual(pngSize('assets/splash.png'), [512, 512]);

  for (const [path, size] of [
    ['icon-192.svg', 192],
    ['icon-512.svg', 512],
    ['apple-touch-icon.svg', 180],
    ['icon-maskable-512.svg', 512],
    ['assets/icon.svg', 512],
    ['assets/splash.svg', 512],
  ]) {
    const svg = read(path);
    assert.match(svg, new RegExp(`width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"`));
    assert.match(svg, /fill="#141549"/);
    assert.match(svg, /href="data:image\/png;base64,/);
  }

  for (const [svgPath, pngPath] of [
    ['icon-192.svg', 'icon-192.png'],
    ['icon-512.svg', 'icon-512.png'],
    ['apple-touch-icon.svg', 'apple-touch-icon.png'],
    ['assets/icon.svg', 'assets/icon.png'],
    ['assets/splash.svg', 'assets/splash.png'],
  ]) {
    const embedded = read(svgPath).match(/href="data:image\/png;base64,([^"]+)"/)[1];
    assert.equal(embedded, readFileSync(join(root, pngPath)).toString('base64'), `${svgPath} embeds ${pngPath}`);
  }

  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, '#141549');
  assert.equal(manifest.theme_color, '#141549');
  assert.deepEqual(manifest.icons.map((icon) => icon.src), [
    './icon-192.svg',
    './icon-512.svg',
    './icon-maskable-512.svg',
  ]);
  assert.match(indexHtml, /<meta name="theme-color" content="#141549">/);
  assert.match(indexHtml, /rel="icon" href="\.\/icon-192\.svg" sizes="192x192" type="image\/svg\+xml"/);
  assert.match(indexHtml, /rel="apple-touch-icon" href="\.\/apple-touch-icon\.png" sizes="180x180"/);
  assert.match(read('capacitor.config.ts'), /backgroundColor: '#141549'/);
  const serviceWorker = read('service-worker.js');
  assert.match(serviceWorker, /bedc-substation-logbook-pwa-v104/);
  for (const path of ['./icon-192.svg', './icon-512.svg', './icon-maskable-512.svg', './apple-touch-icon.svg']) {
    assert.ok(serviceWorker.includes(`"${path}"`), `service worker caches ${path}`);
  }
});

test('load slot feeder status reads recorded events without a global events variable', () => {
  const start = new Date(2026, 0, 1).getTime();
  const app = loadAppFunctions({}, {
    data: {
      start,
      operationalDate: '2026-01-01',
      events: [
        { id: 'incomer-on', feeder: '33', action: 'ON', time: start + 10 * 60000, order: 1 },
        { id: 'feeder-on', feeder: '11a', action: 'ON', time: start + 20 * 60000, order: 2 },
      ],
    },
  });

  const inService = app.loadSlotFeederStatus(0, '11a', '2026-01-01');
  assert.equal(inService.disabled, false);
  assert.equal(inService.text, '');

  const open = app.loadSlotFeederStatus(0, '11b', '2026-01-01');
  assert.equal(open.disabled, true);
  assert.equal(open.text, 'Open');

  const tripped = loadAppFunctions().loadSlotFeederStatus(0, '11a', '2026-01-01');
  assert.equal(tripped.disabled, true);
  assert.equal(tripped.text, 'Trip');
});

test('Load rows show Trip or Open instead of retained phase currents', () => {
  const dateKey = '2026-12-14';
  const start = new Date(2026, 11, 14).getTime();
  const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  const storedRows = () => ({
    11: { incomer: '100', fedR: '12', fedY: '13', fedB: '14', fedEnergy: '90' },
    12: { incomer: '102', fedR: '14', fedY: '18', fedB: '23', fedEnergy: '91' },
  });

  const render = (events, nowTime) => {
    const app = loadAppFunctions(storedRows(), {
      selectedLoadDate: dateKey,
      data: { start, operationalDate: dateKey, events },
      now: () => nowTime,
    });
    const elements = { loadHead: { innerHTML: '' }, loadRows: { innerHTML: '' } };
    app.$ = (id) => elements[id];
    app.document = { querySelectorAll: () => [] };
    app.renderLoadDateControls = () => {};
    app.activeLoadColumns = () => [
      { field: 'incomer', label: 'Incomer Energy (MWh)', cls: 'energy-in' },
      { field: 'fedR', label: 'Fed. Polytechnic feeder R(A)', cls: 'fed' },
      { field: 'fedY', label: 'Fed. Polytechnic feeder Y(A)', cls: 'fed' },
      { field: 'fedB', label: 'Fed. Polytechnic feeder B(A)', cls: 'fed' },
      { field: 'fedEnergy', label: 'Fed. Polytechnic feeder Energy (MWh)', cls: 'fed' },
    ];
    app.renderLoadRows();
    const input = (timeKey, field) => {
      const match = elements.loadRows.innerHTML.match(
        new RegExp(`<input[^>]*data-load-time="${timeKey}" data-load-field="${field}"[^>]*>`),
      );
      assert.ok(match, `missing rendered ${field} input for ${timeKey}`);
      return match[0];
    };
    const value = (timeKey, field) => input(timeKey, field).match(/ value="([^"]*)"/)[1];
    return { app, input, value };
  };

  // Deleted-log state from the user report: currents and energy were entered,
  // then no feeder events remain. Past current cells must read Trip.
  const tripped = render([], at(15, 0, 17));
  for (const [timeKey, energy, incomer] of [['11', '90', '100'], ['12', '91', '102']]) {
    for (const field of ['fedR', 'fedY', 'fedB']) {
      assert.equal(tripped.value(timeKey, field), 'Trip');
      assert.match(tripped.input(timeKey, field), / disabled /);
      assert.match(tripped.input(timeKey, field), /Trip, stored current reading hidden/);
      assert.match(tripped.input(timeKey, field), /Stored current reading hidden while Trip/);
      assert.doesNotMatch(tripped.input(timeKey, field), /reading retained/);
    }
    assert.equal(tripped.value(timeKey, 'fedEnergy'), energy,
      'cumulative feeder energy remains visible');
    assert.equal(tripped.value(timeKey, 'incomer'), incomer,
      'cumulative incomer energy remains visible');
  }
  assert.deepEqual(plain(tripped.app.loadData.days[dateKey]), storedRows(),
    'rendering Trip preserves the stored currents for possible log restoration');
  const effective = tripped.app.effectiveLoadValues(11, dateKey);
  assert.equal(effective.fedR, undefined, 'hidden Trip currents stay excluded from calculations');
  assert.equal(effective.fedEnergy, '90');
  assert.equal(effective.incomer, '100');

  const open = render([
    { id: 'supply-on', feeder: '33', action: 'ON', time: at(14, 11), order: 1 },
  ], at(15, 0, 17));
  for (const field of ['fedR', 'fedY', 'fedB']) {
    assert.equal(open.value('11', field), 'Open');
    assert.match(open.input('11', field), /Open, stored current reading hidden/);
  }
  assert.equal(open.value('11', 'fedEnergy'), '90');

  const inService = render([
    { id: 'supply-on', feeder: '33', action: 'ON', time: at(14, 11), order: 1 },
    { id: 'fed-on', feeder: '11b', action: 'ON', time: at(14, 11, 5), order: 2 },
  ], at(15, 0, 17));
  assert.equal(inService.value('11', 'fedR'), '12');
  assert.equal(inService.value('11', 'fedY'), '13');
  assert.equal(inService.value('11', 'fedB'), '14');
  assert.doesNotMatch(inService.input('11', 'fedR'), / disabled /);
  assert.equal(inService.value('11', 'fedEnergy'), '90');

  const future = render([], at(14, 11, 30));
  assert.equal(future.value('11', 'fedR'), '12', 'future-slot display remains unchanged');
  assert.match(future.input('11', 'fedR'), / disabled /);
  assert.match(future.input('11', 'fedR'), /reading retained/);
});


test('Load row activates automatically and Refresh preserves focused typed entry', () => {
  assert.match(indexHtml, /id="refreshLoadBtn"[^>]*>Refresh<\/button>/);
  assert.match(indexHtml, /\$\('refreshLoadBtn'\)\.onclick=\(\)=>refreshLoadRowsManually\(\);/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);

  const dateKey = '2026-12-16';
  const start = new Date(2026, 11, 16).getTime();
  const at = (hour, minute = 0, second = 0) => new Date(2026, 11, 16, hour, minute, second).getTime();
  let currentTime = at(7, 59, 59);
  const app = loadAppFunctions({}, {
    selectedLoadDate: dateKey,
    data: {
      start,
      operationalDate: dateKey,
      events: [
        { id: 'supply-on', feeder: '33', action: 'ON', time: at(7), order: 1 },
        { id: 'fed-on', feeder: '11b', action: 'ON', time: at(7, 5), order: 2 },
      ],
    },
    now: () => currentTime,
  });
  const elements = {
    loadHead: { innerHTML: '' },
    loadRows: { innerHTML: '' },
    loadSaveStatus: { textContent: '' },
    trendsPage: { hidden: true },
    dailyReportBox: { classList: { contains: () => false } },
  };
  let inputs = [];
  let renderCount = 0;
  const parseInputs = () => {
    inputs = [...elements.loadRows.innerHTML.matchAll(/<input[^>]*>/g)].map((match) => {
      const html = match[0];
      const attr = (name) => html.match(new RegExp(`${name}="([^"]*)"`))?.[1] || '';
      return {
        value: attr('value'),
        disabled: / disabled /.test(html),
        dataset: { loadTime: attr('data-load-time'), loadField: attr('data-load-field') },
        listeners: {},
        setCustomValidity() {},
        reportValidity() {},
        addEventListener(name, handler) { this.listeners[name] = handler; },
        dispatch(name) { this.listeners[name]?.(); },
      };
    });
  };
  app.$ = (id) => elements[id];
  app.document = {
    activeElement: null,
    querySelectorAll(selector) {
      assert.equal(selector, '[data-load-field]:not(:disabled)');
      renderCount += 1;
      parseInputs();
      return inputs.filter((input) => !input.disabled);
    },
    querySelector(selector) {
      assert.equal(selector, '[data-load-field][data-load-dirty="1"]');
      return inputs.find((input) => input.dataset.loadDirty === '1') || null;
    },
  };
  app.renderLoadDateControls = () => {};
  app.activeLoadColumns = () => [
    { field: 'incomer', label: 'Incomer Energy (MWh)', cls: 'energy-in' },
    { field: 'fedR', label: 'Fed. Polytechnic feeder R(A)', cls: 'fed' },
    { field: 'fedY', label: 'Fed. Polytechnic feeder Y(A)', cls: 'fed' },
    { field: 'fedB', label: 'Fed. Polytechnic feeder B(A)', cls: 'fed' },
    { field: 'fedEnergy', label: 'Fed. Polytechnic feeder Energy (MWh)', cls: 'fed' },
  ];
  app.saveReadings = () => true;
  app.renderDashboard = () => {};
  app.renderLoadTrends = () => {};
  app.setTimeout = (handler) => handler();
  const cell = (timeKey, field) => {
    const input = inputs.find((item) => item.dataset.loadTime === timeKey && item.dataset.loadField === field);
    assert.ok(input, `missing ${field} at ${timeKey}`);
    return input;
  };

  app.renderLoadRows();
  assert.equal(cell('07', 'fedR').disabled, true, '08:00 row is future at 07:59:59');
  currentTime = at(8);
  assert.equal(app.refreshLoadRowsIfActivationChanged(), true,
    'the one-second activation check rebuilds when the row becomes due');
  assert.equal(cell('07', 'fedR').disabled, false, '08:00 row activates without app refresh');
  assert.equal(app.refreshLoadRowsIfActivationChanged(), false,
    'unchanged activation state does not rebuild every second');

  app.data.events = [
    { id: 'supply-on', feeder: '33', action: 'ON', time: at(7), order: 1 },
  ];
  currentTime = at(8, 30);
  app.renderLoadRows();
  assert.equal(cell('07', 'fedR').value, 'Open');
  assert.equal(cell('07', 'fedR').disabled, true);
  app.data.events.push({ id: 'fed-on-late', feeder: '11b', action: 'ON', time: at(7, 50), order: 2 });
  assert.equal(app.refreshLoadRowsIfActivationChanged(), true,
    'feeder OFF to ON changes the activation signature');
  assert.equal(cell('07', 'fedR').disabled, false, 'Open row activates after feeder ON');

  app.data.events.push({ id: 'fed-off', feeder: '11b', action: 'OFF', time: at(7, 55), order: 3 });
  const beforeManualRefresh = renderCount;
  assert.equal(app.refreshLoadRowsManually(), true, 'Refresh button handler rebuilds the table');
  assert.equal(renderCount, beforeManualRefresh + 1);
  assert.equal(cell('07', 'fedR').value, 'Open');
  assert.match(elements.loadSaveStatus.textContent, /Load table refreshed/);

  app.data.events = app.data.events.filter((event) => event.id !== 'fed-off');
  assert.equal(app.refreshLoadRowsIfActivationChanged(), true);
  const typed = cell('07', 'fedR');
  app.document.activeElement = typed;
  typed.dispatch('focus');
  typed.value = '42';
  typed.dispatch('input');
  assert.equal(typed.dataset.loadDirty, '1');
  const htmlWhileTyping = elements.loadRows.innerHTML;
  app.data.events.push({ id: 'fed-off-again', feeder: '11b', action: 'OFF', time: at(7, 58), order: 4 });
  currentTime = at(8, 41);
  assert.equal(app.refreshLoadRowsIfActivationChanged(), false,
    'automatic refresh defers while a focused entry is uncommitted');
  assert.equal(app.pendingLoadActivationRefresh, true);
  assert.equal(elements.loadRows.innerHTML, htmlWhileTyping, 'typed entry is not erased');
  assert.equal(typed.value, '42');

  app.document.activeElement = null;
  typed.dispatch('blur');
  assert.equal(app.pendingLoadActivationRefresh, false,
    'deferred refresh runs after blur and commit');
  assert.equal(cell('07', 'fedR').value, 'Open');
  assert.equal(cell('07', 'fedR').disabled, true);
  assert.equal(app.loadData.days[dateKey]['07'].fedR, '42',
    'stored reading is preserved while the Open display hides it');
});


test('Trends renderer rebuilds its DOM and fills the energy chart', () => {
  class FakeElement {
    constructor(id, onInnerHTML = null) {
      this.id = id;
      this._innerHTML = '';
      this.onclick = null;
      this.onInnerHTML = onInnerHTML;
    }
    set innerHTML(value) {
      this._innerHTML = String(value);
      if (this.onInnerHTML) this.onInnerHTML(this._innerHTML);
    }
    get innerHTML() { return this._innerHTML; }
  }

  const elements = new Map();
  const host = new FakeElement('trendsPage', (html) => {
    for (const id of [...elements.keys()]) {
      if (id !== 'trendsPage') elements.delete(id);
    }
    for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
      elements.set(match[1], new FakeElement(match[1]));
    }
  });
  elements.set('trendsPage', host);
  // Simulate the static page before renderLoadTrends replaces the host HTML.
  const staticEnergyChart = new FakeElement('trendEnergyDynamic');
  elements.set('trendEnergyDynamic', staticEnergyChart);

  const sandbox = {
    console,
    $: (id) => elements.get(id) || null,
    activeOutgoing: () => [
      { id: '11a', name: 'Orhoerha/Emonu feeder' },
      { id: '11b', name: 'Fed. Polytechnic feeder' },
    ],
    activeIncomers: () => [{ name: '11kV Incomer 1' }],
    LEGACY_LOAD_MAP: {
      '11a': { R: 'orhoR', Y: 'orhoY', B: 'orhoB', energy: 'orhoEnergy' },
      '11b': { R: 'fedR', Y: 'fedY', B: 'fedB', energy: 'fedEnergy' },
    },
    trendRows: () => Array.from({ length: 24 }, (_, i) => ({
      key: String(i).padStart(2, '0'),
      time: `${String((i + 1) % 24).padStart(2, '0')}:00`,
      values: {
        incomer: 100 + i,
        orhoEnergy: 40 + i,
        fedEnergy: 50 + i,
        orhoR: 60, orhoY: 50, orhoB: 40,
        fedR: 30, fedY: 25, fedB: 20,
      },
    })),
    imbalanceStats: () => ({ max: { pct: 10, time: '01:00' }, avg: 5, count: 1 }),
  };
  vm.createContext(sandbox);
  const names = [
    'feederEscape', 'trendHas', 'trendNum', 'trendFmt', 'trendSeriesChart',
    'feederTrendStats', 'renderStats', 'renderBalance', 'renderLoadTrends',
  ];
  vm.runInContext(
    names.map((name) => extractFunction(indexHtml, name)).join('\n'),
    sandbox,
    { filename: 'extracted-trends-functions.js' },
  );

  assert.doesNotThrow(() => sandbox.renderLoadTrends());
  assert.notEqual(elements.get('trendEnergyDynamic'), staticEnergyChart,
    'the rebuilt Trends DOM replaces the static energy chart element');
  assert.match(elements.get('trendEnergyDynamic').innerHTML, /<svg\b/);
  assert.match(elements.get('trendEnergyLegendDynamic').innerHTML, /11kV Incomer 1/);
  assert.match(elements.get('trendCurrent_11a').innerHTML, /<svg\b/);
  assert.match(elements.get('trendStats_11a').innerHTML, /Peak current/);
  assert.match(elements.get('trendBalance_11a').innerHTML, /Highest imbalance/);
  assert.match(host.innerHTML, /Highest energy entry<\/span><strong>73 MWh<\/strong>/,
    'highest outgoing energy excludes the larger incomer values');
  assert.doesNotMatch(host.innerHTML, /Highest energy entry<\/span><strong>123 MWh<\/strong>/);
  assert.equal(typeof elements.get('refreshTrendsDynamicBtn').onclick, 'function');

  // A second render rebuilds the same DOM again and must remain safe.
  assert.doesNotThrow(() => sandbox.renderLoadTrends());
  assert.match(elements.get('trendEnergyDynamic').innerHTML, /<svg\b/);

  assert.doesNotThrow(() => sandbox.trendSeriesChart('missingChart', [], 'MWh'));
  assert.doesNotThrow(() => sandbox.renderStats('missingStats', {
    peak: { value: 60, time: '01:00', phase: 'R' },
    min: { value: 40 }, avg: 50, count: 3,
  }));
  assert.doesNotThrow(() => sandbox.renderBalance('missingBalance', null));
});

test('rollover succeeds when the post-save Trends refresh fails', async () => {
  const KEY = 'operations';
  const LOAD_KEY = 'load';
  const ARCHIVE_KEY = 'archive';
  const CONSUMPTION_KEY = 'consumption';
  const oldData = {
    start: new Date(2026, 11, 13).getTime(),
    operationalDate: '2026-12-13',
    events: [],
  };
  const oldLoad = {
    version: 2,
    days: { '2026-12-13': { '00': { orhoR: 60 } } },
    undated: {},
  };
  const store = new Map([
    [KEY, JSON.stringify(oldData)],
    [LOAD_KEY, JSON.stringify(oldLoad)],
    [ARCHIVE_KEY, 'old-archive'],
    [CONSUMPTION_KEY, 'old-consumption'],
  ]);
  const alerts = [];
  const rollbackCalls = [];
  let trendsCalls = 0;
  let confettiCalls = 0;
  const elements = {
    reports: { innerHTML: '' },
    dailyReportBox: { classList: { remove() {} } },
  };
  const sandbox = {
    console,
    data: structuredClone(oldData),
    loadData: structuredClone(oldLoad),
    selectedLoadDate: '2026-12-13',
    reportVisible: true,
    KEY,
    LOAD_KEY,
    ARCHIVE_KEY,
    CONSUMPTION_KEY,
    AUTO_CONSUMPTION_AVAILABILITY_START_DATE: '2026-12-15',
    consumptionData: { monthKey: '2026-12', months: {}, durations: [], previous: [], present: [] },
    storageStale: new Set(),
    storageBlocked: new Map(),
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    localDateKey: () => '2026-12-14',
    isOffDutyPaused: () => false,
    operationalDateForData: () => '2026-12-13',
    completedOperationalDates: () => ['2026-12-13'],
    formatDateKey: (dateKey) => dateKey,
    showAppConfirm: async () => true,
    showAppAlert: async (message, options = {}) => alerts.push((options.title ? options.title + '. ' : '') + message),
    showNewDayConfetti: () => { confettiCalls += 1; },
    buildDailyReport: () => 'daily report',
    saveReportToArchive: () => store.set(ARCHIVE_KEY, 'archived-report'),
    downloadBackup: () => {},
    outgoingTableOrder: () => [{ id: '11b' }, { id: '11a' }],
    activeIsolators: () => [],
    consumptionAvailabilityTotals: () => ({}),
    monthEndEnergyReadings: () => ({}),
    planConsumptionAvailabilityFill: (current) => ({ data: structuredClone(current), filledDates: [] }),
    saveConsumption: () => { throw new Error('consumption must not be written before 15 Dec'); },
    renderConsumption: () => { throw new Error('consumption must not render when nothing was filled'); },
    timestampForDateKey: () => new Date(2026, 11, 14).getTime(),
    replayRange: () => ({ states: {} }),
    planOperationalDayRollover: () => ({
      newData: {
        start: new Date(2026, 11, 14).getTime(),
        operationalDate: '2026-12-14',
        events: [],
      },
      newLoad: { version: 2, days: { '2026-12-14': {} }, undated: {} },
      carryEvents: [],
    }),
    normalizeTimeline: () => {},
    save: () => { store.set(KEY, JSON.stringify(sandbox.data)); return true; },
    saveReadings: () => { store.set(LOAD_KEY, JSON.stringify(sandbox.loadData)); return true; },
    $: (id) => elements[id] || null,
    render: () => {},
    renderLoadRows: () => {},
    renderDashboard: () => {},
    renderLoadTrends: () => {
      trendsCalls += 1;
      throw new Error("Cannot set properties of null (setting 'innerHTML')");
    },
    feederName: (id) => id,
    rollbackRawIfUnchanged: (...args) => { rollbackCalls.push(args); return true; },
  };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(indexHtml, 'startNewOperationalDay'), sandbox, {
    filename: 'extracted-rollover-function.js',
  });

  await sandbox.startNewOperationalDay();

  assert.equal(trendsCalls, 1);
  assert.equal(confettiCalls, 1);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /^Operational day started for 2026-12-14\./);
  assert.doesNotMatch(alerts[0], /could not be started/);
  assert.equal(sandbox.data.operationalDate, '2026-12-14');
  assert.equal(sandbox.selectedLoadDate, '2026-12-14');
  assert.equal(sandbox.reportVisible, false);
  assert.equal(JSON.parse(store.get(KEY)).operationalDate, '2026-12-14');
  assert.deepEqual(Object.keys(JSON.parse(store.get(LOAD_KEY)).days), ['2026-12-14']);
  assert.equal(store.get(ARCHIVE_KEY), 'archived-report');
  assert.equal(store.get(CONSUMPTION_KEY), 'old-consumption');
  assert.deepEqual(rollbackCalls, []);
});

test('rollover consumption fill is transactional and guarded', async () => {
  const KEY = 'operations';
  const LOAD_KEY = 'load';
  const ARCHIVE_KEY = 'archive';
  const CONSUMPTION_KEY = 'consumption';

  async function runScenario({
    confirmResults = [true, true],
    saveConsumptionResult = true,
    staleConsumption = false,
    blockedConsumption = false,
    crossTabConsumption = false,
  } = {}) {
    const oldData = {
      start: new Date(2026, 11, 15).getTime(),
      operationalDate: '2026-12-15',
      events: [],
    };
    const oldLoad = {
      version: 2,
      days: { '2026-12-15': { '00': { orhoR: 60 } } },
      undated: {},
    };
    const oldConsumption = {
      monthKey: '2026-12',
      months: {},
      durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
      previous: [100, 90, 80, '', ''],
      present: [130, 111, 95, '', ''],
    };
    oldConsumption.durations[14] = ['1:00', '2:00', '3:00', '', ''];
    const store = new Map([
      [KEY, JSON.stringify(oldData)],
      [LOAD_KEY, JSON.stringify(oldLoad)],
      [ARCHIVE_KEY, 'old-archive'],
      [CONSUMPTION_KEY, JSON.stringify(oldConsumption)],
    ]);
    const alerts = [];
    const confirms = [];
    let confirmIndex = 0;
    let saveConsumptionCalls = 0;
    let renderConsumptionCalls = 0;
    let downloadCalls = 0;
    let confettiCalls = 0;
    const elements = {
      reports: { innerHTML: '' },
      dailyReportBox: { classList: { remove() {} } },
    };
    const sandbox = {
      console,
      data: structuredClone(oldData),
      loadData: structuredClone(oldLoad),
      consumptionData: structuredClone(oldConsumption),
      selectedLoadDate: '2026-12-15',
      reportVisible: true,
      KEY,
      LOAD_KEY,
      ARCHIVE_KEY,
      CONSUMPTION_KEY,
      AUTO_CONSUMPTION_AVAILABILITY_START_DATE: '2026-12-15',
      storageStale: new Set(staleConsumption ? [CONSUMPTION_KEY] : []),
      storageBlocked: new Map(blockedConsumption ? [[CONSUMPTION_KEY, { label: 'monthly consumption' }]] : []),
      storageKnownRaw: new Map(),
      localStorage: {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: (key) => store.delete(key),
      },
      localDateKey: () => '2026-12-16',
      isOffDutyPaused: () => false,
      operationalDateForData: () => '2026-12-15',
      completedOperationalDates: () => ['2026-12-15'],
      formatDateKey: (dateKey) => dateKey,
      showAppConfirm: async (message, options = {}) => {
        confirms.push((options.title ? options.title + '\n' : '') + message);
        const result = confirmResults[confirmIndex] ?? true;
        confirmIndex += 1;
        if (crossTabConsumption && confirmIndex === 2) {
          store.set(CONSUMPTION_KEY, 'external-consumption');
        }
        return result;
      },
      showAppAlert: async (message, options = {}) => alerts.push((options.title ? options.title + '. ' : '') + message),
      showNewDayConfetti: () => { confettiCalls += 1; },
      buildDailyReport: () => 'daily report',
      saveReportToArchive: () => store.set(ARCHIVE_KEY, 'archived-report'),
      downloadBackup: () => { downloadCalls += 1; },
      outgoingTableOrder: () => [{ id: '11b' }, { id: '11a' }],
      activeIsolators: () => [],
      consumptionAvailabilityTotals: () => ({}),
      monthEndEnergyReadings: () => ({}),
      planConsumptionAvailabilityFill: (current) => {
        const planned = structuredClone(current);
        planned.durations[14] = ['24:00', '7:30', '0:00', '', ''];
        return { data: planned, filledDates: ['2026-12-15'] };
      },
      timestampForDateKey: () => new Date(2026, 11, 16).getTime(),
      replayRange: () => ({ states: {} }),
      planOperationalDayRollover: () => ({
        newData: {
          start: new Date(2026, 11, 16).getTime(),
          operationalDate: '2026-12-16',
          events: [],
        },
        newLoad: { version: 2, days: { '2026-12-16': {} }, undated: {} },
        carryEvents: [],
      }),
      normalizeTimeline: () => {},
      save: () => { store.set(KEY, JSON.stringify(sandbox.data)); return true; },
      saveReadings: () => { store.set(LOAD_KEY, JSON.stringify(sandbox.loadData)); return true; },
      saveConsumption: () => {
        saveConsumptionCalls += 1;
        if (!saveConsumptionResult) return false;
        store.set(CONSUMPTION_KEY, JSON.stringify(sandbox.consumptionData));
        return true;
      },
      renderConsumption: () => { renderConsumptionCalls += 1; },
      $: (id) => elements[id] || null,
      render: () => {},
      renderLoadRows: () => {},
      renderDashboard: () => {},
      renderLoadTrends: () => {},
      feederName: (id) => id,
    };
    vm.createContext(sandbox);
    vm.runInContext(
      ['restoreRawStorage', 'rollbackRawIfUnchanged', 'startNewOperationalDay']
        .map((name) => extractFunction(indexHtml, name)).join('\n'),
      sandbox,
      { filename: 'extracted-rollover-consumption-transaction.js' },
    );
    await sandbox.startNewOperationalDay();
    return {
      sandbox, store, alerts, confirms, oldData, oldLoad, oldConsumption,
      saveConsumptionCalls, renderConsumptionCalls, downloadCalls, confettiCalls,
    };
  }

  const success = await runScenario();
  assert.match(success.confirms[0], /Consumption availability will be entered for 2026-12-15/);
  assert.equal(JSON.parse(success.store.get(KEY)).operationalDate, '2026-12-16');
  assert.deepEqual(Object.keys(JSON.parse(success.store.get(LOAD_KEY)).days), ['2026-12-16']);
  assert.equal(success.store.get(ARCHIVE_KEY), 'archived-report');
  const savedConsumption = JSON.parse(success.store.get(CONSUMPTION_KEY));
  assert.deepEqual(savedConsumption.durations[14], ['24:00', '7:30', '0:00', '', '']);
  assert.deepEqual(savedConsumption.previous, [100, 90, 80, '', '']);
  assert.deepEqual(savedConsumption.present, [130, 111, 95, '', '']);
  assert.equal(success.saveConsumptionCalls, 1);
  assert.equal(success.renderConsumptionCalls, 1);
  assert.match(success.alerts[0], /Consumption availability filled for 2026-12-15/);
  assert.equal(success.confettiCalls, 1);

  const cancelled = await runScenario({ confirmResults: [true, false] });
  assert.equal(cancelled.downloadCalls, 1);
  assert.equal(cancelled.confettiCalls, 0);
  assert.equal(cancelled.saveConsumptionCalls, 0);
  assert.equal(cancelled.store.get(KEY), JSON.stringify(cancelled.oldData));
  assert.equal(cancelled.store.get(LOAD_KEY), JSON.stringify(cancelled.oldLoad));
  assert.equal(cancelled.store.get(ARCHIVE_KEY), 'old-archive');
  assert.equal(cancelled.store.get(CONSUMPTION_KEY), JSON.stringify(cancelled.oldConsumption));
  assert.deepEqual(cancelled.sandbox.consumptionData, cancelled.oldConsumption);

  const failed = await runScenario({ saveConsumptionResult: false });
  assert.equal(failed.saveConsumptionCalls, 1);
  assert.equal(failed.store.get(KEY), JSON.stringify(failed.oldData));
  assert.equal(failed.store.get(LOAD_KEY), JSON.stringify(failed.oldLoad));
  assert.equal(failed.store.get(ARCHIVE_KEY), 'old-archive');
  assert.equal(failed.store.get(CONSUMPTION_KEY), JSON.stringify(failed.oldConsumption));
  assert.deepEqual(JSON.parse(JSON.stringify(failed.sandbox.data)), failed.oldData);
  assert.deepEqual(JSON.parse(JSON.stringify(failed.sandbox.loadData)), failed.oldLoad);
  assert.deepEqual(JSON.parse(JSON.stringify(failed.sandbox.consumptionData)), failed.oldConsumption);
  assert.match(failed.alerts[0], /could not be started/);
  assert.equal(failed.confettiCalls, 0);

  const crossTab = await runScenario({ crossTabConsumption: true });
  assert.equal(crossTab.saveConsumptionCalls, 0);
  assert.equal(crossTab.store.get(KEY), JSON.stringify(crossTab.oldData));
  assert.equal(crossTab.store.get(LOAD_KEY), JSON.stringify(crossTab.oldLoad));
  assert.equal(crossTab.store.get(ARCHIVE_KEY), 'old-archive');
  assert.equal(crossTab.store.get(CONSUMPTION_KEY), 'external-consumption',
    'a newer Consumption record from another view is not rolled back');
  assert.match(crossTab.alerts[0], /Records changed in another tab or view/);

  for (const options of [{ staleConsumption: true }, { blockedConsumption: true }]) {
    const guarded = await runScenario(options);
    assert.equal(guarded.confirms.length, 0);
    assert.equal(guarded.downloadCalls, 0);
    assert.equal(guarded.saveConsumptionCalls, 0);
    assert.equal(guarded.store.get(KEY), JSON.stringify(guarded.oldData));
    assert.equal(guarded.store.get(ARCHIVE_KEY), 'old-archive');
    assert.equal(guarded.store.get(CONSUMPTION_KEY), JSON.stringify(guarded.oldConsumption));
    assert.match(guarded.alerts[0], /Rollover stopped/);
    assert.match(guarded.alerts[0], /No records were changed/);
  }
});

test('allowance exhausted label is hidden until an outgoing allowance reaches zero', () => {
  const app = loadAppFunctions();
  const hour = 60 * 60 * 1000;
  const replay = (used) => ({
    states: { '33': false, '11a': false },
    used,
    totals: {
      '33': { on: 0, off: 22 * hour },
      '11a': { on: 0, off: 22 * hour },
    },
  });
  const labelPattern = /<span class="tag off" data-live-lock( hidden)?>Allowance exhausted<\/span>/;

  assert.match(indexHtml, /\[hidden\]\{display:none!important\}/,
    'the hidden attribute must override component display styles such as .tag');

  const incomer = app.feederCard(
    { id: '33', name: 'Abraka 33kV Feeder', budget: null },
    replay({ '33': 0, '11a': 0 }),
  );
  assert.equal(incomer.match(labelPattern)?.[1], ' hidden',
    '33kV has no allowance and must never show the exhausted label');

  const full = app.feederCard(
    { id: '11a', name: 'Orhoerha/Emonu feeder', budget: 5 * hour },
    replay({ '33': 0, '11a': 0 }),
  );
  assert.equal(full.match(labelPattern)?.[1], ' hidden');
  assert.match(full, /5h 0m/);
  assert.match(full, /Used today: 0hrs 0mins/);

  const partial = app.feederCard(
    { id: '11a', name: 'Orhoerha/Emonu feeder', budget: 5 * hour },
    replay({ '33': 0, '11a': 2 * hour }),
  );
  assert.equal(partial.match(labelPattern)?.[1], ' hidden');
  assert.match(partial, /3h 0m/);

  const exhausted = app.feederCard(
    { id: '11a', name: 'Orhoerha/Emonu feeder', budget: 5 * hour },
    replay({ '33': 0, '11a': 5 * hour }),
  );
  assert.equal(exhausted.match(labelPattern)?.[1], undefined,
    'the label is visible only when the outgoing allowance is exhausted');
  assert.match(exhausted, /Allowance exhausted\. An override ON requires a reason\./);
});

test('Load and Consumption tables have separate persistent zoom controls', () => {
  for (const id of [
    'loadZoomOut', 'loadZoomReset', 'loadZoomIn', 'loadTable',
    'consumptionZoomOut', 'consumptionZoomReset', 'consumptionZoomIn', 'consumptionTable',
  ]) {
    assert.match(indexHtml, new RegExp(`id="${id}"`), `missing ${id}`);
  }
  assert.match(indexHtml, /aria-label="Zoom out Load table"/);
  assert.match(indexHtml, /aria-label="Reset Load table zoom to 100%"/);
  assert.match(indexHtml, /aria-label="Zoom in Consumption table"/);
  assert.match(indexHtml, /\.table-zoom-controls button\{[^}]*min-width:44px;min-height:44px/);
  assert.match(indexHtml, /\.load-table,\.consumption-table\{zoom:1\}/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);

  const elements = {};
  const makeElement = () => ({
    style: {},
    dataset: {},
    disabled: false,
    textContent: '',
    title: '',
    attributes: {},
    listeners: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.listeners[name] = handler; },
    click() { this.listeners.click?.(); },
  });
  for (const id of [
    'loadTable', 'loadZoomOut', 'loadZoomReset', 'loadZoomIn',
    'consumptionTable', 'consumptionZoomOut', 'consumptionZoomReset', 'consumptionZoomIn',
  ]) elements[id] = makeElement();

  const store = new Map([
    ['bedc_substation_load_table_zoom_v1', '70'],
    ['bedc_substation_consumption_table_zoom_v1', '999'],
  ]);
  const sandbox = {
    $: (id) => elements[id] || null,
    localStorage: {
      getItem: (key) => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value)),
    },
  };
  vm.createContext(sandbox);
  const names = [
    'tableZoomLevels', 'tableZoomStorageKey', 'normalizeTableZoom', 'stepTableZoom',
    'readTableZoom', 'saveTableZoom', 'tableZoomConfig', 'applyTableZoom', 'setupTableZoomControls',
  ];
  vm.runInContext(names.map((name) => extractFunction(indexHtml, name)).join('\n'), sandbox, {
    filename: 'extracted-table-zoom-functions.js',
  });

  assert.deepEqual([...sandbox.tableZoomLevels()], [50, 60, 70, 80, 90, 100, 110, 125, 150, 175, 200]);
  assert.equal(sandbox.normalizeTableZoom('125'), 125);
  assert.equal(sandbox.normalizeTableZoom('999'), 100);
  assert.equal(sandbox.normalizeTableZoom('not-a-number'), 100);
  assert.equal(sandbox.stepTableZoom(50, -1), 50);
  assert.equal(sandbox.stepTableZoom(200, 1), 200);
  assert.notEqual(sandbox.tableZoomStorageKey('load'), sandbox.tableZoomStorageKey('consumption'));

  sandbox.setupTableZoomControls();
  assert.equal(elements.loadTable.style.zoom, '0.7');
  assert.equal(elements.loadZoomReset.textContent, '70%');
  assert.equal(elements.consumptionTable.style.zoom, '1',
    'an invalid stored Consumption zoom falls back to 100%');
  assert.equal(elements.consumptionZoomReset.textContent, '100%');

  elements.loadZoomOut.click();
  assert.equal(elements.loadTable.style.zoom, '0.6');
  assert.equal(store.get('bedc_substation_load_table_zoom_v1'), '60');
  elements.loadZoomIn.click();
  elements.loadZoomIn.click();
  assert.equal(elements.loadZoomReset.textContent, '80%');
  elements.loadZoomReset.click();
  assert.equal(elements.loadTable.style.zoom, '1');
  assert.equal(store.get('bedc_substation_load_table_zoom_v1'), '100');

  elements.consumptionZoomIn.click();
  assert.equal(elements.consumptionTable.style.zoom, '1.1');
  assert.equal(store.get('bedc_substation_consumption_table_zoom_v1'), '110');
  assert.equal(elements.loadTable.style.zoom, '1',
    'changing Consumption zoom must not change Load zoom');

  for (let i = 0; i < 12; i += 1) elements.consumptionZoomIn.click();
  assert.equal(elements.consumptionZoomReset.textContent, '200%');
  assert.equal(elements.consumptionTable.style.zoom, '2');
  assert.equal(elements.consumptionZoomIn.disabled, true);
  assert.equal(elements.consumptionZoomOut.disabled, false);

  for (let i = 0; i < 12; i += 1) elements.loadZoomOut.click();
  assert.equal(elements.loadZoomReset.textContent, '50%');
  assert.equal(elements.loadTable.style.zoom, '0.5');
  assert.equal(elements.loadZoomOut.disabled, true);
  assert.equal(elements.loadZoomIn.disabled, false);
});

test('log Edit and Delete act on the exact feeder record after ID repair', async () => {
  const start = new Date(2026, 11, 14).getTime();
  const at = (hour, minute, second = 0) => new Date(2026, 11, 14, hour, minute, second).getTime();
  const original = [
    { id: 'candidate-event', feeder: '33', action: 'ON', time: at(12, 0), source: 'manual', order: 1 },
    { id: 'candidate-event', feeder: '11a', action: 'ON', time: at(23, 14, 32), source: 'control', order: 2 },
    { id: 'candidate-event', feeder: '11b', action: 'ON', time: at(23, 14, 33), source: 'control', order: 3 },
  ];
  const app = loadAppFunctions({}, {
    data: { start, operationalDate: '2026-12-14', events: structuredClone(original) },
    now: () => at(23, 20),
  });

  app.normalizeTimeline();
  assert.equal(new Set(app.data.events.map((e) => e.id)).size, 3);
  assert.ok(app.data.events.every((e) => e.id !== 'candidate-event'));
  assert.deepEqual(
    plain(app.data.events.map(({ id, ...rest }) => rest)),
    original.map(({ id, ...rest }) => rest),
    'repair preserves feeder, action, time, source and order',
  );

  const elements = {
    feederCards: { innerHTML: '' },
    logList: { innerHTML: '' },
    reports: { innerHTML: '' },
    modalTitle: { textContent: '' },
    modalNote: { textContent: '' },
    mFeeder: {
      options: [{ value: '33' }, { value: '11a' }, { value: '11b' }],
      value: '',
      insertAdjacentHTML() {},
    },
    mAction: { value: '' },
    mTime: { value: '' },
    mOverrideReason: { value: '' },
    modal: {},
    manualBtn: { focus() {} },
  };
  const alerts = [];
  app.$ = (id) => elements[id];
  app.showAppAlert = async (message) => alerts.push(message);
  app.showAppConfirm = async () => true;
  app.save = () => true;
  app.FEEDERS = [
    { id: '33', name: 'Abraka 33kV feeder', budget: null },
    { id: '11a', name: 'Orhoerha/Emonu feeder', budget: 5 * 3600000 },
    { id: '11b', name: 'Fed. Polytechnic feeder', budget: 16 * 3600000 },
  ];
  app.refreshFeederModel = () => {};
  app.updateOperationalClock = () => {};
  app.liveEventSignature = () => '';
  app.reportVisible = false;
  app.editingId = null;
  app.lastLiveEventSignature = '';
  app.openModalDialog = () => {};
  app.renderLoadRows = () => {};
  app.document = {
    querySelectorAll(selector) {
      if (selector === '[data-switch]') return [];
      const attr = selector === '[data-edit]' ? 'edit' : 'delete';
      return [...elements.logList.innerHTML.matchAll(new RegExp(`data-${attr}="([^"]+)"`, 'g'))]
        .map((match) => ({
          dataset: { [attr]: match[1] },
          listeners: {},
          addEventListener(name, handler) { this.listeners[name] = handler; },
          click() { this.listeners.click(); },
        }));
    },
  };

  const boundEditButtons = [];
  const originalQuery = app.document.querySelectorAll;
  app.document.querySelectorAll = (selector) => {
    const buttons = originalQuery(selector);
    if (selector === '[data-edit]') boundEditButtons.push(...buttons);
    return buttons;
  };
  app.render();
  app.document.querySelectorAll = originalQuery;
  assert.equal(boundEditButtons.length, 3);

  boundEditButtons[2].click();
  assert.equal(elements.mFeeder.value, '11b', 'Fed. Polytechnic Edit opens Fed. Polytechnic');
  assert.equal(elements.mTime.value, app.inputDate(at(23, 14, 33)));
  assert.equal(app.editingId, app.data.events.find((e) => e.feeder === '11b').id);

  boundEditButtons[1].click();
  assert.equal(elements.mFeeder.value, '11a', 'Orhoerha/Emonu Edit opens Orhoerha/Emonu');
  assert.equal(elements.mTime.value, app.inputDate(at(23, 14, 32)));
  assert.equal(app.editingId, app.data.events.find((e) => e.feeder === '11a').id);

  boundEditButtons[0].click();
  assert.equal(elements.mFeeder.value, '33', 'Abraka Edit opens Abraka');
  assert.equal(elements.mTime.value, app.inputDate(at(12, 0)));
  assert.deepEqual(alerts, []);

  const boundDeleteButtons = [];
  app.document.querySelectorAll = (selector) => {
    const buttons = originalQuery(selector);
    if (selector === '[data-delete]') boundDeleteButtons.push(...buttons);
    return buttons;
  };
  app.render();
  app.document.querySelectorAll = originalQuery;
  const abrakaId = app.data.events.find((e) => e.feeder === '33').id;
  const fedId = app.data.events.find((e) => e.feeder === '11b').id;
  boundDeleteButtons[1].click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...app.data.events.map((e) => e.feeder)], ['33', '11b'],
    'Delete removes only the tapped Orhoerha/Emonu record');
  assert.deepEqual([...app.data.events.map((e) => e.id)], [abrakaId, fedId]);
  assert.deepEqual(alerts, []);
});


test('chronological log dropdown filters by configured feeder identity only', async () => {
  assert.match(indexHtml, /<label for="logFeederFilter">Filter by feeder<\/label>/);
  assert.match(indexHtml, /id="logFeederFilter" aria-label="Filter chronological operations log by feeder"/);
  assert.match(indexHtml, /No operations recorded for this feeder today\./);
  const at = (hour, minute) => new Date(2026, 11, 14, hour, minute).getTime();
  const events = [
    { id: 'e33', feeder: '33', action: 'ON', time: at(6, 0), source: 'manual', order: 1 },
    { id: 'e11a-on', feeder: '11a', action: 'ON', time: at(6, 1), source: 'control', order: 2 },
    { id: 'e11b', feeder: '11b', action: 'ON', time: at(6, 2), source: 'control', order: 3 },
    { id: 'e11a-off', feeder: '11a', action: 'OFF', time: at(7, 0), source: 'manual', order: 4 },
  ];
  const app = loadAppFunctions({}, {
    data: { start: at(0, 0), operationalDate: '2026-12-14', events: structuredClone(events) },
    now: () => at(8, 0),
  });
  const elements = {
    feederCards: { innerHTML: '' },
    logList: { innerHTML: '' },
    logFeederFilter: { innerHTML: '', value: 'all' },
    logFilterCount: { textContent: '' },
    reports: { innerHTML: '' },
    modalTitle: { textContent: '' }, modalNote: { textContent: '' },
    mFeeder: { options: [{ value: '33' }, { value: '11a' }, { value: '11b' }, { value: '11c' }], value: '', insertAdjacentHTML() {} },
    mAction: { value: '' }, mTime: { value: '' }, mOverrideReason: { value: '' },
    modal: {}, manualBtn: { focus() {} },
  };
  app.$ = (id) => elements[id];
  app.showAppAlert = async () => {};
  app.showAppConfirm = async () => true;
  app.save = () => true;
  app.FEEDERS = [
    { id: '33', name: 'Abraka 33kV feeder', budget: null },
    { id: '11a', name: 'Orhoerha/Emonu feeder', budget: 5 * 3600000 },
    { id: '11b', name: 'Fed. Polytechnic feeder', budget: 16 * 3600000 },
    { id: '11c', name: 'Orogun Main Town Isolator', budget: 5 * 3600000 },
  ];
  app.refreshFeederModel = () => {};
  app.updateOperationalClock = () => {};
  app.liveEventSignature = () => '';
  app.reportVisible = true;
  app.editingId = null;
  app.lastLiveEventSignature = '';
  app.openModalDialog = () => {};
  app.renderLoadRows = () => {};
  const bound = { edit: [], delete: [] };
  app.document = {
    querySelectorAll(selector) {
      if (selector === '[data-switch]') return [];
      const attr = selector === '[data-edit]' ? 'edit' : 'delete';
      const buttons = [...elements.logList.innerHTML.matchAll(new RegExp(`data-${attr}="([^"]+)"`, 'g'))]
        .map((match) => ({
          dataset: { [attr]: match[1] }, listeners: {},
          addEventListener(name, handler) { this.listeners[name] = handler; },
          click() { this.listeners.click(); },
        }));
      bound[attr] = buttons;
      return buttons;
    },
  };
  const shownIds = () => [...elements.logList.innerHTML.matchAll(/data-log-event="([^"]+)"/g)].map((m) => m[1]);

  app.render();
  assert.deepEqual(shownIds(), ['e33', 'e11a-on', 'e11b', 'e11a-off'], 'All feeders keeps chronological order');
  assert.equal(elements.logFilterCount.textContent, '4 of 4 shown');
  assert.match(elements.logFeederFilter.innerHTML, /<option value="all">All feeders<\/option>/);
  assert.match(elements.logFeederFilter.innerHTML, /<option value="11c">Orogun Main Town Isolator<\/option>/);
  const reportAll = elements.reports.innerHTML;
  assert.ok(reportAll.length > 0);

  for (const [filter, ids, count] of [
    ['33', ['e33'], '1 of 4 shown'],
    ['11a', ['e11a-on', 'e11a-off'], '2 of 4 shown'],
    ['11b', ['e11b'], '1 of 4 shown'],
  ]) {
    app.logFeederFilter = filter;
    app.render();
    assert.deepEqual(shownIds(), ids, `filter ${filter}`);
    assert.equal(elements.logFilterCount.textContent, count);
    assert.equal(elements.logFeederFilter.value, filter, 'selection preserved across rerenders');
    assert.equal(elements.reports.innerHTML, reportAll, 'filtering does not change the availability report');
  }
  assert.deepEqual(plain(app.data.events.map((e) => e.id)), events.map((e) => e.id),
    'filtering does not change stored records or their order');

  app.logFeederFilter = '11c';
  app.render();
  assert.deepEqual(shownIds(), []);
  assert.equal(elements.logFilterCount.textContent, '0 of 4 shown');
  assert.match(elements.logList.innerHTML, /No operations recorded for this feeder today\./);

  // Rename keeps the stable-ID selection and updates the option label.
  app.logFeederFilter = '11a';
  app.FEEDERS = app.FEEDERS.map((f) => f.id === '11a' ? { ...f, name: 'Renamed Orhoerha feeder' } : f);
  app.render();
  assert.equal(app.logFeederFilter, '11a');
  assert.deepEqual(shownIds(), ['e11a-on', 'e11a-off']);
  assert.match(elements.logFeederFilter.innerHTML, /<option value="11a">Renamed Orhoerha feeder<\/option>/);

  // Edit and Delete on filtered rows act on the exact shown record.
  bound.edit[1].click();
  assert.equal(app.editingId, 'e11a-off');
  assert.equal(elements.mFeeder.value, '11a');
  bound.delete[0].click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...app.data.events.map((e) => e.id)], ['e33', 'e11b', 'e11a-off'],
    'Delete removes only the filtered record tapped');
  assert.deepEqual(shownIds(), ['e11a-off'], 'filter stays applied after delete rerender');
  assert.equal(elements.logFilterCount.textContent, '1 of 3 shown');

  // Removing the selected feeder from the configuration resets to All feeders.
  app.FEEDERS = app.FEEDERS.filter((f) => f.id !== '11a');
  app.render();
  assert.equal(app.logFeederFilter, 'all');
  assert.equal(elements.logFeederFilter.value, 'all');
  assert.deepEqual(shownIds(), ['e33', 'e11b', 'e11a-off']);
  assert.equal(elements.logFilterCount.textContent, '3 of 3 shown');
});

test('new switching and manual events receive unique non-placeholder IDs', () => {
  const start = new Date(2026, 11, 14).getTime();
  const app = loadAppFunctions({}, {
    data: { start, operationalDate: '2026-12-14', events: [] },
    now: () => new Date(2026, 11, 14, 23, 20).getTime(),
  });
  const created = [];
  for (const [feeder, minute] of [['33', 0], ['11a', 1], ['11b', 2]]) {
    const time = new Date(2026, 11, 14, 12, minute).getTime();
    const validation = app.validateSwitchEvent(
      { feeder, action: 'ON', time, source: 'control' },
      app.data.events,
      { now: time },
    );
    assert.equal(validation.ok, true);
    created.push(app.addEvent(feeder, 'ON', time, 'control', validation.event));
  }
  const manual = app.addEvent(
    '11a', 'OFF', new Date(2026, 11, 14, 13).getTime(), 'manual',
    { id: 'candidate-event', order: 99 },
  );
  created.push(manual);
  assert.equal(new Set(created.map((e) => e.id)).size, created.length);
  assert.ok(created.every((e) => e.id && e.id !== 'candidate-event'));
});

test('event ID repair handles missing and duplicate IDs and regenerates trips', () => {
  const app = loadAppFunctions();
  const repaired = app.repairEventIds([
    { id: 'keep-me', feeder: '33', action: 'ON', time: 1, order: 1, custom: 'a' },
    { id: 'keep-me', feeder: '11a', action: 'ON', time: 2, order: 2, custom: 'b' },
    { feeder: '11b', action: 'ON', time: 3, order: 3, custom: 'c' },
    { id: '', feeder: '11b', action: 'OFF', time: 4, order: 4, custom: 'd' },
  ], () => 'replacement');
  assert.equal(repaired[0].id, 'keep-me');
  assert.equal(new Set(repaired.map((e) => e.id)).size, 4);
  assert.deepEqual(plain(repaired.map(({ id, ...rest }) => rest)), [
    { feeder: '33', action: 'ON', time: 1, order: 1, custom: 'a' },
    { feeder: '11a', action: 'ON', time: 2, order: 2, custom: 'b' },
    { feeder: '11b', action: 'ON', time: 3, order: 3, custom: 'c' },
    { feeder: '11b', action: 'OFF', time: 4, order: 4, custom: 'd' },
  ]);

  const start = new Date(2026, 11, 14).getTime();
  const at = (minute) => new Date(2026, 11, 14, 12, minute).getTime();
  const timelineApp = loadAppFunctions({}, {
    data: {
      start,
      operationalDate: '2026-12-14',
      events: [
        { id: 'candidate-event', feeder: '33', action: 'ON', time: at(0), source: 'manual', order: 1 },
        { id: 'candidate-event', feeder: '11a', action: 'ON', time: at(1), source: 'control', order: 2 },
        { id: 'candidate-event', feeder: '11b', action: 'ON', time: at(2), source: 'control', order: 3 },
        { id: 'candidate-event', feeder: '33', action: 'OFF', time: at(3), source: 'control', order: 4 },
        { id: 'auto-trip-11a-candidate-event', feeder: '11a', action: 'OFF', time: at(3), source: 'automatic-33kv-trip', order: 4.001 },
        { id: 'auto-trip-11a-candidate-event', feeder: '11a', action: 'OFF', time: at(3), source: 'automatic-33kv-trip', order: 4.001 },
        { id: 'auto-trip-11b-candidate-event', feeder: '11b', action: 'OFF', time: at(3), source: 'automatic-33kv-trip', order: 4.002 },
      ],
    },
    now: () => at(4),
  });
  timelineApp.normalizeTimeline();
  const events = timelineApp.data.events;
  assert.equal(new Set(events.map((e) => e.id)).size, events.length);
  assert.ok(events.every((e) => e.id !== 'candidate-event' && !e.id.endsWith('-candidate-event')));
  const supplyOff = events.find((e) => e.feeder === '33' && e.action === 'OFF');
  const trips = events.filter((e) => e.source === 'automatic-33kv-trip');
  assert.deepEqual([...trips.map((e) => e.feeder)].sort(), ['11a', '11b']);
  assert.ok(trips.every((e) => e.id.endsWith('-' + supplyOff.id)),
    'generated trips are regenerated from the repaired 33kV OFF record');
});

test('backups with repeated candidate-event IDs restore with repaired IDs', () => {
  const backup = structuredClone(sampleBackup);
  backup.records.operations.events.forEach((event) => { event.id = 'candidate-event'; });
  backup.records.operations.events.push(
    {
      id: 'auto-trip-11a-candidate-event', feeder: '11a', action: 'OFF',
      time: backup.records.operations.events.at(-1).time,
      source: 'automatic-33kv-trip', order: 99.001,
    },
    {
      id: 'auto-trip-11a-candidate-event', feeder: '11a', action: 'OFF',
      time: backup.records.operations.events.at(-1).time,
      source: 'automatic-33kv-trip', order: 99.001,
    },
  );

  const app = loadAppFunctions();
  assert.equal(app.validateBackup(structuredClone(backup)), true,
    'app-created candidate-event duplicates are repairable, not a restore failure');

  const arbitraryDuplicate = structuredClone(backup);
  arbitraryDuplicate.records.operations.events[0].id = 'same-real-id';
  arbitraryDuplicate.records.operations.events[1].id = 'same-real-id';
  assert.throws(() => app.validateBackup(arbitraryDuplicate), /duplicate event IDs/,
    'other duplicate event IDs still reject the backup');

  const { sandbox } = loadStorageFunctions();
  assert.equal(sandbox.validateBackup(structuredClone(backup)), true);
  const plan = sandbox.restoreDatasetPlan(structuredClone(backup));
  const operations = JSON.parse(plan.find((item) => item.id === 'operations').raw);
  assert.equal(operations.events.length, backup.records.operations.events.length);
  assert.equal(new Set(operations.events.map((e) => e.id)).size, operations.events.length);
  assert.ok(operations.events.every((e) => e.id !== 'candidate-event'
    && !e.id.endsWith('-candidate-event')));
  assert.deepEqual(
    operations.events.map(({ id, ...rest }) => rest),
    backup.records.operations.events.map(({ id, ...rest }) => rest),
    'restore repair preserves every event field except the repeated ID',
  );
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});


test('live-test defects: outage edit time, Trends energy and visible validation', () => {
  const app = loadAppFunctions();
  const outageStart = new Date(2026, 11, 15, 6, 10).getTime();
  const editValue = app.faultDateInputValue(outageStart);
  assert.equal(editValue, '2026-12-15T06:10',
    'outage edit field keeps the displayed local time in every browser timezone');
  assert.equal(new Date(editValue).getTime(), outageStart,
    'saving an unchanged outage edit does not shift its timestamp');

  const elements = {
    manualFormStatus: { textContent: '', className: '', hidden: true },
    faultFormStatus: { textContent: '', className: '', hidden: false },
    equipmentFormStatus: { textContent: '', className: '', hidden: false },
    mTime: { focused: false, focus() { this.focused = true; } },
    faultStart: { focused: false, focus() { this.focused = true; } },
    equipmentDate: { focused: false, focus() { this.focused = true; } },
  };
  const sandbox = { $: (id) => elements[id] || null };
  vm.createContext(sandbox);
  vm.runInContext(
    ['showFormValidation', 'clearFormValidation']
      .map((name) => extractFunction(indexHtml, name)).join('\n'),
    sandbox,
    { filename: 'extracted-validation-functions.js' },
  );
  sandbox.showFormValidation('manualFormStatus', 'Future event times are not allowed.', 'mTime');
  sandbox.showFormValidation('faultFormStatus', 'Outage start time cannot be in the future.', 'faultStart');
  sandbox.showFormValidation('equipmentFormStatus', 'Inspection date and time cannot be in the future.', 'equipmentDate');
  for (const [statusId, focusId] of [
    ['manualFormStatus', 'mTime'],
    ['faultFormStatus', 'faultStart'],
    ['equipmentFormStatus', 'equipmentDate'],
  ]) {
    assert.equal(elements[statusId].hidden, false);
    assert.equal(elements[statusId].className, 'form-validation');
    assert.match(elements[statusId].textContent, /future/i);
    assert.equal(elements[focusId].focused, true);
  }

  assert.match(indexHtml, /id="manualFormStatus" role="alert"/);
  assert.match(indexHtml, /id="faultFormStatus" role="alert"/);
  assert.match(indexHtml, /id="equipmentFormStatus" role="alert"/);
  assert.match(indexHtml, /showFormValidation\('manualFormStatus',validation\.error/);
  assert.match(indexHtml, /showFormValidation\('faultFormStatus','Restoration time must be valid/);
  assert.match(indexHtml, /showFormValidation\('equipmentFormStatus','Next inspection due date cannot be earlier/);
  assert.doesNotMatch(indexHtml, /alert\('Future event times are not allowed\.'\)/);
  assert.doesNotMatch(indexHtml, /alert\('Outage start time cannot be in the future\.'\)/);
  assert.doesNotMatch(indexHtml, /alert\('Inspection date and time cannot be in the future\.'\)/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});

const scheduleTime = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const scheduleEvent = (id, feeder, action, time, order, source = 'manual', extra = {}) => ({
  id, feeder, action, time, order, source, ...extra,
});
function scheduleApp({
  events = [],
  nowMs = scheduleTime(22, 14),
  activatedAt = scheduleTime(22, 0),
  allowances = { '11a': 5, '11b': 16, '11c': 5, '11d': 5 },
  history = [],
  names = {},
  topology,
  dataset,
  offDutyData,
} = {}) {
  const app = loadAppFunctions({}, {
    data: { start: scheduleTime(22, 0), operationalDate: '2026-12-22', events: structuredClone(events) },
    now: () => nowMs,
    feederAllowances: allowances,
    feederAllowanceHistory: history,
    feederNames: names,
    topology,
    offDutyData,
  });
  app.feederSchedules = structuredClone(dataset || app.defaultScheduleDataset(activatedAt, names, topology || app.topology));
  app.scheduleAutomationReady = true;
  app.scheduleReconcileCache = { signature: '', nextDue: 0 };
  return app;
}
const automaticScheduleEvents = (app) => app.data.events
  .filter((event) => event.source === 'automatic-schedule')
  .map(({ feeder, action, time }) => ({ feeder, action, time }));

test('regimented schedule defaults use exact feeder names and reference band totals', () => {
  const app = loadAppFunctions();
  const dataset = app.defaultScheduleDataset(scheduleTime(22, 9, 40), {}, app.topology);
  assert.equal(dataset.activatedAt, scheduleTime(22, 9, 40));
  assert.equal(dataset.feeders['11b'].history[0].enabled, true);
  assert.equal(dataset.feeders['11b'].history[0].band, 'B');
  assert.deepEqual([...dataset.feeders['11b'].history[0].hours],
    [1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
  assert.equal(app.scheduleHoursTotal(dataset.feeders['11b'].history[0].hours), 16);
  assert.equal(dataset.feeders['11a'].history[0].enabled, true);
  assert.equal(dataset.feeders['11a'].history[0].band, 'E');
  assert.deepEqual([...dataset.feeders['11a'].history[0].hours],
    [1, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(app.scheduleHoursTotal(dataset.feeders['11a'].history[0].hours), 8);
  assert.equal(dataset.feeders['11c'].history[0].enabled, false);
  assert.equal(app.scheduleHoursTotal(dataset.feeders['11c'].history[0].hours), 0);

  const renamed = app.defaultScheduleDataset(scheduleTime(22, 0), {
    '11a': 'Orhoerha/Emonu Town feeder',
    '11b': 'Fed. Polytechnic Main feeder',
  }, app.topology);
  assert.equal(renamed.feeders['11a'].history[0].enabled, false, 'similar names do not receive defaults');
  assert.equal(renamed.feeders['11b'].history[0].enabled, false, 'similar names do not receive defaults');

  const exactWithSpacing = app.defaultScheduleDataset(scheduleTime(22, 0), {
    '11b': ' fed. polytechnic feeder ',
  }, app.topology);
  assert.equal(exactWithSpacing.feeders['11b'].history[0].enabled, true);
  assert.equal(exactWithSpacing.feeders['11b'].history[0].band, 'B');

  const isolatorTopology = {
    incomerCount: 1,
    incomers: [
      { id: 'inc1', name: 'Isolator', outgoingCount: 2 },
      { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
    ],
  };
  const isolator = app.defaultScheduleDataset(scheduleTime(22, 0), {
    '11b': 'Orogun Main Town Isolator',
  }, isolatorTopology);
  assert.equal(isolator.feeders['11b'].history[0].enabled, false, 'Isolator pair has no automatic schedule');

  assert.equal(app.scheduleSummaryText('B', dataset.feeders['11b'].history[0].hours).warning, false);
  const mismatch = app.scheduleSummaryText('B', dataset.feeders['11a'].history[0].hours);
  assert.equal(mismatch.warning, true);
  assert.match(mismatch.text, /outside the selected band range\. You can still save it/);
  assert.equal(app.eventSourceLabel('automatic-schedule'), 'Automatic schedule');
});

test('breaker sounds play for current automatic operations but not backdated reconstruction', async () => {
  const current = scheduleApp({
    activatedAt: scheduleTime(22, 8, 30),
    nowMs: scheduleTime(22, 9, 1),
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
  });
  current.operationSoundsReady = true;
  const currentSounds = [];
  current.playBreakerSound = (action) => { currentSounds.push(action); return Promise.resolve(true); };
  current.reconcileScheduleAutomation(scheduleTime(22, 9, 1));
  assert.deepEqual(currentSounds, ['OFF', 'ON'], 'only automatic operations due at 09:00 are current');

  const backdated = scheduleApp({
    activatedAt: scheduleTime(22, 0),
    nowMs: scheduleTime(22, 14),
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
  });
  backdated.operationSoundsReady = true;
  const backdatedSounds = [];
  backdated.playBreakerSound = (action) => { backdatedSounds.push(action); return Promise.resolve(true); };
  backdated.reconcileScheduleAutomation(scheduleTime(22, 14));
  assert.deepEqual(backdatedSounds, [], 'operations reconstructed hours later stay silent');

  const disabled = loadAppFunctions({}, {
    alertSettings: { lowAllowanceMinutes: 60, phaseImbalancePercent: 20, breakerSounds: false },
  });
  assert.equal(disabled.breakerSoundsEnabled(), false);
  assert.match(indexHtml, /id="breakerSoundToggle"/);
  assert.match(indexHtml, /id="testBreakerOnSoundBtn"/);
  assert.match(indexHtml, /id="testBreakerOffSoundBtn"/);
  assert.match(indexHtml, /data:audio\/mpeg;base64,/);
  assert.match(read('README.md'), /switch big breaker metal click on, off/);
});

test('automatic schedule switches at boundaries and separate allowance stops Orhoerha/Emonu at 13:00', () => {
  const app = scheduleApp({
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
    nowMs: scheduleTime(22, 14),
  });
  assert.ok(app.reconcileScheduleAutomation(scheduleTime(22, 14)) > 0);
  assert.deepEqual(automaticScheduleEvents(app), [
    { feeder: '11a', action: 'ON', time: scheduleTime(22, 0) },
    { feeder: '11b', action: 'ON', time: scheduleTime(22, 0) },
    { feeder: '11a', action: 'OFF', time: scheduleTime(22, 3) },
    { feeder: '11b', action: 'OFF', time: scheduleTime(22, 6) },
    { feeder: '11a', action: 'ON', time: scheduleTime(22, 7) },
    { feeder: '11b', action: 'ON', time: scheduleTime(22, 9) },
    { feeder: '11b', action: 'OFF', time: scheduleTime(22, 13) },
  ], 'Orhoerha/Emonu uses its separate 5 hour allowance, not its 8 scheduled hours');
  app.normalizeTimeline();
  assert.ok(app.data.events.some((event) =>
    event.feeder === '11a' && event.action === 'OFF' && event.time === scheduleTime(22, 9) &&
    event.source === 'automatic-exhaustion'),
  'allowance exhaustion at the scheduled OFF boundary records the single OFF operation');
  assert.equal(app.reconcileScheduleAutomation(scheduleTime(22, 14)), 0, 'periods operate once');
});

test('supply return triggers scheduled ON and no supply creates no scheduled OFF', () => {
  const returned = scheduleApp({
    activatedAt: scheduleTime(22, 8, 30),
    nowMs: scheduleTime(22, 10),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('supply-off', '33', 'OFF', scheduleTime(22, 8, 45), 2, 'control'),
      scheduleEvent('supply-return', '33', 'ON', scheduleTime(22, 9, 40), 3, 'control'),
    ],
  });
  returned.reconcileScheduleAutomation(scheduleTime(22, 10));
  assert.deepEqual(automaticScheduleEvents(returned), [
    { feeder: '11a', action: 'ON', time: scheduleTime(22, 8, 30) },
    { feeder: '11b', action: 'ON', time: scheduleTime(22, 9, 40) },
  ], 'first activation uses activation time and later ON uses recorded supply return');

  const noSupply = scheduleApp({
    activatedAt: scheduleTime(22, 12, 30),
    nowMs: scheduleTime(22, 14),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('fed-manual-on', '11b', 'ON', scheduleTime(22, 12), 2),
      scheduleEvent('supply-off', '33', 'OFF', scheduleTime(22, 12, 45), 3, 'control'),
    ],
  });
  noSupply.reconcileScheduleAutomation(scheduleTime(22, 14));
  assert.deepEqual(automaticScheduleEvents(noSupply), [],
    'scheduled OFF with no supply and scheduled ON with no supply create no operation');
});

test('allowance increase during scheduled ON switches ON at the increase time', () => {
  const history = [
    { id: 'orho-base', feeder: '11a', allowance: 5, effectiveAt: 0, order: 1 },
    { id: 'orho-increase', feeder: '11a', allowance: 8, effectiveAt: scheduleTime(22, 13, 30), order: 2 },
  ];
  const app = scheduleApp({
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
    nowMs: scheduleTime(22, 14),
    allowances: { '11a': 8, '11b': 16, '11c': 5, '11d': 5 },
    history,
  });
  app.reconcileScheduleAutomation(scheduleTime(22, 14));
  assert.ok(automaticScheduleEvents(app).some((event) =>
    event.feeder === '11a' && event.action === 'ON' && event.time === scheduleTime(22, 13, 30)));
  assert.ok(!automaticScheduleEvents(app).some((event) =>
    event.feeder === '11a' && event.action === 'ON' && event.time === scheduleTime(22, 13)),
  'exhausted allowance blocks the 13:00 boundary operation');
});

test('manual switching suppresses or replaces automatic schedule operation for its period', () => {
  const manualOff = scheduleApp({
    activatedAt: scheduleTime(22, 8, 30),
    nowMs: scheduleTime(22, 10),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('supply-off', '33', 'OFF', scheduleTime(22, 8, 45), 2, 'control'),
      scheduleEvent('fed-manual-off', '11b', 'OFF', scheduleTime(22, 9, 20), 3),
      scheduleEvent('supply-return', '33', 'ON', scheduleTime(22, 9, 40), 4, 'control'),
    ],
  });
  manualOff.reconcileScheduleAutomation(scheduleTime(22, 10));
  assert.ok(!automaticScheduleEvents(manualOff).some((event) => event.feeder === '11b'),
    'manual OFF before supply return suppresses automatic ON for that period');

  const manualOn = scheduleApp({
    nowMs: scheduleTime(22, 10),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('fed-manual-on', '11b', 'ON', scheduleTime(22, 9, 30), 2),
    ],
  });
  manualOn.reconcileScheduleAutomation(scheduleTime(22, 10));
  assert.ok(!automaticScheduleEvents(manualOn).some((event) =>
    event.feeder === '11b' && event.time >= scheduleTime(22, 9)),
  'recorded manual ON is not duplicated by an automatic ON');

  const overrideAfterOff = scheduleApp({
    activatedAt: scheduleTime(22, 12, 30),
    nowMs: scheduleTime(22, 15),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('fed-manual-on', '11b', 'ON', scheduleTime(22, 12), 2),
      scheduleEvent('fed-override-on', '11b', 'ON', scheduleTime(22, 13, 30), 3, 'manual', {
        override: true,
        overrideReason: 'Operational need',
        overrideReasons: ['scheduled-off'],
      }),
    ],
  });
  overrideAfterOff.reconcileScheduleAutomation(scheduleTime(22, 15));
  assert.deepEqual(automaticScheduleEvents(overrideAfterOff), [
    { feeder: '11a', action: 'ON', time: scheduleTime(22, 13) },
    { feeder: '11b', action: 'OFF', time: scheduleTime(22, 13) },
  ], 'automatic OFF is backdated once before the manual override ON');
  assert.equal(overrideAfterOff.reconcileScheduleAutomation(scheduleTime(22, 15)), 0);
});

test('manual ON during scheduled OFF requires a combined override reason', () => {
  const app = scheduleApp({
    nowMs: scheduleTime(22, 17),
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
  });
  const scheduledOff = app.validateSwitchEvent({
    feeder: '11b', action: 'ON', time: scheduleTime(22, 14), source: 'control',
  }, app.data.events, { now: scheduleTime(22, 17) });
  assert.equal(scheduledOff.ok, false);
  assert.deepEqual([...scheduledOff.overrideReasons], ['scheduled-off']);
  const accepted = app.validateSwitchEvent({
    feeder: '11b', action: 'ON', time: scheduleTime(22, 14), source: 'control',
    overrideReason: 'Operational need',
  }, app.data.events, { now: scheduleTime(22, 17) });
  assert.equal(accepted.ok, true);
  assert.deepEqual([...accepted.overrideReasons], ['scheduled-off']);

  const combinedEvents = [
    scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
    scheduleEvent('orho-on-1', '11a', 'ON', scheduleTime(22, 0), 2),
    scheduleEvent('orho-off-1', '11a', 'OFF', scheduleTime(22, 3), 3),
    scheduleEvent('orho-on-2', '11a', 'ON', scheduleTime(22, 7), 4),
    scheduleEvent('orho-off-2', '11a', 'OFF', scheduleTime(22, 9), 5),
    scheduleEvent('orho-on-3', '11a', 'ON', scheduleTime(22, 13), 6),
    scheduleEvent('orho-off-3', '11a', 'OFF', scheduleTime(22, 16), 7),
    scheduleEvent('supply-off', '33', 'OFF', scheduleTime(22, 16), 8, 'control'),
  ];
  const combined = app.validateSwitchEvent({
    feeder: '11a', action: 'ON', time: scheduleTime(22, 16, 30), source: 'control',
  }, combinedEvents, { now: scheduleTime(22, 17) });
  assert.equal(combined.ok, false);
  assert.deepEqual([...combined.overrideReasons],
    ['33kv-off', 'allowance-exhausted', 'scheduled-off']);
});

test('edited and deleted automatic periods do not operate again', () => {
  const app = scheduleApp({
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
    nowMs: scheduleTime(22, 10),
  });
  app.reconcileScheduleAutomation(scheduleTime(22, 10));
  const fedOn = app.data.events.find((event) =>
    event.source === 'automatic-schedule' && event.feeder === '11b' && event.time === scheduleTime(22, 9));
  assert.ok(fedOn);
  fedOn.time = scheduleTime(22, 9, 15);
  app.scheduleReconcileCache = { signature: '', nextDue: 0 };
  assert.equal(app.reconcileScheduleAutomation(scheduleTime(22, 10)), 0,
    'editing preserves period identity');
  assert.equal(app.data.events.filter((event) => event.schedulePeriodKey === fedOn.schedulePeriodKey).length, 1);

  app.data.events = app.data.events.filter((event) => event.id !== fedOn.id);
  app.feederSchedules.feeders['11b'].deletedPeriods[fedOn.schedulePeriodKey] = {
    deletedAt: scheduleTime(22, 10), eventId: fedOn.id,
  };
  app.scheduleReconcileCache = { signature: '', nextDue: 0 };
  assert.equal(app.reconcileScheduleAutomation(scheduleTime(22, 10)), 0,
    'deleted period remains tombstoned');
  assert.match(indexHtml, /record\.deletedPeriods\[existing\.schedulePeriodKey\][\s\S]*saveFeederSchedules\(nextSchedules\)[\s\S]*data\.events=data\.events\.filter/,
    'delete saves once-only protection before removing the event');

  const blocked = scheduleApp({
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
    nowMs: scheduleTime(22, 10),
  });
  blocked.storageBlocked.set(blocked.SCHEDULE_KEY, { label: 'feeder schedules' });
  assert.equal(blocked.reconcileScheduleAutomation(scheduleTime(22, 10)), 0,
    'damaged schedule storage blocks automation');
  blocked.storageBlocked.clear();
  blocked.storageStale.set(blocked.KEY, { label: 'feeder operations' });
  assert.equal(blocked.reconcileScheduleAutomation(scheduleTime(22, 10)), 0,
    'stale operations storage blocks automation');
});

test('33kV trip restoration repeats in scheduled ON unless manual, edited or deleted', () => {
  const restored = scheduleApp({
    nowMs: scheduleTime(22, 12),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('supply-trip-1', '33', 'OFF', scheduleTime(22, 10), 2, 'control'),
      scheduleEvent('supply-return-1', '33', 'ON', scheduleTime(22, 10, 30), 3, 'control'),
      scheduleEvent('supply-trip-2', '33', 'OFF', scheduleTime(22, 11), 4, 'control'),
      scheduleEvent('supply-return-2', '33', 'ON', scheduleTime(22, 11, 30), 5, 'control'),
    ],
  });
  restored.reconcileScheduleAutomation(scheduleTime(22, 12));
  assert.deepEqual(automaticScheduleEvents(restored).filter((event) => event.feeder === '11b'), [
    { feeder: '11b', action: 'ON', time: scheduleTime(22, 0) },
    { feeder: '11b', action: 'OFF', time: scheduleTime(22, 6) },
    { feeder: '11b', action: 'ON', time: scheduleTime(22, 9) },
    { feeder: '11b', action: 'ON', time: scheduleTime(22, 10, 30) },
    { feeder: '11b', action: 'ON', time: scheduleTime(22, 11, 30) },
  ], 'each 33kV return in the same scheduled ON period restores the feeder');
  assert.equal(restored.reconcileScheduleAutomation(scheduleTime(22, 12)), 0,
    'restoration records are not duplicated');

  const manualOff = scheduleApp({
    nowMs: scheduleTime(22, 12),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('fed-manual-off', '11b', 'OFF', scheduleTime(22, 9, 30), 2),
      scheduleEvent('supply-trip', '33', 'OFF', scheduleTime(22, 10), 3, 'control'),
      scheduleEvent('supply-return', '33', 'ON', scheduleTime(22, 10, 30), 4, 'control'),
    ],
  });
  manualOff.reconcileScheduleAutomation(scheduleTime(22, 12));
  assert.ok(!automaticScheduleEvents(manualOff).some((event) =>
    event.feeder === '11b' && event.time === scheduleTime(22, 10, 30)),
  'manual OFF during scheduled ON prevents restoration after trip and return');

  const manualOn = scheduleApp({
    activatedAt: scheduleTime(22, 8, 30),
    nowMs: scheduleTime(22, 12),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('fed-manual-on', '11b', 'ON', scheduleTime(22, 9, 30), 2),
      scheduleEvent('supply-trip', '33', 'OFF', scheduleTime(22, 10), 3, 'control'),
      scheduleEvent('supply-return', '33', 'ON', scheduleTime(22, 10, 30), 4, 'control'),
    ],
  });
  manualOn.reconcileScheduleAutomation(scheduleTime(22, 12));
  assert.ok(!automaticScheduleEvents(manualOn).some((event) => event.feeder === '11b'),
    'manual operation during the period prevents automatic restoration');

  const edited = scheduleApp({
    nowMs: scheduleTime(22, 12),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('supply-trip', '33', 'OFF', scheduleTime(22, 10), 2, 'control'),
      scheduleEvent('supply-return', '33', 'ON', scheduleTime(22, 10, 30), 3, 'control'),
    ],
  });
  edited.reconcileScheduleAutomation(scheduleTime(22, 9, 30));
  const editedOn = edited.data.events.find((event) =>
    event.source === 'automatic-schedule' && event.feeder === '11b' && event.time === scheduleTime(22, 9));
  assert.ok(editedOn);
  editedOn.scheduleEdited = true;
  edited.scheduleReconcileCache = { signature: '', nextDue: 0 };
  edited.reconcileScheduleAutomation(scheduleTime(22, 12));
  assert.ok(!automaticScheduleEvents(edited).some((event) =>
    event.feeder === '11b' && event.time === scheduleTime(22, 10, 30)),
  'edited automatic record prevents restoration after trip and return');
  assert.match(indexHtml, /existing\.source==='automatic-schedule'\)existing\.scheduleEdited=true/,
    'editing an automatic record marks it as edited');

  const deleted = scheduleApp({
    nowMs: scheduleTime(22, 12),
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('supply-trip', '33', 'OFF', scheduleTime(22, 10), 2, 'control'),
      scheduleEvent('supply-return', '33', 'ON', scheduleTime(22, 10, 30), 3, 'control'),
    ],
  });
  deleted.reconcileScheduleAutomation(scheduleTime(22, 12));
  const restoredOn = deleted.data.events.find((event) =>
    event.source === 'automatic-schedule' && event.feeder === '11b' && event.time === scheduleTime(22, 10, 30));
  assert.ok(restoredOn);
  deleted.data.events = deleted.data.events.filter((event) => event.id !== restoredOn.id);
  deleted.feederSchedules.feeders['11b'].deletedPeriods[restoredOn.schedulePeriodKey] = {
    deletedAt: scheduleTime(22, 12), eventId: restoredOn.id,
  };
  deleted.scheduleReconcileCache = { signature: '', nextDue: 0 };
  assert.equal(deleted.reconcileScheduleAutomation(scheduleTime(22, 12)), 0,
    'deleted restoration is not recreated');
});

test('app-closed reconstruction backdates multiple days from first activation only', () => {
  const app = scheduleApp({
    activatedAt: scheduleTime(22, 9, 40),
    nowMs: scheduleTime(24, 10),
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
  });
  app.reconcileScheduleAutomation(scheduleTime(24, 10));
  const events = automaticScheduleEvents(app);
  assert.ok(events.every((event) => event.time >= scheduleTime(22, 9, 40)),
    'no operation is backdated before first activation');
  assert.ok(events.some((event) =>
    event.feeder === '11b' && event.action === 'ON' && event.time === scheduleTime(22, 9, 40)));
  assert.ok(events.some((event) =>
    event.feeder === '11b' && event.action === 'OFF' && event.time === scheduleTime(22, 13)));
  assert.ok(events.some((event) =>
    event.feeder === '11b' && event.action === 'ON' && event.time === scheduleTime(23, 18)));
  assert.ok(events.some((event) =>
    event.feeder === '11a' && event.action === 'ON' && event.time === scheduleTime(24, 7)));
  assert.ok(!events.some((event) =>
    event.feeder === '11a' && event.action === 'ON' && event.time === scheduleTime(23, 13)),
  'separate allowance still blocks the third Orhoerha/Emonu period each day');
});

test('schedule history applies edits from the next hour and preserves earlier periods', () => {
  const app = scheduleApp({ nowMs: scheduleTime(22, 9, 30) });
  const dataset = structuredClone(app.feederSchedules);
  dataset.feeders['11b'].history.push({
    id: 'fed-edit',
    effectiveAt: scheduleTime(22, 10),
    order: 2,
    enabled: true,
    band: 'C',
    hours: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });
  assert.equal(app.scheduleStateAt('11b', scheduleTime(22, 9, 30), dataset).desired, 'ON');
  assert.equal(app.schedulePendingVersion('11b', scheduleTime(22, 9, 30), dataset).effectiveAt,
    scheduleTime(22, 10));
  assert.equal(app.scheduleStateAt('11b', scheduleTime(22, 10, 30), dataset).band, 'C');
  assert.equal(app.scheduleStateAt('11b', scheduleTime(22, 12, 30), dataset).desired, 'OFF');
  const segments = app.scheduleSegmentsForDate('11b', '2026-12-22', dataset)
    .map(({ start, end, desired }) => ({ start, end, desired }));
  assert.deepEqual(JSON.parse(JSON.stringify(segments)), [
    { start: scheduleTime(22, 0), end: scheduleTime(22, 6), desired: 'ON' },
    { start: scheduleTime(22, 6), end: scheduleTime(22, 9), desired: 'OFF' },
    { start: scheduleTime(22, 9), end: scheduleTime(22, 12), desired: 'ON' },
    { start: scheduleTime(22, 12), end: scheduleTime(23, 0), desired: 'OFF' },
  ]);
  assert.equal(app.nextScheduleHourBoundary(scheduleTime(22, 9, 30)), scheduleTime(22, 10));
});

test('schedule settings render editable controls and exclude Isolators', () => {
  const app = scheduleApp({ nowMs: scheduleTime(22, 10) });
  const elements = new Map();
  const elementFor = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, innerHTML: '', textContent: '', value: '', checked: false,
        parentElement: { lastChild: { textContent: '' } },
      });
    }
    return elements.get(id);
  };
  app.$ = elementFor;
  app.document = { querySelector: (selector) => elementFor(selector) };
  app.renderScheduleSettings();
  const html = elementFor('scheduleSettingsHost').innerHTML;
  assert.match(html, /data-schedule-feeder="11a"/);
  assert.match(html, /data-schedule-feeder="11b"/);
  assert.equal((html.match(/id="scheduleHour_/g) || []).length, 48);
  assert.match(html, /Band E \(4 to 8 hours\)/);
  assert.match(html, /Band B \(16 to 20 hours\)/);
  assert.match(html, /Scheduled ON total: 8 hour\(s\)/);
  assert.match(html, /Scheduled ON total: 16 hour\(s\)/);
  assert.match(html, /Separate supply allowance: 5 hour\(s\)/);
  assert.match(html, /Separate supply allowance: 16 hour\(s\)/);
  assert.match(html, /aria-label="Fed\. Polytechnic feeder 09:00 to 10:00 ON"/);

  const isolatorTopology = {
    incomerCount: 1,
    incomers: [
      { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
      { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
    ],
    isolators: { count: 1 },
  };
  const isolatorApp = scheduleApp({
    names: { iso1: 'Orogun Main Town Isolator' },
    topology: isolatorTopology,
  });
  const isolatorElements = new Map();
  const isolatorElementFor = (id) => {
    if (!isolatorElements.has(id)) {
      isolatorElements.set(id, {
        id, innerHTML: '', textContent: '', value: '', checked: false,
        parentElement: { lastChild: { textContent: '' } },
      });
    }
    return isolatorElements.get(id);
  };
  isolatorApp.$ = isolatorElementFor;
  isolatorApp.document = { querySelector: (selector) => isolatorElementFor(selector) };
  isolatorApp.renderScheduleSettings();
  const isolatorHtml = isolatorElementFor('scheduleSettingsHost').innerHTML;
  assert.match(isolatorHtml, /data-schedule-feeder="11a"/);
  assert.match(isolatorHtml, /data-schedule-feeder="11b"/);
  assert.doesNotMatch(isolatorHtml, /data-schedule-feeder="iso1"|Orogun Main Town Isolator/);
});

test('schedule backup validation, restore plan and older backup compatibility', () => {
  const { sandbox } = loadStorageFunctions();
  sandbox.__setConsumption(sandbox.blankConsumption());
  const backup = plain(sandbox.buildBackup());
  assert.ok(backup.records.feederSchedules);
  assert.equal(sandbox.validateBackup(structuredClone(backup)), true);
  const plan = sandbox.restoreDatasetPlan(structuredClone(backup));
  const schedulePlan = plan.find((item) => item.id === 'feederSchedules');
  assert.equal(schedulePlan.present, true);
  assert.match(schedulePlan.countText, /schedule history entry\/entries/);
  assert.deepEqual(JSON.parse(schedulePlan.raw), backup.records.feederSchedules);

  const olderVersion3 = structuredClone(backup);
  delete olderVersion3.records.feederSchedules;
  olderVersion3.checksum = sandbox.backupChecksumText(
    sandbox.canonicalBackupText(sandbox.backupChecksumPayload(olderVersion3)),
  );
  assert.equal(sandbox.validateBackup(olderVersion3), true,
    'pre-schedule version 3 backup remains valid');
  const olderPlan = sandbox.restoreDatasetPlan(structuredClone(olderVersion3));
  const olderSchedulePlan = olderPlan.find((item) => item.id === 'feederSchedules');
  assert.equal(olderSchedulePlan.present, false);
  assert.match(olderSchedulePlan.action, /default schedules will be used from restore time/);
  assert.ok(JSON.parse(olderSchedulePlan.raw).activatedAt > 0);

  const invalidSchedule = structuredClone(sampleBackup);
  invalidSchedule.records.feederSchedules = { version: 1, activatedAt: 1, feeders: { '11a': { history: [{ id: 'bad', effectiveAt: 1, order: 1, enabled: true, band: 'Z', hours: Array(24).fill(0) }], deletedPeriods: {} } } };
  assert.throws(() => sandbox.validateBackup(invalidSchedule), /feeder schedule setting is invalid/);

  const invalidEvent = structuredClone(sampleBackup);
  invalidEvent.records.operations.events.push({
    id: 'bad-schedule-event', feeder: '11a', action: 'ON',
    time: scheduleTime(22, 0), order: 99, source: 'automatic-schedule',
  });
  assert.throws(() => sandbox.validateBackup(invalidEvent), /operations log contains an invalid event/);

  const validEvent = structuredClone(sampleBackup);
  validEvent.records.operations.events.push({
    id: 'good-schedule-event', feeder: '11a', action: 'ON',
    time: scheduleTime(22, 0), order: 99, source: 'automatic-schedule',
    schedulePeriodKey: '11a:2026-12-22:0:ON',
    override: true, overrideReason: 'Operational need', overrideReasons: ['scheduled-off'],
  });
  assert.equal(sandbox.validateBackup(validEvent), true);
});

test('Off Duty pause excludes availability and allowance and freezes exhaustion', () => {
  const offDutyData = {
    version: 1,
    periods: [{ id: 'pause-1', startedAt: scheduleTime(22, 2), endedAt: scheduleTime(22, 5) }],
  };
  const app = scheduleApp({
    nowMs: scheduleTime(22, 6),
    offDutyData,
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('orho-on', '11a', 'ON', scheduleTime(22, 0), 2, 'control'),
    ],
  });
  const replayed = app.replayOperationalDay('2026-12-22', scheduleTime(22, 6));
  assert.equal(replayed.totals['11a'].on, 3 * 3600000, '00:00-02:00 and 05:00-06:00 only');
  assert.equal(replayed.totals['11a'].off, 0, 'paused time is not monitored OFF time');
  assert.equal(replayed.used['11a'], 3 * 3600000);
  assert.equal(app.activeDurationMs(scheduleTime(22, 0), scheduleTime(22, 6)), 3 * 3600000);
  assert.equal(app.isOffDutyAt(scheduleTime(22, 4)), true);
  assert.equal(app.isOffDutyAt(scheduleTime(22, 5)), false);

  const longPause = scheduleApp({
    nowMs: scheduleTime(22, 11),
    offDutyData: {
      version: 1,
      periods: [{ id: 'pause-long', startedAt: scheduleTime(22, 2), endedAt: scheduleTime(22, 10) }],
    },
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('orho-on', '11a', 'ON', scheduleTime(22, 0), 2, 'control'),
    ],
  });
  const simulated = longPause.simulateTimeline(
    longPause.data.events, scheduleTime(22, 0), scheduleTime(22, 14),
    longPause.feederAllowanceHistory, longPause.feederAllowances,
  );
  const exhaustion = simulated.find((event) => event.source === 'automatic-exhaustion');
  assert.equal(exhaustion.time, scheduleTime(22, 13),
    '2 hours before pause plus 3 hours after resume reaches the 5 hour allowance at 13:00');
});

test('Off Duty pause stops schedule automation, alerts and notifications without backfill', () => {
  const paused = scheduleApp({
    nowMs: scheduleTime(22, 10),
    offDutyData: {
      version: 1,
      periods: [{ id: 'pause-open', startedAt: scheduleTime(22, 8), endedAt: null }],
    },
    events: [scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control')],
  });
  assert.equal(paused.isOffDutyPaused(scheduleTime(22, 10)), true);
  assert.equal(paused.reconcileScheduleAutomation(scheduleTime(22, 10)), 0);
  assert.deepEqual([...paused.collectOperationalAlerts()], []);
  assert.deepEqual([...paused.plannedNotifications(scheduleTime(22, 10))], []);
  assert.equal(paused.loadSlotFeederStatus(9, '11b', '2026-12-22').text, 'Off Duty');

  const resumed = scheduleApp({
    nowMs: scheduleTime(22, 15),
    offDutyData: {
      version: 1,
      periods: [{ id: 'pause-closed', startedAt: scheduleTime(22, 8), endedAt: scheduleTime(22, 14) }],
    },
    events: [
      scheduleEvent('supply-on', '33', 'ON', scheduleTime(22, 0), 1, 'control'),
      scheduleEvent('orho-manual-off', '11a', 'OFF', scheduleTime(22, 7, 30), 2, 'control'),
    ],
  });
  resumed.reconcileScheduleAutomation(scheduleTime(22, 15));
  const automatic = automaticScheduleEvents(resumed);
  assert.ok(!automatic.some((event) => event.feeder === '11b' && event.time === scheduleTime(22, 9)),
    'Fed. Polytechnic scheduled ON period inside the pause is not backfilled');
  assert.ok(automatic.some((event) => event.feeder === '11a' && event.action === 'ON' && event.time === scheduleTime(22, 14)),
    'Orhoerha/Emonu current scheduled ON period starts at resume');
});

test('Off Duty resume override reasons and backup history are validated', () => {
  const app = scheduleApp({ nowMs: scheduleTime(22, 14) });
  assert.deepEqual(
    [...app.resumeOverrideReasons('11b', { '33': false, '11b': true }, scheduleTime(22, 14), { '11b': 0 })],
    ['33kv-off', 'scheduled-off'],
  );
  assert.equal(app.normalizeOffDutyData({
    version: 1,
    periods: [
      { id: 'a', startedAt: 10, endedAt: null },
      { id: 'b', startedAt: 20, endedAt: 30 },
    ],
  }), null, 'an open pause must be the last period');
  assert.equal(app.normalizeOffDutyData({
    version: 1,
    periods: [
      { id: 'a', startedAt: 10, endedAt: 30 },
      { id: 'b', startedAt: 20, endedAt: 40 },
    ],
  }), null, 'pause periods must not overlap');

  const { sandbox } = loadStorageFunctions();
  sandbox.__setConsumption(sandbox.blankConsumption());
  sandbox.__setOffDuty({
    version: 1,
    periods: [{ id: 'pause-backup', startedAt: scheduleTime(22, 8), endedAt: null }],
  });
  const backup = JSON.parse(JSON.stringify(sandbox.buildBackup()));
  assert.equal(backup.records.offDuty.periods.length, 1);
  assert.equal(sandbox.validateBackup(structuredClone(backup)), true);
  const plan = sandbox.restoreDatasetPlan(structuredClone(backup));
  const offDutyPlan = plan.find((item) => item.id === 'offDuty');
  assert.equal(offDutyPlan.present, true);
  assert.match(offDutyPlan.countText, /1 pause period\(s\), currently paused/);

  const older = structuredClone(backup);
  delete older.records.offDuty;
  older.counts = sandbox.backupRecordCounts(older.records);
  older.checksum = sandbox.backupChecksumText(
    sandbox.canonicalBackupText(sandbox.backupChecksumPayload(older)),
  );
  assert.equal(sandbox.validateBackup(structuredClone(older)), true,
    'pre-Off-Duty version 3 backup remains valid');
  const olderPlan = sandbox.restoreDatasetPlan(structuredClone(older));
  assert.match(olderPlan.find((item) => item.id === 'offDuty').action,
    /off duty pause history will be cleared/);

  const invalid = structuredClone(backup);
  invalid.records.offDuty.periods[0].endedAt = scheduleTime(22, 7);
  invalid.counts = sandbox.backupRecordCounts(invalid.records);
  invalid.checksum = sandbox.backupChecksumText(
    sandbox.canonicalBackupText(sandbox.backupChecksumPayload(invalid)),
  );
  assert.throws(() => sandbox.validateBackup(invalid), /off duty pause history is invalid/);
  assert.match(indexHtml, /id="offDutyToggle"/);
  assert.match(indexHtml, /id="dashboardOffDutyBanner"/);
  assert.match(indexHtml, /id="logOffDutyBanner"/);
  assert.match(indexHtml, /id="offDutyResumeModal"/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});


test('successful Start New Day shows full-screen non-blocking confetti',()=>{
 const html=read('index.html');
 assert.match(html,/\.new-day-confetti\{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:100002\}/);
 assert.match(html,/function showNewDayConfetti\(\)/);
 assert.match(html,/prefers-reduced-motion: reduce/);
 assert.match(html,/showNewDayConfetti\(\);\s+await showAppAlert\('Archived '/);
 assert.equal((html.match(/showNewDayConfetti\(\);/g)||[]).length,1);
});

test('shared header shows bold present date, digital clock and one-hand 24-hour gradient clock', () => {
  const html = read('index.html');
  const header = html.match(/<header>[\s\S]*?<\/header>/)?.[0] || '';
  assert.ok(header, 'shared header markup exists');
  assert.ok(html.indexOf('<header>') < html.indexOf('<main>'), 'header is outside tab panels');
  assert.ok(html.indexOf('</header>') < html.indexOf('class="menu-tabs"'), 'header remains above every tab');
  assert.doesNotMatch(header, /33kV \/ 11kV feeder control, supply tracking and availability records/, 'header subtitle is removed');
  assert.match(header, /<div class="eyebrow">BEDC Electricity Plc · Operations<\/div>/);
  assert.match(header, /<h1>Injection Substation Logbook<\/h1>/);
  assert.match(header, /<div class="header-date"><time id="headerDate">/);
  assert.match(html, /\.header-date\{[^}]*font-weight:800/);
  assert.match(header, /<div class="header-digital-clock" id="headerDigitalClockWrap" role="timer" aria-label="Current time"><time id="headerDigitalClock" aria-hidden="true">00:00:00<\/time><span class="header-digital-zone" aria-hidden="true">WAT<\/span><\/div>/);
  assert.ok(header.indexOf('id="headerDate"') < header.indexOf('id="headerDigitalClock"'), 'digital clock sits under the date');
  assert.ok(header.indexOf('id="headerDigitalClock"') < header.indexOf('id="headerClock"'), 'digital clock sits beside the analog clock');
  assert.match(html, /\.header-digital-clock\{font-size:34px;[^}]*font-weight:900;[^}]*font-variant-numeric:tabular-nums/);
  assert.match(html, /@media\(max-width:380px\)[\s\S]*?\.header-digital-clock\{font-size:28px\}/);
  assert.doesNotMatch(header, /aria-live/, 'digital clock does not announce every second');
  assert.match(header, /id="headerClock"[^>]*role="img"[^>]*aria-label="24-hour clock"/);
  assert.match(header, /id="headerClockTrailGradient"[\s\S]*#38bdf8[\s\S]*#22c55e[\s\S]*#facc15[\s\S]*#fb7185/);
  assert.match(header, /id="headerClockTrailGlowPath"[^>]*stroke="url\(#headerClockTrailGradient\)"/);
  assert.match(header, /id="headerClockTrail"[^>]*stroke="url\(#headerClockTrailGradient\)"/);
  assert.equal((header.match(/id="headerClockHourHand"/g) || []).length, 1, 'only one clock hand is rendered');
  assert.doesNotMatch(header, /headerClock(?:Minute|Second)Hand/);
  const ticks = header.match(/<g id="headerClockTicks"[^>]*>([\s\S]*?)<\/g>/)?.[1] || '';
  assert.equal((ticks.match(/<line /g) || []).length, 24, 'one tick for each hour');
  const labels = [...(header.match(/<g id="headerClockLabels"[^>]*>([\s\S]*?)<\/g>/)?.[1] || '')
    .matchAll(/<text[^>]*>(\d+)<\/text>/g)].map((match) => Number(match[1]));
  assert.deepEqual(labels, [0, 3, 6, 9, 12, 15, 18, 21]);
  assert.match(html, /@media\(max-width:560px\)\{header\{padding:15px 12px\}[\s\S]*?\.header-clock\{width:112px;height:112px\}/);
  assert.match(html, /@media\(max-width:380px\)\{header\{padding:14px 10px\}\.header-inner\{gap:8px\}\.header-clock\{width:112px;height:112px\}/);
  assert.match(html, /headerClockTimer=setInterval\(\(\)=>renderHeaderClock\(\),1000\)/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);

  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        textContent: '',
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = String(value); },
      });
    }
    return elements.get(id);
  };
  const sandbox = {
    console,
    document: { getElementById: element },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    ['normalizeGreetingName', 'greetingName', 'timeOfDayGreeting', 'headerClockState', 'renderHeaderClock'].map((name) => extractFunction(indexHtml, name)).join('\n'),
    sandbox,
  );

  const at = (hour, minute = 0, second = 0, day = 29) => sandbox.headerClockState(
    new Date(2026, 11, day, hour, minute, second),
  );
  const midnight = at(0);
  assert.equal(midnight.timeLabel, '00:00:00', 'midnight uses leading zeros');
  assert.equal(at(5, 4, 3).timeLabel, '05:04:03', 'digital time pads hour, minute and second');
  assert.equal(at(20, 51, 33).timeLabel, '20:51:33', 'digital time stays in 24-hour format');
  assert.equal(midnight.dateLabel, 'Tuesday, 29 December 2026');
  assert.equal(midnight.angleDegrees, 0);
  assert.deepEqual([midnight.handX, midnight.handY, midnight.trailPath], [60, 22, '']);

  const six = at(6);
  assert.equal(six.angleDegrees, 90);
  assert.deepEqual([six.handX, six.handY], [98, 60], '06:00 hand points right');
  assert.equal(six.trailPath, 'M 60 9 A 51 51 0 0 1 111 60');

  const twelve = at(12);
  assert.equal(twelve.angleDegrees, 180);
  assert.deepEqual([twelve.handX, twelve.handY], [60, 98], '12:00 hand points down');
  assert.equal(twelve.trailPath, 'M 60 9 A 51 51 0 0 1 60 111');

  const eighteen = at(18);
  assert.equal(eighteen.angleDegrees, 270);
  assert.deepEqual([eighteen.handX, eighteen.handY], [22, 60], '18:00 hand points left');
  assert.equal(eighteen.trailPath, 'M 60 9 A 51 51 0 1 1 9 60');

  assert.equal(at(0, 0).greeting, 'Good morning, Emuejevoke');
  assert.equal(at(11, 59).greeting, 'Good morning, Emuejevoke');
  assert.equal(at(12, 0).greeting, 'Good afternoon, Emuejevoke');
  assert.equal(at(15, 59).greeting, 'Good afternoon, Emuejevoke');
  assert.equal(at(16, 0).greeting, 'Good evening, Emuejevoke');
  assert.equal(at(23, 59).greeting, 'Good evening, Emuejevoke');
  assert.doesNotMatch(at(9).greeting, /Night/, 'greeting has no night-shift wording');
  assert.equal(sandbox.timeOfDayGreeting(new Date(2026, 11, 29, 9), '  Ada   Lovelace '), 'Good morning, Ada Lovelace', 'custom name is trimmed and whitespace collapsed');
  assert.equal(sandbox.timeOfDayGreeting(new Date(2026, 11, 29, 13), '   '), 'Good afternoon', 'cleared name leaves greeting without comma');
  assert.equal(sandbox.timeOfDayGreeting(new Date(2026, 11, 29, 18), '<img src=x onerror=alert(1)>'), 'Good evening, <img src=x onerror=alert(1)>', 'name stays plain text for textContent rendering');
  assert.equal(sandbox.normalizeGreetingName(undefined), 'Emuejevoke', 'missing name defaults to Emuejevoke');
  assert.equal(sandbox.normalizeGreetingName('x'.repeat(60)).length, 40, 'name length is capped');

  const late = at(23, 59);
  assert.equal(late.angleDegrees, 359.75);
  assert.deepEqual([late.handX, late.handY], [59.834, 22]);
  assert.equal(late.trailPath, 'M 60 9 A 51 51 0 1 1 59.777 9');

  sandbox.renderHeaderClock(new Date(2026, 11, 29, 23, 59, 59));
  assert.equal(element('headerDate').textContent, 'Tuesday, 29 December 2026');
  assert.equal(element('headerDate').attributes.datetime, '2026-12-29');
  assert.equal(element('headerDigitalClock').textContent, '23:59:59');
  assert.equal(element('headerDigitalClock').attributes.datetime, '2026-12-29T23:59:59');
  assert.equal(element('headerDigitalClockWrap').attributes['aria-label'],
    'Current time 23:59:59 West Africa Time on Tuesday, 29 December 2026');
  assert.match(element('headerClock').attributes['aria-label'], /23:59:59 on Tuesday, 29 December 2026/);
  assert.equal(element('dashboardGreeting').textContent, 'Good evening, Emuejevoke');
  assert.notEqual(element('headerClockTrail').attributes.d, '');

  sandbox.renderHeaderClock(new Date(2026, 11, 30, 0, 0, 0));
  assert.equal(element('headerDate').textContent, 'Wednesday, 30 December 2026',
    'date advances across midnight');
  assert.equal(element('headerDate').attributes.datetime, '2026-12-30');
  assert.equal(element('headerClockTrail').attributes.d, '', 'gradient trail resets at midnight');
  assert.equal(element('headerClockTrailGlowPath').attributes.d, '');
  assert.deepEqual([
    element('headerClockHourHand').attributes.x2,
    element('headerClockHourHand').attributes.y2,
  ], ['60', '22']);
  assert.equal(element('headerDigitalClock').textContent, '00:00:00', 'digital clock resets at midnight');
  assert.equal(element('headerDigitalClock').attributes.datetime, '2026-12-30T00:00:00');
  assert.match(element('headerClockTitle').textContent, /00:00:00 on Wednesday, 30 December 2026/);
  assert.equal(element('dashboardGreeting').textContent, 'Good morning, Emuejevoke', 'greeting becomes morning across midnight');
  sandbox.renderHeaderClock(new Date(2026, 11, 30, 12, 0, 0));
  assert.equal(element('dashboardGreeting').textContent, 'Good afternoon, Emuejevoke', 'greeting updates while app stays open');
  sandbox.renderHeaderClock(new Date(2026, 11, 30, 16, 0, 0));
  assert.equal(element('dashboardGreeting').textContent, 'Good evening, Emuejevoke');
});

test('dashboard hero embeds switchgear background with gradient shade and fallback', () => {
  const html = read('index.html');
  const heroRule = html.match(/\.dashboard-hero\{[^}]*\}/)?.[0] || '';
  assert.ok(heroRule, 'dashboard hero rule exists');
  assert.match(heroRule, /linear-gradient\(90deg,rgba\(7,25,43,\.94\) 0%,rgba\(10,43,68,\.84\) 42%,rgba\(10,70,72,\.38\) 72%,rgba\(10,70,72,\.16\) 100%\)/);
  const image = heroRule.match(/url\(data:image\/webp;base64,([A-Za-z0-9+/=]+)\) 68% 58%\/cover no-repeat/);
  assert.ok(image, 'embedded WebP switchgear background is positioned toward the right');
  const bytes = Buffer.from(image[1], 'base64');
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WEBP');
  assert.ok(bytes.length <= 180 * 1024, `embedded hero image stays within size budget (${bytes.length} bytes)`);
  assert.match(heroRule, /linear-gradient\(118deg,#10283e 0%,#164b70 54%,#147b75 100%\) center\/cover no-repeat/);
  assert.match(html, /@media\(max-width:650px\)\{[\s\S]*?\.dashboard-hero\{padding:19px 17px 20px;min-height:264px;background-position:center,72% 55%,center\}/);
  assert.match(html, /id="dashboardHeading">Substation Dashboard<\/h2>/);
  assert.match(html, /id="dashboardOpenLog">Open Feeder Log<\/button>/);
  assert.match(html, /id="dashboardOpenLoad">View Load Readings<\/button>/);
  assert.match(html, /id="dashboardDailyReport">Daily Report<\/button>/);
  assert.doesNotMatch(html, /controlsoft\.ca|arc-it\.com|engicont\.com/, 'preview website photos are not used');
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});


test('dashboard single line diagram topology, states and settings', () => {
  const html = read('index.html');
  assert.doesNotMatch(html, /id="dashboardAvailability"|id="dashboardLoad"|<h2>Feeder Availability<\/h2>|<h2>Latest Load Readings<\/h2>/);
  assert.match(html, /id="dashboardSingleLineDiagram"/);
  assert.match(html, /Substation Single Line Diagram/);
  assert.doesNotMatch(html, /33kV VT|33kV CT|T-off Isolator|stroke-dasharray="4 4"/);
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);

  const sandbox = { console };
  vm.createContext(sandbox);
  const slotDefs = indexHtml.match(/const SLOT_DEFS=(\[[\s\S]*?\n\]);/)[1];
  vm.runInContext(`
    const SLOT_DEFS=${slotDefs};
    const ISOLATOR_DEFS=[{id:'iso1',slot:1,defaultName:'Isolator Feeder 1',defaultAllowance:24},{id:'iso2',slot:2,defaultName:'Isolator Feeder 2',defaultAllowance:24},{id:'iso3',slot:3,defaultName:'Isolator Feeder 3',defaultAllowance:24},{id:'iso4',slot:4,defaultName:'Isolator Feeder 4',defaultAllowance:24}];
    let topology={incomerCount:1,incomers:[{id:'inc1',name:'11kV Incomer 1',outgoingCount:2},{id:'inc2',name:'11kV Incomer 2',outgoingCount:2}],isolators:{count:1}};
    let feederNames={'33':'Abraka 33kV feeder','11a':'Orhoerha/Emonu feeder','11b':'Fed. Polytechnic feeder','11c':'11kV Feeder 3','11d':'11kV Feeder 4',iso1:'Orogun Main Town Isolator'};
    function isPlainObject(v){return !!v&&typeof v==='object'&&!Array.isArray(v);}
    function feederEscape(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
    function feederName(id){return feederNames[id]||id;}
    let diagramSettings=null;
    const lastDiagramBreakerStates={};
  `, sandbox);
  vm.runInContext([
    'defaultDiagramSettings','validTransformerMva','normalizeDiagramSettings',
    'isDiagramIsolatorFeederName','defaultTopology','normalizeTopology','isIsolatorNamePair','legacyIsolatorPairs','diagramTopology','diagramEnergisation',
    'diagramLabelLines','diagramText','diagramStateChanged','diagramBreaker','diagramConductorClass','fmtAvailability','diagramAvailabilityText','buildSingleLineDiagramSvg'
  ].map((name) => extractFunction(indexHtml, name)).join('\n'), sandbox);
  sandbox.diagramSettings = sandbox.defaultDiagramSettings();

  assert.equal(sandbox.isDiagramIsolatorFeederName('Orogun Main Town Isolator'), true);
  assert.equal(sandbox.isDiagramIsolatorFeederName('Orogun MainIsolator'), false);
  const current = sandbox.diagramTopology();
  assert.equal(current.actual.length, 1);
  assert.deepEqual([...current.actual[0].feeders.map((f) => f.id)], ['11a', '11b']);
  assert.deepEqual([...current.isolators.map((f) => f.id)], ['iso1']);

  const currentSvg = sandbox.buildSingleLineDiagramSvg({
    supplyOn: true,
    states: { '11a': true, '11b': false, iso1: true },
    settings: sandbox.defaultDiagramSettings(),
  });
  assert.equal((currentSvg.match(/33\/11kV/g) || []).length, 1, 'one transformer in current setup');
  assert.doesNotMatch(currentSvg, /Sectionalizing|Bus Section 2|Transformer 2/);
  assert.match(currentSvg, /Orogun/);
  assert.match(currentSvg, /data-diagram-breaker="incomer1"/);
  assert.doesNotMatch(currentSvg, /data-diagram-breaker="(?:11a|11b|iso1|sectionalizer)"/);
  assert.match(currentSvg, /fill="#d92d20"/, 'closed breakers and isolator blade are red');
  assert.match(currentSvg, /LOG: ON/);
  assert.match(currentSvg, /LOG: OFF/);

  const twoTopology = { incomerCount: 2, incomers: [
    { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
    { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
  ], isolators: { count: 1 } };
  const twoNames = { '33': 'Abraka 33kV feeder', '11a': 'Feeder One', '11b': 'Feeder Two', '11c': 'Feeder Three', '11d': 'Feeder Four', iso1: 'Town Isolator' };
  const two = sandbox.diagramTopology(twoTopology, twoNames);
  assert.equal(two.actual.length, 2);
  assert.deepEqual([...two.isolators.map((f) => f.id)], ['iso1']);
  const twoSvg = sandbox.buildSingleLineDiagramSvg({
    supplyOn: true,
    states: { '11a': true, '11b': true, '11c': true, '11d': false, iso1: true },
    settings: sandbox.defaultDiagramSettings(),
    topologyValue: twoTopology,
    names: twoNames,
  });
  assert.equal((twoSvg.match(/33\/11kV/g) || []).length, 2, 'two transformers for two actual incomers');
  assert.match(twoSvg, /Sectionalizing/);
  assert.match(twoSvg, /data-diagram-breaker="sectionalizer"/);
  assert.match(twoSvg, /Bus/);
  assert.doesNotMatch(twoSvg, /stroke-dasharray="4 4"/, 'no dashed tap rings');

  assert.deepEqual(JSON.parse(JSON.stringify(
    sandbox.diagramEnergisation(true, [0, 1], { incomer1: false, incomer2: true, sectionalizer: true }))),
    { 0: true, 1: true },
    'sectionalizer can supply bus section 1 from incomer 2',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(
    sandbox.diagramEnergisation(true, [0, 1], { incomer1: false, incomer2: true, sectionalizer: false }))),
    { 0: false, 1: true },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(
    sandbox.diagramEnergisation(false, [0, 1], { incomer1: true, incomer2: true, sectionalizer: true }))),
    { 0: false, 1: false },
  );

  assert.equal(sandbox.normalizeDiagramSettings(null), null);
  assert.equal(sandbox.normalizeDiagramSettings({
    version: 1,
    transformers: [{ name: 'Main Transformer', mva: 7.5 }, { name: 'Transformer 2', mva: 15 }],
    breakers: { incomer1: false, incomer2: true, sectionalizer: true },
  }).transformers[0].name, 'Main Transformer');
  assert.equal(sandbox.normalizeDiagramSettings({
    version: 1,
    transformers: [{ name: '', mva: 7.5 }, { name: 'Transformer 2', mva: 7.5 }],
    breakers: { incomer1: true, incomer2: true, sectionalizer: false },
  }), null);
  assert.equal(sandbox.validTransformerMva(0), false);
  assert.equal(sandbox.validTransformerMva(1001), false);
  assert.deepEqual([...sandbox.diagramLabelLines('Fed. Polytechnic feeder', 11, 3)], ['Fed.', 'Polytechnic', 'feeder']);

  assert.match(html, /DIAGRAM_SETTINGS_KEY='bedc_substation_single_line_diagram_v1'/);
  assert.match(html, /diagramSettings:JSON\.parse\(JSON\.stringify\(typeof diagramSettings/);
  assert.match(html, /entry\('diagramSettings','Single line diagram settings'/);
  assert.match(html, /missing from backup; default transformer settings and breaker positions will be used/);
  assert.match(html, /No Log record will be created/);
  assert.match(html, /playBreakerSound\(nextState\?'ON':'OFF'\)/);
  assert.match(html, /Off Duty pause is on\. Resume duty in Settings before operating a breaker/);
  assert.match(html, /settingTransformerName_/);
  assert.match(html, /settingTransformerMva_/);
  assert.match(html, /No transformer or bus section is shown for this configuration/);
});

test('diagram availability totals match Calculate availability for the operational day', () => {
  const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  const events = [
    { id: 's1', feeder: '33', action: 'ON', time: at(29, 23), order: 1 },
    { id: 'a1', feeder: '11a', action: 'ON', time: at(29, 23, 30), order: 2 },
    { id: 'c1', feeder: 'iso1', action: 'ON', time: at(30, 1, 5), order: 3 },
    { id: 'b1', feeder: '11b', action: 'ON', time: at(30, 0), order: 4 },
    { id: 'a2', feeder: '11a', action: 'OFF', time: at(30, 5), order: 5 },
    { id: 'a3', feeder: '11a', action: 'ON', time: at(30, 7), order: 6 },
    { id: 'a4', feeder: '11a', action: 'OFF', time: at(30, 9, 30), order: 7 },
    { id: 's2', feeder: '33', action: 'OFF', time: at(30, 10), order: 8 },
    { id: 'b2', feeder: '11b', action: 'OFF', time: at(30, 10), order: 8.001, source: 'automatic-33kv-trip' },
    { id: 'd1', feeder: '11d', action: 'ON', time: at(30, 10, 30), order: 9, override: true, overrideReason: 'test', overrideReasons: ['33kv-off'] },
    { id: 'd2', feeder: '11d', action: 'OFF', time: at(30, 10, 45), order: 10 },
    { id: 's3', feeder: '33', action: 'ON', time: at(30, 11), order: 11 },
    { id: 'b3', feeder: '11b', action: 'ON', time: at(30, 11), order: 12 },
    { id: 'c2', feeder: 'iso1', action: 'OFF', time: at(30, 11, 10), order: 13 },
  ];
  const app = loadAppFunctions({}, {
    data: { start: at(29, 20), operationalDate: '2026-12-30', events },
    now: () => at(30, 18, 53),
    offDutyData: { version: 1, periods: [{ startedAt: at(30, 12), endedAt: at(30, 13) }] },
    topology: { incomerCount: 1, incomers: [
      { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
      { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
    ], isolators: { count: 1 } },
    feederNames: { '33': 'Abraka 33kV feeder', '11a': 'Orhoerha/Emonu feeder', '11b': 'Fed. Polytechnic feeder', '11c': '11kV Feeder 3', '11d': '11kV Feeder 4', iso1: 'Orogun Main Town Isolator' },
  });

  // Same totals Calculate availability (renderReport) reads for the operational day.
  const calculated = app.replayOperationalDay(app.operationalDateForData(), at(30, 18, 53)).totals;
  const availability = app.diagramAvailabilityTotals();
  for (const id of ['33', '11a', '11b', '11c', '11d', 'iso1']) {
    assert.equal(availability[id], calculated[id].on, `diagram total matches Calculate availability for ${id}`);
  }
  // Midnight carry (11a 00:00-05:00) plus a second ON period, retained while OFF.
  assert.equal(app.fmtAvailability(availability['11a']), '7hrs 30mins');
  // Supply and Fed. Polytechnic lose the 10:00-11:00 trip and the 12:00-13:00 Off Duty hour.
  assert.equal(app.fmtAvailability(availability['33']), '16hrs 53mins');
  assert.equal(app.fmtAvailability(availability['11b']), '16hrs 53mins');
  assert.equal(app.fmtAvailability(availability.iso1), '10hrs 05mins');
  // Override ON with no supply still accumulates availability, as in Calculate availability.
  assert.equal(app.fmtAvailability(availability['11d']), '0hrs 15mins');
  assert.equal(app.fmtAvailability(0), '0hrs 00mins');
  assert.equal(app.fmtAvailability(5 * 3600000), '5hrs 00mins');

  const svg = app.buildSingleLineDiagramSvg({
    supplyOn: true,
    states: { '11a': false, '11b': true, iso1: false },
    settings: app.defaultDiagramSettings(),
    availability,
  });
  assert.match(svg, /data-diagram-availability="33"[^>]*>16hrs 53mins</);
  assert.match(svg, /data-diagram-availability="11a"[^>]*>7hrs 30mins</, 'OFF feeder keeps accumulated availability');
  assert.match(svg, /data-diagram-availability="11b"[^>]*>16hrs 53mins</);
  assert.match(svg, /data-diagram-availability="iso1"[^>]*>10hrs 05mins</, 'Isolator availability shown');
  assert.equal((svg.match(/>Availability</g) || []).length, 4);
  // B More clearance: supply status/availability stack higher, clear of the 33kV line (y=62) and junction dots.
  assert.match(svg, /class="sld-state" x="330" y="24"[^>]*>LOG: SUPPLY ON</);
  assert.match(svg, /class="sld-availability" x="330" y="38" text-anchor="end">Availability<\/text><text class="sld-availability" data-diagram-availability="33" x="330" y="52" text-anchor="end">16hrs 53mins</);
  assert.ok(62 - 2.5 - 52 >= 7, 'supply availability value clears the 33kV line stroke');
  // The availability time itself always stays together on one line, never split hrs/mins.
  for (const match of svg.matchAll(/data-diagram-availability="[^"]+"[^>]*>([^<]+)</g)) {
    assert.match(match[1], /^\d+hrs \d{2}mins$/, 'availability time is one line: ' + match[1]);
  }
  assert.doesNotMatch(svg, />\d+hrs<\/text>|>\d{2}mins<\/text>/, 'hrs and mins are never split across lines');
  // Isolator and feeder arrows end with a clear gap above the first label line (208 / 516).
  assert.match(svg, /y2="186"/, 'Isolator conductor ends at the arrow tip');
  assert.match(svg, /d="M285 173l7 13 7-13"/, 'Isolator arrow tip at 186, above the 208 label');
  assert.ok(208 - 10 - 186 >= 10, 'Isolator arrow clears the label glyph top');
  assert.match(svg, /d="M\d+ 481l7 13 7-13"/, 'feeder arrow tip at 494, above the 516 label');
  assert.doesNotMatch(svg, /190l7 13|494l7 13/, 'old encroaching arrow positions are gone');
  assert.ok(svg.lastIndexOf('sld-conductor') < svg.indexOf('sld-isolator'), 'conductors paint behind Isolator contacts and blade');
  assert.ok(svg.lastIndexOf('sld-conductor') < svg.indexOf('cy="108"'), 'conductors paint behind Isolator contact points');

  const twoSvg = app.buildSingleLineDiagramSvg({
    supplyOn: true,
    states: { '11a': true, '11b': true, '11c': true, '11d': false, iso1: true },
    settings: app.defaultDiagramSettings(),
    availability: { ...availability, '11c': 3600000, '11d': 900000 },
    topologyValue: { incomerCount: 2, incomers: [
      { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
      { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
    ], isolators: { count: 1 } },
    names: { '33': 'Abraka 33kV feeder', '11a': 'Feeder One', '11b': 'Feeder Two', '11c': 'Feeder Three', '11d': 'Feeder Four', iso1: 'Town Isolator' },
  });
  assert.equal((twoSvg.match(/data-diagram-availability=/g) || []).length, 6, 'supply plus four 11kV feeders and one Isolator in two-incomer layout');

  // Size B availability text: 10.5px labels with roomier line spacing.
  const htmlForSize = read('index.html');
  assert.match(htmlForSize, /\.sld-availability\{font-size:10\.5px;font-weight:900/);
  const availText = app.diagramAvailabilityText(100, 200, '11a', { '11a': 5 * 3600000 });
  assert.match(availText, /y="200"[^>]*>Availability</);
  assert.match(availText, /data-diagram-availability="11a" x="100" y="215"[^>]*>5hrs 00mins</, 'hours/minutes line sits 15 units below the label');
  assert.match(svg, /class="sld-availability" data-diagram-availability="33" x="330" y="52"[^>]*>16hrs 53mins</, '33kV supply total uses the same larger class, stacked clear of the line');
  assert.match(twoSvg, /class="sld-availability" x="330" y="38"[^>]*>Availability</, 'two-incomer supply availability also stacks clear');
  assert.match(twoSvg, /173l7 13 7-13/, 'two-incomer Isolator arrow also clears its label');
  // Two-incomer neighbouring feeder availability labels stagger vertically instead of overlapping.
  assert.match(twoSvg, /viewBox="0 0 360 682"/, 'two-incomer diagram grows taller for staggered labels');
  const availYs = [...twoSvg.matchAll(/<text class="sld-availability" x="([\d.]+)" y="([\d.]+)"[^>]*>Availability<\/text>/g)]
    .map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  assert.equal(availYs.length, 6);
  for (let i = 0; i < availYs.length; i++) {
    for (let j = i + 1; j < availYs.length; j++) {
      if (Math.abs(availYs[i].x - availYs[j].x) < 72) {
        assert.ok(Math.abs(availYs[i].y - availYs[j].y) >= 28, 'close availability labels are staggered');
      }
    }
  }
  assert.match(read('README.md'), /## Bigger diagram availability text/);

  const html = read('index.html');
  assert.match(html, /availability=diagramAvailabilityTotals\(\)/);
  assert.match(html, /querySelectorAll\('\[data-diagram-availability\]'\)/);
  assert.match(html, /Math\.floor\(Date\.now\(\)\/60000\)/, 'diagram availability refreshes each minute');
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});

test('scrollable tab menu arrows stay outside the fading tab viewport', () => {
  const app = loadAppFunctions();
  assert.deepEqual(
    JSON.parse(JSON.stringify(app.menuTabsScrollState({ scrollWidth: 1100, clientWidth: 300, scrollLeft: 0 }))),
    { maxScroll: 800, atStart: true, atEnd: false, noOverflow: false },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(app.menuTabsScrollState({ scrollWidth: 1100, clientWidth: 300, scrollLeft: 400 }))),
    { maxScroll: 800, atStart: false, atEnd: false, noOverflow: false },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(app.menuTabsScrollState({ scrollWidth: 1100, clientWidth: 300, scrollLeft: 800 }))),
    { maxScroll: 800, atStart: false, atEnd: true, noOverflow: false },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(app.menuTabsScrollState({ scrollWidth: 300, clientWidth: 300, scrollLeft: 0 }))),
    { maxScroll: 0, atStart: true, atEnd: true, noOverflow: true },
  );

  const html = read('index.html');
  const shellStart = html.indexOf('<div class="menu-tabs-shell">');
  const leftArrow = html.indexOf('id="menuTabsScrollLeft"');
  const viewport = html.indexOf('id="menuTabsViewport"');
  const tablist = html.indexOf('class="menu-tabs" role="tablist"');
  const settingsTab = html.indexOf('id="settingsTab"');
  const rightArrow = html.indexOf('id="menuTabsScrollRight"');
  assert.ok(shellStart < leftArrow && leftArrow < viewport && viewport < tablist, 'left arrow is reserved before the scrolling viewport');
  assert.ok(tablist < settingsTab && settingsTab < rightArrow, 'right arrow is reserved after the scrolling viewport');
  assert.match(html, /aria-label="Scroll logbook tabs left" aria-controls="menuTabsViewport" disabled/);
  assert.match(html, /aria-label="Scroll logbook tabs right" aria-controls="menuTabsViewport"/);
  assert.match(html, /\.menu-tabs-viewport\{[^}]*overflow-x:auto[^}]*mask-image:linear-gradient\(to right,transparent 0,#000 28px,#000 calc\(100% - 28px\),transparent 100%\)/);
  assert.match(html, /\.menu-tabs-viewport\.at-start\{[^}]*mask-image:linear-gradient\(to right,#000 0,#000 calc\(100% - 28px\),transparent 100%\)/);
  assert.match(html, /\.menu-tabs-viewport\.at-end\{[^}]*mask-image:linear-gradient\(to right,transparent 0,#000 28px,#000 100%\)/);
  assert.match(html, /\.menu-scroll-arrow:disabled\{opacity:\.22/);
  const arrowRule = html.match(/\.menu-scroll-arrow\{([^}]*)\}/)[1];
  assert.match(arrowRule, /background:transparent/, 'no white shape behind the menu arrows');
  assert.match(arrowRule, /border:0/, 'menu arrows have no border');
  assert.match(arrowRule, /box-shadow:none/, 'menu arrows have no shadow');
  assert.doesNotMatch(arrowRule, /#f4f8fb|border-radius/, 'the old white pill styling is gone');
  assert.match(arrowRule, /flex:0 0 34px;min-width:34px;min-height:44px/, 'arrow reserved space and touch target are unchanged');
  assert.match(html, /\.menu-scroll-arrow\{flex-basis:32px;min-width:32px\}/, 'mobile arrow space is unchanged');
  assert.match(html, /viewport\.addEventListener\('scroll',updateMenuTabsScrollControls,\{passive:true\}\)/);
  assert.match(html, /ensureMenuTabVisible\(\$\(which\+'Tab'\)\)/, 'active tab is kept visible');
  assert.match(html, /\.menu-tabs\{[^}]*padding:3px 2px/, 'tab strip has vertical padding so the lifted active tab is not clipped');
  assert.match(html, /\.menu-tab\.active\{transform:translateY\(-1px\)\}/, 'active tab lift is preserved');
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
});


test('full animation package: setting, flow, breaker, toast and transitions', () => {
  const on = loadAppFunctions();
  assert.equal(on.animationsEnabled(), true, 'animations default on');
  const legacy = loadAppFunctions({}, {
    alertSettings: { lowAllowanceMinutes: 60, phaseImbalancePercent: 20, breakerSounds: true },
  });
  assert.equal(legacy.animationsEnabled(), true, 'older settings without animations default on');
  const off = loadAppFunctions({}, {
    alertSettings: { lowAllowanceMinutes: 60, phaseImbalancePercent: 20, breakerSounds: true, animations: false },
  });
  assert.equal(off.animationsEnabled(), false);

  assert.match(on.diagramConductorClass(true), /sld-conductor energised/);
  assert.match(on.diagramConductorClass(false), /sld-conductor de-energised/);
  assert.equal(on.diagramStateChanged('feeder-11a', true), false, 'first render does not animate');
  assert.equal(on.diagramStateChanged('feeder-11a', true), false, 'unchanged rerender does not animate');
  assert.equal(on.diagramStateChanged('feeder-11a', false), true, 'state change animates');
  const breaker = on.diagramBreaker(100, 100, true, '', '', false, 'feeder-11a');
  assert.match(breaker, /sld-breaker closed sld-breaker-changed/);
  assert.match(breaker, /sld-breaker-blade/);
  assert.match(breaker, /fill="#d92d20"/, 'closed breaker stays red');
  const openBreaker = on.diagramBreaker(100, 100, false, '', '', false, 'feeder-11b');
  assert.match(openBreaker, /x1="94" y1="100" x2="106" y2="100"[^>]*transform-origin:100px 100px;transform:rotate\(-45deg\)/, 'OFF diagonal rotates around the breaker centre');
  assert.doesNotMatch(openBreaker, /transform-origin:94px/, 'OFF diagonal no longer rotates around its left end');

  const svg = on.buildSingleLineDiagramSvg({
    supplyName: 'Abraka 33kV feeder', supplyOn: true,
    states: { '11a': true, '11b': false },
    settings: on.defaultDiagramSettings(), paused: false,
    availability: { '33': 3600000, '11a': 3600000, '11b': 0 },
  });
  assert.match(svg, /sld-conductor energised/, 'energised conductors carry flow class');
  assert.match(svg, /sld-conductor de-energised/, 'dead conductors stay still grey');
  const lastConductor = svg.lastIndexOf('sld-conductor');
  assert.ok(lastConductor < svg.indexOf('sld-breaker'), 'conductors paint behind breaker symbols');
  assert.ok(lastConductor < svg.indexOf('cy="137"'), 'conductors paint behind transformer circles');
  assert.ok(lastConductor < svg.indexOf('cy="62" r="5"'), 'conductors paint behind junction dots');
  assert.ok(svg.indexOf('sld-breaker') < svg.indexOf('>Availability<'), 'labels paint above symbols');

  const html = read('index.html');
  assert.match(html, /id="animationsToggle"/);
  assert.match(html, /<h3>Animations<\/h3>/);
  assert.match(html, /\.sld-conductor\.energised\{[^}]*animation:sldFlow/);
  assert.match(html, /@keyframes sldFlow\{to\{stroke-dashoffset:-12\}\}/);
  assert.match(html, /@keyframes bladeOpen\{from\{transform:rotate\(0deg\)\}to\{transform:rotate\(-45deg\)\}\}/, 'opening animation rotates around the centred inline origin');
  assert.match(html, /@keyframes bladeClose\{from\{transform:rotate\(-45deg\)\}to\{transform:rotate\(0deg\)\}\}/, 'closing animation rotates around the centred inline origin');
  assert.match(html, /\.dashboard-hero-sweep\{[^}]*animation:heroSweep 6s/);
  assert.match(html, /id="dashboardGreeting"/);
  assert.match(html, /\.dashboard-greeting\.greeting-change\{animation:greetingChange/);
  assert.match(html, /id="greetingNameInput"[^>]*value="Emuejevoke"[^>]*maxlength="40"/);
  assert.match(html, /<label for="greetingNameInput">Greeting name/);
  assert.match(html, /id="saveGreetingNameBtn"/);
  assert.doesNotMatch(html, /Night shift/);
  assert.match(html, /\.page-panel\.page-enter\{animation:pageEnter/);
  assert.match(html, /\.menu-tab\.active\{transform:translateY\(-1px\)\}/);
  assert.match(html, /button:not\(:disabled\):active\{transform:scale\(\.96\)\}/);
  assert.match(html, /\.app-dialog\{animation:dialogIn/);
  assert.match(html, /\.alert-item\.critical\{animation:criticalPulse/);
  assert.doesNotMatch(html, /\.alert-item\{[^}]*animation:/, 'normal alerts do not pulse');
  assert.match(html, /function showToast\(message\)/);
  assert.match(html, /showToast\(feederName\(id\)\+' switched '\+action\)/);
  assert.match(html, /log-item-new/);
  assert.match(html, /dashboardEntrancePending/);
  assert.match(html, /donut-enter/);
  assert.match(html, /body\.animations-off \*/);
  assert.match(html, /body\.animations-paused \*/);
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)/);
  assert.match(html, /if\(!animationsEnabled\(\)\)return;\s*\n\s*if\(window\.matchMedia&&window\.matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches\)return;/, 'confetti respects switch and reduced motion');
  assert.match(read('service-worker.js'), /bedc-substation-logbook-pwa-v104/);
  assert.match(read('README.md'), /## Full animation package/);

  const withAnimationsOff = structuredClone(sampleBackup);
  withAnimationsOff.records.alertSettings.animations = false;
  assert.equal(on.validateBackup(withAnimationsOff), true, 'backup keeps animations preference');
  const invalidAnimations = structuredClone(sampleBackup);
  invalidAnimations.records.alertSettings.animations = 'yes';
  assert.throws(() => on.validateBackup(invalidAnimations), /alert settings section is invalid/);
  const olderBackup = structuredClone(sampleBackup);
  delete olderBackup.records.alertSettings.animations;
  assert.equal(on.validateBackup(olderBackup), true, 'older backup without animations still restores');
  const withName = structuredClone(sampleBackup);
  withName.records.alertSettings.greetingName = 'Ada Lovelace';
  assert.equal(on.validateBackup(withName), true, 'backup keeps greeting name');
  const clearedName = structuredClone(sampleBackup);
  clearedName.records.alertSettings.greetingName = '';
  assert.equal(on.validateBackup(clearedName), true, 'backup keeps cleared greeting name');
  const invalidName = structuredClone(sampleBackup);
  invalidName.records.alertSettings.greetingName = 42;
  assert.throws(() => on.validateBackup(invalidName), /alert settings section is invalid/);
  const olderNoName = structuredClone(sampleBackup);
  delete olderNoName.records.alertSettings.greetingName;
  assert.equal(on.validateBackup(olderNoName), true, 'older backup without greeting name still restores');
  assert.equal(on.greetingName(), 'Emuejevoke', 'default greeting name');
  const custom = loadAppFunctions({}, { alertSettings: { lowAllowanceMinutes: 60, phaseImbalancePercent: 20, breakerSounds: true, animations: true, greetingName: '  Ada   Lovelace ' } });
  assert.equal(custom.greetingName(), 'Ada Lovelace', 'saved custom name is normalized');
  const cleared = loadAppFunctions({}, { alertSettings: { lowAllowanceMinutes: 60, phaseImbalancePercent: 20, breakerSounds: true, animations: true, greetingName: '' } });
  assert.equal(cleared.greetingName(), '', 'cleared name stays cleared');
});

test('soft 3D Log feeder cards stay scoped to the Log tab', () => {
  const html = read('index.html');
  assert.match(html, /#feederCards > \.card\{position:relative;--panel:#7fb2ec;background:linear-gradient\(145deg,#7fb2ec,#3f7fc4\);border:1px solid rgba\(255,255,255,\.65\);border-radius:22px;color:#10243a;box-shadow:0 26px 46px rgba\(16,36,58,\.52\),0 10px 18px rgba\(16,36,58,\.38\),inset 0 2px 0 rgba\(255,255,255,\.85\),inset 0 -4px 0 rgba\(16,36,58,\.22\)\}/, 'strongest lift darker shadow behind Log feeder cards');
  assert.doesNotMatch(html, /#feederCards > \.card:nth-child/, 'card colours are explicit by feeder type and slot, never card position');
  const colourClasses = {
    supply: ['#7fb2ec', '#3f7fc4'], '11a': ['#72d6b5', '#2da87c'], '11b': ['#b49ae8', '#7d5cc0'],
    '11c': ['#a9bdd6', '#7189a8'], '11d': ['#c9d97a', '#718c2a'], iso1: ['#ffb877', '#e67e2e'],
    iso2: ['#f9a8d4', '#c2417a'], iso3: ['#67e8f9', '#0e7490'], iso4: ['#e7c39a', '#9a3412'],
  };
  for (const [slot, [from, to]] of Object.entries(colourClasses)) {
    assert.match(html, new RegExp(`#feederCards > \\.card\\.feeder-colour-${slot}\\{--panel:${from};background:linear-gradient\\(145deg,${from},${to}\\)\\}`),
      `explicit approved colour for ${slot}`);
  }
  const elevenKvColours = ['11a', '11b', '11c', '11d'].flatMap((slot) => colourClasses[slot]);
  for (const slot of ['iso1', 'iso2', 'iso3', 'iso4']) {
    for (const colour of colourClasses[slot]) {
      assert.ok(!elevenKvColours.includes(colour), `Isolator colour ${colour} is not repeated from an 11kV feeder`);
    }
  }
  assert.match(html, /#feederCards > \.card::before\{content:"";position:absolute;inset:0;z-index:0;border-radius:inherit;background:linear-gradient\(115deg,transparent 18%,rgba\(255,255,255,\.42\) 38%,rgba\(255,255,255,\.10\) 52%,transparent 68%\);pointer-events:none\}/, 'diagonal shine is a background layer behind content, never blocking touches');
  assert.match(html, /#feederCards > \.card > \*\{position:relative;z-index:1\}/, 'card text, pill, donut and schedule stay above the gloss');
  assert.match(html, /#feederCards > \.card \.control button\{position:relative;overflow:hidden;/, 'button sheen is clipped to the button');
  assert.match(html, /#feederCards > \.card \.control button::before\{content:"";position:absolute;left:4%;right:4%;top:3px;height:46%;border-radius:13px 13px 50% 50%;background:linear-gradient\(rgba\(255,255,255,\.55\),rgba\(255,255,255,\.06\)\);pointer-events:none\}/, 'light sheen on the top half of ON/OFF buttons, never blocking clicks');
  assert.match(html, /#feederCards > \.card \.control button:disabled::before\{opacity:\.3\}/, 'disabled button gloss is muted');
  assert.doesNotMatch(html, /(?<!#feederCards > )\.card::before\{[^}]*115deg/, 'card gloss is not applied globally');
  assert.match(html, /inset 0 2px 0 rgba\(255,255,255,\.85\),inset 0 -4px 0 rgba\(16,36,58,\.22\)/, 'card top highlight and bottom edge');
  assert.match(html, /#feederCards > \.card \.status\{[^}]*background:rgba\(255,255,255,\.82\)/, 'status pill stays readable on darker pastel');
  assert.match(html, /#feederCards > \.card \.schedule-card-text\{[^}]*background:rgba\(255,255,255,\.82\)/, 'schedule pill stays readable on darker pastel');
  assert.match(html, /#feederCards > \.card \.status\{display:inline-flex[^}]*border-radius:999px[^}]*box-shadow:0 4px 9px/, 'raised state pill');
  assert.match(html, /#feederCards > \.card \.btn-on\{background:linear-gradient\(145deg,#ff8a7a,#e5483d\);color:#ffffff;box-shadow:0 -4px 7px rgba\(16,36,58,\.18\),0 6px 0 #8f1d14,0 7px 10px rgba\(217,45,32,\.22\),inset 0 2px 3px rgba\(0,0,0,\.06\)\}/, 'red ON button with lightest close top shadow');
  assert.match(html, /#feederCards > \.card \.btn-off\{background:linear-gradient\(145deg,#2ec98a,#0f9d63\);color:#ffffff;box-shadow:0 -4px 7px rgba\(16,36,58,\.18\),0 6px 0 #0b5f2d,0 7px 10px rgba\(18,138,67,\.22\),inset 0 2px 3px rgba\(0,0,0,\.06\)\}/, 'green OFF button with lightest close top shadow');
  assert.match(html, /#feederCards > \.card \.control button:not\(:disabled\):active\{transform:translateY\(5px\)\}/, 'buttons depress 5px while touched');
  assert.match(html, /#feederCards > \.card \.btn-on:not\(:disabled\):active\{box-shadow:0 -3px 7px rgba\(16,36,58,\.14\),0 1px 0 #8f1d14,0 5px 9px rgba\(16,36,58,\.20\),inset 0 2px 4px rgba\(0,0,0,\.10\)\}/, 'pressed ON lightest top shadow tightens and bottom edge shrinks');
  assert.match(html, /#feederCards > \.card \.btn-off:not\(:disabled\):active\{box-shadow:0 -3px 7px rgba\(16,36,58,\.14\),0 1px 0 #0b5f2d,0 5px 9px rgba\(16,36,58,\.20\),inset 0 2px 4px rgba\(0,0,0,\.10\)\}/, 'pressed OFF lightest top shadow tightens and bottom edge shrinks');
  assert.match(html, /#feederCards > \.card \.control button:disabled\{opacity:\.42;filter:saturate\(\.35\);cursor:not-allowed;box-shadow:0 2px 0 rgba\(16,36,58,\.28\),inset 0 1px 0 rgba\(255,255,255,\.5\)\}/, 'disabled buttons flat, muted, no strong top shadow');
  assert.doesNotMatch(html, /#feederCards > \.card \.control button:disabled\{[^}]*0 -4px/, 'disabled buttons have no top shadow');
  assert.match(html, /body\.animations-off #feederCards > \.card \.control button\{transition:none!important\}/, 'animations off keeps instant touch depress without transition');
  assert.doesNotMatch(html, /#feederCards > \.card \.control button:not\(:disabled\):active\{transform:none\}/, 'touch depress is never removed');
  assert.match(html, /:focus-visible\{outline:3px solid #1d7ed6;outline-offset:2px\}/, 'visible keyboard focus remains');
  assert.doesNotMatch(html, /(?<!#feederCards > \.card )\.btn-on\{background:linear-gradient/, 'ON gradient is not applied globally');
  assert.match(html, /#feederCards\{gap:22px;padding:6px 4px 20px\}/, 'spacing leaves room for strongest lift shadow');
  assert.match(html, /#feederCards > \.card \.donut\{background:conic-gradient\(#d92d20 var\(--progress,100%\),rgba\(255,255,255,\.65\) 0\)/, 'allowance donut countdown arc is red on Log feeder cards');
  assert.doesNotMatch(html, /#feederCards > \.card \.donut\{background:conic-gradient\(var\(--green\)/, 'allowance donut arc is no longer green');
  assert.match(html, /^\.donut\{[^}]*background:conic-gradient\(var\(--green\)/m, 'global/dashboard donut style untouched');
});

test('separate Isolator migration transfers the current Orogun configuration exactly', () => {
  const app = loadAppFunctions();
  const start = new Date(2026, 11, 14).getTime();
  const sheet = () => ({
    durations: Array.from({ length: 31 }, () => ['', '', '', '', '']),
    previous: [178, 86, 93, 500, ''], present: [180, 90, 100, 400, ''],
  });
  const consumption = { monthKey: '2026-12', months: { '2026-11': sheet() }, ...sheet() };
  consumption.durations[0] = ['24:00', '5:00', '4:00', '3:30', ''];
  consumption.months['2026-11'].durations[0] = ['24:00', '5:00', '4:00', '2:15', ''];
  const input = {
    topology: { incomerCount: 2, incomers: [
      { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
      { id: 'inc2', name: 'Isolator', outgoingCount: 1 },
    ] },
    feederNames: { '33': 'Abraka 33kV feeder', '11a': 'Orhoerha/Emonu feeder', '11b': 'Fed. Polytechnic feeder', '11c': 'Orogun Main Town Isolator', '11d': '11kV Feeder 4' },
    feederAllowances: { version: 2, current: { '11a': 5, '11b': 16, '11c': 7.5, '11d': 5 }, history: [
      { id: 'h1', feeder: '11c', allowance: 7.5, effectiveAt: start, order: 1 },
      { id: 'h2', feeder: '11a', allowance: 5, effectiveAt: start, order: 2 },
    ] },
    operations: { start, operationalDate: '2026-12-14', events: [
      { id: 'e1', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'e2', feeder: '11a', action: 'ON', time: start, order: 2 },
      { id: 'e3', feeder: '11c', action: 'ON', time: start, order: 3 },
    ] },
    load: { version: 2, days: { '2026-12-14': { '00': { incomer: 100, incomer2: 55, orhoR: 10, fedR: 20, out2aR: 7, out2aEnergy: 44, _estimated: { out2aR: true } } } }, undated: {} },
    consumption,
    outages: [{ id: 'f1', feeder: '11c', equipment: 'Isolator switch' }],
    archive: [{ id: 'a1', snapshot: { feederNames: { '11a': 'Orhoerha/Emonu feeder', '11c': 'Orogun Main Town Isolator' } } }],
    feederSchedules: { version: 1, activatedAt: start, feeders: {
      '11a': { history: [
        { id: 's1', effectiveAt: start, order: 1, enabled: true, band: 'E', hours: [1,1,1,0,0,0,0,1,1,0,0,0,0,1,1,1,0,0,0,0,0,0,0,0] },
        { id: 's1-edit', effectiveAt: start + 3600000, order: 2, enabled: false, band: 'E', hours: Array(24).fill(0), suspended: true },
      ], deletedPeriods: { '11a:2026-12-14:3': { deletedAt: start + 7200000, eventId: 'deleted-a' } } },
      '11b': { history: [
        { id: 's2', effectiveAt: start, order: 1, enabled: true, band: 'B', hours: [1,1,1,1,1,1,0,0,0,1,1,1,1,0,0,0,0,0,1,1,1,1,1,1] },
      ], deletedPeriods: { '11b:2026-12-14:13': { deletedAt: start + 7200000 } } },
      '11c': { history: [
        { id: 's3', effectiveAt: start, order: 1, enabled: false, band: 'E', hours: Array(24).fill(0) },
      ], deletedPeriods: { '11c:2026-12-14:3': { deletedAt: start + 7200000 } } },
      '11d': { history: [
        { id: 's4', effectiveAt: start, order: 1, enabled: false, band: 'D', hours: Array(24).fill(0) },
      ], deletedPeriods: {} },
    } },
    diagramSettings: { version: 1, transformers: [{ name: 'Main Transformer', mva: 7.5 }, { name: 'Transformer 2', mva: 15 }], breakers: { incomer1: false, incomer2: true, sectionalizer: true } },
  };
  const result = app.migrateLegacyIsolatorRecords(structuredClone(input));
  assert.equal(result.changed, true);
  assert.deepEqual(plain(result.migrated.map((m) => [m.from, m.to, m.name])), [['11c', 'iso1', 'Orogun Main Town Isolator']]);
  const r = result.records;
  assert.equal(r.topology.incomerCount, 1);
  assert.equal(r.topology.incomers[0].name, '11kV Incomer 1');
  assert.equal(r.topology.incomers[0].outgoingCount, 2);
  assert.deepEqual(plain(r.topology.isolators), { count: 1 });
  assert.equal(r.feederNames.iso1, 'Orogun Main Town Isolator');
  assert.equal(r.feederNames['11a'], 'Orhoerha/Emonu feeder');
  assert.equal(r.feederNames['11b'], 'Fed. Polytechnic feeder');
  assert.equal(r.feederNames['11c'], '11kV Feeder 3');
  assert.equal(r.feederAllowances.current.iso1, 7.5);
  assert.equal(r.feederAllowances.history.find((h) => h.id === 'h1').feeder, 'iso1');
  assert.deepEqual(plain(r.operations.events.map((e) => [e.id, e.feeder])), [['e1', '33'], ['e2', '11a'], ['e3', 'iso1']]);
  const row = r.load.days['2026-12-14']['00'];
  assert.equal(row.incomer, 100);
  assert.equal(row.legacyIsolatorIncomer2Energy, 55);
  assert.equal(row.iso1R, 7);
  assert.equal(row.iso1Energy, 44);
  assert.deepEqual(plain(row._estimated), { iso1R: true });
  assert.equal(row.out2aR, undefined);
  assert.equal(r.consumption.durations[0][5], '3:30');
  assert.equal(r.consumption.durations[0][3], '');
  assert.equal(r.consumption.previous[5], 500);
  assert.equal(r.consumption.present[5], 400);
  assert.equal(r.consumption.months['2026-11'].durations[0][5], '2:15');
  assert.equal(r.outages[0].feeder, 'iso1');
  assert.equal(r.archive[0].snapshot.feederNames.iso1, 'Orogun Main Town Isolator');
  assert.equal(r.archive[0].snapshot.feederNames['11c'], undefined);
  assert.equal(r.feederSchedules.feeders.iso1, undefined);
  assert.ok(app.normalizeFeederSchedules(r.feederSchedules), 'migrated schedules must pass the normal validator on reload');
  assert.deepEqual(plain(r.feederSchedules.feeders['11a'].history.map((entry) => entry.id)), ['s1', 's1-edit']);
  assert.deepEqual(plain(r.feederSchedules.feeders['11a'].deletedPeriods), { '11a:2026-12-14:3': { deletedAt: start + 7200000, eventId: 'deleted-a' } });
  assert.deepEqual(plain(r.feederSchedules.feeders['11b'].history.map((entry) => entry.id)), ['s2']);
  assert.equal(r.feederSchedules.feeders['11c'].history.length, 1);
  assert.equal(r.feederSchedules.feeders['11c'].history[0].enabled, false);
  assert.deepEqual(plain(r.feederSchedules.feeders['11c'].deletedPeriods), {}, 'obsolete Isolator schedule tombstones are dropped');
  assert.equal(r.feederSchedules.feeders['11d'].history[0].id, 's4', 'inactive actual slot schedule is retained');
  assert.equal(r.diagramSettings.transformers[0].name, 'Main Transformer');
  assert.equal(r.diagramSettings.breakers.incomer1, false);
  assert.equal(r.diagramSettings.breakers.sectionalizer, false);

  const again = app.migrateLegacyIsolatorRecords(structuredClone(r));
  assert.equal(again.changed, false, 'migration is idempotent');
  assert.deepEqual(plain(again.records.operations.events), plain(r.operations.events));
  assert.deepEqual(plain(again.records.topology), plain(r.topology));
});

test('Isolator migration handles mixed pairs, two Isolators and capacity without deleting actual feeders', () => {
  const app = loadAppFunctions();
  const mixed = app.migrateLegacyIsolatorRecords({
    topology: { incomerCount: 2, incomers: [
      { id: 'inc1', name: 'Isolator', outgoingCount: 2 },
      { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
    ] },
    feederNames: { '11a': 'Town Isolator', '11b': 'Actual B feeder', '11c': 'Actual C feeder', '11d': 'Actual D feeder' },
    feederAllowances: { version: 2, current: { '11a': 9, '11b': 6, '11c': 7, '11d': 8 }, history: [] },
    operations: { start: 1, events: [
      { id: 'e1', feeder: '11a', action: 'ON', time: 1, order: 1 },
      { id: 'e2', feeder: '11b', action: 'ON', time: 1, order: 2 },
      { id: 'e3', feeder: '11d', action: 'ON', time: 1, order: 3 },
    ] },
    load: { version: 2, days: { '2026-12-14': { '00': { incomer: 11, incomer2: 22, fedR: 3, out2bR: 4 } } }, undated: {} },
    consumption: { monthKey: '2026-12', months: {}, durations: [['1:00', '2:00', '3:00', '4:00', '5:00']], previous: [1, 2, 3, 4, 5], present: [6, 7, 8, 9, 10] },
  });
  assert.equal(mixed.changed, true);
  assert.equal(mixed.records.topology.incomerCount, 2);
  assert.deepEqual(plain(mixed.records.topology.isolators), { count: 1 });
  assert.equal(mixed.records.feederNames.iso1, 'Town Isolator');
  assert.equal(mixed.records.feederNames['11a'], 'Actual B feeder');
  assert.equal(mixed.records.feederNames['11b'], 'Actual C feeder');
  assert.equal(mixed.records.feederNames['11c'], 'Actual D feeder');
  assert.equal(mixed.records.feederAllowances.current.iso1, 9);
  assert.equal(mixed.records.feederAllowances.current['11a'], 6);
  assert.deepEqual(plain(mixed.records.operations.events.map((e) => e.feeder)), ['iso1', '11a', '11c']);
  const mixedRow = mixed.records.load.days['2026-12-14']['00'];
  assert.equal(mixedRow.orhoR, 3, 'actual feeder readings follow the canonical slot');
  assert.equal(mixedRow.out2aR, 4);
  assert.equal(mixed.records.consumption.durations[0][5], '3:00', 'old 11a availability moves to iso1 column');
  assert.equal(mixed.records.consumption.durations[0][2], '2:00', 'actual B availability moves to 11a column');

  const two = app.migrateLegacyIsolatorRecords({
    topology: { incomerCount: 2, incomers: [
      { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
      { id: 'inc2', name: 'Isolator', outgoingCount: 2 },
    ] },
    feederNames: { '11c': 'First Town Isolator', '11d': 'Second Town Isolator' },
  });
  assert.deepEqual(plain(two.records.topology.isolators), { count: 2 });
  assert.equal(two.records.feederNames.iso1, 'First Town Isolator');
  assert.equal(two.records.feederNames.iso2, 'Second Town Isolator');
  assert.equal(two.records.topology.incomerCount, 1);

  const blocked = app.migrateLegacyIsolatorRecords({
    topology: { incomerCount: 2, incomers: [
      { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
      { id: 'inc2', name: 'Isolator', outgoingCount: 1 },
    ], isolators: { count: 4 } },
    feederNames: { '11c': 'Extra Town Isolator' },
    operations: { start: 1, events: [{ id: 'e1', feeder: '11c', action: 'ON', time: 1, order: 1 }] },
  });
  assert.equal(blocked.changed, false);
  assert.equal(blocked.blockedCapacity, true);
  assert.equal(blocked.records.operations.events[0].feeder, '11c', 'capacity block deletes nothing');
});

test('old backups restore migrated and new Isolator backups round-trip', () => {
  const { sandbox } = loadStorageFunctions();
  sandbox.__setConsumption(sandbox.blankConsumption());
  const reseal = (backup) => {
    backup.counts = sandbox.backupRecordCounts(backup.records);
    backup.checksum = sandbox.backupChecksumText(sandbox.canonicalBackupText(sandbox.backupChecksumPayload(backup)));
    return backup;
  };

  const old = plain(sandbox.buildBackup());
  old.records.topology = { incomerCount: 2, incomers: [
    { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
    { id: 'inc2', name: 'Isolator', outgoingCount: 1 },
  ] };
  old.records.feederNames = { '33': 'Abraka 33kV feeder', '11a': 'Orhoerha/Emonu feeder', '11b': 'Fed. Polytechnic feeder', '11c': 'Orogun Main Town Isolator' };
  old.records.operations = { start: 1, operationalDate: '2026-12-14', events: [
    { id: 'e1', feeder: '11c', action: 'ON', time: 1, order: 1 },
  ] };
  reseal(old);
  assert.equal(sandbox.validateBackup(structuredClone(old)), true);
  const oldPlan = sandbox.restoreDatasetPlan(structuredClone(old));
  const oldTopology = JSON.parse(oldPlan.find((item) => item.id === 'topology').raw);
  assert.equal(oldTopology.incomerCount, 1);
  assert.deepEqual(oldTopology.isolators, { count: 1 });
  const oldNames = JSON.parse(oldPlan.find((item) => item.id === 'feederNames').raw);
  assert.equal(oldNames.iso1, 'Orogun Main Town Isolator');
  const oldOps = JSON.parse(oldPlan.find((item) => item.id === 'operations').raw);
  assert.equal(oldOps.events[0].feeder, 'iso1');
  assert.match(sandbox.restorePreviewText(structuredClone(old), oldPlan, sandbox.restoreStoragePreflight(oldPlan, new Map(), null)), /Isolator/i);

  const fresh = plain(sandbox.buildBackup());
  fresh.records.topology = { incomerCount: 2, incomers: [
    { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
    { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
  ], isolators: { count: 2 } };
  fresh.records.feederNames = { iso1: 'Orogun Main Town', iso2: 'Second Spur' };
  fresh.records.feederAllowances = { version: 2, current: { '11a': 5, '11b': 16, '11c': 5, '11d': 5, iso1: 7.5, iso2: 24, iso3: 24, iso4: 24 }, history: [
    { id: 'h1', feeder: 'iso1', allowance: 7.5, effectiveAt: 1, order: 1 },
  ] };
  fresh.records.operations = { start: 1, operationalDate: '2026-12-14', events: [
    { id: 'e1', feeder: 'iso2', action: 'ON', time: 1, order: 1 },
  ] };
  fresh.records.load = { version: 2, days: { '2026-12-14': { '00': { iso1R: 7, iso1Energy: 44, legacyIsolatorIncomer2Energy: 55 } } }, undated: {} };
  fresh.records.consumption.durations[0][5] = '3:30';
  reseal(fresh);
  assert.equal(sandbox.validateBackup(structuredClone(fresh)), true);
  const freshPlan = sandbox.restoreDatasetPlan(structuredClone(fresh));
  assert.deepEqual(JSON.parse(freshPlan.find((item) => item.id === 'topology').raw).isolators, { count: 2 });
  assert.equal(JSON.parse(freshPlan.find((item) => item.id === 'feederNames').raw).iso2, 'Second Spur');
  assert.equal(JSON.parse(freshPlan.find((item) => item.id === 'operations').raw).events[0].feeder, 'iso2');
});

test('v102/v103 damaged feeder schedules recover without discarding actual schedules', () => {
  const start = new Date(2026, 11, 22).getTime();
  const damaged = {
    version: 1, activatedAt: start, feeders: {
      '11a': { history: [
        { id: 'orho-1', effectiveAt: start, order: 1, enabled: true, band: 'E', hours: [1,1,1,0,0,0,0,1,1,0,0,0,0,1,1,1,0,0,0,0,0,0,0,0] },
        { id: 'orho-edit', effectiveAt: start + 3600000, order: 2, enabled: false, band: 'E', hours: Array(24).fill(0), suspended: true },
      ], deletedPeriods: { '11a:2026-12-22:3': { deletedAt: start + 7200000, eventId: 'gone-a' } } },
      '11b': { history: [
        { id: 'fed-1', effectiveAt: start, order: 1, enabled: true, band: 'B', hours: [1,1,1,1,1,1,0,0,0,1,1,1,1,0,0,0,0,0,1,1,1,1,1,1] },
      ], deletedPeriods: { '11b:2026-12-22:13': { deletedAt: start + 7200000 } } },
      // Exact migration shape behind the phone screenshot.
      '11c': { history: [], deletedPeriods: {} },
      '11d': { history: [], deletedPeriods: {} },
      iso1: { history: [
        { id: 'iso-obsolete', effectiveAt: start, order: 1, enabled: false, band: 'E', hours: Array(24).fill(0) },
      ], deletedPeriods: { 'iso1:2026-12-22:3': { deletedAt: start + 7200000 } } },
    },
  };
  const key = 'bedc_substation_feeder_schedules_v1';
  const raw = JSON.stringify(damaged);
  const { sandbox, store, main, state } = loadStorageFunctions({
    [key]: raw,
    [`${key}__recovery`]: raw,
  });
  const loaded = sandbox.loadFeederSchedules();
  assert.deepEqual(state().blocked, [], 'migration-shaped schedules must not show the damaged-data screen');
  assert.equal(state().scheduleReady, true);
  assert.equal(main.children.length, 0, 'no damaged-data banner is rendered');
  assert.deepEqual(plain(loaded.feeders['11a'].history.map((entry) => entry.id)), ['orho-1', 'orho-edit']);
  assert.deepEqual(plain(loaded.feeders['11a'].deletedPeriods), damaged.feeders['11a'].deletedPeriods);
  assert.deepEqual(plain(loaded.feeders['11b'].history.map((entry) => entry.id)), ['fed-1']);
  assert.deepEqual(plain(loaded.feeders['11b'].deletedPeriods), damaged.feeders['11b'].deletedPeriods);
  assert.equal(loaded.feeders.iso1, undefined, 'obsolete Isolator schedule is dropped');
  for (const id of ['11c', '11d']) {
    assert.equal(loaded.feeders[id].history.length, 1);
    assert.equal(loaded.feeders[id].history[0].enabled, false);
  }
  assert.ok(sandbox.normalizeFeederSchedules(loaded));
  assert.deepEqual(JSON.parse(store.get(key)), plain(loaded), 'cleanup is persisted for reload');
  assert.equal(store.get(`${key}__recovery`), raw, 'existing recovery copy is kept untouched');

  // Reload from the cleaned stored value: still ready, no warning, idempotent.
  const reloaded = loadStorageFunctions(Object.fromEntries(store.entries()));
  assert.deepEqual(plain(reloaded.sandbox.loadFeederSchedules()), plain(loaded));
  assert.deepEqual(reloaded.state().blocked, []);
  assert.equal(reloaded.state().scheduleReady, true);
  assert.equal(reloaded.main.children.length, 0);

  // A backup exported from the damaged state restores with the same cleanup.
  sandbox.__setConsumption(sandbox.blankConsumption());
  const backup = plain(sandbox.buildBackup());
  backup.records.feederSchedules = structuredClone(damaged);
  backup.counts = sandbox.backupRecordCounts(backup.records);
  backup.checksum = sandbox.backupChecksumText(sandbox.canonicalBackupText(sandbox.backupChecksumPayload(backup)));
  assert.equal(sandbox.validateBackup(structuredClone(backup)), true);
  const plan = sandbox.restoreDatasetPlan(structuredClone(backup));
  const restored = JSON.parse(plan.find((item) => item.id === 'feederSchedules').raw);
  assert.deepEqual(restored, plain(loaded));

  // Genuine corruption is not cleaned away.
  const corruptActual = structuredClone(damaged);
  corruptActual.feeders['11a'].history[0].hours = [1, 2, 3];
  assert.equal(sandbox.repairFeederSchedules(corruptActual), null);
  const unknown = structuredClone(damaged);
  unknown.feeders.mystery = { history: [], deletedPeriods: {} };
  assert.equal(sandbox.repairFeederSchedules(unknown), null);
  const malformedIso = structuredClone(damaged);
  malformedIso.feeders.iso1.history[0].band = 'Z';
  assert.equal(sandbox.repairFeederSchedules(malformedIso), null);
  const corruptLoad = loadStorageFunctions({ [key]: JSON.stringify(corruptActual) });
  corruptLoad.sandbox.loadFeederSchedules();
  assert.deepEqual(corruptLoad.state().blocked, [key], 'genuine schedule corruption stays blocked');
  assert.equal(corruptLoad.state().scheduleReady, false);
});

test('Isolator behaviour transfers: trip OFF, allowance OFF, overrides, alerts and filter', () => {
  const start = new Date(2026, 11, 14).getTime();
  const at = (hour) => new Date(2026, 11, 14, hour).getTime();
  const topology = { incomerCount: 1, incomers: [
    { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
    { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
  ], isolators: { count: 2 } };
  const names = { iso1: 'Orogun Main Town', iso2: 'Second Spur' };
  const app = loadAppFunctions({}, {
    topology, feederNames: names,
    feederAllowances: { '11a': 5, '11b': 16, '11c': 5, '11d': 5, iso1: 2, iso2: 24, iso3: 24, iso4: 24 },
    data: { start, operationalDate: '2026-12-14', events: [
      { id: 's1', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'i1', feeder: 'iso1', action: 'ON', time: start, order: 2 },
      { id: 'i2', feeder: 'iso2', action: 'ON', time: start, order: 3 },
      { id: 's2', feeder: '33', action: 'OFF', time: at(5), order: 4 },
    ] },
    now: () => at(6),
  });
  assert.deepEqual([...app.allOperationalFeeders().map((f) => f.id)], ['33', '11a', '11b', 'iso1', 'iso2']);
  assert.deepEqual([...app.activeIsolators().map((f) => f.name)], ['Orogun Main Town', 'Second Spur']);
  app.normalizeTimeline();
  const trips = app.data.events.filter((e) => e.source === 'automatic-33kv-trip');
  assert.deepEqual([...trips.map((e) => e.feeder)], ['iso2'], 'supply OFF switches ON Isolator OFF');
  const exhausted = app.data.events.filter((e) => e.feeder === 'iso1' && e.action === 'OFF');
  assert.equal(exhausted.length, 1, 'allowance exhaustion switches Isolator OFF once');
  assert.equal(exhausted[0].time, at(2));

  const noSupply = app.validateSwitchEvent(
    { feeder: 'iso1', action: 'ON', time: at(5) + 60000, source: 'manual' }, app.data.events);
  assert.equal(noSupply.ok, false);
  assert.ok([...noSupply.overrideReasons].includes('33kv-off'));
  assert.ok(![...noSupply.overrideReasons].includes('scheduled-off'), 'no regimented schedule reason for Isolators');

  const alertApp = loadAppFunctions({}, {
    topology, feederNames: names,
    feederAllowances: { '11a': 5, '11b': 16, '11c': 5, '11d': 5, iso1: 2, iso2: 24, iso3: 24, iso4: 24 },
    data: { start, operationalDate: '2026-12-14', events: [
      { id: 's1', feeder: '33', action: 'ON', time: start, order: 1 },
      { id: 'i1', feeder: 'iso1', action: 'ON', time: start, order: 2 },
    ] },
    now: () => at(1) + 30 * 60000,
  });
  const alerts = alertApp.collectOperationalAlerts();
  assert.ok(alerts.some((a) => /Orogun Main Town/.test(a.title) && /low supply allowance/.test(a.title)),
    'low allowance alert names the Isolator');
  const plans = alertApp.plannedNotifications(at(1) + 30 * 60000);
  assert.ok(plans.some((plan) => /iso1|Orogun Main Town/.test(JSON.stringify(plan))),
    'planned notification covers the Isolator');

  const card = app.feederCard(
    { id: 'iso1', name: 'Orogun Main Town', type: 'isolator', budget: 2 * 3600000 },
    { states: { '33': true, iso1: true }, used: { iso1: 3600000 }, totals: { iso1: { on: 3600000, off: 0 } } },
  );
  assert.match(card, /feeder-colour-iso1/);
  assert.match(card, /33kV Isolator feeder/);
  assert.match(card, /data-live-status/);
  assert.match(card, /data-live-donut/);
  assert.match(card, /data-live-allowance/);
  assert.match(card, /data-switch="iso1:ON"/);
  assert.match(card, /data-switch="iso1:OFF"/);
  assert.doesNotMatch(card, /No regimented schedule/);
  assert.doesNotMatch(card, /schedule-card-text|data-live-schedule/,
    'Isolator card has no schedule pill or empty schedule space');
  assert.doesNotMatch(indexHtml, /No regimented schedule/,
    'the removed Isolator schedule pill text is gone from the app');

  for (const id of ['iso2', 'iso3', 'iso4']) {
    const isolatorCard = app.feederCard(
      { id, name: `Isolator ${id.slice(3)}`, type: 'isolator', budget: 24 * 3600000 },
      { states: { '33': true, [id]: false }, used: { [id]: 0 }, totals: { [id]: { on: 0, off: 0 } } },
    );
    assert.match(isolatorCard, new RegExp(`feeder-colour-${id}`));
    assert.match(isolatorCard, /data-live-status/);
    assert.match(isolatorCard, /data-live-donut/);
    assert.doesNotMatch(isolatorCard, /schedule-card-text|data-live-schedule/);
  }

  const outgoingCard = app.feederCard(
    { id: '11a', name: 'Orhoerha/Emonu feeder', budget: 5 * 3600000 },
    { states: { '33': true, '11a': false }, used: { '11a': 0 }, totals: { '11a': { on: 0, off: 0 } } },
  );
  assert.match(outgoingCard, /schedule-card-text[^>]*data-live-schedule/,
    '11kV feeder schedule pill is unchanged');
  assert.match(outgoingCard, /Band E · Scheduled (?:ON|OFF)|Automatic schedule off/);
});

test('Isolator settings render 0 to 4 slots, default allowance 24 and validate saves', async () => {
  const topology = { incomerCount: 1, incomers: [
    { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
    { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
  ], isolators: { count: 1 } };
  const app = loadAppFunctions({}, { topology, feederNames: { iso1: 'Orogun Main Town' } });
  const elements = new Map();
  const elementFor = (id) => {
    if (!elements.has(id)) elements.set(id, { id, innerHTML: '', textContent: '', value: '', hidden: false });
    return elements.get(id);
  };
  app.$ = elementFor;
  app.renderIsolatorSettings();
  const html = elementFor('isolatorSettingsHost').innerHTML;
  assert.match(html, /Number of 33kV Isolator feeders/);
  assert.match(html, /value="0"[\s\S]*value="4"/);
  assert.match(html, /no incomer, transformer, band or regimented schedule/);
  assert.match(html, /settingIsolatorName_iso4/);
  assert.match(html, /settingIsolatorAllowance_iso2[^>]*value="24"/, 'new Isolator defaults to 24 hours');
  assert.doesNotMatch(html, /settingIsolator(?:Incomer|Transformer|Band)/);

  const writes = [];
  app.writeStored = (key, value) => { writes.push([key, value]); return true; };
  app.checkStoredCurrent = () => true;
  app.refreshFeederModel = () => {};
  app.applyFeederNames = () => {};
  app.syncFeederSelects = () => {};
  app.renderTopologySettings = () => {};
  app.renderScheduleSettings = () => {};
  app.renderConsumption = () => {};
  app.renderLoadRows = () => {};
  app.render = () => {};
  app.save = () => true;
  elementFor('dailyReportContent').textContent = '';
  elementFor('monthlyReportContent').textContent = '';

  elementFor('settingIsolatorCount').value = '5';
  await app.saveIsolatorSettings();
  assert.match(elementFor('isolatorStatus').textContent, /between zero and four/);
  assert.equal(writes.length, 0);

  elementFor('settingIsolatorCount').value = '2';
  elementFor('settingIsolatorName_iso1').value = '  ';
  elementFor('settingIsolatorAllowance_iso1').value = '7.5';
  await app.saveIsolatorSettings();
  assert.match(elementFor('isolatorStatus').textContent, /valid name/);
  assert.equal(writes.length, 0);

  elementFor('settingIsolatorName_iso1').value = 'Orogun Main Town';
  elementFor('settingIsolatorName_iso2').value = 'Second Spur';
  elementFor('settingIsolatorAllowance_iso2').value = '0.1';
  await app.saveIsolatorSettings();
  assert.match(elementFor('isolatorStatus').textContent, /between 0\.25 and 744/);
  assert.equal(writes.length, 0);

  elementFor('settingIsolatorAllowance_iso2').value = '24';
  await app.saveIsolatorSettings();
  assert.match(elementFor('isolatorStatus').textContent, /Saved: 2 33kV Isolator feeder/);
  assert.equal(app.topology.isolators.count, 2);
  assert.equal(app.feederNames.iso2, 'Second Spur');
});

test('maximum diagram configuration keeps four Isolators clear of four 11kV feeders', () => {
  const app = loadAppFunctions();
  const topologyValue = { incomerCount: 2, incomers: [
    { id: 'inc1', name: '11kV Incomer 1', outgoingCount: 2 },
    { id: 'inc2', name: '11kV Incomer 2', outgoingCount: 2 },
  ], isolators: { count: 4 } };
  const names = { '33': 'Abraka 33kV feeder', '11a': 'Orhoerha/Emonu feeder', '11b': 'Fed. Polytechnic feeder', '11c': 'Feeder Three', '11d': 'Feeder Four', iso1: 'Orogun Main Town Isolator', iso2: 'Second Spur Isolator', iso3: 'Third Spur Isolator', iso4: 'Fourth Spur Isolator' };
  const availability = { '33': 6 * 3600000, '11a': 3600000, '11b': 2 * 3600000, '11c': 3 * 3600000, '11d': 4 * 3600000, iso1: 5 * 3600000, iso2: 6 * 3600000, iso3: 7 * 3600000, iso4: 8 * 3600000 };
  const svg = app.buildSingleLineDiagramSvg({
    supplyOn: true,
    states: { '11a': true, '11b': true, '11c': false, '11d': true, iso1: true, iso2: false, iso3: true, iso4: false },
    settings: app.defaultDiagramSettings(), availability, topologyValue, names,
  });
  assert.equal((svg.match(/>33kV</g) || []).length, 2, 'two transformers in maximum layout');
  assert.match(svg, /Sectionalizing/);
  for (const id of Object.keys(availability)) {
    assert.match(svg, new RegExp(`data-diagram-availability="${id}"[^>]*>\\d+hrs \\d{2}mins<`), `one-line availability for ${id}`);
  }
  for (const word of ['Orogun', 'Second', 'Third', 'Fourth']) assert.match(svg, new RegExp(word));
  assert.ok(svg.lastIndexOf('sld-conductor') < svg.indexOf('sld-isolator'), 'conductors behind Isolator symbols');
  const viewBox = svg.match(/viewBox="0 0 360 ([\d.]+)"/);
  assert.ok(viewBox && Number(viewBox[1]) > 682, 'dense diagram grows taller instead of clipping');
  const texts = [...svg.matchAll(/<text[^>]* x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]+)<\/text>/g)]
    .map((m) => ({ x: Number(m[1]), y: Number(m[2]), text: m[3] }));
  for (const t of texts) {
    assert.ok(t.x >= 0 && t.x <= 360 && t.y >= 0 && t.y <= Number(viewBox[1]), `text inside viewBox: ${t.text}`);
  }
});
