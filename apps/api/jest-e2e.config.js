/** Tests de bout en bout : exigent PostgreSQL (DATABASE_URL, DATABASE_ADMIN_URL). */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.e2e-spec.ts'],
  testTimeout: 30000,
};
