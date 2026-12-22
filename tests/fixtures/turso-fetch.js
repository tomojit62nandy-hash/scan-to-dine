// Keep the production client's URL, method and payload checks while routing it to the test database.
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  if (url !== 'https://scantodine.test/v2/pipeline') throw new Error('Unexpected database endpoint');
  return originalFetch(process.env.SCAN_TEST_TURSO_ENDPOINT, options);
};
