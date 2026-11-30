#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() { echo 'Usage: scripts/backup.sh [--encrypt] [--directory DIR]'; }
directory=./backups
encrypt=false
while (($#)); do
  case $1 in
    --encrypt) encrypt=true ;;
    --directory) directory=${2:?--directory needs a path}; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done
if [[ -n ${CADENCE_BACKUP_PASSPHRASE:-} ]]; then encrypt=true; fi
if $encrypt && [[ -z ${CADENCE_BACKUP_PASSPHRASE:-} ]]; then
  read -rs -p 'Backup passphrase: ' CADENCE_BACKUP_PASSPHRASE </dev/tty
  echo >&2
  read -rs -p 'Repeat passphrase: ' confirmation </dev/tty
  echo >&2
  [[ -n $CADENCE_BACKUP_PASSPHRASE && $confirmation == "$CADENCE_BACKUP_PASSPHRASE" ]] || { echo 'Passphrases empty or different' >&2; exit 2; }
  export CADENCE_BACKUP_PASSPHRASE
fi

dump() {
  if [[ -n ${DATABASE_URL:-} ]]; then
    pg_dump --format=custom --dbname="$DATABASE_URL"
  else
    docker exec -i cadence-postgres sh -ec 'exec pg_dump --format=custom --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"'
  fi
}

mkdir -p -- "$directory"
work=$(mktemp -d "$directory/.partial.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
archive="$directory/cadence-$(date -u +%Y%m%dT%H%M%SZ)-${work##*.}.dump"
if $encrypt; then
  archive+=.enc
  dump | openssl enc -aes-256-cbc -salt -pbkdf2 -iter 600000 -md sha256 -pass env:CADENCE_BACKUP_PASSPHRASE > "$work/archive"
else
  dump > "$work/archive"
fi
[[ -s $work/archive ]]
mv -- "$work/archive" "$archive"
printf '%s\n' "$archive"
