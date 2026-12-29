#!/usr/bin/env bash
# Shared transaction helpers. Entry points own environment-specific locks and checks.
# Required: target, base (Compose command array), container, health_urls, image, journal.

begin_deployment() {
  work=$(mktemp -d "$PWD/.deploy.XXXXXXXX")
  trap 'rm -rf "$work"' EXIT
  if [[ -d "$journal" ]]; then
    echo "Recovering interrupted $target deployment" >&2
    restore_previous || { echo 'Recovery failed; journal retained' >&2; exit 1; }
    trap - HUP INT TERM
  fi
}

validate() {
  "${base[@]}" -f "$1" config --format json |
    python3 -I "$script_dir/lib/validate-compose.py" "$target" "$2" > "$3"
}

same_settings() {
  cmp -s "$1" "$2" || { echo "Image override changes $target settings; reconcile configuration first" >&2; return 1; }
}

check_courses() {
  curl -fsS --max-time 5 "$1" -o "$work/courses.json" &&
    python3 -I -c 'import json,sys; v=json.load(open(sys.argv[1])); assert v["code"]==200 and isinstance(v["data"],list)' "$work/courses.json"
}

healthy() {
  local expected="$1" attempt url ok
  for attempt in $(seq 1 30); do
    if [[ "$(docker inspect "$container" --format '{{.Image}}' 2>/dev/null)" == "$expected" ]]; then
      ok=true
      for url in "${health_urls[@]}"; do check_courses "$url" || { ok=false; break; }; done
      [[ "$ok" == true ]] && return 0
    fi
    sleep 2
  done
  return 1
}

recreate_api() {
  "${base[@]}" -f "$1" up -d --no-deps --force-recreate --no-build --pull never api
}

clear_journal() {
  # Atomic rename on the same filesystem, not a partially deleted journal.
  local resolved
  resolved=$(mktemp -d "$work/resolved.XXXXXXXX") || return 1
  mv -T "$journal" "$resolved/journal"
}

restore_previous() {
  # A hard kill cannot be trapped; the journal survives for the next invocation.
  trap '' HUP INT TERM
  local prior candidate old_id
  prior=$(cat "$journal/previous.ref") || return 1
  candidate=$(cat "$journal/candidate.ref") || return 1
  old_id=$(cat "$journal/previous.id") || return 1
  if ! cmp -s compose.image.yaml "$journal/previous.yaml" &&
     ! cmp -s compose.image.yaml "$journal/candidate.yaml"; then
    echo "$target override changed outside deployment; manual reconciliation required" >&2
    return 1
  fi
  validate "$journal/previous.yaml" "$prior" "$work/recovery-old.sha256" || return 1
  validate "$journal/candidate.yaml" "$candidate" "$work/recovery-new.sha256" || return 1
  same_settings "$work/recovery-old.sha256" "$work/recovery-new.sha256" || return 1
  test "$old_id" = "$(docker image inspect "$prior" --format '{{.Id}}')" || return 1
  if [[ "$(docker inspect "$container" --format '{{.Image}}' 2>/dev/null || true)" != "$old_id" ]] || ! healthy "$old_id"; then
    recreate_api "$journal/previous.yaml" || return 1
  fi
  healthy "$old_id" || return 1
  cp "$journal/previous.yaml" "$work/restore.yaml" || return 1
  mv -T "$work/restore.yaml" compose.image.yaml || return 1
  clear_journal || return 1
  echo "Previous $target image and override restored" >&2
}

rollback() {
  trap '' HUP INT TERM
  echo "$target deployment failed; restoring previous image" >&2
  restore_previous || echo 'Rollback failed; recovery journal retained for the next deployment' >&2
  exit 1
}

prepare_candidate() {
  # prior is supplied by the entry point; old_id is the actual running image.
  mkdir "$work/transaction"
  cp compose.image.yaml "$work/transaction/previous.yaml"
  printf 'services:\n  api:\n    build: !reset null\n    image: %s\n' "$image" > "$work/transaction/candidate.yaml"
  validate "$work/transaction/previous.yaml" "$prior" "$work/previous.sha256"
  validate "$work/transaction/candidate.yaml" "$image" "$work/candidate.sha256"
  same_settings "$work/previous.sha256" "$work/candidate.sha256"
  old_id=$(docker inspect "$container" --format '{{.Image}}')
  test "$old_id" = "$(docker image inspect "$prior" --format '{{.Id}}')"
}

promote_candidate() {
  # Persist recovery metadata before replacing the container.
  printf '%s\n' "$prior" > "$work/transaction/previous.ref"
  printf '%s\n' "$image" > "$work/transaction/candidate.ref"
  printf '%s\n' "$old_id" > "$work/transaction/previous.id"
  mv -T "$work/transaction" "$journal"
  trap rollback HUP INT TERM
  recreate_api "$journal/candidate.yaml" || rollback
  healthy "$new_id" || rollback
  # Commit the validated override atomically; until then the journal is recoverable.
  trap '' HUP INT TERM
  cp "$journal/candidate.yaml" "$work/current.yaml" || rollback
  mv -T "$work/current.yaml" compose.image.yaml || rollback
  clear_journal || rollback
  trap - HUP INT TERM
  printf '%s\n' "$image"
}
