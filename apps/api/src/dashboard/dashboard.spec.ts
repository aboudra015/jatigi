import { rate } from './dashboard.service';

describe('rate', () => {
  it('donne un pourcentage à une décimale, ou rien sans dénominateur', () => {
    expect(rate(1, 3)).toBe(33.3);
    expect(rate(2, 2)).toBe(100);
    expect(rate(0, 0)).toBeNull();
  });
});
