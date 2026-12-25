#!/usr/bin/env bash
# Install as a trusted, root-owned executable after recovery drill. Only production is supported.
set -Eeuo pipefail
umask 077

# Restrict the dedicated CI key to an immutable digest and source revision.
if [[ -v SSH_ORIGINAL_COMMAND ]]; then
  [[ "$SSH_ORIGINAL_COMMAND" =~ ^release\ (ghcr\.io/louiiuol/lmc-api@sha256:[0-9a-f]{64})\ ([0-9a-f]{40})$ ]] || {
    echo 'Only a production release by digest and revision is allowed' >&2; exit 2;
  }
  image="${BASH_REMATCH[1]}"; revision="${BASH_REMATCH[2]}"
else
  [[ $# == 2 ]] || { echo 'Usage: deploy-production.sh IMAGE@DIGEST REVISION' >&2; exit 2; }
  image="$1"; revision="$2"
fi
[[ "$image" =~ ^ghcr\.io/louiiuol/lmc-api@sha256:[0-9a-f]{64}$ && "$revision" =~ ^[0-9a-f]{40}$ ]] || exit 2
# Operator creates this marker only after restoring the production backup in isolation.
test "$(cat "$HOME/.config/lmc/production-release.ready")" = 'restore-tested'
cd "$HOME/lmc-api"
base=(docker compose -p lmc-api --env-file "$HOME/.config/lmc/production.env" -f compose.prod.yaml)
test -f compose.image.yaml
exec 9>.release.lock
flock -w 120 9
# Prevent staging from changing between proof and promotion.
exec 8>"$HOME/lmc-api-staging/.deploy.lock"
flock -w 120 8
# Same lock used by the nightly backup; do not hold it while invoking that script.
backup_dir="$HOME/lmc-backups"
exec 7>"$backup_dir/.backup.lock"
flock -w 120 7
work=$(mktemp -d "$PWD/.deploy.XXXXXXXX")
journal="$PWD/.release-recovery"
trap 'rm -rf "$work"' EXIT

# Compare ALL settings except api.image using a fingerprint; do not save secrets.
# Fail closed on any mismatch with the production stack.
validate() {
  "${base[@]}" -f "$1" config --format json | python3 -I -c '
import hashlib,json,sys
c=json.load(sys.stdin); a=c["services"]["api"]; e=a["environment"]
assert c["name"]=="lmc-api"
assert a.get("build") is None
assert str(e["PRODUCTION"]).lower()=="true"
assert str(e["DATABASE_SYNC"]).lower()=="false"
assert e["DATABASE_HOST"]=="mysql" and e["DATABASE_NAME"]=="lmc"
assert e["MAIL_PROVIDER"]=="brevo" and e.get("BREVO_API_KEY")
assert e["API_HOST_FULL"]=="https://lmc.louiiuol.dev"
assert e["WEB_UI_URL"]=="https://www.methode-claire.fr/#/"
assert {k:v["name"] for k,v in c["volumes"].items()}=={"mysql-data":"lmc-api_mysql-data","uploads":"lmc-api_uploads"}
assert len(a["ports"])==1
p=a["ports"][0]
assert p["host_ip"]=="127.0.0.1" and str(p["published"])=="3333" and p["target"]==3333
assert sys.argv[1]==a["image"]
del a["image"]
print(hashlib.sha256(json.dumps(c,sort_keys=True).encode()).hexdigest())
' "$2" > "$3"
}

same_settings() {
  if ! cmp -s "$1" "$2"; then
    echo 'Image override changes production settings; reconcile configuration before release' >&2
    return 1
  fi
}

healthy() {
  local expected="$1"
  for attempt in $(seq 1 30); do
    if [[ "$(docker inspect lmc-api-api-1 --format '{{.Image}}' 2>/dev/null)" == "$expected" ]] &&
      curl -fsS --max-time 5 http://127.0.0.1:3333/api/courses -o "$work/courses.json" &&
      python3 -I -c 'import json,sys; v=json.load(open(sys.argv[1])); assert v["code"]==200 and isinstance(v["data"],list)' "$work/courses.json" &&
      curl -fsS --max-time 5 https://lmc.louiiuol.dev/api/courses -o "$work/public.json" &&
      python3 -I -c 'import json,sys; v=json.load(open(sys.argv[1])); assert v["code"]==200 and isinstance(v["data"],list)' "$work/public.json"; then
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
    echo 'Production override changed outside deployment; manual reconciliation required' >&2
    return 1
  fi
  validate "$journal/previous.yaml" "$prior" "$work/recovery-old.sha256" || return 1
  validate "$journal/candidate.yaml" "$candidate" "$work/recovery-new.sha256" || return 1
  same_settings "$work/recovery-old.sha256" "$work/recovery-new.sha256" || return 1
  test "$old_id" = "$(docker image inspect "$prior" --format '{{.Id}}')" || return 1
  if [[ "$(docker inspect lmc-api-api-1 --format '{{.Image}}' 2>/dev/null || true)" != "$old_id" ]]; then
    "${base[@]}" -f "$journal/previous.yaml" up -d --no-deps --force-recreate --no-build --pull never api || return 1
  elif ! healthy "$old_id"; then
    "${base[@]}" -f "$journal/previous.yaml" up -d --no-deps --force-recreate --no-build --pull never api || return 1
  fi
  healthy "$old_id" || return 1
  cp "$journal/previous.yaml" "$work/restore.yaml" || return 1
  mv -T "$work/restore.yaml" compose.image.yaml || return 1
  clear_journal || return 1
  echo 'Previous production image and override restored' >&2
}

rollback() {
  trap '' HUP INT TERM
  echo 'Production deployment failed; restoring previous image' >&2
  if ! restore_previous; then
    echo 'Rollback failed; recovery journal retained for the next deployment' >&2
  fi
  exit 1
}

# Repair a previous interrupted transaction before doing anything new.
if [[ -d "$journal" ]]; then
  echo 'Recovering interrupted production deployment' >&2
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
# Prior override may use a retained local rollback tag on the first release.
prior=$(sed -n 's/^    image: \(.*\)$/\1/p' "$work/transaction/previous.yaml")
[[ "$prior" =~ ^ghcr\.io/louiiuol/lmc-api@sha256:[0-9a-f]{64}$ || "$prior" =~ ^lmc-api-rollback:sha-[0-9a-f]{64}$ ]] || exit 2
validate "$work/transaction/previous.yaml" "$prior" "$work/previous.sha256"
validate "$work/transaction/candidate.yaml" "$image" "$work/candidate.sha256"
same_settings "$work/previous.sha256" "$work/candidate.sha256"
old_id=$(docker inspect lmc-api-api-1 --format '{{.Image}}')
test "$old_id" = "$(docker image inspect "$prior" --format '{{.Id}}')"
healthy "$old_id"
# Refuse any accidental production settings drift between the running container
# and the compose/env files used to recreate it. Secrets stay in process memory.
"${base[@]}" -f "$work/transaction/previous.yaml" config --format json | python3 -I -c '
import json,subprocess,sys
api=json.load(sys.stdin)["services"]["api"]
current=json.loads(subprocess.check_output(["docker","inspect","lmc-api-api-1"]))[0]
env=dict(entry.split("=",1) for entry in current["Config"]["Env"])
assert all(env.get(k)==str(v) for k,v in api["environment"].items()), "Production environment drift"
assert any(m.get("Name")=="lmc-api_uploads" and m["Destination"]=="/home/node/app/uploads" for m in current["Mounts"]), "Production uploads mount mismatch"
'

# Proof is the *running* staging container, not just a GitHub tag or a YAML file.
test ! -e "$HOME/lmc-api-staging/.deploy-recovery"
test "$(docker inspect lmc-api-staging-api-1 --format '{{.Config.Image}}')" = "$image"
new_id=$(docker image inspect "$image" --format '{{.Id}}')
test "$(docker inspect lmc-api-staging-api-1 --format '{{.Image}}')" = "$new_id"
test "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$revision"
curl -fsS --max-time 5 http://127.0.0.1:3334/api/courses -o "$work/stage.json"
python3 -I -c 'import json,sys; v=json.load(open(sys.argv[1])); assert v["code"]==200 and isinstance(v["data"],list)' "$work/stage.json"

# Already promoted: a rerun to publish failed release metadata must not restart prod.
if [[ "$old_id" == "$new_id" && "$prior" == "$image" ]]; then
  printf '%s\n' "$image"
  exit 0
fi

# Take a fresh backup using the existing tested script; then re-acquire its lock.
# Neither the decrypt key nor database secrets leave the VPS.
flock -u 7
touch "$work/before-backup"
"$HOME/bin/lmc-backup"
flock -w 120 7
archive=$(find "$backup_dir" -maxdepth 1 -type f -name 'lmc-*.tar.gz.age' -newer "$work/before-backup" -size +0c -print -quit)
test -n "$archive"
healthy "$old_id"
# Retain a named image reference for safe recovery. No pull or rebuild is needed:
# the candidate is already present on this very VPS, verified by staging above.
rollback_tag="lmc-api-rollback:sha-${old_id#sha256:}"
docker image tag "$old_id" "$rollback_tag"
test "$(docker image inspect "$rollback_tag" --format '{{.Id}}')" = "$old_id"
printf 'Fresh encrypted backup: %s\n' "$(basename "$archive")"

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
