-- Données de démonstration : à lancer avec le rôle jatigi_owner après les migrations.
INSERT INTO institutions (code, name, kind, country, sib_type) VALUES
  ('BOA-ML', 'Bank of Africa – Mali (pilote)', 'BANK', 'ML', 'AMPLITUDE')
ON CONFLICT (code) DO NOTHING;
