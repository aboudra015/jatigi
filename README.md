# Jatigi — CRM pour banques et assurances de l'UEMOA

> « Chaque client est un hôte. »

Jatigi est un CRM qui se branche sur le SIB existant d'une banque, d'un assureur ou d'un SFD, sans le remplacer.
Pays pilote : Mali. Institution pilote visée : BOA-Mali (SIB Amplitude).

Ce dépôt contient les **sprints 0 à 8** : le MVP de la feuille de route, les modules V2 crédit, recouvrement, campagnes (avec envoi direct), assurance et bancassurance, et le tableau de pilotage : socle technique, modèle client, connecteur
fichier, interface web (clients, fiche 360°, imports SIB), revues KYC/LBC-FT, réclamations, portefeuille et ventes.

**Stack (version 0.9.0)** : API en C# / ASP.NET Core sur .NET 10 (LTS) avec Npgsql, PostgreSQL 16 et sa Row Level
Security, Keycloak, interface React + Vite, image Docker unique. L'API a été réécrite depuis NestJS en décembre 2026
à contrat identique (mêmes routes, mêmes réponses, mêmes migrations SQL) ; Redis et BullMQ ont disparu au profit
d'une file d'imports dans PostgreSQL.

## Envoi direct des campagnes (sprint 8)

Une campagne passe par trois étapes : **brouillon**, **prête** (destinataires consentants et messages figés),
puis **envoi** par la passerelle configurée, ou export du fichier pour un autre prestataire.

Choix retenu : **Twilio sur la plateforme de test**, **Orange SMS API en production**. Avec `MESSAGING_PROVIDER=auto`
(défaut), l'API prend la passerelle dont les identifiants sont renseignés (`TWILIO_*` ou `ORANGE_*`), la simulation sinon.

Twilio sur la plateforme de test :
1. Dans l'onglet *Environment* de `jatigi-api-nc5x`, renseigner `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` et
   l'expéditeur : `TWILIO_MESSAGING_SERVICE_SID` (recommandé) ou `TWILIO_SMS_FROM`, et `TWILIO_WHATSAPP_FROM` pour WhatsApp.
2. Déclarer chez Twilio l'adresse « Réponses des clients » affichée sur l'écran Campagnes (numéro WhatsApp ou service
   de messagerie). Les accusés de réception n'ont rien à configurer : l'adresse part avec chaque message.
3. Limites à connaître : un compte d'essai n'envoie qu'aux numéros vérifiés ; le bac à sable WhatsApp n'envoie qu'aux
   numéros qui l'ont rejoint ; vers le Mali, Twilio n'achemine pas les réponses SMS (STOP par WhatsApp ou sur la fiche).

| Passerelle | Canaux | Réponses STOP | Accusés de réception |
|---|---|---|---|
| `simulation` (défaut de la démo) | SMS, WhatsApp | oui (rappel de test) | automatiques ; les numéros finissant par 99 échouent |
| `twilio` | SMS, WhatsApp | WhatsApp (pas de SMS entrants vers le Mali) | oui, rappels signés (X-Twilio-Signature) |
| `orange` (Orange SMS API, dont SMS Mali) | SMS | non : désinscription sur la fiche client | oui (`receiptRequest`, à valider avec le contrat) |

- Boucle d'envoi dans l'API : lots verrouillés (`FOR UPDATE SKIP LOCKED`, pas de doublon entre instances), débit
  `MESSAGING_RATE_PER_SECOND`, plage sans envoi `MESSAGING_QUIET_HOURS` (21 h – 8 h par défaut, heure de Bamako).
- Le consentement est revérifié au moment de l'envoi ; erreurs temporaires (429, 5xx, réseau) réessayées trois fois ;
  un message interrompu par un redémarrage n'est pas renvoyé (risque de doublon), il est marqué en échec.
- Rappels : `POST /api/v1/messaging/<code institution>/status` et `/inbound`, authentifiés par la signature Twilio ou
  par `?token=MESSAGING_WEBHOOK_TOKEN`. Les adresses exactes s'affichent sur l'écran Campagnes (administrateur).
- Réponse STOP, ARRÊT, STOP PUB, DÉSABONNER… : consentement retiré pour tous les clients de ce numéro, messages en
  file annulés, trace dans le journal d'audit et dans `inbound_messages`.
- Une passerelle par déploiement pour l'instant ; les identifiants propres à chaque institution viendront avec
  l'administration des institutions.

## Tableau de pilotage (sprint 7)

Écran **Pilotage** (administrateur et conformité, page d'accueil de ces rôles), pour toute l'institution ou une agence :
- **À traiter** : réclamations hors délai, promesses non tenues, polices à renouveler, primes à encaisser, crédits accordés
  sans assurance emprunteur, demandes de crédit en attente, dossiers KYC à revoir ; chaque ligne mène à la liste concernée.
- **Indicateurs** : clientèle (clients, dépôts, risque, consentement), ventes et crédit (opportunités, gains du mois, taux
  de réussite et d'accord sur 90 jours, délai de décision), assurance (polices, primes annuelles, sinistres ouverts,
  sinistralité simplifiée), qualité de service (réclamations traitées dans le délai).
- **Impayés** par ancienneté et **comparatif des agences** (clients, dépôts, opportunités, crédits accordés dans l'année,
  impayés, polices, réclamations ouvertes).

Les chiffres sont calculés à la demande, sous la RLS : chaque institution ne voit que les siens.

## Assurance et bancassurance (sprint 6)

- **Intermédiaires** (administrateur) : agents généraux, courtiers, guichets bancaires, vente directe, avec taux de commission.
  Pour chacun : polices en vigueur, primes ramenées à l'année et commission estimée.
- **Polices** souscrites depuis la fiche client (auto, santé, habitation, épargne-retraite, voyage…), numéro généré
  `POL-AAAA-NNNNNN` ou repris de l'assureur. Vues : renouvellements à 60 jours (et polices échues), primes à encaisser
  ou impayées, polices en vigueur. Renouvellement, suivi des primes, résiliation motivée (administrateur).
- **Sinistres** : déclaration contrôlée (police en vigueur, date dans la période de garantie), numéro `SIN-AAAA-NNNNNN`,
  instruction, décision motivée et règlement par le nouveau rôle **gestionnaire sinistres** ; chaque étape est historisée
  et les décisions sont journalisées dans l'audit.
- **Bancassurance** : liste des crédits accordés sans assurance emprunteur, et souscription depuis la page du crédit :
  capital assuré = montant prêté, durée = durée du prêt, une seule assurance emprunteur par crédit.

## Recouvrement amiable et campagnes (sprint 5)

- **Impayés** : nouveau jeu de données `arrears` importé du SIB (compte, montant, jours de retard). Le fichier est la liste
  complète du jour : un impayé absent est marqué régularisé, sauf si une ligne du fichier est en erreur (par prudence).
  Tranches 1-30, 31-60, 61-90 et plus de 90 jours ; relances (appel, SMS, visite, courrier), promesses de paiement
  (une promesse échue non régularisée est signalée), transmission au contentieux.
- **Consentement** aux messages commerciaux recueilli et tracé sur la fiche client (loi malienne n°2013-015).
- **Campagnes** (administrateur) : ciblage par segment, agence, type de client et produit détenu, **limité aux clients
  consentants** ; estimation de la cible ; message personnalisé ({prenom}, {nom}) ; destinataires figés au lancement et
  exportés (CSV) vers le prestataire d'envoi (passerelle SMS, WhatsApp Business, routeur e-mail). Aucun envoi direct à ce stade.

## Parcours crédit (sprint 4, premier module V2)

- **Demande** préparée par le chargé depuis la fiche client : produit, montant, durée, taux indicatif, revenus et charges ;
  mensualité et **taux d'endettement** calculés (sans seuil imposé : il relève de la politique de crédit).
- **Dossier** : liste de pièces propre à chaque produit (point de départ à adapter), **consentement BIC** obligatoire,
  chaque réception tracée ; la transmission est bloquée tant qu'il manque une pièce obligatoire ou le consentement.
- **Décision** par un **analyste crédit** (nouveau rôle `analyste-credit`) qui n'a pas monté le dossier : règle des quatre yeux
  vérifiée par l'API et par une contrainte en base. Un crédit accordé clôt l'opportunité liée.
- **Envoi au SIB** : l'administrateur exporte les crédits accordés (fichier `;`) ; chaque dossier n'est exporté qu'une fois.

## Portefeuille et ventes (sprint 3)

- **Portefeuille** : l'administrateur affecte chaque client à un chargé de clientèle ; le chargé arrive sur « Mon portefeuille »
  (actions à faire, retards en tête, puis ses clients).
- **Contacts** : appel, visite, rendez-vous, e-mail, WhatsApp, note, avec une prochaine action datée qui alimente l'agenda.
- **Ventes** : opportunités par produit (compte, épargne, crédit, carte, banque mobile, assurance) et par étape
  (piste, besoin confirmé, offre remise, signée, perdue avec motif) ; tableau par étape avec montants en FCFA.
  Une opportunité signée ou perdue est figée ; chaque changement d'étape est tracé dans le journal d'audit.

## Conformité et réclamations (sprint 2)

- **Revues KYC/LBC-FT** (rôle conformité) : décision, niveau de risque, PPE, constat ; la prochaine revue est calculée
  (12, 24 ou 36 mois selon le risque, 12 mois pour une PPE, immédiate si le dossier n'est pas validé). Une revue faite dans
  Jatigi fait foi : les imports SIB ne remplacent plus ce statut. Liste de travail priorisée dans l'écran Conformité.
- **Réclamations** : saisie depuis la fiche client, référence `REC-AAAA-NNNNNN`, échéances d'accusé de réception et de
  réponse, historique non modifiable, clôture « résolue » ou « non fondée », export CSV (Excel) par période.
- Les délais (2 jours pour l'accusé, 30 jours pour la réponse, durées de revue KYC) sont des **valeurs par défaut** de la
  table `institution_settings`, à aligner sur la circulaire de la Commission bancaire et la politique interne de l'institution.

## Interface web (sprint 1)

| Écran | Qui | Contenu |
| --- | --- | --- |
| Connexion | tous | Keycloak (flux OIDC code + PKCE) ou, sur une instance de démo, nom, institution, rôle et code d'accès |
| Clients | chargé de clientèle, conformité, admin | Recherche par nom, raison sociale, téléphone ou numéro client ; statut KYC |
| Fiche client | idem | Identité et contact, encours en FCFA, comptes et soldes ; la consultation est tracée |
| Imports SIB | admin (dépôt), conformité (lecture) | Dépôt d'un arrêté, rapport ligne par ligne, historique |
| Réclamations | tous | Liste à traiter, en retard, clôturées ; fiche avec accusé, notes, clôture |
| Conformité | conformité, admin | Dossiers KYC à traiter, export des réclamations |
| Mon portefeuille | chargé de clientèle, admin | Actions à faire, clients confiés |
| Ventes | tous (modification : chargé, admin) | Opportunités par étape, closes des 30 derniers jours |
| Crédits | tous ; décision : analyste crédit ; export SIB : admin | Demandes par statut, dossier, capacité de remboursement, décision |
| Recouvrement | chargé, conformité, admin | Impayés par tranche, relances, promesses, contentieux |
| Campagnes | admin (conformité en lecture) | Ciblage des clients consentants, lancement, fichier pour l'envoi |

L'interface (`apps/web`, React + Vite) est servie par l'API depuis la même image Docker : une seule adresse, pas de CORS.
En développement : `cd apps/web && npm run dev` (port 5173, appels relayés vers l'API sur le port 3000).

## Ce que fait le sprint 0

| Brique | Contenu |
| --- | --- |
| API | C# / ASP.NET Core (.NET 10, LTS), préfixe `/api/v1`, santé sur `/health` |
| Base de données | PostgreSQL 16, migrations SQL versionnées |
| Isolation | Row Level Security PostgreSQL : chaque institution ne voit que ses données, même en cas de bug applicatif |
| Authentification | Jetons Keycloak (signature, émetteur, audience) ; rôles `jatigi-admin`, `charge-clientele`, `conformite` |
| Modèle client | Clients (personnes physiques et morales), comptes, statut KYC, niveau de risque |
| Connecteur fichier | Import des arrêtés de fin de journée, correspondance des colonnes déclarative, contrôle ligne par ligne |
| Idempotence | Un fichier déjà importé (même empreinte SHA-256) n'est jamais retraité ; un arrêté ancien n'écrase pas un plus récent |
| Traitement | Immédiat (`IMPORT_MODE=inline`, outil en ligne de commande) ou en file PostgreSQL (`IMPORT_MODE=queue`, tâche de fond de l'API) |
| Audit | Chaque import et chaque consultation de fiche client est tracé ; journal non modifiable par l'API |

### API disponible

| Méthode | Route | Rôles |
| --- | --- | --- |
| GET | `/health` | public |
| GET | `/api/v1` et `/api/v1/auth/config` | public |
| GET | `/api/v1/imports` (historique) | admin, conformité |
| GET | `/api/v1/customers?q=&page=&pageSize=` | chargé de clientèle, conformité, admin |
| GET | `/api/v1/customers/:id` (fiche + comptes, consultation tracée) | chargé de clientèle, conformité, admin |
| GET | `/api/v1/imports/connectors` | admin |
| POST | `/api/v1/imports/:connecteur/:jeu` (champ `file`, jeu = `customers` ou `accounts`) | admin |
| GET | `/api/v1/imports/:id` | admin, conformité |
| POST / GET | `/api/v1/customers/:id/kyc-reviews` | conformité (écriture) ; tous (lecture) |
| GET | `/api/v1/kyc/worklist` | conformité, admin |
| POST / GET | `/api/v1/complaints`, `/api/v1/complaints/:id` | tous |
| POST | `/api/v1/complaints/:id/acknowledge`, `/assign`, `/notes`, `/close` | tous |
| GET | `/api/v1/complaints/export.csv?from=&to=` | conformité, admin |
| PUT | `/api/v1/customers/:id/assignee` | admin |
| POST / GET | `/api/v1/customers/:id/interactions` | chargé, admin (écriture) ; tous (lecture) |
| GET | `/api/v1/agenda` ; POST `/api/v1/interactions/:id/done` | chargé, admin |
| POST / GET | `/api/v1/loan-applications`, `/api/v1/loan-applications/:id` | chargé, admin (création) ; tous (lecture) |
| POST | `/api/v1/loan-applications/:id/bic-consent`, `/documents/:kind/received`, `/submit`, `/withdraw` | chargé, admin |
| POST | `/api/v1/loan-applications/:id/review`, `/decision` | analyste crédit |
| POST | `/api/v1/loan-applications/sib-export` | admin |
| GET | `/api/v1/collections`, `/api/v1/collections/summary`, `/api/v1/collections/:id` | chargé, conformité, admin |
| POST | `/api/v1/collections/:id/actions`, `/escalate` | chargé, admin |
| PUT | `/api/v1/customers/:id/marketing-consent` | chargé, admin |
| POST / GET | `/api/v1/campaigns`, `/preview`, `/:id/launch`, `/:id/recipients.csv` | admin (conformité en lecture) |
| GET / POST | `/api/v1/intermediaries` | tous (lecture) ; admin (création) |
| POST / GET | `/api/v1/policies?filter=active\|renewals\|premiums\|all&customerId=`, `/api/v1/policies/:id` | chargé, admin (écriture) ; tous (lecture) |
| POST | `/api/v1/policies/:id/renew`, `/premium-status` ; `/cancel` (admin) | chargé, admin |
| POST | `/api/v1/loan-applications/:id/insurance` ; GET `/api/v1/bancassurance/opportunities` | chargé, admin |
| POST / GET | `/api/v1/claims?filter=open\|closed\|all`, `/api/v1/claims/:id`, `/notes` | chargé, admin, gestionnaire sinistres |
| POST | `/api/v1/claims/:id/review`, `/decision`, `/settle` | gestionnaire sinistres |
| GET | `/api/v1/dashboard?branch=`, `/api/v1/dashboard/branches` | admin, conformité |
| GET | `/api/v1/messaging` (passerelle, adresses de rappel) | admin, conformité |
| POST | `/api/v1/campaigns/:id/send`, `/cancel-sending` | admin |
| POST | `/api/v1/messaging/:institution/status`, `/inbound` (rappels des passerelles) | public, signé |
| POST / GET / PATCH | `/api/v1/opportunities`, `/api/v1/opportunities/:id`, `/api/v1/opportunities/summary` | chargé, admin (écriture) ; tous (lecture) |

## Connecteurs

- `generique` : format documenté de Jatigi (UTF-8, `;`, colonnes au nom des champs).
- `amplitude-exemple` : **format fictif** inspiré d'un arrêté de fin de journée (Latin-1, `;`, dates JJ/MM/AAAA, montants à virgule).
  Il ne reproduit pas un export réel d'Amplitude. Il sera remplacé par le format réel fourni par la DSI de BOA-Mali ;
  seule la configuration `Connectors` de `apps/api/src/Imports/Mapping.cs` changera.

Les fichiers d'exemple (données inventées, avec des erreurs volontaires) sont dans `apps/api/samples/`.

## Démarrer en local

Prérequis : Docker, ou le SDK .NET 10 + Node 22 (interface) + PostgreSQL 16.

```bash
cp .env.example .env            # puis remplacer les mots de passe
docker compose up -d postgres keycloak
docker compose run --rm -e SEED_DEMO=true migrate   # SEED_DEMO : ajoute l'institution de démo BOA-ML
docker compose up -d api
```

Obtenir un jeton de démonstration (utilisateur `admin.boa`, mot de passe `Demo-Jatigi-2026`, à changer) puis importer :

```bash
TOKEN=$(curl -s -d client_id=jatigi-web -d grant_type=password -d username=admin.boa -d password=Demo-Jatigi-2026 \
  http://localhost:8080/realms/jatigi/protocol/openid-connect/token | jq -r .access_token)
curl -H "Authorization: Bearer $TOKEN" -F file=@apps/api/samples/amplitude-exemple_CLIENTS_20261201.csv \
  http://localhost:3000/api/v1/imports/amplitude-exemple/customers
```

Import en ligne de commande (palier Essentiel, après un dépôt SFTP) :

```bash
dotnet Jatigi.Api.dll import --institution BOA-ML --connector amplitude-exemple --dataset customers --file CLIENTS_20261201.csv
```

## Démo sur Render

Une instance de démonstration tourne sur Render (région Francfort), avec **uniquement des données fictives**.
Render n'a pas de région en Afrique : aucune donnée réelle de banque ne doit y être chargée (exigences APDP et BCEAO).

| Réglage | Valeur |
| --- | --- |
| Service | Web service Docker, `Dockerfile` à la racine (API + interface) |
| Démarrage | `sh render-start.sh` (migrations puis API) ; configuration complète dans `render.yaml` |
| Base | Render Postgres ; un seul utilisateur, soumis à la RLS (FORCE) |
| Imports | `IMPORT_MODE=inline` : traitement immédiat, pas de service supplémentaire |
| Accès | Keycloak (`jatigi-keycloak`, `infra/keycloak/Dockerfile`), realm `jatigi` importé au premier démarrage |
| Identité | Schéma `keycloak` de la même base ; l'API lit les clés et la découverte OpenID sur le réseau interne |

Comptes de démo (institution BOA-ML) : `admin.boa`, `agent.boa`, `conformite.boa`, `credit.boa`, `sinistres.boa`.
Leur mot de passe commun est la variable `JATIGI_DEMO_PASSWORD` du service `jatigi-keycloak` (générée par Render,
visible dans l'onglet *Environment*). La console d'administration Keycloak utilise `admin-jatigi` et
`KC_BOOTSTRAP_ADMIN_PASSWORD` ; ce compte d'amorçage est temporaire : créez un administrateur nominatif puis supprimez-le.

Le realm n'est importé que s'il n'existe pas : une modification de `jatigi-realm.json` après le premier démarrage
se fait dans la console (ou en supprimant le realm). Keycloak tient dans une instance *starter* (512 Mo) pour la démo ;
il lui faut davantage de mémoire en production.

## Tests

```bash
dotnet test apps/api/tests/Jatigi.Api.Tests      # 30 tests unitaires xUnit, sans dépendance
dotnet build apps/api && cd tests/contract && npm ci
DATABASE_ADMIN_URL=postgres://jatigi_owner:...@localhost:5432/jatigi_test \
DATABASE_URL=postgres://jatigi_app:...@localhost:5432/jatigi_test \
npm test                                          # 62 tests de contrat HTTP sur un vrai PostgreSQL (schéma recréé)
```

Les tests de contrat lancent le vrai binaire de l'API et l'interrogent en HTTP, comme le ferait l'interface : ils sont
indépendants du langage de l'API. Le build Docker exécute les deux séries ; un échec bloque l'image, donc le déploiement.

Ils vérifient notamment qu'une autre institution ne voit aucun client de BOA-Mali,
et qu'une connexion applicative sans institution ne lit aucune ligne.

## Sécurité : points d'attention

- Les rôles PostgreSQL `jatigi_owner` et `jatigi_app` ne doivent **jamais** être superutilisateurs : un superutilisateur contourne la RLS.
- `AUTH_MODE=dev` (en-têtes `x-dev-*`) est refusé au démarrage si `NODE_ENV=production`.
- Le realm `infra/keycloak/jatigi-realm.json` a été testé avec Keycloak 26.4 (connexion PKCE de bout en bout) ; ses comptes sont des comptes de démonstration.
- Les fichiers importés sont conservés dans `IMPORT_DIR` (droits 600) ; leur durée de conservation reste à définir avec la conformité.

## Limites connues (prochains sprints)

- Un import interrompu en cours de traitement reste au statut `RUNNING` ; la reprise automatique est à faire.
- Import ligne par ligne : suffisant pour des milliers de lignes, à optimiser (lots) pour les gros arrêtés.
- Envoi des campagnes par e-mail : export de fichier uniquement (pas de routeur e-mail branché).
- Assurance : les polices et primes sont saisies dans Jatigi ; l'import depuis le système de gestion de l'assureur
  (connecteur fichier `policies`) et le calcul des commissions réelles par encaissement restent à faire.

## Arborescence

```
apps/api/            API ASP.NET Core (.NET 10), migrations SQL, tests unitaires, fichiers d'exemple
tests/contract/      Tests de contrat HTTP (boîte noire, vrai PostgreSQL)
apps/web/            Interface web React + Vite
Dockerfile           Image unique API + interface
infra/postgres/      Création des rôles, données de démonstration
infra/keycloak/      Realm Keycloak de démonstration
docker-compose.yml   Environnement local complet
```
