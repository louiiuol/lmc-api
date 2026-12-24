#!/usr/bin/env bash
# Install as a trusted, root-owned executable. Only the staging stack is supported.
set -Eeuo pipefail
umask 077

# The forced SSH command may receive only "deploy <immutable reference>".
if [[ -v SSH_ORIGINAL_COMMAND ]]; then
  [[ "$SSH_ORIGINAL_COMMAND" =~ ^deploy\ (ghcr\.io/louiiuol/lmc-api@sha256:[0-9a-f]{64})$ ]] || {
    echo 'Only a staging deployment by digest is allowed' >&2; exit 2;
  }
  image="${BASH_REMATCH[1]}"
else
  [[ $# == 1 ]] || { echo 'Usage: deploy-staging.sh IMAGE@DIGEST' >&2; exit 2; }
  image="$1"
fi
[[ "$image" =~ ^ghcr\.io/louiiuol/lmc-api@sha256:[0-9a-f]{64}$ ]] || exit 2

cd "$HOME/lmc-api-staging"
base=(docker compose -p lmc-api-staging --env-file "$HOME/.config/lmc/staging.env" -f compose.prod.yaml -f compose.staging.yaml)
test -f compose.image.yaml
exec 9>.deploy.lock
flock -w 120 9
work=$(mktemp -d "$PWD/.deploy.XXXXXXXX")
journal="$PWD/.deploy-recovery"
trap 'rm -rf "$work"' EXIT

# Compare ALL settings except api.image using a fingerprint; do not save secrets.
# Fail closed on any mismatch with the isolated stack.
validate() {
  "${base[@]}" -f "$1" config --format json | python3 -I -c '
import hashlib,json,sys
c=json.load(sys.stdin); a=c["services"]["api"]; e=a["environment"]
assert c["name"]=="lmc-api-staging"
assert a.get("build") is None
assert str(e["PRODUCTION"]).lower()=="false"
assert str(e["DATABASE_SYNC"]).lower()=="true"
assert e["DATABASE_HOST"]=="mysql" and e["DATABASE_NAME"]=="lmc_staging"
assert e["SMTP_HOST"]=="mailpit" and e.get("MAIL_PROVIDER","smtp")=="smtp"
assert not e.get("BREVO_API_KEY")
assert {k:v["name"] for k,v in c["volumes"].items()}=={"mysql-data":"lmc-api-staging_mysql-data","uploads":"lmc-api-staging_uploads"}
assert len(a["ports"])==1
p=a["ports"][0]
assert p["host_ip"]=="127.0.0.1" and str(p["published"])=="3334" and p["target"]==3333
assert sys.argv[1]==a["image"]
del a["image"]
print(hashlib.sha256(json.dumps(c,sort_keys=True).encode()).hexdigest())
' "$2" > "$3"
}

same_settings() {
  if ! cmp -s "$1" "$2"; then
    echo 'Image override changes staging settings; move settings to compose.staging.yaml or staging.env first' >&2
    return 1
  fi
}

healthy() {
  local expected="$1"
  for attempt in $(seq 1 30); do
    if [[ "$(docker inspect lmc-api-staging-api-1 --format '{{.Image}}' 2>/dev/null)" == "$expected" ]] &&
      curl -fsS --max-time 5 http://127.0.0.1:3334/api/courses -o "$work/courses.json" &&
      python3 -I -c 'import json,sys; v=json.load(open(sys.argv[1])); assert v["code"]==200 and isinstance(v["data"],list)' "$work/courses.json"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

clear_journal() {
  # Atomic rename on the same filesystem: never leave a half-deleted journal.
  local resolved
  resolved=$(mktemp -d "$work/resolved.XXXXXXXX") || return 1
  mv -T "$journal" "$resolved/journal"
}

restore_previous() {
  # Ignore subsequent HUP/INT/TERM while recovering, including in child commands.
  # A hard kill cannot be trapped; the journal survives for the next invocation.
  trap '' HUP INT TERM
  local prior candidate old_id
  prior=$(cat "$journal/previous.ref") || return 1
  candidate=$(cat "$journal/candidate.ref") || return 1
  old_id=$(cat "$journal/previous.id") || return 1
  if ! cmp -s compose.image.yaml "$journal/previous.yaml" &&
     ! cmp -s compose.image.yaml "$journal/candidate.yaml"; then
    echo 'Staging override changed outside deployment; manual reconciliation required' >&2
    return 1
  fi
  validate "$journal/previous.yaml" "$prior" "$work/recovery-old.sha256" || return 1
  validate "$journal/candidate.yaml" "$candidate" "$work/recovery-new.sha256" || return 1
  same_settings "$work/recovery-old.sha256" "$work/recovery-new.sha256" || return 1
  test "$old_id" = "$(docker image inspect "$prior" --format '{{.Id}}')" || return 1
  if [[ "$(docker inspect lmc-api-staging-api-1 --format '{{.Image}}' 2>/dev/null || true)" != "$old_id" ]]; then
    "${base[@]}" -f "$journal/previous.yaml" up -d --no-deps --force-recreate --no-build --pull never api || return 1
  elif ! healthy "$old_id"; then
    "${base[@]}" -f "$journal/previous.yaml" up -d --no-deps --force-recreate --no-build --pull never api || return 1
  fi
  healthy "$old_id" || return 1
  cp "$journal/previous.yaml" "$work/restore.yaml" || return 1
  mv -T "$work/restore.yaml" compose.image.yaml || return 1
  clear_journal || return 1
  echo 'Previous staging image and override restored' >&2
}

rollback() {
  trap '' HUP INT TERM
  echo 'Staging deployment failed; restoring previous image' >&2
  if ! restore_previous; then
    echo 'Rollback failed; recovery journal retained for the next deployment' >&2
  fi
  exit 1
}

# Repair a previous interrupted transaction before doing anything new.
if [[ -d "$journal" ]]; then
  echo 'Recovering interrupted staging deployment' >&2
  restore_previous || { echo 'Recovery failed; journal retained' >&2; exit 1; }
  trap - HUP INT TERM
fi

mkdir "$work/transaction"
cp compose.image.yaml "$work/transaction/previous.yaml"
cat > "$work/transaction/candidate.yaml" <<YAML
services:
  api:
    build: !reset null
    image: $image
YAML
prior=$(docker inspect lmc-api-staging-api-1 --format '{{.Config.Image}}')
validate "$work/transaction/previous.yaml" "$prior" "$work/previous.sha256"
validate "$work/transaction/candidate.yaml" "$image" "$work/candidate.sha256"
same_settings "$work/previous.sha256" "$work/candidate.sha256"
old_id=$(docker inspect lmc-api-staging-api-1 --format '{{.Image}}')
test "$old_id" = "$(docker image inspect "$prior" --format '{{.Id}}')"
"${base[@]}" -f "$work/transaction/candidate.yaml" pull api
new_id=$(docker image inspect "$image" --format '{{.Id}}')
test -n "$new_id"

# Persist a recovery record before replacing the container.
printf '%s\n' "$prior" > "$work/transaction/previous.ref"
printf '%s\n' "$image" > "$work/transaction/candidate.ref"
printf '%s\n' "$old_id" > "$work/transaction/previous.id"
mv -T "$work/transaction" "$journal"
trap rollback HUP INT TERM
"${base[@]}" -f "$journal/candidate.yaml" up -d --no-deps --force-recreate --no-build --pull never api || rollback
healthy "$new_id" || rollback

# Once healthy, finish the small commit window without interruptible traps.
# If killed here, the journal is still present or the commit is complete.
trap '' HUP INT TERM
cp "$journal/candidate.yaml" "$work/current.yaml" || rollback
mv -T "$work/current.yaml" compose.image.yaml || rollback
clear_journal || rollback
trap - HUP INT TERM
printf '%s\n' "$image"
