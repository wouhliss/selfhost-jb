#!/usr/bin/env bash
# Allow Node to bind privileged ports (53, 80) without running as root.
# Run once. Re-run after upgrading Node (the path changes).
#
# You can run this WITH or WITHOUT sudo:
#   ./scripts/setup-ports.sh         # preferred — it elevates itself for setcap
#   sudo ./scripts/setup-ports.sh    # also fine — nvm's node is still found
#
# Why the fuss: sudo resets PATH (secure_path), and nvm installs node under
# ~/.nvm, so a plain `command -v node` run as root finds nothing. We resolve
# the invoking user's node explicitly so the capability lands on the real
# binary either way.
set -euo pipefail

# Locate a usable `node`, coping with nvm + sudo's sanitized PATH.
find_node() {
  # 1) On PATH already (non-sudo run, or a system-wide install).
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi

  # 2) Running under sudo: ask the invoking user's login shell, which loads
  #    nvm and puts their node on PATH.
  if [[ -n "${SUDO_USER:-}" ]]; then
    local found
    found="$(sudo -u "$SUDO_USER" -i bash -lc 'command -v node' 2>/dev/null || true)"
    if [[ -n "$found" ]]; then
      echo "$found"
      return 0
    fi

    # 3) Fall back to scanning that user's nvm install for the newest node.
    local u_home
    u_home="$(getent passwd "$SUDO_USER" | cut -d: -f6)"
    if [[ -n "$u_home" && -d "$u_home/.nvm/versions/node" ]]; then
      found="$(find "$u_home/.nvm/versions/node" -maxdepth 2 -type f -name node 2>/dev/null \
        | sort -V | tail -n 1)"
      if [[ -n "$found" ]]; then
        echo "$found"
        return 0
      fi
    fi
  fi

  return 1
}

NODE_BIN="$(find_node || true)"
if [[ -z "$NODE_BIN" ]]; then
  cat >&2 <<'EOF'
node not found.

If you installed node with nvm, run this script WITHOUT sudo (it elevates
itself only for the setcap step):

    ./scripts/setup-ports.sh

Otherwise make sure `node` is on your PATH, or install it system-wide.
EOF
  exit 1
fi

# Resolve symlinks (nvm shims etc.) so the capability lands on the real binary.
REAL_NODE="$(readlink -f "$NODE_BIN")"

# Elevate only for setcap. `sudo` is a harmless no-op if we are already root.
SUDO=""
if [[ "$(id -u)" -ne 0 ]]; then
  SUDO="sudo"
fi

echo "Granting cap_net_bind_service to: $REAL_NODE"
$SUDO setcap 'cap_net_bind_service=+ep' "$REAL_NODE"
echo "Done. You can now run 'npm start' (no sudo) and bind ports 53/80."
echo
echo "Note: this grants the capability to THIS node binary. After an"
echo "'nvm install' / version switch, re-run this script for the new one."
echo
echo "To undo:   $SUDO setcap -r $REAL_NODE"
