#!/bin/sh
# Xcode Cloud runs this before resolving local Swift packages and archiving.
set -eu

log() {
    printf '[ci_post_clone] %s\n' "$*"
}

TASK_REPOSITORY_PATH=${CI_PRIMARY_REPOSITORY_PATH:-$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)}
cd "$TASK_REPOSITORY_PATH"
log "cwd=$PWD"

# Match package.json's Node >=22.12 requirement. Reuse a working runtime
# rather than forcing Homebrew to download a second copy on every build.
node_is_usable() {
    command -v node >/dev/null 2>&1 &&
    node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1)' &&
    command -v npm >/dev/null 2>&1 && npm --version >/dev/null 2>&1
}

use_brew_node() {
    # brew --prefix also returns a path for uninstalled formulae.
    prefix=$(brew --prefix "$1") || return 1
    [ -x "$prefix/bin/node" ] && [ -x "$prefix/bin/npm" ] || return 1
    previous_path=$PATH
    PATH="$prefix/bin:$PATH"
    export PATH
    if node_is_usable; then
        return 0
    fi
    PATH=$previous_path
    export PATH
    return 1
}

if ! node_is_usable; then
    if ! command -v brew >/dev/null 2>&1; then
        log "Error: Node >=22.12 and npm are required; Homebrew is unavailable."
        exit 1
    fi
    # Prefer an already-installed LTS runtime, including Node 22.
    if ! use_brew_node node@24 && ! use_brew_node node@22; then
        log "Installing node@24 via Homebrew…"
        # Isolate bottle downloads from the shared Homebrew cache, whose
        # incomplete-file rename errors can make brew return 1 after installation.
        brew_cache=$(mktemp -d "${TMPDIR:-/tmp}/jnm-homebrew.XXXXXX")
        if ! HOMEBREW_CACHE="$brew_cache" HOMEBREW_NO_AUTO_UPDATE=1 brew install node@24; then
            log "Homebrew returned an error; checking whether Node was installed anyway."
        fi
        if ! use_brew_node node@24; then
            log "Error: Homebrew did not provide working Node >=22.12 and npm."
            exit 1
        fi
    fi
fi

log "node=$(node --version) npm=$(npm --version)"

log "Step: npm ci"
npm ci --no-audit --no-fund

# Full `npm test` (incl. Playwright Chromium layout checks) runs in GitHub Actions.
# Xcode Cloud does not install Playwright browsers; keep this to non-browser unit tests.
log "Step: npm run test:unit (no Playwright)"
npm run test:unit

# Rebuild the bundled web UI and restore ignored Capacitor files/plugins.
# Do not run the production database migration from an iOS build.
log "Step: npm run ios:sync (vite build + cap sync ios)"
npm run ios:sync

log "done"
