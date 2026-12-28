#!/usr/bin/env bash
set -euo pipefail
remote=${1:-gitlab}
if ! git remote get-url "$remote" | grep -Eq 'gitlab\.jiagouyun\.com(:40022)?[:/]cloudcare/debugger-x(\.git)?$'; then
  echo 'Specify the debugger-x GitLab remote, e.g. npm run release -- origin' >&2
  exit 1
fi
tag="release-v$(node -p 'require("./manifest.json").version')"
if [[ ! $tag =~ ^release-v[0-9]+\.[0-9]+\.[0-9]+$ || -n $(git status --porcelain) ]]; then
  echo 'Commit all changes and use a stable three-part manifest version.' >&2
  exit 1
fi
git fetch --no-tags "$remote" refs/heads/master
if [[ $(git rev-parse HEAD) != $(git rev-parse FETCH_HEAD) ]]; then
  echo 'Release from the current GitLab master commit.' >&2
  exit 1
fi
git show-ref --quiet --verify "refs/tags/$tag" || git tag -a "$tag" -m "$tag"
[[ $(git rev-parse "$tag^{commit}") == $(git rev-parse HEAD) ]]
git push "$remote" "refs/tags/$tag"
