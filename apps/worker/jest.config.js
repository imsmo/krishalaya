module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: 'src',
  testMatch: ['<rootDir>/**/*.spec.ts'],
  setupFiles: ['<rootDir>/../test/no-provider-keys.js'],   // PC-56 FOLLOW-19: no real payment-provider key ever reaches a test
};
