#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() { echo 'Usage: scripts/restore.sh [--dry-run | --yes] [--encrypt] ARCHIVE'; }
archive=
apply=false
preview=false
encrypted=false
while (($#)); do
  case $1 in
    --yes) apply=true ;;
    --dry-run) preview=true ;;
    --encrypt) encrypted=true ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; exit 2 ;;
    *) [[ -z $archive ]] || { usage >&2; exit 2; }; archive=$1 ;;
  esac
  shift
done
[[ -f $archive && -r $archive && -s $archive ]] || { echo 'Supply a readable, non-empty archive' >&2; exit 2; }
if $apply && $preview; then echo 'Choose --dry-run or --yes' >&2; exit 2; fi

if [[ $archive == *.enc ]]; then encrypted=true; fi
if $encrypted; then
  if [[ -z ${CADENCE_BACKUP_PASSPHRASE:-} ]]; then
    read -rs -p 'Backup passphrase: ' CADENCE_BACKUP_PASSPHRASE </dev/tty
    echo >&2
    export CADENCE_BACKUP_PASSPHRASE
  fi
  work=$(mktemp -d "${TMPDIR:-/tmp}/cadence-restore.XXXXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -pass env:CADENCE_BACKUP_PASSPHRASE -in "$archive" -out "$work/archive"
  archive="$work/archive"
fi
# Read the full custom archive before opening a write transaction.
if [[ -n ${DATABASE_URL:-} ]]; then
  pg_restore --format=custom --file=/dev/null < "$archive"
  target='DATABASE_URL'
else
  docker exec -i cadence-postgres pg_restore --format=custom --file=/dev/null < "$archive"
  target='cadence-postgres'
fi
if ! $apply; then
  echo "Dry run passed for $target. Use --yes to replace the objects in this archive."
  exit 0
fi

opts=(--format=custom --clean --if-exists --single-transaction --exit-on-error --no-owner)
if [[ -n ${DATABASE_URL:-} ]]; then
  pg_restore "${opts[@]}" --dbname="$DATABASE_URL" < "$archive"
else
  docker exec -i cadence-postgres sh -ec 'exec pg_restore "$@" --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' sh "${opts[@]}" < "$archive"
fi
echo "Restore committed to $target."
