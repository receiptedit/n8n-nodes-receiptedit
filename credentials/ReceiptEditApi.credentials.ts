import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class ReceiptEditApi implements ICredentialType {
	name = 'receiptEditApi';

	displayName = 'ReceiptEdit API';

	icon: Icon = { light: 'file:../nodes/ReceiptEdit/receiptedit.svg', dark: 'file:../nodes/ReceiptEdit/receiptedit.dark.svg' };

	documentationUrl = 'https://receiptedit.com/developers';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 're_live_...',
			description: 'Free key from https://receiptedit.com/account/developer',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://receiptedit.com',
			description: 'Leave as is unless you test against another server',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// The key is checked before the body is read, so an unfinished JSON body is answered with
	// 400 INVALID_INPUT for a good key and 401 or 403 for a bad one. No document is made or counted.
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "")}}',
			url: '/api/v1/invoices',
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: '{',
			json: false,
			ignoreHttpStatusErrors: true,
		},
		rules: [
			{ type: 'responseSuccessBody', properties: { key: 'error.code', value: 'INVALID_KEY', message: 'This API key is not valid' } },
			{ type: 'responseSuccessBody', properties: { key: 'error.code', value: 'KEY_REVOKED', message: 'This API key was revoked' } },
			{ type: 'responseSuccessBody', properties: { key: 'error.code', value: 'KEY_BLOCKED', message: 'This API key is blocked' } },
			{ type: 'responseSuccessBody', properties: { key: 'error.code', value: 'KEY_REQUIRED', message: 'Enter your API key' } },
		],
	};
}
