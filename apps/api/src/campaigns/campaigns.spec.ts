import { cleanFilters, personalize } from './campaigns.service';

describe('campagnes', () => {
  it('personnalise le message', () => {
    expect(personalize('Bonjour {prenom} {nom}, votre agence vous invite.', { first_name: 'Awa', last_name: 'TRAORÉ', company_name: null }))
      .toBe('Bonjour Awa TRAORÉ, votre agence vous invite.');
    expect(personalize('Bonjour {prenom},', { first_name: null, last_name: null, company_name: 'Sahel Négoce SARL' })).toBe('Bonjour Sahel Négoce SARL,');
  });

  it('nettoie les filtres et refuse les formats inattendus', () => {
    expect(cleanFilters({ segments: [' part', 'PART', 'prem'], branches: [] })).toEqual({ segments: ['PART', 'PREM'], branches: undefined, productCodes: undefined, kind: undefined });
    expect(() => cleanFilters({ segments: 'PART' })).toThrow('liste de codes');
    expect(() => cleanFilters({ kind: 'X' })).toThrow('PERSON ou COMPANY');
  });
});
