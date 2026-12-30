#!/bin/sh
# Installs the argon CLI from @SERVER@, or updates it:
#
#   curl -fsSL @SERVER@/install.sh | sh
#
# It goes to ~/.local/bin; put ARGON_INSTALL_DIR=DIR before "sh" to change that.
set -eu

fail() {
	echo "argon: $*" >&2
	exit 1
}

fetch() { # URL FILE
	curl -fsSL "$1" -o "$2" || fail "could not download $1"
}

# Everything is in main, called on the last line, so a download that stops
# half way runs nothing.
main() {
	server=@SERVER@
	dir=${ARGON_INSTALL_DIR:-$HOME/.local/bin}

	case $(uname -s) in
	Darwin) os=darwin ;;
	Linux) os=linux ;;
	*) fail "there is no argon for $(uname -s)" ;;
	esac
	case $(uname -m) in
	x86_64 | amd64) arch=amd64 ;;
	arm64 | aarch64) arch=arm64 ;;
	*) fail "there is no argon for $(uname -m)" ;;
	esac
	if command -v shasum >/dev/null; then
		sha256="shasum -a 256"
	elif command -v sha256sum >/dev/null; then
		sha256=sha256sum
	else
		fail "shasum or sha256sum is needed to check the download"
	fi

	tmp=$(mktemp -d)
	staged=
	trap 'rm -rf "$tmp" ${staged:+"$staged"}' EXIT
	trap 'exit 1' HUP INT TERM

	archive=argon_${os}_$arch.tar.gz
	echo "argon: downloading for $os/$arch from $server"
	fetch "$server/cli/$archive" "$tmp/$archive"
	fetch "$server/cli/checksums.txt" "$tmp/checksums.txt"
	want=$(awk -v name="$archive" '$2 == name || $2 == "*" name { print $1 }' "$tmp/checksums.txt")
	got=$($sha256 "$tmp/$archive" | awk '{ print $1 }')
	[ -n "$want" ] || fail "checksums.txt has no entry for $archive"
	[ "$want" = "$got" ] || fail "the download does not match its checksum; nothing was installed"

	tar -xzf "$tmp/$archive" -C "$tmp" argon
	mkdir -p "$dir"
	staged=$dir/.argon-install-$$
	cp "$tmp/argon" "$staged"
	chmod 755 "$staged"
	version=$("$staged" version) || fail "the downloaded argon does not start; nothing was installed"
	mv -f "$staged" "$dir/argon"
	staged=
	echo "argon: installed $version to $dir/argon"
	"$dir/argon" connect "$server"

	case :$PATH: in
	*":$dir:"*) ;;
	*)
		echo
		echo "$dir is not in your PATH. Add it with:"
		case ${SHELL##*/} in
		fish) echo "  fish_add_path --append $dir" ;;
		zsh) echo "  echo 'export PATH=\"\$PATH:$dir\"' >> ~/.zshrc && exec zsh" ;;
		bash) echo "  echo 'export PATH=\"\$PATH:$dir\"' >> ~/.bashrc && exec bash" ;;
		*) echo "  export PATH=\"\$PATH:$dir\"" ;;
		esac
		;;
	esac
	echo
	echo "Next, teach your coding agents to use it: argon skill setup"
}

main
