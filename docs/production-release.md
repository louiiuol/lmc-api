# Script de promotion production (non activé)

Cette deuxième étape ajoute le script VPS, pas encore le workflow GitHub.
Ne pas installer ni activer en production avant la répétition isolée.

## Séquence

1. Vérifier la référence immuable et la révision de l'image déjà validée en staging.
2. Prendre les verrous et contrôler les deux environnements.
3. Exiger une nouvelle sauvegarde chiffrée, puis conserver l'ancienne image.
4. Recréer uniquement le conteneur API ; vérifier la santé locale et publique.
5. Si la vérification échoue, restaurer l'image et l'override précédents.
   Le journal permet la récupération après une interruption brutale.

La base, les volumes, les secrets et la configuration hors image restent inchangés.
Toute migration de schéma est hors périmètre.

## Vérification

Les tests simulent Docker, curl et le backup. Ils ne constituent pas une
répétition réelle sur le VPS. Avant activation : restauration isolée,
répétition complète sur pile jetable, vérification des droits et du rollback.
Le bouton GitHub et son identité dédiée seront traités dans la troisième PR.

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
