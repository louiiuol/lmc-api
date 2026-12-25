# API release to production (disabled until explicitly installed and enabled)

The API and frontend have independent pipelines. This workflow promotes the exact
API image currently running in staging. Frontend publication is a separate step
and must wait for API compatibility; Netlify needs a production-configured build,
not the staging bundle. No production publication occurs on push or merge.

## Prerequisites (not performed by this PR)

- Before changing `main`, neutralize the legacy OVH rsync workflow safely (do not
  disable the shared `deploy.yml` workflow globally). Review the wide migration
  PR #42, switch both trunk variable and staging environment branch restriction to
  main in a planned transition, then verify the push + staging deployment there.
  GitHub only offers workflow_dispatch once the workflow is on the default branch.
- Restore a recent encrypted production backup in an isolated stack on the Mac;
  verify SQL, uploads, rights and application. Confirm automatic copies offsite.
  Review compatibility of **each** release with existing schema and rollback; this
  workflow never runs migrations or enables DATABASE_SYNC. If a change requires
  migration, stop and design a separate explicit migration/rollback procedure.
- On the VPS verify production Compose config matches the running container. The
  only image override is `~/lmc-api/compose.image.yaml`, with no other settings.
  For the first release, retain the current local image under a stable tag:

  ```bash
  cd ~/lmc-api
  old_id=$(docker inspect lmc-api-api-1 --format '{{.Image}}')
  rollback_tag="lmc-api-rollback:sha-${old_id#sha256:}"
  docker image tag "$old_id" "$rollback_tag"
  umask 077
  # Only create this file once, never overwrite a configured override.
  (set -o noclobber; printf 'services:\n  api:\n    build: !reset null\n    image: %s\n' "$rollback_tag" > compose.image.yaml)
  docker compose -p lmc-api --env-file ~/.config/lmc/production.env -f compose.prod.yaml -f compose.image.yaml config --quiet
  ```

  These commands do not restart the API. Review the resolved config privately;
  do not print secret-containing configs in shared logs. Preserve the existing
  volumes and all env settings. Never run `down -v` or prune retained images.
  The existing backup script uses `~/lmc-backups/.backup.lock`; the new release
  script coordinates with that lock and the staging lock. Run daytime away from
  03:00 UTC. Do not manually recreate containers during release.
- Install the reviewed production entry point **with its shared library** in a
  trusted versioned directory, as described below; keep the forced command
  `/usr/local/bin/lmc-deploy-production`. Test the negative forced
  command before enabling any release. Separate Tailscale federated identity
  restricted to `repo:louiiuol/lmc-api:environment:production` and tag:lmc-release,
  restricted to VPS port 22, and a distinct SSH key with forced command
  `from="100.64.0.0/10",restrict,command="/usr/local/bin/lmc-deploy-production"`.
  Never reuse staging or personal SSH keys. Trust host key verified from existing
  trusted session. GitHub environment `production` restricted to main with manual
  protection/review rules where available. There must be no direct deployment
  credential available to pull requests. Protect workflow files and main.
- Create environment vars `LMC_PRODUCTION_HOST`, `LMC_PRODUCTION_TS_CLIENT_ID`,
  `LMC_PRODUCTION_TS_AUDIENCE`, secrets `LMC_PRODUCTION_SSH_KEY` and
  `LMC_PRODUCTION_KNOWN_HOSTS`. Set repository `LMC_PRODUCTION_ENABLED=true` only
  after all checks and explicit go-ahead. Also create private local marker
  `~/.config/lmc/production-release.ready` with exact content `restore-tested`
  **only after the restoration drill and configuration review**. Remove the
  marker or disable the variable to disarm future releases. The marker is an
  operator readiness gate, not a privilege boundary. No secrets in Git.

## Release

On main, select Actions → Release to production → Run workflow. Supply vX.Y.Z,
confirm current staging review, backup restoration and schema rollback safety.
Preflight requires a successful staging job of the exact main push, validates
OCI revision and extracts the registry digest from the published SHA tag. The
VPS independently verifies the same running staging digest and health, locks
staging against another deploy, verifies current production environment, creates
a fresh encrypted archive using the existing script, and restarts only production
API using the already present image. Local and public health checks must succeed.
No database/volume operations except the existing backup. Review interruption
with Claire beforehand. The previous image is retained for rollback. Failed
health restores the previous image and override; interrupted transaction journal
is recovered on next invocation. Never delete `.release-recovery` to bypass a
failure. If release metadata publication fails after a successful deployment,
inspect the actual running image and rerun the metadata step; do not blindly
redeploy an old commit. GitHub Release is written after successful API deployment,
not proof that the frontend has been published.

## First installation and tests

CI exercises the script against fake Docker and curl, not a real production VPS.
Run a disposable rehearsal of the entire release, including forced SSH command,
backup failure, rollback and health checks, before enabling production.

## Bundle de déploiement

Les scripts `ops/deploy-staging.sh` et `ops/deploy-production.sh` décrivent
chacun les étapes spécifiques à leur environnement. `ops/lib/deployment.sh`
contient la transaction commune (validation, healthcheck, journal, rollback) ;
`ops/lib/validate-compose.py` vérifie les contraintes Compose et calcule une
empreinte hors image, sans afficher ni enregistrer les secrets.

Après revue et répétition isolée, installer une version complète du bundle,
plutôt que copier un seul script. Depuis le checkout local **revu** sur le VPS :

```bash
revision=$(git rev-parse HEAD)
bundle="/usr/local/lib/lmc-deploy/$revision"
sudo install -d -o root -g root -m 0755 "$bundle/lib"
sudo install -o root -g root -m 0755 ops/deploy-staging.sh ops/deploy-production.sh "$bundle/"
sudo install -o root -g root -m 0644 ops/lib/deployment.sh ops/lib/validate-compose.py "$bundle/lib/"
```

Les liens `/usr/local/bin/lmc-deploy-staging` et
`/usr/local/bin/lmc-deploy-production` doivent pointer vers les scripts de
ce bundle. Les scripts résolvent le chemin réel du lien symbolique pour trouver
leurs helpers dans le même répertoire. Ne pas pointer vers un checkout modifiable
par `debian` ou GitHub Actions. Conserver la version autonome staging actuelle
jusqu’à son test isolé et à une bascule explicite (pas de changement de clé ni de
commande forcée). L’installation production est distincte, désactivée tant que
ses garde-fous ne sont pas tous validés. Garder la version précédente du bundle
pour un retour arrière du script lui-même.
