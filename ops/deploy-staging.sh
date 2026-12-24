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
trap 'rm -rf "$work"' EXIT
cp compose.image.yaml "$work/previous.yaml"
cat > "$work/candidate.yaml" <<YAML
services:
  api:
    build: !reset null
    image: $image
YAML

# Fail closed on any mismatch with the isolated stack. Never print environment values.
validate() {
  "${base[@]}" -f "$1" config --format json | python3 -c '
import json,sys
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
' "$2"
}

prior=$(docker inspect lmc-api-staging-api-1 --format '{{.Config.Image}}')
validate "$work/previous.yaml" "$prior"
validate "$work/candidate.yaml" "$image"
old_id=$(docker inspect lmc-api-staging-api-1 --format '{{.Image}}')
test "$old_id" = "$(docker image inspect "$prior" --format '{{.Id}}')"
"${base[@]}" -f "$work/candidate.yaml" pull api
new_id=$(docker image inspect "$image" --format '{{.Id}}')
test -n "$new_id"

healthy() {
  local expected="$1"
  for attempt in $(seq 1 30); do
    if [[ "$(docker inspect lmc-api-staging-api-1 --format '{{.Image}}' 2>/dev/null)" == "$expected" ]] &&
      curl -fsS --max-time 5 http://127.0.0.1:3334/api/courses -o "$work/courses.json" &&
      python3 -c 'import json,sys; v=json.load(open(sys.argv[1])); assert v["code"]==200 and isinstance(v["data"],list)' "$work/courses.json"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

rollback() {
  trap - HUP INT TERM
  echo 'Staging deployment failed; restoring previous image' >&2
  if "${base[@]}" -f "$work/previous.yaml" up -d --no-deps --force-recreate --no-build --pull never api && healthy "$old_id"; then
    echo 'Previous staging image restored' >&2
  else
    echo 'Rollback failed; inspect staging logs manually' >&2
  fi
  exit 1
}

trap rollback HUP INT TERM
"${base[@]}" -f "$work/candidate.yaml" up -d --no-deps --force-recreate --no-build --pull never api || rollback
healthy "$new_id" || rollback
## Persist the override only once the real API has answered successfully.
cp "$work/candidate.yaml" "$work/current.yaml" || rollback
mv "$work/current.yaml" compose.image.yaml || rollback
trap - HUP INT TERM
printf '%s\n' "$image"
