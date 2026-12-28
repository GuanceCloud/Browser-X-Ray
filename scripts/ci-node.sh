# Sourced by the GitLab shell runner. Use the same verified Node distribution as Browser SDK.
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null || ! npm --version >/dev/null 2>&1; then
  case "$(uname -sm)" in
    "Linux x86_64") sdk_arch=x64; sdk_sha=c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1 ;;
    "Linux aarch64"|"Linux arm64") sdk_arch=arm64; sdk_sha=8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3 ;;
    *) echo 'Install Node.js 22+ and npm on this runner' >&2; exit 1 ;;
  esac
  sdk_node_tmp=$(mktemp -d)
  trap 'rm -rf "$sdk_node_tmp"' EXIT
  sdk_node_dist="node-v22.23.5-linux-$sdk_arch"
  curl -fsSL --proto '=https' --retry 2 --max-time 180 "https://nodejs.org/dist/v22.23.5/$sdk_node_dist.tar.gz" -o "$sdk_node_tmp/node.tar.gz"
  (cd "$sdk_node_tmp" && printf '%s  node.tar.gz\n' "$sdk_sha" | sha256sum -c -)
  tar -xzf "$sdk_node_tmp/node.tar.gz" -C "$sdk_node_tmp"
  export PATH="$sdk_node_tmp/$sdk_node_dist/bin:$PATH"
fi
