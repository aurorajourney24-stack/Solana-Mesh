import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePublicOrigin,
  buildLlmsTxt,
  buildOpenApiSpec,
  type CrawlerDocsContext,
} from './crawlerDocs';

const sampleCtx: CrawlerDocsContext = {
  baseUrl: 'https://api.solmesh.io',
  tipSlot: 312456789,
  persistenceMode: 'SQLITE_LOCAL',
  usdcTreasuryPubkey: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
  paymentLinks: {},
};

describe('crawlerDocs — normalizePublicOrigin', () => {
  it('returns trimmed valid HTTPS origin without trailing slash', () => {
    assert.equal(
      normalizePublicOrigin('https://solmesh.example.com///', 'http', 'localhost:3000'),
      'https://solmesh.example.com'
    );
  });

  it('falls back safely when configured origin is malformed or empty', () => {
    assert.equal(
      normalizePublicOrigin('javascript:alert(1)', 'https', 'api.solmesh.io'),
      'https://api.solmesh.io'
    );
    assert.equal(
      normalizePublicOrigin('', 'http', 'localhost:3000/../../evil'),
      'http://localhost:3000'
    );
  });
});

describe('crawlerDocs — buildLlmsTxt', () => {
  it('publishes real /api/v1 endpoints, /exhibit, /openapi.json, pricing, and treasury wallet', () => {
    const txt = buildLlmsTxt(sampleCtx);
    assert.ok(txt.includes('https://api.solmesh.io/exhibit'));
    assert.ok(txt.includes('https://api.solmesh.io/openapi.json'));
    assert.ok(txt.includes('GET https://api.solmesh.io/api/v1/tokens/{mint}/intelligence'));
    assert.ok(txt.includes('GET https://api.solmesh.io/api/v1/assets/pulse'));
    assert.ok(txt.includes('GET https://api.solmesh.io/api/v1/deployers/{wallet}/profile'));
    assert.ok(txt.includes('POST https://api.solmesh.io/api/public/sandbox-key'));
    assert.ok(txt.includes('312,456,789'));
    assert.ok(txt.includes('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'));
    assert.ok(txt.includes('Zero-5xx billing guarantee'));
    assert.equal(txt.includes('sk_live_'), false);
    assert.equal(txt.includes('sm_live_'), false);
  });
});

describe('crawlerDocs — buildOpenApiSpec', () => {
  it('returns valid OpenAPI 3.1.0 schema with ApiKeyAuth and documented public & v1 routes', () => {
    const spec = buildOpenApiSpec(sampleCtx);
    assert.equal(spec.openapi, '3.1.0');
    assert.equal(spec.servers[0].url, 'https://api.solmesh.io');
    assert.equal(spec.components.securitySchemes.ApiKeyAuth.name, 'x-api-key');
    assert.ok(spec.paths['/api/public/exhibit']);
    assert.ok(spec.paths['/api/public/sandbox-key']);
    assert.ok(spec.paths['/api/v1/tokens/{mint}/intelligence']);
    assert.ok(spec.paths['/api/v1/assets/pulse']);
    assert.ok(spec.paths['/api/v1/deployers/{wallet}/profile']);
    assert.ok(Array.isArray(spec['x-pricing']) && spec['x-pricing'].length > 0);
  });
});
