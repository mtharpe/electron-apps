# shellcheck shell=bash
# Prerequisites, checked before anything is built. Sourced by build-linux.sh and build.sh.
#
# Two kinds, treated differently:
#   required  node (>= what @electron/packager declares), npm, curl, python3 — the build
#             cannot run without them, so a missing one stops it.
#   optional  rsvg-convert (themed SVG icons), and a keyring client for single sign-on.
#             The apps run without them, so a missing one is a warning, not a stop.
#
# Anything missing is offered for install through the machine's own package manager —
# asked first on a terminal, never silently with sudo. INSTALL_PREREQS=1 says yes without
# asking (for scripts), INSTALL_PREREQS=0 never installs. An image-based host (Silverblue,
# Vanilla OS, ...) gets told what is missing instead: layering a package there needs a
# reboot, which is not a build script's call to make.
#
# Package names are the one per-distro fact here. dnf and zypper resolve a file path to the
# package that ships it, so they are asked for the binary itself and need no table.
#
# Bash 3.2 compatible (macOS): no associative arrays, no mapfile.

PREREQ_REQUIRED_NODE="22.12.0"

# "0" (true) if version $1 >= version $2 (dotted numeric; pre-release/distro suffixes stripped).
prereq_version_ge() {
  local v1="${1%%-*}" v2="${2%%-*}" a b i av bv
  IFS=. read -r -a a <<< "$v1"
  IFS=. read -r -a b <<< "$v2"
  for i in 0 1 2; do
    av="${a[$i]:-0}"; av="${av%%[!0-9]*}"; av="${av:-0}"
    bv="${b[$i]:-0}"; bv="${bv%%[!0-9]*}"; bv="${bv:-0}"
    [ "$av" -gt "$bv" ] && return 0
    [ "$av" -lt "$bv" ] && return 1
  done
  return 0
}

# Echo the package manager, or nothing. MUST return 0 on every path: called as
# `pm="$(prereq_pm)"`, a non-zero status makes the assignment fail and `set -e` aborts the
# build with no message (a Mac without Homebrew, or an unlisted distro, is exactly the case
# the "install these yourself" guidance exists for).
prereq_pm() {
  if [ "$(uname -s)" = Darwin ]; then
    command -v brew >/dev/null 2>&1 && echo brew
    return 0
  fi
  command -v abroot >/dev/null 2>&1 && { echo abroot; return 0; }
  { [ -e /run/ostree-booted ] && command -v rpm-ostree >/dev/null 2>&1; } && { echo rpm-ostree; return 0; }
  for pm in apt-get dnf zypper pacman; do
    command -v "$pm" >/dev/null 2>&1 && { echo "$pm"; return 0; }
  done
  return 0
}

# The package that provides tool $1 under package manager $2.
prereq_pkg() {
  case "$2:$1" in
    dnf:*|zypper:*)          echo "/usr/bin/$1" ;;
    brew:node|brew:npm)      echo node ;;
    brew:python3)            echo python ;;
    brew:*)                  echo "$1" ;;
    apt-get:node|abroot:node)                  echo nodejs ;;
    apt-get:rsvg-convert|abroot:rsvg-convert)  echo librsvg2-bin ;;
    apt-get:secret-tool|abroot:secret-tool)    echo libsecret-tools ;;
    rpm-ostree:node)                           echo nodejs ;;
    rpm-ostree:rsvg-convert)                   echo librsvg2-tools ;;
    rpm-ostree:secret-tool)                    echo libsecret ;;
    pacman:node)             echo nodejs ;;
    pacman:python3)          echo python ;;
    pacman:rsvg-convert)     echo librsvg ;;
    pacman:secret-tool)      echo libsecret ;;
    *)                       echo "$1" ;;
  esac
}

prereq_install() {
  local pm="$1"; shift
  local sudo=""
  if [ "$pm" != brew ] && [ "$(id -u)" != 0 ]; then
    command -v sudo >/dev/null 2>&1 || { echo "    (no sudo — install them yourself)"; return 1; }
    sudo=sudo
  fi
  case "$pm" in
    apt-get) $sudo apt-get install -y "$@" ;;
    dnf)     $sudo dnf install -y "$@" ;;
    zypper)  $sudo zypper --non-interactive install "$@" ;;
    pacman)  $sudo pacman -S --needed --noconfirm "$@" ;;
    brew)    brew install "$@" ;;
  esac
}

# Single sign-on needs SOME way to reach the OS keyring: session-sync.js tries secret-tool,
# libsecret through python3's gi bindings, then kwallet-query, and enables itself only for one
# that survives a real store/lookup round-trip. Any one present is enough here; the app does
# the real test. macOS always has Keychain.
prereq_has_keyring_client() {
  [ "$(uname -s)" = Darwin ] && return 0
  command -v secret-tool >/dev/null 2>&1 && return 0
  command -v kwallet-query >/dev/null 2>&1 && return 0
  python3 -c "import gi; gi.require_version('Secret', '1'); from gi.repository import Secret" >/dev/null 2>&1
}

ensure_prereqs() {
  local required="" optional="" t
  for t in node npm curl python3 unzip; do
    command -v "$t" >/dev/null 2>&1 || required="$required $t"
  done
  if command -v node >/dev/null 2>&1; then
    local have; have="$(node -p 'process.versions.node' 2>/dev/null || echo 0)"
    if ! prereq_version_ge "$have" "$PREREQ_REQUIRED_NODE"; then
      # Not offered for install: the distro's package is usually the old one that is here.
      echo "==> node $have is older than the $PREREQ_REQUIRED_NODE the build needs." \
           "Distro packages often lag; https://nodejs.org or nvm has current ones." >&2
      exit 1
    fi
  fi
  if [ "$(uname -s)" != Darwin ]; then
    command -v rsvg-convert >/dev/null 2>&1 || optional="$optional rsvg-convert"
  fi
  prereq_has_keyring_client || optional="$optional secret-tool"

  [ -z "$required$optional" ] && return 0

  local pm; pm="$(prereq_pm)"
  [ -n "$required" ] && echo "==> Missing (needed to build):$required"
  [ -n "$optional" ] && echo "==> Missing (optional):$optional" \
    "— rsvg-convert renders themed icons; secret-tool enables single sign-on between the apps"

  local pkgs=""
  for t in $required $optional; do pkgs="$pkgs $(prereq_pkg "$t" "$pm")"; done

  if [ "$pm" = abroot ]; then
    echo "    Image-based OS. To add them: sudo abroot pkg add$pkgs && sudo abroot pkg apply, then reboot"
  elif [ "$pm" = rpm-ostree ]; then
    echo "    Image-based OS. To add them: sudo rpm-ostree install$pkgs, then reboot"
  elif [ -z "$pm" ]; then
    echo "    Install these with your system's package tools:$pkgs"
  elif [ "${INSTALL_PREREQS:-}" = 0 ]; then
    echo "    Skipping install (INSTALL_PREREQS=0):$pkgs"
  else
    local go="${INSTALL_PREREQS:-}"
    local declined=0
    if [ -z "$go" ] && [ -t 0 ]; then
      local reply
      printf "    Install them now with %s:%s ? [Y/n] " "$pm" "$pkgs"
      # `read` returns non-zero at EOF; under `set -e` that would abort the whole build
      # before the user ever saw the prompt's default. An empty answer means yes.
      read -r reply || reply=''
      case "$reply" in [nN]*) go=0; declined=1 ;; *) go=1 ;; esac
    fi
    if [ "$go" = 1 ]; then
      # Word splitting into package names is the point here.
      # shellcheck disable=SC2086
      prereq_install "$pm" $pkgs || echo "    Install failed; continuing with what is present." >&2
    elif [ "$declined" = 1 ]; then
      echo "    Not installing (skipped at your request):$pkgs"
    else
      echo "    Not installing (no terminal to ask; INSTALL_PREREQS=1 to allow):$pkgs"
    fi
  fi

  for t in $required; do
    command -v "$t" >/dev/null 2>&1 || { echo "==> Cannot build without $t." >&2; exit 1; }
  done

  # A node installed just now may still be older than the build needs, and a distro package
  # can shadow a newer one on PATH. The check earlier only ran when node already existed, so
  # repeat it here and say clearly what is wrong rather than failing later inside packager.
  if command -v node >/dev/null 2>&1; then
    local have; have="$(node -p 'process.versions.node' 2>/dev/null || echo 0)"
    if ! prereq_version_ge "$have" "$PREREQ_REQUIRED_NODE"; then
      echo "==> node $have is older than the $PREREQ_REQUIRED_NODE the build needs." \
           "Install a current Node (https://nodejs.org or nvm) and re-run." >&2
      exit 1
    fi
  fi
}
