import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
  const start = source.indexOf(marker);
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

function loadAppFunctions(loadData = {}) {
  const poolMatch = indexHtml.match(/const LOAD_FIELD_POOL=(\[[^\]]+\]);/);
  assert.ok(poolMatch, 'LOAD_FIELD_POOL declaration not found');

  const sandbox = {
    console,
    loadData,
    BACKUP_VERSION: 1,
    LOAD_FIELD_POOL: vm.runInNewContext(poolMatch[1]),
  };
  vm.createContext(sandbox);

  const names = [
    'fmtDuration',
    'durationSeconds',
    'normalizeDurationEntry',
    'numericReading',
    'nilIfZero',
    'effectiveLoadValues',
    'feederLoadSummary',
    'validateBackup',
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
    manifest.icons.map((icon) => icon.sizes).sort(),
    ['192x192', '512x512'],
  );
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
  wrongVersion.version = 2;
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

  const app = loadAppFunctions(loadData);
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
  const app = loadAppFunctions(loadData);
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
