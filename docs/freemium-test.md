# Freemium — sandbox technique, pas une mise en production

## Hypothèses réversibles

- Un compte actif, 3 premières semaines gratuites, catalogue visible.
- Un pass individuel de 12 mois glissants, paiement unique de 50 €, sans reconduction automatique. Tous ces paramètres sont configurables côté API.
- Les administrateurs et le champ administratif historique `subscribed` conservent leur droit manuel. Les nouveaux paiements utilisent une table d'achats dédiée et une date d'expiration; ils ne modifient pas ce booléen.
- Le serveur vérifie les droits à chaque lecture PDF, téléchargement PDF ou ZIP. Une URL directe ne suffit pas. Le catalogue reste public; les fichiers déjà téléchargés ne sont pas révocables.
- Le bouton de retour Stripe ne déclenche aucun droit. Seul un événement signé, payé, test, correspondant à une session locale et au juste montant peut activer le pass. Sessions ouvertes réutilisées, webhook idempotent.
- Les états « payé » et « pass expiré » sont séparés. Pas de renouvellement automatique, pas de réconciliation de remboursements en V1 test.

## Tester en local (Mac) ou staging isolé

Ne pas réutiliser les secrets, utilisateurs ni volumes de production. Une nouvelle base locale/staging doit disposer de la table `access_purchases` (synchronize=true seulement dans cet environnement jetable; une migration additive et un test de restauration seront nécessaires avant toute mise en service réelle).

1. Créer une sandbox Stripe et récupérer une clé serveur `sk_test_…`. Aucun paiement réel. Ne jamais coller les clés dans Git, le chat ou le frontend.
2. Installer Stripe CLI et faire `stripe listen --forward-to localhost:3333/api/access/webhook`. En staging en tunnel, utiliser le port local forwardé (par exemple 3334). Récupérer le secret de signature `whsec_…` de cette écoute. Laisser la CLI ouverte.
3. Dans un fichier env **de test uniquement** (hors Git), renseigner :
   ```dotenv
   FREEMIUM_MODE=test
   FREEMIUM_FREE_LESSONS=3
   FREEMIUM_PRICE_CENTS=5000
   FREEMIUM_ACCESS_MONTHS=12
   STRIPE_SECRET_KEY=sk_test_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   ```
   Le conteneur doit avoir `PRODUCTION=false`. Le serveur refuse explicitement le mode test avec une clé live ou `PRODUCTION=true`. `FREEMIUM_MODE=off` par défaut préserve les accès existants et désactive les routes de paiement; aucune clé requise.
4. Reconstruire/recréer uniquement la pile de test avec ses volumes distincts, démarrer Angular sur la branche compagnon et le bon endpoint local. Si besoin utiliser un projet Docker Compose séparé et vérifier les ports avant le lancement.
5. Avec un compte de test actif, ouvrir les semaines 1–3, constater semaine 4 verrouillée, cliquer sur « Débloquer la méthode ». Sur Checkout sandbox utiliser la carte de test officielle Stripe 4242 4242 4242 4242, expiration future, CVC quelconque. Aucun vrai numéro bancaire.
6. Revenir au tableau de bord; attendre la confirmation du webhook puis actualiser l'accès. Tester l'accès direct à un PDF/ZIP payant. Répéter une livraison de webhook ne doit pas prolonger le pass.

## Tests automatisés

- `npm run build && node --test test/freemium.unit.cjs` : dates, garde-fous production/live, session créée avec prix uniquement serveur et réutilisée; le SDK est simulé.
- GitHub Actions `Freemium sandbox tests` : pile MySQL et API jetable, vérifie les accès HTTP, paiement simulé par un événement signé, idempotence, expiration, compte administrateur et droit manuel. Ne contacte pas Stripe. Le véritable Checkout sandbox reste à valider avec les clés de Lou.
- Le workflow existant conserve ses tests Docker et le comportement par défaut désactivé.

## Questions produit à trancher avec Claire

- 50 € prix TTC final ? 12 mois glissants ou année scolaire ? Renouvellement manuel ou automatique ?
- Licence par enseignant, classe, école ou plusieurs enseignants ? Quid des factures d'établissement, achat par chèque/virement et accès administratifs manuels existants ?
- Remboursements (total/partiel, rétractation, droit d'usage des PDF téléchargés), traitement des litiges et accès après expiration.
- Les métadonnées du catalogue (sons, graphèmes, mots) restent visibles ? Les trois leçons gratuites incluent toutes leurs ressources ?
- Identité juridique de l'encaisseur, CGV, TVA, justificatifs et politique de conservation des achats.
- Rappel avant expiration et possibilité de renouveler avant la fin ? Écran « mon pass », historique des achats, administration et support.
- Empêcher une accumulation de paiements après expiration par rapprochement des paiements; politique des remboursements à implémenter avant le vrai lancement. Aucune configuration Stripe live, migration prod, modification de prix réel ni déploiement dans cette PR.

Sources : [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment), [Stripe webhook signatures](https://docs.stripe.com/webhooks/signature), [Stripe testing](https://docs.stripe.com/testing).
