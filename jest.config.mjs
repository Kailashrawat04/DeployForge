export default {testEnvironment:'node',testMatch:['**/tests/*.test.mjs'],extensionsToTreatAsEsm:['.ts'],transform:{'^.+\\.ts$':'<rootDir>/tests/transform.cjs'},testTimeout:150000}
