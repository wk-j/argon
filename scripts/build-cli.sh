#!/bin/sh
# Builds what install.sh and argon update download, into DIR:
#
#   scripts/build-cli.sh 0.1.0 DIR
#
# The version gets a hash of the sources, so every changed build is an update.
set -eu
cd "$(dirname "$0")/.."
out=${2:?usage: scripts/build-cli.sh VERSION DIR}
if command -v sha256sum >/dev/null; then sum=sha256sum; else sum="shasum -a 256"; fi

[ -f web/dist/index.html ] || { echo "build the web UI first: cd web && npm run build" >&2; exit 1; }
hash=$(find cmd internal web/embed.go web/dist go.mod go.sum -type f ! -name '*_test.go' ! -name '.DS_Store' | LC_ALL=C sort | xargs cat | $sum | cut -c1-8)
version=$1+$hash

rm -rf "$out"
mkdir -p "$out"
jobs=
for target in darwin_amd64 darwin_arm64 linux_amd64 linux_arm64; do
	(
		mkdir "$out/$target"
		CGO_ENABLED=0 GOOS=${target%_*} GOARCH=${target#*_} go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$out/$target/argon" ./cmd/argon
		tar -czf "$out/argon_$target.tar.gz" -C "$out/$target" argon
		rm -r "$out/$target"
	) &
	jobs="$jobs $!"
done
failed=
for job in $jobs; do wait "$job" || failed=1; done
[ -z "$failed" ] || { echo "could not build every system's argon" >&2; exit 1; }
(cd "$out" && $sum argon_*.tar.gz >checksums.txt)
echo "$version" >"$out/version.txt"
echo "built argon $version in $out"
