#!/usr/bin/env bash
set -euo pipefail
tag="v$(node -p 'require("./manifest.json").version')"
if [[ ${GITLAB_CI:-} != true || ${CI_COMMIT_REF_PROTECTED:-} != true || ${CI_DEBUG_TRACE:-} == true ||
      ${CI_PIPELINE_SOURCE:-} != push || ${CI_COMMIT_TAG:-} != "release-$tag" ||
      ! $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo 'Expected a protected GitLab release tag matching manifest.json with tracing disabled.' >&2
  exit 1
fi
git fetch --no-tags origin refs/heads/master
if [[ $(git rev-parse HEAD) != "$CI_COMMIT_SHA" || $(git rev-parse FETCH_HEAD) != "$CI_COMMIT_SHA" ]]; then
  echo 'The release must still be at the tip of master.' >&2
  exit 1
fi
test -s "docs/releases/$tag.md"
(cd dist && sha256sum -c Browser-X-Ray.zip.sha256)
unzip -p dist/Browser-X-Ray.zip manifest.json | cmp - manifest.json
digest=$(sha256sum dist/Browser-X-Ray.zip | cut -d' ' -f1)

keys=$(mktemp -d)
trap 'rm -rf "$keys"' EXIT
printf '%s' "${GITHUB_DEPLOY_KEY_B64:?}" | base64 -d > "$keys/deploy"
chmod 600 "$keys/deploy"
unset GITHUB_DEPLOY_KEY_B64
echo '[ssh.github.com]:443 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' > "$keys/known_hosts"
export GIT_SSH_COMMAND="ssh -F /dev/null -i $keys/deploy -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$keys/known_hosts"
github=ssh://git@ssh.github.com:443/GuanceCloud/Browser-X-Ray.git

# Bind the GitHub tag to the exact GitLab build. Never replace an existing version.
if ! git show-ref --quiet --verify "refs/tags/$tag"; then
  GIT_COMMITTER_DATE="$(git log -1 --format=%cI)" git -c user.name='Browser X-Ray CI' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' tag -a "$tag" -m "$digest"
fi
[[ $(git rev-parse "$tag^{commit}") == "$CI_COMMIT_SHA" ]]
[[ $(git tag -l "$tag" --format='%(contents:subject)') == "$digest" ]]
refs=(HEAD:refs/heads/main "refs/tags/$tag")
git push --atomic --dry-run "$github" "${refs[@]}"
node scripts/upload-oss.mjs
git push --atomic "$github" "${refs[@]}"
