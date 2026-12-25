# Livraison staging (première étape)

Le trunk provisoire reste update-project ; après neutralisation du legacy OVH il
deviendra main. Une PR exécute la CI seule. Un push sur le trunk construit,
teste, publie, puis livre le digest exact en staging **uniquement si activé**.
Aucun déploiement production dans cette PR.

## Activation (à faire avec Louis sur le VPS)

1. Vérifier la pile existante lmc-api-staging et son compose.image.yaml.
   Stage DB lmc_staging, volumes séparés, smtp Mailpit et port 3334 loopback.
   Réserver compose.image.yaml exclusivement à build: !reset null et image: digest.
   Garder toutes les autres options dans compose.staging.yaml ou staging.env :
   les deux configurations résolues doivent être identiques hors image.
   Exécuter le script manuellement sur un digest déjà publié avant de brancher CI.
   Le script ne migre pas le schéma de prod, ne supprime aucun volume.
2. Installer le bundle revu (`ops/deploy-staging.sh` et `ops/lib/`) dans un
   répertoire versionné root-owned : voir [installation du bundle](production-release.md#bundle-de-déploiement).
   Conserver `/usr/local/bin/lmc-deploy-staging` comme point d’entrée fixe
   (lien symbolique root-owned, exécuté en tant que debian). Le script autonome
   déjà installé reste compatible ; aucune réinstallation automatique.
   Ne pas modifier le script depuis le runner. Créer une nouvelle clé SSH
   dédiée et restrictive, distincte de toutes les clés personnelles. Ajouter
   la clé publique à authorized_keys de debian avec options
   from="100.64.0.0/10",restrict,command="/usr/local/bin/lmc-deploy-staging".
   Tester que la clé refuse une commande arbitraire et que l'accès SSH
   interactif habituel reste intact. Ne pas désactiver la vérification d'hôte.
   Récupérer la clé d'hôte depuis la session SSH déjà approuvée, pas depuis
   un ssh-keyscan non authentifié.
3. Configurer une identité fédérée [Tailscale GitHub OIDC](https://tailscale.com/docs/integrations/github/github-action),
   restreinte à ce dépôt et à l'environnement staging. Créer tag:lmc-ci et
   limiter son accès exclusivement au port SSH du VPS. Ne pas ouvrir de
   port public, ne pas utiliser de runner GitHub auto-hébergé sur le VPS.
   Protéger la branche trunk et les modifications aux workflows.
4. Secrets repo : LMC_STAGING_SSH_KEY (clé privée dédiée),
   LMC_STAGING_KNOWN_HOSTS (clé d'hôte vérifiée).
   Variables repo : LMC_STAGING_HOST (IPv4 Tailscale), LMC_TS_CLIENT_ID,
   LMC_TS_AUDIENCE, LMC_TRUNK_BRANCH (update-project puis main).
   Environnement GitHub staging : restreindre les branches autorisées.
   LMC_STAGING_ENABLED reste absent/false jusqu'au test manuel réussi ;
   ensuite seulement, true active le job automatique après publication.
   Aucun secret de base, Brevo, JWT ou production dans GitHub.
5. Contrôler le job et son digest, vérifier les parcours de preview front.
   En cas de retour arrière le script réinstalle l'image précédente avec
   les volumes existants et l'ancien override. Une interruption brutale laisse
   un journal .deploy-recovery : la prochaine invocation restaure la version
   précédente avant toute nouvelle livraison. Si la récupération échoue,
   conserver le journal et diagnostiquer (ne pas le supprimer). Le rollback
   du schéma/données n'est pas assuré.
   Toute migration destructive est un autre chantier. Un rerun d’un ancien
   push ne doit pas redéployer staging : le job re-vérifie le SHA actuel du
   trunk immédiatement avant la connexion SSH. Pour tester une ancienne image,
   utiliser explicitement le script VPS, pas un rerun CI.

## Étape suivante

Bouton Release to production avec environnement production protégé, identité
distincte, preuve de promotion du digest validé en staging, sauvegarde vérifiée
et rollback. Ne pas l'activer tant que le déploiement staging, la restauration
et le contrôle d'accès n'ont pas été validés. Preview Netlify pointe vers HTTPS
staging privé ; production conserve son URL actuelle.

Voir [la proposition de release production](production-release.md) (désactivée par défaut).
