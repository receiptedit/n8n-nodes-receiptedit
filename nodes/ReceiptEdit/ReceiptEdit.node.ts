import { randomUUID } from 'crypto';
import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

const DEFAULT_BASE_URL = 'https://receiptedit.com';
const MAX_RETRIES = 2;
const MAX_RETRY_DELAY_SECONDS = 60;
const RETRYABLE = new Set(['503:BUSY', '429:RATE_LIMITED', '409:IDEMPOTENCY_IN_PROGRESS']);

const STATES = [
	'Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'Florida', 'Georgia',
	'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland',
	'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey',
	'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina',
	'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming',
];

const LANGUAGES: Array<[string, string]> = [
	['English', 'en'], ['Spanish', 'es'], ['French', 'fr'], ['German', 'de'], ['Portuguese', 'pt'], ['Italian', 'it'],
	['Dutch', 'nl'], ['Hindi', 'hi'], ['Arabic', 'ar'], ['Chinese (Simplified)', 'zh'], ['Japanese', 'ja'],
];

const documentResources = ['invoice', 'receipt'];
const showForDocuments = { resource: documentResources, operation: ['create', 'calculateTotals'] };
const showForFields = { ...showForDocuments, inputMode: ['fields'] };

const documentProperties: INodeProperties[] = [
	{
		displayName: 'Input',
		name: 'inputMode',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: showForDocuments },
		options: [
			{ name: 'Fields', value: 'fields', description: 'Fill in the common fields below' },
			{ name: 'JSON', value: 'json', description: 'Send the whole request body as JSON, with every field from the API docs' },
		],
		default: 'fields',
	},
	{
		displayName: 'Body (JSON)',
		name: 'jsonBody',
		type: 'json',
		required: true,
		displayOptions: { show: { ...showForDocuments, inputMode: ['json'] } },
		default:
			'{\n  "seller": { "name": "Northwind Studio" },\n  "items": [{ "description": "Website design", "quantity": 1, "unit_price": 1200 }],\n  "tax_rate": 8.25\n}',
		description: 'Request body as described at https://receiptedit.com/developers. "output" is set by the Return option.',
	},
	{
		displayName: 'Seller Name',
		name: 'sellerName',
		type: 'string',
		required: true,
		displayOptions: { show: showForFields },
		default: '',
		placeholder: 'Northwind Studio',
		description: 'Your business name. Names of famous brands are refused.',
	},
	{
		displayName: 'Items',
		name: 'items',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		required: true,
		displayOptions: { show: showForFields },
		default: {},
		placeholder: 'Add Item',
		options: [
			{
				displayName: 'Item',
				name: 'item',
				values: [
					{ displayName: 'Description', name: 'description', type: 'string', default: '', required: true },
					{
						displayName: 'Line Tax Rate (%)',
						name: 'tax_rate',
						type: 'number',
						default: -1,
						description: 'Leave at -1 to use the document tax rate',
					},
					{ displayName: 'Quantity', name: 'quantity', type: 'number', default: 1, typeOptions: { minValue: 0 } },
					{ displayName: 'Unit', name: 'unit', type: 'string', default: '', placeholder: 'hours' },
					{ displayName: 'Unit Price', name: 'unit_price', type: 'number', default: 0, typeOptions: { numberPrecision: 4 } },
				],
			},
		],
	},
	{
		displayName: 'Tax Rate (%)',
		name: 'taxRate',
		type: 'number',
		displayOptions: { show: showForFields },
		default: 0,
		typeOptions: { minValue: 0, maxValue: 100, numberPrecision: 4 },
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		displayOptions: { show: showForFields },
		default: {},
		options: [
			{ displayName: 'Accent Color', name: 'accent_color', type: 'color', default: '#2563eb' },
			{ displayName: 'Amount Paid', name: 'amount_paid', type: 'number', default: 0 },
			{ displayName: 'Barcode', name: 'barcode', type: 'string', default: '', description: 'Code 128 barcode text, for example the receipt number' },
			{ displayName: 'Buyer Address', name: 'buyer_address', type: 'string', typeOptions: { rows: 3 }, default: '' },
			{ displayName: 'Buyer Email', name: 'buyer_email', type: 'string', placeholder: 'name@email.com', default: '' },
			{ displayName: 'Buyer Name', name: 'buyer_name', type: 'string', default: '' },
			{ displayName: 'Buyer Tax ID', name: 'buyer_tax_id', type: 'string', default: '' },
			{ displayName: 'Currency', name: 'currency', type: 'string', default: 'USD', description: 'ISO 4217 code, for example USD, EUR or INR' },
			{ displayName: 'Date', name: 'date', type: 'string', default: '', placeholder: '2026-12-19' },
			{ displayName: 'Discount', name: 'discount', type: 'number', default: 0, description: 'Amount taken off the subtotal before tax' },
			{ displayName: 'Discount Percent', name: 'discount_percent', type: 'number', default: 0 },
			{
				displayName: 'Document Type',
				name: 'document_type',
				type: 'options',
				displayOptions: { show: { '/resource': ['invoice'] } },
				options: [
					{ name: 'Credit Note', value: 'credit_note' },
					{ name: 'Estimate', value: 'estimate' },
					{ name: 'Invoice', value: 'invoice' },
					{ name: 'Packing Slip', value: 'packing_slip' },
					{ name: 'Proforma Invoice', value: 'proforma' },
					{ name: 'Purchase Order', value: 'purchase_order' },
					{ name: 'Quote', value: 'quote' },
				],
				default: 'invoice',
			},
			{
				displayName: 'Document Type',
				name: 'receipt_document_type',
				type: 'options',
				displayOptions: { show: { '/resource': ['receipt'] } },
				options: [
					{ name: 'Donation Receipt', value: 'donation_receipt' },
					{ name: 'Receipt', value: 'receipt' },
					{ name: 'Rent Receipt', value: 'rent_receipt' },
				],
				default: 'receipt',
			},
			{ displayName: 'Due Date', name: 'due_date', type: 'string', default: '', placeholder: '2027-01-18', displayOptions: { show: { '/resource': ['invoice'] } } },
			{
				displayName: 'File Format',
				name: 'format',
				type: 'options',
				options: [
					{ name: 'PDF', value: 'pdf' },
					{ name: 'PNG', value: 'png' },
				],
				default: 'pdf',
			},
			{
				displayName: 'Language',
				name: 'language',
				type: 'options',
				options: LANGUAGES.map(([name, value]) => ({ name, value })),
				default: 'en',
				description: 'Language of the printed labels',
			},
			{
				displayName: 'Layout',
				name: 'layout',
				type: 'options',
				displayOptions: { show: { '/resource': ['invoice'] } },
				options: [
					{ name: 'Classic', value: 'classic' },
					{ name: 'Modern', value: 'modern' },
				],
				default: 'classic',
			},
			{
				displayName: 'Layout',
				name: 'receipt_layout',
				type: 'options',
				displayOptions: { show: { '/resource': ['receipt'] } },
				options: [
					{ name: 'Simple (Full Page)', value: 'simple' },
					{ name: 'Thermal (80 Mm)', value: 'thermal' },
				],
				default: 'thermal',
			},
			{ displayName: 'Locale', name: 'locale', type: 'string', default: '', placeholder: 'en-US', description: 'Formats numbers and dates' },
			{ displayName: 'Notes', name: 'notes', type: 'string', typeOptions: { rows: 3 }, default: '' },
			{ displayName: 'Number', name: 'number', type: 'string', default: '', placeholder: 'INV-1001' },
			{ displayName: 'Payment Details', name: 'payment_details', type: 'string', typeOptions: { rows: 2 }, default: '', displayOptions: { show: { '/resource': ['invoice'] } } },
			{ displayName: 'Payment Method', name: 'payment_method', type: 'string', default: '', placeholder: 'Card', displayOptions: { show: { '/resource': ['receipt'] } } },
			{ displayName: 'Prices Include Tax', name: 'prices_include_tax', type: 'boolean', default: false },
			{ displayName: 'QR Code', name: 'qr_code', type: 'string', default: '', description: 'Payment link, website or any text up to 1000 characters' },
			{ displayName: 'Seller Address', name: 'seller_address', type: 'string', typeOptions: { rows: 3 }, default: '' },
			{ displayName: 'Seller Email', name: 'seller_email', type: 'string', placeholder: 'name@email.com', default: '' },
			{ displayName: 'Seller Phone', name: 'seller_phone', type: 'string', default: '' },
			{ displayName: 'Seller Tax ID', name: 'seller_tax_id', type: 'string', default: '' },
			{ displayName: 'Seller Website', name: 'seller_website', type: 'string', default: '' },
			{ displayName: 'Shipping', name: 'shipping', type: 'number', default: 0 },
			{ displayName: 'Tax Label', name: 'tax_label', type: 'string', default: 'Tax' },
			{ displayName: 'Terms', name: 'terms', type: 'string', typeOptions: { rows: 2 }, default: '', displayOptions: { show: { '/resource': ['invoice'] } } },
			{ displayName: 'Time', name: 'time', type: 'string', default: '', placeholder: '14:05', displayOptions: { show: { '/resource': ['receipt'] } } },
			{ displayName: 'Tip', name: 'tip', type: 'number', default: 0, displayOptions: { show: { '/resource': ['receipt'] } } },
			{ displayName: 'Title', name: 'title', type: 'string', default: '', description: 'Heading printed on the document' },
			{ displayName: 'Valid Until', name: 'valid_until', type: 'string', default: '', placeholder: '2027-01-31', description: 'For quotes, estimates and proforma invoices', displayOptions: { show: { '/resource': ['invoice'] } } },
		],
	},
	{
		displayName: 'E-Invoice Format',
		name: 'einvoiceFormat',
		type: 'options',
		displayOptions: { show: { resource: ['invoice'], operation: ['create', 'calculateTotals'], inputMode: ['fields'] } },
		options: [
			{ name: 'Factur-X PDF', value: 'facturx', description: 'Factur-X / ZUGFeRD 2 PDF (EN 16931) with the XML inside' },
			{ name: 'None (Plain PDF or PNG)', value: 'none' },
			{ name: 'Peppol BIS Billing 3.0 XML', value: 'peppol' },
			{ name: 'XRechnung 3.0 CII XML', value: 'xrechnung_cii' },
			{ name: 'XRechnung 3.0 UBL XML', value: 'xrechnung' },
			{ name: 'ZUGFeRD PDF', value: 'zugferd', description: 'Same file as Factur-X' },
		],
		default: 'none',
		description: 'Make an EU e-invoice. Needs net prices, a number, a date, and the seller and buyer address with country. Every file is checked against the official rules.',
	},
	{
		displayName: 'E-Invoice Fields',
		name: 'einvoiceFields',
		type: 'collection',
		placeholder: 'Add Field',
		displayOptions: {
			show: { resource: ['invoice'], operation: ['create', 'calculateTotals'], inputMode: ['fields'] },
			hide: { einvoiceFormat: ['none'] },
		},
		default: {},
		options: [
			{ displayName: 'Account Name', name: 'account_name', type: 'string', default: '' },
			{ displayName: 'BIC', name: 'bic', type: 'string', default: '' },
			{ displayName: 'Buyer City', name: 'buyer_city', type: 'string', default: '' },
			{ displayName: 'Buyer Country', name: 'buyer_country', type: 'string', default: '', placeholder: 'DE', description: 'Two-letter country code' },
			{ displayName: 'Buyer Electronic Address', name: 'buyer_electronic_address', type: 'string', default: '', description: 'Email or Peppol ID like 0088:5798000000001' },
			{ displayName: 'Buyer Postal Code', name: 'buyer_postal_code', type: 'string', default: '' },
			{ displayName: 'Buyer Reference', name: 'buyer_reference', type: 'string', default: '', description: 'Required for XRechnung (the Leitweg-ID). Peppol needs this or Order Reference.' },
			{ displayName: 'Buyer Street', name: 'buyer_street', type: 'string', default: '' },
			{ displayName: 'Delivery Date', name: 'delivery_date', type: 'string', default: '', placeholder: '2026-12-19' },
			{ displayName: 'Exemption Reason', name: 'exemption_reason', type: 'string', default: '', description: 'Why there is no VAT (required for exempt lines)' },
			{ displayName: 'IBAN', name: 'iban', type: 'string', default: '', description: 'XRechnung needs payment details' },
			{ displayName: 'Order Reference', name: 'order_reference', type: 'string', default: '' },
			{ displayName: 'Seller City', name: 'seller_city', type: 'string', default: '' },
			{ displayName: 'Seller Company ID', name: 'seller_company_id', type: 'string', default: '', placeholder: 'HRB 12345 B' },
			{ displayName: 'Seller Contact Name', name: 'seller_contact_name', type: 'string', default: '', description: 'XRechnung needs the seller contact name, phone and email' },
			{ displayName: 'Seller Country', name: 'seller_country', type: 'string', default: '', placeholder: 'DE', description: 'Two-letter country code' },
			{ displayName: 'Seller Electronic Address', name: 'seller_electronic_address', type: 'string', default: '', description: 'Email or Peppol ID like 0088:5798000000001' },
			{ displayName: 'Seller Postal Code', name: 'seller_postal_code', type: 'string', default: '' },
			{ displayName: 'Seller Street', name: 'seller_street', type: 'string', default: '' },
			{
				displayName: 'Zero Rate Category',
				name: 'zero_rate_category',
				type: 'options',
				default: 'Z',
				description: 'VAT category for lines without VAT',
				options: [
					{ name: 'Exempt (E)', value: 'E' },
					{ name: 'Export Outside the EU (G)', value: 'G' },
					{ name: 'Intra-EU Supply (K)', value: 'K' },
					{ name: 'Outside the Scope of VAT (O)', value: 'O' },
					{ name: 'Reverse Charge (AE)', value: 'AE' },
					{ name: 'Zero Rated (Z)', value: 'Z' },
				],
			},
		],
	},
	{
		displayName: 'Input Binary Field',
		name: 'einvoiceBinaryProperty',
		type: 'string',
		required: true,
		displayOptions: { show: { resource: ['eInvoice'], operation: ['validate'] } },
		default: 'data',
		hint: 'The name of the input binary field that holds the XML or PDF e-invoice',
	},
	{
		displayName: 'Return',
		name: 'output',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: documentResources, operation: ['create'] } },
		options: [
			{ name: 'File', value: 'file', description: 'Return the PDF, PNG or e-invoice XML as binary data' },
			{ name: 'Download Link', value: 'link', description: 'Return JSON with a download URL that works for 24 hours' },
		],
		default: 'file',
	},
	{
		displayName: 'Put Output File in Field',
		name: 'binaryPropertyName',
		type: 'string',
		required: true,
		displayOptions: { show: { resource: documentResources, operation: ['create'], output: ['file'] } },
		default: 'data',
		hint: 'The name of the output binary field to put the file in',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		displayOptions: { show: { resource: documentResources, operation: ['create'] } },
		default: {},
		options: [
			{
				displayName: 'Idempotency Key',
				name: 'idempotencyKey',
				type: 'string',
				default: '',
				description: 'Any unique value, for example an order number. The same key and body return the same document for 24 hours. Left empty, a random key is used for each item, so retries never make two documents.',
			},
		],
	},
];

type ApiAnswer = { status: number; headers: IDataObject; body: Buffer };

function header(headers: IDataObject, name: string): string | undefined {
	const value = headers[name] ?? headers[name.toLowerCase()];
	if (Array.isArray(value)) return String(value[0]);
	return value === undefined || value === null ? undefined : String(value);
}

function parseJson(body: Buffer): IDataObject | undefined {
	try {
		return JSON.parse(body.toString('utf8')) as IDataObject;
	} catch {
		return undefined;
	}
}

function cleanObject(value: IDataObject): IDataObject {
	const out: IDataObject = {};
	for (const [key, entry] of Object.entries(value)) {
		if (entry === '' || entry === undefined || entry === null) continue;
		out[key] = entry;
	}
	return out;
}

function bodyFromFields(this: IExecuteFunctions, itemIndex: number, resource: string): IDataObject {
	const extra = this.getNodeParameter('additionalFields', itemIndex, {}) as IDataObject;
	const rawItems = (this.getNodeParameter('items', itemIndex, {}) as IDataObject).item as IDataObject[] | undefined;
	const items = (rawItems ?? []).map((line) => {
		const entry: IDataObject = cleanObject({ description: line.description, quantity: line.quantity, unit_price: line.unit_price, unit: line.unit });
		if (typeof line.tax_rate === 'number' && line.tax_rate >= 0) entry.tax_rate = line.tax_rate;
		return entry;
	});
	const pick = (key: string) => extra[key];
	const seller = cleanObject({
		name: this.getNodeParameter('sellerName', itemIndex) as string,
		address: pick('seller_address'),
		email: pick('seller_email'),
		phone: pick('seller_phone'),
		website: pick('seller_website'),
		tax_id: pick('seller_tax_id'),
	});
	const buyer = cleanObject({ name: pick('buyer_name'), address: pick('buyer_address'), email: pick('buyer_email'), tax_id: pick('buyer_tax_id') });
	const body: IDataObject = {
		seller,
		items,
		tax_rate: this.getNodeParameter('taxRate', itemIndex, 0) as number,
	};
	if (Object.keys(buyer).length) body.buyer = buyer;
	const simple = ['format', 'language', 'number', 'date', 'currency', 'locale', 'title', 'tax_label', 'notes', 'barcode', 'qr_code', 'accent_color'];
	const invoiceOnly = ['document_type', 'layout', 'due_date', 'valid_until', 'terms', 'payment_details'];
	const receiptOnly = ['time', 'payment_method'];
	for (const key of [...simple, ...(resource === 'invoice' ? invoiceOnly : receiptOnly)]) {
		const value = pick(key);
		if (value !== undefined && value !== '') body[key] = value;
	}
	if (resource === 'receipt') {
		if (pick('receipt_document_type')) body.document_type = pick('receipt_document_type');
		if (pick('receipt_layout')) body.layout = pick('receipt_layout');
		if (typeof pick('tip') === 'number' && (pick('tip') as number) > 0) body.tip = pick('tip');
	}
	for (const key of ['discount', 'discount_percent', 'shipping', 'amount_paid']) {
		const value = pick(key);
		if (typeof value === 'number' && value > 0) body[key] = value;
	}
	if (pick('prices_include_tax') === true) body.prices_include_tax = true;
	if (resource === 'invoice') {
		const format = this.getNodeParameter('einvoiceFormat', itemIndex, 'none') as string;
		if (format && format !== 'none') {
			const e = this.getNodeParameter('einvoiceFields', itemIndex, {}) as IDataObject;
			const addTo = (party: IDataObject, prefix: string) => {
				for (const key of ['street', 'city', 'postal_code', 'country', 'contact_name', 'company_id', 'electronic_address']) {
					const value = e[`${prefix}_${key}`];
					if (value !== undefined && value !== '') party[key] = value;
				}
				return party;
			};
			addTo(seller, 'seller');
			const fullBuyer = addTo(buyer, 'buyer');
			if (Object.keys(fullBuyer).length) body.buyer = fullBuyer;
			const payment = cleanObject({ iban: e.iban, bic: e.bic, account_name: e.account_name });
			const einvoice: IDataObject = cleanObject({
				format,
				buyer_reference: e.buyer_reference,
				order_reference: e.order_reference,
				delivery_date: e.delivery_date,
				zero_rate_category: e.zero_rate_category,
				exemption_reason: e.exemption_reason,
			});
			if (Object.keys(payment).length) einvoice.payment = payment;
			body.einvoice = einvoice;
		}
	}
	return body;
}

function documentBody(this: IExecuteFunctions, itemIndex: number, resource: string): IDataObject {
	const mode = this.getNodeParameter('inputMode', itemIndex, 'fields') as string;
	if (mode === 'fields') return bodyFromFields.call(this, itemIndex, resource);
	const raw = this.getNodeParameter('jsonBody', itemIndex) as string | IDataObject;
	if (typeof raw !== 'string') return { ...raw };
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		parsed = undefined;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new NodeOperationError(this.getNode(), 'Body (JSON) must be a JSON object', { itemIndex });
	}
	return parsed as IDataObject;
}

async function credentialBaseUrl(this: IExecuteFunctions): Promise<string> {
	const credentials = await this.getCredentials('receiptEditApi');
	return String(credentials.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

async function callApi(
	this: IExecuteFunctions,
	itemIndex: number,
	method: IHttpRequestMethods,
	url: string,
	body: IDataObject | undefined,
	authenticated: boolean,
	idempotencyKey?: string,
	rawBody?: { data: Buffer; contentType: string },
): Promise<ApiAnswer> {
	const headers: IDataObject = { Accept: 'application/json, application/pdf, image/png, application/xml' };
	if (rawBody) headers['Content-Type'] = rawBody.contentType;
	else if (body !== undefined) headers['Content-Type'] = 'application/json';
	if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
	const options: IHttpRequestOptions = {
		method,
		url,
		headers,
		body: rawBody ? rawBody.data : body === undefined ? undefined : JSON.stringify(body),
		json: false,
		encoding: 'arraybuffer',
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	for (let attempt = 0; ; attempt++) {
		const response = (authenticated
			? await this.helpers.httpRequestWithAuthentication.call(this, 'receiptEditApi', options)
			: await this.helpers.httpRequest(options)) as { statusCode: number; headers: IDataObject; body: Buffer | ArrayBuffer | string };
		const raw = response.body;
		const buffer = Buffer.isBuffer(raw) ? raw : typeof raw === 'string' ? Buffer.from(raw) : Buffer.from(new Uint8Array(raw));
		const answer: ApiAnswer = { status: response.statusCode, headers: response.headers ?? {}, body: buffer };
		if (answer.status >= 200 && answer.status < 300) return answer;
		const json = parseJson(buffer);
		const error = (json?.error ?? {}) as IDataObject | string;
		const code = typeof error === 'string' ? error.toUpperCase() : String(error.code ?? `HTTP_${answer.status}`);
		const message = typeof error === 'string' ? String(json?.message ?? code) : String(error.message ?? `HTTP ${answer.status}`);
		const retryAfterHeader = header(answer.headers, 'retry-after');
		const wait = retryAfterHeader === undefined ? 1 : Number(retryAfterHeader);
		if (attempt < MAX_RETRIES && RETRYABLE.has(`${answer.status}:${code}`) && Number.isFinite(wait) && wait <= MAX_RETRY_DELAY_SECONDS) {
			await sleep(Math.max(0, wait) * 1000);
			continue;
		}
		const field = typeof error === 'string' ? undefined : (error.field as string | undefined);
		const details = typeof error === 'string' || !Array.isArray(error.details) ? [] : (error.details as IDataObject[]);
		const notes = [
			field ? `Field: ${field}` : '',
			...details.slice(0, 20).map((issue) => [issue.rule, issue.message].filter(Boolean).join(': ')),
		].filter(Boolean);
		throw new NodeApiError(this.getNode(), (json ?? { message }) as JsonObject, {
			itemIndex,
			httpCode: String(answer.status),
			message: `${code}: ${message}`,
			description: notes.length ? notes.join('\n') : undefined,
		});
	}
}

function documentMeta(answer: ApiAnswer, idempotencyKey: string): IDataObject {
	const remaining = header(answer.headers, 'x-ratelimit-remaining-month');
	return cleanObject({
		document_id: header(answer.headers, 'x-receiptedit-document-id'),
		total: header(answer.headers, 'x-receiptedit-total'),
		remaining_month: remaining === undefined ? undefined : Number(remaining),
		replayed: header(answer.headers, 'idempotent-replayed') === 'true',
		idempotency_key: idempotencyKey,
	});
}

export class ReceiptEdit implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'ReceiptEdit',
		name: 'receiptEdit',
		icon: { light: 'file:receiptedit.svg', dark: 'file:receiptedit.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Make invoice and receipt PDFs and EU e-invoices, work out totals and look up US sales tax with the free ReceiptEdit API',
		defaults: { name: 'ReceiptEdit' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'receiptEditApi',
				required: true,
				displayOptions: { show: { resource: documentResources, operation: ['create'] } },
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'E-Invoice', value: 'eInvoice', description: 'Check XRechnung, Peppol, Factur-X and ZUGFeRD files' },
					{ name: 'Invoice', value: 'invoice', description: 'Invoices, quotes, estimates, credit notes, purchase orders and packing slips' },
					{ name: 'Layout', value: 'layout' },
					{ name: 'Receipt', value: 'receipt' },
					{ name: 'Sales Tax', value: 'salesTax', description: 'US sales tax rates by state or ZIP code' },
				],
				default: 'invoice',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['invoice'] } },
				options: [
					{ name: 'Calculate Totals', value: 'calculateTotals', description: 'Work out the totals without making a file (no key needed)', action: 'Calculate invoice totals' },
					{ name: 'Create', value: 'create', description: 'Make the document as a PDF, PNG or EU e-invoice', action: 'Create an invoice' },
				],
				default: 'create',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['receipt'] } },
				options: [
					{ name: 'Calculate Totals', value: 'calculateTotals', description: 'Work out the totals without making a file (no key needed)', action: 'Calculate receipt totals' },
					{ name: 'Create', value: 'create', description: 'Make the receipt as a PDF or PNG', action: 'Create a receipt' },
				],
				default: 'create',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['salesTax'] } },
				options: [
					{ name: 'Get', value: 'get', description: 'Rates and notes for one state', action: 'Get sales tax for a state' },
					{ name: 'Get by ZIP', value: 'getByZip', description: 'Combined state and local rate for a US ZIP code', action: 'Get sales tax for a ZIP code' },
					{ name: 'Get Many', value: 'getAll', description: 'Get base and average rates for many states (all 50)', action: 'Get many sales tax rates' },
				],
				default: 'get',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['layout'] } },
				options: [
					{ name: 'Get Many', value: 'getAll', description: 'Layouts, document types and languages', action: 'Get many layouts' },
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['eInvoice'] } },
				options: [
					{ name: 'Validate', value: 'validate', description: 'Check an e-invoice file against the official rules (no key needed, nothing stored)', action: 'Validate an e invoice' },
				],
				default: 'validate',
			},
			{
				displayName: 'ZIP Code',
				name: 'zip',
				type: 'string',
				required: true,
				displayOptions: { show: { resource: ['salesTax'], operation: ['getByZip'] } },
				default: '',
				placeholder: '98101',
				description: '5-digit US ZIP code. ZIP+4 like 98101-2034 also works.',
			},
			{
				displayName: 'State',
				name: 'state',
				type: 'options',
				required: true,
				displayOptions: { show: { resource: ['salesTax'], operation: ['get'] } },
				options: STATES.map((name) => ({ name, value: name.toLowerCase().replace(/ /g, '-') })),
				default: 'california',
				description: 'Choose from the list, or use an expression with a state slug, name or two-letter code',
			},
			...documentProperties,
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;
				const operation = this.getNodeParameter('operation', itemIndex) as string;

				if (resource === 'eInvoice') {
					const property = this.getNodeParameter('einvoiceBinaryProperty', itemIndex, 'data') as string;
					const binary = this.helpers.assertBinaryData(itemIndex, property);
					const data = await this.helpers.getBinaryDataBuffer(itemIndex, property);
					const declared = String(binary.mimeType || '');
					const contentType = /pdf|xml/.test(declared)
						? declared.split(';')[0]
						: data.subarray(0, 4).toString('latin1') === '%PDF'
							? 'application/pdf'
							: 'application/xml';
					const answer = await callApi.call(this, itemIndex, 'POST', `${DEFAULT_BASE_URL}/api/v1/einvoices/validate`, undefined, false, undefined, { data, contentType });
					returnData.push({ json: { ...(parseJson(answer.body) ?? {}), file_name: binary.fileName }, pairedItem: { item: itemIndex } });
					continue;
				}

				if (resource === 'salesTax' || resource === 'layout') {
					let path = '/api/v1/layouts';
					if (resource === 'salesTax' && operation === 'getByZip') {
						const zip = String(this.getNodeParameter('zip', itemIndex, '')).trim();
						if (!/^\d{5}(-?\d{4})?$/.test(zip)) {
							throw new NodeOperationError(this.getNode(), 'ZIP Code must be a 5-digit US ZIP code, for example 98101 or 98101-2034', { itemIndex });
						}
						path = `/api/v1/sales-tax/zip/${encodeURIComponent(zip)}`;
					} else if (resource === 'salesTax') {
						const state = String(this.getNodeParameter('state', itemIndex, '')).trim().toLowerCase().replace(/[\s_]+/g, '-');
						path = operation === 'get' ? `/api/v1/sales-tax/${encodeURIComponent(state)}` : '/api/v1/sales-tax';
					}
					const answer = await callApi.call(this, itemIndex, 'GET', `${DEFAULT_BASE_URL}${path}`, undefined, false);
					const json = parseJson(answer.body) ?? {};
					if (resource === 'salesTax' && operation === 'getAll') {
						for (const state of (json.states as IDataObject[]) ?? []) {
							returnData.push({ json: { ...state, rates_as_of: json.rates_as_of, attribution: json.attribution }, pairedItem: { item: itemIndex } });
						}
					} else {
						returnData.push({ json, pairedItem: { item: itemIndex } });
					}
					continue;
				}

				if (!documentResources.includes(resource)) {
					throw new NodeOperationError(this.getNode(), `Unknown resource "${resource}"`, { itemIndex });
				}
				const path = resource === 'invoice' ? '/api/v1/invoices' : '/api/v1/receipts';
				const body = documentBody.call(this, itemIndex, resource);

				if (operation === 'calculateTotals') {
					delete body.output;
					const answer = await callApi.call(this, itemIndex, 'POST', `${DEFAULT_BASE_URL}${path}/totals`, body, false);
					returnData.push({ json: parseJson(answer.body) ?? {}, pairedItem: { item: itemIndex } });
					continue;
				}
				if (operation !== 'create') {
					throw new NodeOperationError(this.getNode(), `Unknown operation "${operation}"`, { itemIndex });
				}

				const output = this.getNodeParameter('output', itemIndex, 'file') as string;
				const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
				const idempotencyKey = String(options.idempotencyKey || '') || randomUUID();
				body.output = output;
				const baseUrl = await credentialBaseUrl.call(this);
				const answer = await callApi.call(this, itemIndex, 'POST', `${baseUrl}${path}`, body, true, idempotencyKey);
				const meta = documentMeta(answer, idempotencyKey);

				if (output === 'link') {
					returnData.push({ json: { ...(parseJson(answer.body) ?? {}), ...meta }, pairedItem: { item: itemIndex } });
					continue;
				}
				const binaryPropertyName = this.getNodeParameter('binaryPropertyName', itemIndex, 'data') as string;
				const contentType = header(answer.headers, 'content-type') ?? 'application/pdf';
				const disposition = header(answer.headers, 'content-disposition') ?? '';
				const extension = contentType.includes('png') ? 'png' : contentType.includes('xml') ? 'xml' : 'pdf';
				const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `${resource}.${extension}`;
				const binary = await this.helpers.prepareBinaryData(answer.body, fileName, contentType);
				returnData.push({ json: { ...meta, file_name: fileName }, binary: { [binaryPropertyName]: binary }, pairedItem: { item: itemIndex } });
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: itemIndex } });
					continue;
				}
				if (error instanceof NodeApiError) {
					throw new NodeApiError(this.getNode(), error.errorResponse as JsonObject, {
						itemIndex,
						httpCode: error.httpCode ?? undefined,
						message: error.message,
						description: error.description ?? undefined,
					});
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex });
			}
		}

		return [returnData];
	}
}
