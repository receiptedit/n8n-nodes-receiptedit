// Loads the compiled node and runs execute() with a small stand-in for n8n's execution context.
// Free endpoints call https://receiptedit.com in the node; this harness sends them to RECEIPTEDIT_BASE_URL
// (default http://localhost:3074). Document calls use the base URL from the credential.
//   RECEIPTEDIT_TEST_KEY or RECEIPTEDIT_TEST_KEY_FILE  key for the 3 document tests (skipped without one)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ReceiptEdit } = require('../dist/nodes/ReceiptEdit/ReceiptEdit.node.js');
const { ReceiptEditApi } = require('../dist/credentials/ReceiptEditApi.credentials.js');

const baseUrl = process.env.RECEIPTEDIT_BASE_URL || 'http://localhost:3074';
const key = process.env.RECEIPTEDIT_TEST_KEY || (process.env.RECEIPTEDIT_TEST_KEY_FILE ? readFileSync(process.env.RECEIPTEDIT_TEST_KEY_FILE, 'utf8').trim() : '');
const noKey = key ? false : 'set RECEIPTEDIT_TEST_KEY or RECEIPTEDIT_TEST_KEY_FILE';
const node = new ReceiptEdit();
const credentialType = new ReceiptEditApi();

async function httpRequest(options) {
  const url = options.url.replace('https://receiptedit.com', baseUrl);
  const response = await fetch(url, { method: options.method, headers: options.headers, body: options.body });
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!response.ok && !options.ignoreHttpStatusErrors) throw new Error(`HTTP ${response.status}`);
  const headers = Object.fromEntries(response.headers.entries());
  const body = options.encoding === 'arraybuffer' ? buffer : options.json ? JSON.parse(buffer.toString()) : buffer.toString();
  return options.returnFullResponse ? { statusCode: response.status, headers, body } : body;
}

function context(parameters, credentials, binary = {}) {
  const calls = [];
  return {
    calls,
    getInputData: () => [{ json: {}, binary }],
    getNodeParameter: (name, _index, fallback) => (name in parameters ? parameters[name] : fallback),
    getNode: () => ({ id: 'test', name: 'ReceiptEdit', type: 'n8n-nodes-receiptedit.receiptEdit', typeVersion: 1, position: [0, 0], parameters }),
    continueOnFail: () => false,
    getCredentials: async () => {
      if (!credentials) throw new Error('no credentials');
      return credentials;
    },
    helpers: {
      httpRequest: async options => {
        calls.push(options);
        return httpRequest(options);
      },
      httpRequestWithAuthentication: async function (name, options) {
        assert.equal(name, 'receiptEditApi');
        const auth = credentialType.authenticate.properties.headers.Authorization.replace('=Bearer {{$credentials.apiKey}}', `Bearer ${credentials.apiKey}`);
        const withAuth = { ...options, headers: { ...options.headers, Authorization: auth } };
        calls.push(withAuth);
        return httpRequest(withAuth);
      },
      assertBinaryData: (_index, name) => {
        if (!binary[name]) throw new Error(`no binary field ${name}`);
        return binary[name];
      },
      getBinaryDataBuffer: async (_index, name) => Buffer.from(binary[name].data, 'base64'),
      prepareBinaryData: async (buffer, fileName, mimeType) => ({ data: buffer.toString('base64'), fileName, mimeType, fileSize: String(buffer.length) }),
    },
  };
}

const run = async (parameters, credentials, binary) => {
  const ctx = context(parameters, credentials, binary);
  const [items] = await node.execute.call(ctx);
  return { items, calls: ctx.calls };
};

const invoiceFields = {
  inputMode: 'fields',
  sellerName: 'Northwind Studio',
  items: { item: [{ description: 'Website design', quantity: 1, unit_price: 1200, tax_rate: -1 }, { description: 'Hosting (12 months)', quantity: 12, unit_price: 15, unit: 'months', tax_rate: -1 }] },
  taxRate: 8.25,
  additionalFields: { number: 'INV-SDK-N8N-1', buyer_name: 'Contoso Ltd', tax_label: 'Sales tax', seller_address: '12 Market Street\nPortland, OR 97205' },
};

const xrechnungFields = {
  inputMode: 'fields',
  sellerName: 'Lindenhof Druckerei GmbH',
  items: { item: [{ description: 'Broschueren A5, 500 Stueck', quantity: 1, unit_price: 420, unit: 'pcs', tax_rate: -1 }, { description: 'Satz und Gestaltung', quantity: 3, unit_price: 65, unit: 'hour', tax_rate: -1 }] },
  taxRate: 19,
  additionalFields: { number: 'RE-SDK-N8N-1', date: '2026-12-19', currency: 'EUR', language: 'de', tax_label: 'USt.', seller_tax_id: 'DE123456789', seller_phone: '+49 30 1234567', seller_email: 'rechnung@lindenhof.example', buyer_name: 'Stadtwerke Musterstadt', buyer_email: 'eingang@stadtwerke.example' },
  einvoiceFormat: 'xrechnung',
  einvoiceFields: {
    seller_street: 'Lindenstrasse 4', seller_postal_code: '10969', seller_city: 'Berlin', seller_country: 'DE', seller_contact_name: 'Rechnungsstelle',
    buyer_street: 'Am Markt 1', buyer_postal_code: '12345', buyer_city: 'Musterstadt', buyer_country: 'DE',
    buyer_reference: '991-01234-56', iban: 'DE02 1203 0000 0000 2020 51', account_name: 'Lindenhof Druckerei GmbH',
  },
};

test('node description: default URL, credential only on create, 5 resources', () => {
  const d = node.description;
  assert.equal(d.name, 'receiptEdit');
  assert.deepEqual(d.credentials[0].displayOptions.show.operation, ['create']);
  assert.deepEqual(d.properties[0].options.map(o => o.value).sort(), ['eInvoice', 'invoice', 'layout', 'receipt', 'salesTax']);
  assert.equal(credentialType.properties.find(p => p.name === 'baseUrl').default, 'https://receiptedit.com');
});

test('sales tax: one state and all states', async () => {
  const one = await run({ resource: 'salesTax', operation: 'get', state: 'new-york' });
  assert.equal(one.items[0].json.state_code, 'NY');
  assert.equal(one.calls[0].url, 'https://receiptedit.com/api/v1/sales-tax/new-york');
  const byName = await run({ resource: 'salesTax', operation: 'get', state: 'North Carolina' });
  assert.equal(byName.items[0].json.slug, 'north-carolina');
  const all = await run({ resource: 'salesTax', operation: 'getAll' });
  assert.equal(all.items.length, 50);
  assert.ok(all.items[0].json.attribution);
});

test('sales tax by ZIP, ZIP+4 and a clear error for an unknown ZIP', async () => {
  const { items, calls } = await run({ resource: 'salesTax', operation: 'getByZip', zip: ' 98101 ' });
  assert.equal(calls[0].url, 'https://receiptedit.com/api/v1/sales-tax/zip/98101');
  assert.equal(items[0].json.state_code, 'WA');
  assert.equal(typeof items[0].json.rate_pct, 'number');
  assert.equal((await run({ resource: 'salesTax', operation: 'getByZip', zip: '98101-2034' })).items[0].json.zip.slice(0, 5), '98101');
  await assert.rejects(run({ resource: 'salesTax', operation: 'getByZip', zip: '00000' }), err => err.httpCode === '404' && /ZIP_NOT_FOUND/.test(err.message));
  await assert.rejects(run({ resource: 'salesTax', operation: 'getByZip', zip: 'abc' }), /5-digit/);
});

test('e-invoice validate reads a binary field and sends it raw', async () => {
  const xml = '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/>';
  const binary = { data: { data: Buffer.from(xml).toString('base64'), mimeType: 'text/plain', fileName: 'bad.xml' } };
  const { items, calls } = await run({ resource: 'eInvoice', operation: 'validate', einvoiceBinaryProperty: 'data' }, undefined, binary);
  assert.equal(calls[0].headers['Content-Type'], 'application/xml');
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(items[0].json.valid, false);
  assert.equal(items[0].json.syntax, 'UBL');
  assert.equal(items[0].json.file_name, 'bad.xml');
  await assert.rejects(run({ resource: 'eInvoice', operation: 'validate', einvoiceBinaryProperty: 'missing' }, undefined, binary), /missing/);
});

test('e-invoice fields build the einvoice body, checked for free on totals', async () => {
  const { items, calls } = await run({ resource: 'invoice', operation: 'calculateTotals', ...xrechnungFields });
  assert.equal(items[0].json.totals.total, 731.85);
  const sent = JSON.parse(calls[0].body);
  assert.deepEqual(sent.einvoice, { format: 'xrechnung', buyer_reference: '991-01234-56', payment: { iban: 'DE02 1203 0000 0000 2020 51', account_name: 'Lindenhof Druckerei GmbH' } });
  assert.equal(sent.seller.country, 'DE');
  assert.equal(sent.seller.contact_name, 'Rechnungsstelle');
  assert.equal(sent.buyer.city, 'Musterstadt');
  const { seller_country, ...withoutCountry } = xrechnungFields.einvoiceFields;
  await assert.rejects(
    run({ resource: 'invoice', operation: 'calculateTotals', ...xrechnungFields, einvoiceFields: withoutCountry }),
    err => err.httpCode === '422' && /EINVOICE_INPUT/.test(err.message) && /seller\.country/.test(err.description),
  );
  const plain = await run({ resource: 'invoice', operation: 'calculateTotals', ...invoiceFields, einvoiceFormat: 'none', einvoiceFields: { seller_country: 'DE' } });
  assert.equal(JSON.parse(plain.calls[0].body).einvoice, undefined);
});

test('layouts', async () => {
  const { items } = await run({ resource: 'layout', operation: 'getAll' });
  assert.deepEqual(items[0].json.invoice.map(l => l.id), ['classic', 'modern']);
});

test('invoice totals from fields', async () => {
  const { items, calls } = await run({ resource: 'invoice', operation: 'calculateTotals', ...invoiceFields });
  assert.equal(items[0].json.totals.total, 1493.85);
  const sent = JSON.parse(calls[0].body);
  assert.equal(sent.items[0].tax_rate, undefined, '-1 means use the document rate');
  assert.equal(sent.buyer.name, 'Contoso Ltd');
  assert.equal(calls[0].headers.Authorization, undefined);
});

test('receipt totals from JSON and a clear error for bad input', async () => {
  const jsonBody = JSON.stringify({ seller: { name: 'Elm Street Bakehouse' }, items: [{ description: 'Latte', unit_price: 4.75 }], tax_rate: 8.25, tip: 1 });
  const { items } = await run({ resource: 'receipt', operation: 'calculateTotals', inputMode: 'json', jsonBody });
  assert.equal(items[0].json.totals.total, 6.14);
  await assert.rejects(
    run({ resource: 'receipt', operation: 'calculateTotals', inputMode: 'json', jsonBody: '{"seller":{"name":"x"},"items":[{"description":"a","unit_price":"ten"}]}' }),
    err => err.httpCode === '400' && /INVALID_INPUT/.test(err.message),
  );
});

test('the credential test request tells good and bad keys apart without making a document', async () => {
  const req = credentialType.test.request;
  const send = async apiKey => {
    const answer = await httpRequest({ method: req.method, url: `${baseUrl}${req.url}`, headers: { ...req.headers, Authorization: `Bearer ${apiKey}` }, body: req.body, ignoreHttpStatusErrors: true, returnFullResponse: true, json: true });
    return answer.body.error.code;
  };
  const failing = code => credentialType.test.rules.some(rule => rule.properties.value === code);
  const bad = await send('re_live_' + 'x'.repeat(32));
  assert.equal(bad, 'INVALID_KEY');
  assert.ok(failing(bad));
  if (key) {
    const good = await send(key);
    assert.equal(good, 'INVALID_INPUT');
    assert.ok(!failing(good));
  }
});

test('create retries BUSY with one Idempotency-Key (mock server)', async () => {
  const seen = [];
  const replies = [
    { status: 503, headers: { 'Content-Type': 'application/json', 'Retry-After': '0' }, body: JSON.stringify({ error: { code: 'BUSY', message: 'busy' } }) },
    { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="invoice.pdf"', 'X-ReceiptEdit-Document-Id': 'doc-1', 'X-ReceiptEdit-Total': '22 USD', 'X-RateLimit-Remaining-Month': '7' }, body: '%PDF-1.7 fake' },
  ];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    req.resume();
    req.on('end', () => {
      const next = replies.shift();
      res.writeHead(next.status, next.headers);
      res.end(next.body);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const mockUrl = `http://127.0.0.1:${server.address().port}`;
    const { items } = await run({ resource: 'invoice', operation: 'create', output: 'file', binaryPropertyName: 'data', ...invoiceFields }, { apiKey: 're_live_mock', baseUrl: mockUrl });
    assert.equal(seen.length, 2);
    assert.equal(seen[0]['idempotency-key'], seen[1]['idempotency-key']);
    assert.equal(seen[0].authorization, 'Bearer re_live_mock');
    assert.equal(items[0].json.document_id, 'doc-1');
    assert.equal(items[0].json.remaining_month, 7);
    assert.equal(items[0].binary.data.mimeType, 'application/pdf');
  } finally {
    server.close();
  }
});

test('create invoice returns a PDF as binary data', { skip: noKey }, async () => {
  const { items } = await run({ resource: 'invoice', operation: 'create', output: 'file', binaryPropertyName: 'invoice', ...invoiceFields }, { apiKey: key, baseUrl });
  const file = items[0].binary.invoice;
  assert.equal(file.mimeType, 'application/pdf');
  assert.equal(Buffer.from(file.data, 'base64').subarray(0, 5).toString(), '%PDF-');
  assert.equal(items[0].json.total, '1493.85 USD');
  assert.match(items[0].json.idempotency_key, /^[0-9a-f-]{36}$/);
});

test('create XRechnung returns XML as binary data', { skip: noKey }, async () => {
  const { items } = await run({
    resource: 'invoice', operation: 'create', output: 'file', binaryPropertyName: 'data', ...xrechnungFields,
    options: { idempotencyKey: `sdk-n8n-xrechnung-${new Date().toISOString().slice(0, 10)}` },
  }, { apiKey: key, baseUrl });
  const file = items[0].binary.data;
  assert.match(file.mimeType, /xml/);
  assert.match(file.fileName, /\.xml$/);
  const xml = Buffer.from(file.data, 'base64');
  assert.equal(xml.subarray(0, 5).toString(), '<?xml');
  const check = await run({ resource: 'eInvoice', operation: 'validate', einvoiceBinaryProperty: 'data' }, undefined, items[0].binary);
  assert.equal(check.items[0].json.valid, true, JSON.stringify(check.items[0].json.errors));
});

test('create receipt returns a download link', { skip: noKey }, async () => {
  const { items } = await run({
    resource: 'receipt', operation: 'create', output: 'link', inputMode: 'fields', sellerName: 'Elm Street Bakehouse',
    items: { item: [{ description: 'Sourdough loaf', quantity: 2, unit_price: 6.5, tax_rate: -1 }] }, taxRate: 8.25,
    additionalFields: { payment_method: 'Card', receipt_layout: 'simple', time: '14:05' },
    options: { idempotencyKey: `sdk-n8n-${Date.now()}` },
  }, { apiKey: key, baseUrl });
  assert.match(items[0].json.download_url, /^https?:\/\//);
  assert.equal(items[0].json.totals.total, 14.07);
});
