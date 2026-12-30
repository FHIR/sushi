const isCI = process.env.CI === 'true';

module.exports = {
  moduleFileExtensions: ['js', 'ts'],
  transform: {
    '^.+\\.(js|jsx|ts|tsx)$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/test/tsconfig.json'
      }
    ]
  },
  // Jest on Node 22 needs ts-jest to compile ESM dependencies used by the CommonJS build.
  transformIgnorePatterns: [
    '/node_modules/(?!(?:agent-base|chalk|https-proxy-agent|junk|proxy-agent-negotiate|title-case)/)'
  ],
  testMatch: ['**/test/**/*.test.(ts|js)'],
  testEnvironment: 'node',
  setupFilesAfterEnv: ['jest-extended/all'],
  collectCoverage: !isCI,
  coveragePathIgnorePatterns: ['<rootDir>/src/import/generated/'],
  preset: 'ts-jest'
};
