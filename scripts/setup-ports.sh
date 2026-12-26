#!/usr/bin/env bash
# Allow Node to bind privileged ports (53, 443) without running as root.
# Run once, with sudo. Re-run after upgrading Node (the path changes).
set -euo pipefail

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "node not found on PATH" >&2
  exit 1
fi

# Resolve symlinks (nvm etc.) so the capability lands on the real binary.
REAL_NODE="$(readlink -f "$NODE_BIN")"

echo "Granting cap_net_bind_service to: $REAL_NODE"
sudo setcap 'cap_net_bind_service=+ep' "$REAL_NODE"
echo "Done. You can now run 'npm start' without sudo and bind ports 53/443."
echo
echo "To undo:   sudo setcap -r $REAL_NODE"
