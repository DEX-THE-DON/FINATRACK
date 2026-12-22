import { isUserPaywalled, getPaystackConfig, isPaystackServerConfigured, verifyPaystackPayment, clearUsedPaystackReferences } from './paystack';

async function runPaystackTests() {
  console.log('🧪 RUNNING PAYSTACK SHIFT GATE ISOLATION TESTS...');
  clearUsedPaystackReferences();

  const config = getPaystackConfig();
  console.log('✅ 1. Config loaded successfully:', {
    publicKey: config.publicKey.slice(0, 12) + '...',
    paywallEmail: config.paywallEmail,
    shiftFeeKes: config.shiftFeeKes,
  });

  // Test 1: Dex email is strictly paywalled
  if (!isUserPaywalled('dex@gmail.com', config)) {
    throw new Error('FAIL: dex@gmail.com must be paywalled');
  }
  console.log('✅ 2. dex@gmail.com is strictly paywalled');

  // Test 2: Case insensitivity
  if (!isUserPaywalled('DEX@GMAIL.COM', config) || !isUserPaywalled('Dex@Gmail.Com ', config)) {
    throw new Error('FAIL: dex@gmail.com must be case-insensitive');
  }
  console.log('✅ 3. Case insensitivity verified');

  // Test 3: Username 'dex' alias
  if (!isUserPaywalled('Dex', config) || !isUserPaywalled('dex', config)) {
    throw new Error('FAIL: username "dex" must be paywalled');
  }
  console.log('✅ 4. Username "dex" alias is paywalled');

  // Test 4: Other users are NOT paywalled
  const otherUsers = ['dennis@gmail.com', 'boda_rider@gmail.com', 'test@example.com', 'mama_mboga@gmail.com', ''];
  for (const user of otherUsers) {
    if (isUserPaywalled(user, config)) {
      throw new Error(`FAIL: ${user} must NOT be paywalled`);
    }
  }
  console.log('✅ 5. All other users (free testers) bypass paywall completely');

  // Test 5: Mock test bypass is REJECTED by default (production mode)
  const prodMockRes = await verifyPaystackPayment(config.secretKey, 'FT_TEST_MOCK_12345');
  if (prodMockRes.success) {
    throw new Error('FAIL: FT_TEST_MOCK_ must be rejected when allowTestMock is not enabled');
  }
  console.log('✅ 6. Production mode rejects FT_TEST_MOCK_ bypass');

  // Test 6: Verify explicit Mock Paystack Payment for unit testing + replay protection
  const mockRes = await verifyPaystackPayment(config.secretKey, 'FT_TEST_MOCK_12345', { allowTestMock: true });
  if (!mockRes.success || mockRes.amountKes !== 100) {
    throw new Error(`FAIL: Mock verification failed: ${JSON.stringify(mockRes)}`);
  }
  const replayRes = await verifyPaystackPayment(config.secretKey, 'FT_TEST_MOCK_12345', { allowTestMock: true });
  if (replayRes.success) {
    throw new Error('FAIL: Replayed Paystack reference must be rejected');
  }
  console.log('✅ 7. Explicit mock verification succeeds once and rejects replay');

  // Test 7: Empty secret key + FT_RIDER_ fails closed
  const failClosedRes = await verifyPaystackPayment('', 'FT_RIDER_999999');
  if (failClosedRes.success) {
    throw new Error('FAIL: Missing secret key must fail closed even for FT_RIDER_ references');
  }
  console.log('✅ 8. Missing secret key fails closed for FT_RIDER_ references');

  // Test 8: Verify empty reference rejection
  const emptyRes = await verifyPaystackPayment(config.secretKey, '');
  if (emptyRes.success) {
    throw new Error('FAIL: Empty reference should fail verification');
  }
  console.log('✅ 9. Empty payment reference is correctly rejected');

  // Test 9: isPaystackServerConfigured and c.env priority + whitespace trimming
  if (isPaystackServerConfigured({ ...config, secretKey: '   ' })) {
    throw new Error('FAIL: Whitespace-only secretKey must NOT be considered configured');
  }
  const envCfg = getPaystackConfig({
    env: {
      PAYSTACK_PUBLIC_KEY: '  pk_live_example_123456  \n',
      PAYSTACK_SECRET_KEY: '  sk_live_example_123456\r\n',
      PAYSTACK_PAYWALL_EMAIL: '  DEX@GMAIL.COM ',
    },
  });
  if (envCfg.publicKey !== 'pk_live_example_123456' || envCfg.secretKey !== 'sk_live_example_123456' || envCfg.paywallEmail !== 'dex@gmail.com') {
    throw new Error(`FAIL: getPaystackConfig must prefer c.env and trim values: ${JSON.stringify(envCfg)}`);
  }
  if (!isPaystackServerConfigured(envCfg)) {
    throw new Error('FAIL: Properly configured keys must return true from isPaystackServerConfigured');
  }
  console.log('✅ 10. isPaystackServerConfigured & c.env trimming verified');

  console.log('🎉 ALL PAYSTACK SHIFT GATE TESTS PASSED 100%!');
}

runPaystackTests().catch((err) => {
  console.error('❌ Test failure:', err);
  process.exit(1);
});
