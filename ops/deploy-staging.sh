#!/usr/bin/env bash
# Install with lib/ as a trusted, root-owned bundle. Staging only.
set -Eeuo pipefail
umask 077
script_dir=$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")
source "$script_dir/lib/deployment.sh"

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
target=staging
base=(docker compose -p lmc-api-staging --env-file "$HOME/.config/lmc/staging.env" -f compose.prod.yaml -f compose.staging.yaml)
container=lmc-api-staging-api-1
health_urls=(http://127.0.0.1:3334/api/courses)
journal="$PWD/.deploy-recovery"
test -f compose.image.yaml
exec 9>.deploy.lock
flock -w 120 9

begin_deployment
prior=$(docker inspect "$container" --format '{{.Config.Image}}')
prepare_candidate
"${base[@]}" -f "$work/transaction/candidate.yaml" pull api
new_id=$(docker image inspect "$image" --format '{{.Id}}')
test -n "$new_id"
promote_candidate
