import { ANNUAL_FACTOR, ANNUAL_SQL, FREQUENCIES } from './insurance.service';

describe('primes annualisées', () => {
  it('couvre chaque périodicité', () => {
    expect(Object.keys(ANNUAL_FACTOR).sort()).toEqual([...FREQUENCIES].sort());
    expect(ANNUAL_FACTOR.MONTHLY * 30000).toBe(360000);
  });

  it('garde la requête SQL alignée sur les facteurs', () => {
    for (const [freq, factor] of Object.entries(ANNUAL_FACTOR)) {
      if (factor === 1) continue;
      expect(ANNUAL_SQL).toContain(`WHEN '${freq}' THEN ${factor}`);
    }
    expect(ANNUAL_SQL).toContain('ELSE 1');
  });
});
