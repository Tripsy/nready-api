import { expect } from '@jest/globals';
import type { Request, Response } from 'express';
import { OutputWrapper } from '@/middleware/output-handler.middleware';

/**
 * `OutputWrapper.json()` puts already-serialized text in `data` so a cached payload is spliced
 * into the envelope as it is, never parsed and stringified again. Both ways out of the wrapper -
 * `serialize()` and `res.json(output)` through `toJSON()` - have to describe the same envelope.
 */

function buildWrapper(statusCode = 200): OutputWrapper {
	const req = {
		originalUrl: '/public/products',
		method: 'GET',
		headers: {},
		body: {},
		params: {},
		query: {},
	} as unknown as Request;

	const res = { statusCode, locals: {} } as unknown as Response;

	return new OutputWrapper(req, res);
}

describe('OutputWrapper.json', () => {
	const payload = '{"entries":[{"label":"Cost $1 & $&"}],"total":1}';

	it('splices the text in verbatim as data', () => {
		const output = buildWrapper().meta(true, 'isCached').json(payload);
		const text = output.serialize();

		expect(text).toContain(`"data":${payload}`);
		expect(JSON.parse(text)).toEqual({
			success: true,
			message: '',
			data: JSON.parse(payload),
			meta: { isCached: true },
		});
	});

	it('serializes to the same envelope res.json would send', () => {
		const output = buildWrapper().json(payload);

		expect(JSON.parse(output.serialize())).toEqual(
			JSON.parse(JSON.stringify(output)),
		);
	});

	it('a later data() replaces the text', () => {
		const output = buildWrapper().json(payload).data({ fresh: true });

		expect(JSON.parse(output.serialize()).data).toEqual({ fresh: true });
	});

	it('serializes without json() exactly like res.json', () => {
		const output = buildWrapper().data({ a: 1 });

		expect(output.serialize()).toBe(JSON.stringify(output));
	});
});
