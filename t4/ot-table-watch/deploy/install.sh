#!/bin/sh
# Copy this tree to ~/ot-table-watch (what the user unit runs) and refresh the unit file.
# Usage: deploy/install.sh [--restart]   (restart is explicit; the script never touches the unit otherwise)
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
dest="$HOME/ot-table-watch"
mkdir -p "$dest" "$HOME/.config/systemd/user"
rsync -a --delete --exclude __pycache__ --exclude .pytest_cache "$here/ot_table_watch" "$here/tests" "$here/deploy" "$dest/"
cp "$here/deploy/ot-table-watch.service" "$HOME/.config/systemd/user/ot-table-watch.service"
systemctl --user daemon-reload
echo "installed to $dest"
if [ "${1:-}" = "--restart" ]; then systemctl --user restart ot-table-watch; echo restarted; else echo "not restarted: systemctl --user restart ot-table-watch"; fi
