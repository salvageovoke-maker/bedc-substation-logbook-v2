# Tests

These characterization tests lock down selected current behaviour before the
v2 fixes begin. They use only the Node.js built-in test runner and add no
dependencies.

Run from the repository root:

```sh
node --test tests/app.test.mjs
```

The sample backup in `fixtures/sample-backup.json` is synthetic test data. It
contains example names and values only and must not be replaced with a real
operational backup.
