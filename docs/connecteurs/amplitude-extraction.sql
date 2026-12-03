-- Extraction de fin de journée Amplitude → Jatigi (connecteur « amplitude-bk »)
--
-- PROJET À VALIDER AVEC LA DSI DE BOA-MALI. Ce script reprend la structure usuelle des tables
-- d'Amplitude (BKCLI, BKCOM, prêts), pas une documentation fournie par la banque. Les noms de champs,
-- les codes et les tables de prêts varient selon la version et le paramétrage : chaque point marqué
-- « À VALIDER » est à confirmer, puis seul apps/api/src/imports/connectors.ts sera ajusté.
--
-- Forme attendue de chaque fichier : UNLOAD Informix (séparateur « | », y compris en fin de ligne),
-- Latin-1, dates JJ/MM/AAAA (DBDATE=DMY4/), montants à point décimal, précédé d'une ligne d'en-tête
-- portant les alias ci-dessous. Exemple : apps/api/samples/amplitude-bk_*_20261201.unl
--
-- Lecture seule : ces requêtes ne font que des SELECT. Les fichiers sont déposés sur le serveur
-- d'échange de la banque, puis envoyés à Jatigi (écran Imports SIB ou API).

-- 1. CLIENTS — fichier amplitude-bk_CLIENTS_AAAAMMJJ.unl
UNLOAD TO 'CLIENTS.unl'
SELECT c.cli,
       c.tcli,            -- À VALIDER : 1 personne physique, 2 personne morale, 3 entrepreneur individuel
       c.nom,
       c.pre,
       c.rso,             -- raison sociale des personnes morales
       c.dna,             -- date de naissance
       c.age,             -- agence de rattachement
       (SELECT MIN(t.num) FROM bktelcli t WHERE t.cli = c.cli) AS tel,     -- À VALIDER : table et type de téléphone principal
       (SELECT MIN(e.email) FROM bkemacli e WHERE e.cli = c.cli) AS email, -- À VALIDER : table des adresses e-mail
       c.seg              -- À VALIDER : champ de segment (sinon catégorie client ou code d'activité)
  FROM bkcli c
 WHERE c.cli IN (SELECT cli FROM bkcom WHERE cfe = 'N');               -- clients ayant au moins un compte ouvert

-- 2. COMPTES — fichier amplitude-bk_COMPTES_AAAAMMJJ.unl
UNLOAD TO 'COMPTES.unl'
SELECT b.ncp,
       b.cli,
       b.age,
       b.cpro,            -- À VALIDER : code produit (sinon chapitre « cha »)
       b.dev,             -- code ISO numérique : 952 = XOF
       b.sde,             -- solde en fin de journée, négatif si débiteur
       CASE WHEN b.cfe = 'O' THEN 'C'      -- compte clôturé
            WHEN b.ife = 'O' THEN 'B'      -- À VALIDER : indicateur d'interdiction ou de blocage
            ELSE 'O' END AS etat,
       b.dou              -- date d'ouverture
  FROM bkcom b
 WHERE b.cli IS NOT NULL;

-- 3. IMPAYÉS — fichier amplitude-bk_IMPAYES_AAAAMMJJ.unl
-- À VALIDER EN ENTIER : les tables du module prêts (dossiers et échéances) et leurs champs dépendent
-- du paramétrage. Le résultat attendu : une ligne par compte en retard, avec le total impayé et
-- l'ancienneté de la plus vieille échéance impayée, en jours.
UNLOAD TO 'IMPAYES.unl'
SELECT d.ncp,                                  -- compte support du prêt
       d.dev,
       SUM(e.mnt_impaye) AS mimp,              -- À VALIDER : montant restant dû de l'échéance
       TODAY - MIN(e.dat_ech) AS nbj           -- À VALIDER : date d'échéance
  FROM bkdosprt d
  JOIN bkechprt e ON e.eve = d.eve AND e.age = d.age   -- À VALIDER : clé de jointure dossier / échéance
 WHERE e.mnt_impaye > 0
   AND e.dat_ech < TODAY
 GROUP BY d.ncp, d.dev;
