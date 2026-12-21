# n8n-nodes-receiptedit

An [n8n](https://n8n.io) community node for the free [ReceiptEdit API](https://receiptedit.com/developers).

Make invoices, quotes, estimates, proforma invoices, credit notes, purchase orders, packing slips and receipts as PDF or PNG in 11 languages, make EU e-invoices (Factur-X, ZUGFeRD, XRechnung, Peppol), check e-invoice files against the official rules, work out totals, and look up 2026 US sales tax rates by state or ZIP code.

## Install

In n8n, open **Settings > Community Nodes > Install** and enter `n8n-nodes-receiptedit`.

For a self-hosted n8n started from npm you can also run `npm install n8n-nodes-receiptedit` in `~/.n8n/nodes`.

## Credentials

Create a **ReceiptEdit API** credential with your free key from https://receiptedit.com/account/developer (300 documents a month, 10 a minute). Leave **Base URL** as `https://receiptedit.com`.

The credential test sends an unfinished request to the invoice endpoint. A good key gets a "not valid JSON" answer and passes; a wrong, revoked or blocked key fails. No document is made and nothing is counted.

Only the **Create** operations need the credential. Totals, sales tax, layouts and e-invoice checks are free and need no key.

## Operations

| Resource | Operation | What it does |
| --- | --- | --- |
| Invoice | Create | Makes an invoice, quote, estimate, proforma invoice, credit note, purchase order or packing slip. Returns the PDF or PNG as binary data, or a download link (24 hours). Can make an EU e-invoice instead (see below). |
| Invoice | Calculate Totals | Works out subtotal, discount, taxes, shipping and total without making a file. |
| Receipt | Create | Makes a receipt, donation receipt or rent receipt (thermal or full page). Returns the file or a download link. |
| Receipt | Calculate Totals | Same as above for receipts, with tip. |
| Sales Tax | Get | Rates and notes for one US state. |
| Sales Tax | Get by ZIP | Combined state and local rate for a US ZIP code (98101 or 98101-2034), with each rate area when a ZIP is split. |
| Sales Tax | Get Many | One item for each of the 50 states. |
| E-Invoice | Validate | Checks an XRechnung, Peppol, UBL, CII, Factur-X or ZUGFeRD file from a binary field against the official rules. Returns `valid`, `format`, `checks`, `errors` and `warnings`. Up to 10 MB, 20 checks a minute, nothing stored. |
| Layout | Get Many | Layouts, document types and languages. |

### Input

Choose **Fields** to fill in the common fields (seller, items, tax rate and a list of additional fields), or **JSON** to send the whole request body with every option from the [API docs](https://receiptedit.com/developers), for example several taxes (CGST and SGST), custom fields, ship-to address, logo, QR code and barcode.

The seller must be your own business. Names of famous brands are refused with `BRAND_NOT_ALLOWED`.

### E-invoices

On an invoice, set **E-Invoice Format** to Factur-X PDF, ZUGFeRD PDF, XRechnung 3.0 (UBL or CII) XML or Peppol BIS Billing 3.0 XML, then fill in **E-Invoice Fields**: seller and buyer street, postal code, city and two-letter country, seller contact name, buyer reference (the Leitweg-ID for XRechnung), IBAN and so on. Also set Number, Date and Currency under Additional Fields, and the seller phone and email for XRechnung.

Factur-X and ZUGFeRD come back as a PDF with the XML inside. XRechnung and Peppol come back as an `.xml` file; with **Download Link** you also get `pdf_download_url` for a readable PDF copy and `einvoice.valid`.

Every e-invoice is checked before it is returned. Missing input fails with `EINVOICE_INPUT` and the field name; a broken official rule fails with `EINVOICE_RULES_FAILED` and the rule IDs in the error description. **Calculate Totals** runs the same input checks for free, so you can test your fields first. For per-line VAT categories or a billing period, use JSON input with the `einvoice` object from the API docs.

### Output

- **File**: the document (PDF, PNG or e-invoice XML) goes into the binary field you name (default `data`). The JSON has `document_id`, `total`, `remaining_month`, `file_name` and `idempotency_key`.
- **Download Link**: the JSON answer from the API with `download_url`, `expires_at` and `totals` (plus `pdf_download_url` and `einvoice` for XML e-invoices).

### Retries

The node waits and retries up to 2 times when the API is busy (`503 BUSY`) or the per-minute limit is hit (`429 RATE_LIMITED`), using the `Retry-After` header. Each item gets one `Idempotency-Key` for all its attempts, so a retry never makes a second document. Set your own key under **Options** (for example an order number) to make whole workflow re-runs safe as well.

## Example

1. Add a **ReceiptEdit** node, Resource **Invoice**, Operation **Create**.
2. Seller Name `Northwind Studio`, one item `Website design`, quantity 1, unit price 1200, tax rate 8.25.
3. Return **File**. Connect a **Send Email** or **Google Drive** node and attach the binary field `data`.

## Compatibility

Built with `@n8n/node-cli` 1.6.5 and `n8n-workflow` 3.6. No runtime dependencies, so it can be verified for n8n Cloud.

## Development

```sh
npm ci
npm run lint
RECEIPTEDIT_BASE_URL=https://receiptedit.com npm test
```

`npm test` builds the node, loads it and runs `execute()` with a small stand-in for the n8n context. The free endpoints are called live (no key, nothing is counted); the 3 document tests run only with `RECEIPTEDIT_TEST_KEY` or `RECEIPTEDIT_TEST_KEY_FILE` set.

## Releases

New versions are published to npm by GitHub Actions (`.github/workflows/publish.yml`) with npm trusted publishing, so every version carries an npm provenance statement, which n8n needs for verification. No npm token is stored in the repository.

1. Raise `version` in `package.json` (for example `npm version patch`) and push the commit and tag.
2. Publish a GitHub release for that tag. The workflow lints, builds, tests and runs `npm publish --provenance --access public`.

## Links

- Docs: https://receiptedit.com/developers
- Source: https://github.com/receiptedit/n8n-nodes-receiptedit
- Issues: https://github.com/receiptedit/n8n-nodes-receiptedit/issues
- Support: hello@receiptedit.com

## License

[MIT](LICENSE.md)
