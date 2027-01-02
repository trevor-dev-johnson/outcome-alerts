import assert from 'node:assert/strict';
import test from 'node:test';
import { safeDiagnostic } from './provision-product-analytics.mjs';

const cases = [
  [{ code: '28P01' }, 'AUTH_REJECTED/28P01'],
  [{ code: '28000' }, 'AUTH_REJECTED/28000'],
  [{ code: 'XX000', message: 'password authentication failed for user' }, 'AUTH_REJECTED/PASSWORD'],
  [{ code: 'SELF_SIGNED_CERT_IN_CHAIN' }, 'TLS_FAILURE/SELF_SIGNED_CERT_IN_CHAIN'],
  [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, 'TLS_FAILURE/ERR_TLS_CERT_ALTNAME_INVALID'],
  [{ cause: { code: 'ENOTFOUND' } }, 'DNS_FAILURE/ENOTFOUND'],
  [{ code: 'EAI_AGAIN' }, 'DNS_FAILURE/EAI_AGAIN'],
  [{ errors: [{code: 'ETIMEDOUT'}] }, 'TIMEOUT/CONNECTION'],
  [new Error('timeout expired'), 'TIMEOUT/CONNECTION'],
  [new Error('Query read timeout'), 'TIMEOUT/QUERY'],
  [{ code: 'XX000', message: 'Tenant or user not found' }, 'POOLER_REJECTED/TENANT_OR_USER'],
  [{ code: '53300' }, 'POOLER_REJECTED/CONNECTION_LIMIT'],
  [new Error('Circuit breaker open'), 'POOLER_REJECTED/CIRCUIT_BREAKER'],
  [{ code: 'ECONNREFUSED' }, 'NETWORK_FAILURE/ECONNREFUSED'],
  [{ code: '42501' }, 'DATABASE/PERMISSION_DENIED'],
  [new Error('Another provisioning run is active'), 'SESSION/LOCK_BUSY'],
  [{ code: 'PRIVATE_VALUE', message: 'PRIVATE_VALUE' }, 'UNCLASSIFIED/REDACTED'],
];
for (const [error, expected] of cases) {
  test(expected, () => {
    const decorated = { ...error, message: (error.message ?? '') + (error.message === 'Another provisioning run is active' ? '' : ' PRIVATE_VALUE'),
      detail: 'PRIVATE_VALUE', stack: 'PRIVATE_VALUE', hint: 'PRIVATE_VALUE' };
    assert.equal(safeDiagnostic(decorated), expected);
    assert.equal(safeDiagnostic(decorated).includes('PRIVATE_VALUE'), false);
  });
}

