const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../ios/App/ci_scripts/ci_post_clone.sh');
const phases = ['npm ci --no-audit --no-fund', 'npm run test:unit', 'npm run ios:sync'];

function runFixture(t, { systemVersion = '20.0.0', preinstalled, installWorks = true, installExit = 0 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jnm-xcode-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const executable = (file, contents) => fs.writeFileSync(file, `#!/bin/sh\n${contents}\n`, { mode: 0o755 });
  const runtime = (dir, version) => {
    fs.mkdirSync(dir, { recursive: true });
    executable(path.join(dir, 'node'), `if [ "$1" = '--version' ]; then printf 'v${version}\\n'; else exec "$REAL_NODE" -e 'Object.defineProperty(process.versions, "node", { value: "${version}" }); eval(process.argv[1])' "$2"; fi`);
    executable(path.join(dir, 'npm'), `if [ "$1" = '--version' ]; then echo 11.0.0; else echo "npm $*" >> "$TRACE"; fi`);
  };
  runtime(bin, systemVersion);
  runtime(path.join(root, 'candidate'), '24.1.0');
  if (preinstalled) runtime(path.join(root, `node@${preinstalled}/bin`), `${preinstalled}.24.0`);
  executable(path.join(bin, 'brew'), `
    case "$1" in
      --prefix) echo "$FIXTURE/$2" ;;
      install)
        echo "brew install $2" >> "$TRACE"
        [ -d "$HOMEBREW_CACHE" ] || exit 2
        echo "cache isolated" >> "$TRACE"
        if [ "$INSTALL_WORKS" = 1 ]; then
          mkdir -p "$FIXTURE/$2/bin"
          cp "$FIXTURE/candidate/"* "$FIXTURE/$2/bin/"
        fi
        exit "$INSTALL_EXIT" ;;
      *) exit 2 ;;
    esac`);
  const trace = path.join(root, 'trace');
  const result = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: {
    ...process.env, PATH: `${bin}:/usr/bin:/bin`, CI_PRIMARY_REPOSITORY_PATH: root,
    TMPDIR: root, TRACE: trace, FIXTURE: root, REAL_NODE: process.execPath,
    INSTALL_WORKS: installWorks ? '1' : '0', INSTALL_EXIT: String(installExit),
  } });
  return { result, trace: fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n') : [] };
}

for (const version of ['22.12.0', '24.1.0']) {
  test(`reuses a compatible Node ${version} without Homebrew`, t => {
    const { result, trace } = runFixture(t, { systemVersion: version });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(trace, phases);
  });
}

test('uses an already-installed Homebrew Node 22 instead of downloading', t => {
  const { result, trace } = runFixture(t, { preinstalled: '22' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(trace, phases);
});

test('a Homebrew cache error after installing Node does not block Capacitor', t => {
  const { result, trace } = runFixture(t, { systemVersion: '22.11.0', installExit: 1 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Homebrew returned an error/);
  assert.deepEqual(trace, ['brew install node@24', 'cache isolated', ...phases]);
});

test('fails before npm when Homebrew really did not install Node', t => {
  const { result, trace } = runFixture(t, { installWorks: false, installExit: 1 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /did not provide working Node/);
  assert.deepEqual(trace, ['brew install node@24', 'cache isolated']);
});
