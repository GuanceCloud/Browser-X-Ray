#!/usr/bin/env bash
set -euo pipefail
node --test tests/{analysis,cloud,cloud-panel,recall-cache,responses,rum,rum-debug,rum-health,session,trace}.mjs

# Normalize ZIP timestamps so a retried pipeline for this commit produces the same bytes.
if [[ ${GITLAB_CI:-} == true ]]; then
  export TZ=UTC
  git ls-files -z | xargs -0 touch -d "@$(git log -1 --format=%ct)"
fi
npm run package
cd dist
if command -v sha256sum >/dev/null; then
  sha256sum -c Browser-X-Ray.zip.sha256
else
  shasum -a 256 -c Browser-X-Ray.zip.sha256
fi
unzip -p Browser-X-Ray.zip manifest.json | cmp - ../manifest.json
unzip -p Browser-X-Ray.zip cloud-sites.js | grep -Fx 'export const deployments = []'
