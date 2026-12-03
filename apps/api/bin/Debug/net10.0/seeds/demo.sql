-- Données fictives de démonstration, chargées par la migration quand SEED_DEMO=true.
INSERT INTO institutions (code, name, kind, country, sib_type) VALUES
  ('BOA-ML', 'Bank of Africa – Mali (pilote)', 'BANK', 'ML', 'AMPLITUDE')
ON CONFLICT (code) DO NOTHING;
