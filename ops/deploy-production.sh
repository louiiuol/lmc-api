#!/usr/bin/env bash
# Install with lib/ as a trusted, root-owned bundle after the recovery drill.
set -Eeuo pipefail
umask 077
script_dir=$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")
source "$script_dir/lib/deployment.sh"

# The forced production key accepts only a digest and source revision.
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
test "$(cat "$HOME/.config/lmc/production-release.ready")" = 'restore-tested'

cd "$HOME/lmc-api"
target=production
base=(docker compose -p lmc-api --env-file "$HOME/.config/lmc/production.env" -f compose.prod.yaml)
container=lmc-api-api-1
health_urls=(http://127.0.0.1:3333/api/courses https://lmc.louiiuol.dev/api/courses)
journal="$PWD/.release-recovery"
backup_dir="$HOME/lmc-backups"
test -f compose.image.yaml
# Hold the release and staging locks through the entire promotion.
exec 9>.release.lock
flock -w 120 9
exec 8>"$HOME/lmc-api-staging/.deploy.lock"
flock -w 120 8
exec 7>"$backup_dir/.backup.lock"
flock -w 120 7

verify_staging() {
  test ! -e "$HOME/lmc-api-staging/.deploy-recovery"
  test "$(docker inspect lmc-api-staging-api-1 --format '{{.Config.Image}}')" = "$image"
  new_id=$(docker image inspect "$image" --format '{{.Id}}')
  test "$(docker inspect lmc-api-staging-api-1 --format '{{.Image}}')" = "$new_id"
  test "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$revision"
  check_courses http://127.0.0.1:3334/api/courses
}

backup_production() {
  # The backup script owns the same lock, so release it temporarily.
  flock -u 7
  touch "$work/before-backup"
  "$HOME/bin/lmc-backup"
  flock -w 120 7
  local archive
  archive=$(find "$backup_dir" -maxdepth 1 -type f -name 'lmc-*.tar.gz.age' -newer "$work/before-backup" -size +0c -print -quit)
  test -n "$archive"
  healthy "$old_id"
  printf 'Fresh encrypted backup: %s\n' "$(basename "$archive")"
}

begin_deployment
prior=$(sed -n 's/^    image: \(.*\)$/\1/p' compose.image.yaml)
[[ "$prior" =~ ^ghcr\.io/louiiuol/lmc-api@sha256:[0-9a-f]{64}$ || "$prior" =~ ^lmc-api-rollback:sha-[0-9a-f]{64}$ ]] || exit 2
prepare_candidate
healthy "$old_id"
"${base[@]}" -f "$work/transaction/previous.yaml" config --format json |
  python3 -I "$script_dir/lib/validate-compose.py" runtime
verify_staging

# A rerun after metadata failure should not redeploy the same image.
if [[ "$old_id" == "$new_id" && "$prior" == "$image" ]]; then
  printf '%s\n' "$image"
  exit 0
fi
backup_production
rollback_tag="lmc-api-rollback:sha-${old_id#sha256:}"
docker image tag "$old_id" "$rollback_tag"
test "$(docker image inspect "$rollback_tag" --format '{{.Id}}')" = "$old_id"
promote_candidate
