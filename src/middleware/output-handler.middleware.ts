import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { messageSource } from '@/config/message.setup';
import { Configuration } from '@/config/settings.config';

type OutputData = Record<string, unknown>;
type ZodIssue = z.core.$ZodIssue;

interface OutputWrapperInterface {
	success: boolean;
	message: string;
	/**
	 * The locale key `message` was resolved from, plus its `{{var}}` values - the frontend
	 * translates the key and falls back to `message` when it has no entry. Absent for text
	 * that did not come from `lang()`.
	 */
	message_key?: string;
	message_vars?: Record<string, string>;
	errors: Array<ZodIssue | OutputData>;
	data: OutputData;
	meta: OutputData;
	request?: {
		url: string;
		headers: OutputData;
		method: string;
		query?: OutputData;
		body?: OutputData;
		params?: OutputData;
	};
}

/**
 * Stands in for `data` while the envelope is stringified, then is swapped for the JSON text set
 * through `OutputWrapper.json()`. Random per process, so no payload can contain it by accident.
 */
const RAW_DATA_PLACEHOLDER = `__raw_data_${randomUUID()}__`;

export const outputHandler = (
	req: Request,
	res: Response,
	next: NextFunction,
): void => {
	res.locals.output = new OutputWrapper(req, res);

	next();
};

export class OutputWrapper {
	private readonly result: OutputWrapperInterface;
	private res: Response;
	/** `data` as JSON text, set by `json()` - the envelope splices it in instead of serializing it. */
	private rawData: string | null = null;

	constructor(req: Request, res: Response) {
		this.result = {
			success: false,
			message: '',
			errors: [],
			data: {},
			meta: {},
			request: {
				url: req.originalUrl,
				method: req.method,
				headers: req.headers,
				body: req.body,
				params: req.params,
				query: req.query,
			},
		};

		this.res = res;
	}

	success(value: boolean): this {
		this.result.success = value;

		return this;
	}

	message(value: string): this {
		const source = messageSource(value);

		this.result.message = value;

		// Dropped rather than left `undefined`, so a replaced message never keeps the key
		// of the one before it and the serialized envelope carries no empty fields.
		delete this.result.message_key;
		delete this.result.message_vars;

		if (source) {
			this.result.message_key = source.key;

			if (source.vars) {
				this.result.message_vars = source.vars;
			}
		}

		return this;
	}

	errors(value: Array<ZodIssue | Record<string, unknown>>): this {
		this.result.errors = value;

		return this;
	}

	data(value: unknown, key?: string): this {
		this.rawData = null;

		if (key) {
			(this.result.data as OutputData)[key] = value;
		} else {
			this.result.data = value as OutputData;
		}

		return this;
	}

	/**
	 * Sets the whole of `data` from JSON text that is already serialized - a cached payload from
	 * `CacheProvider.getJson()` - so it is neither parsed nor stringified again. Answer with
	 * `res.type('json').send(res.locals.output.serialize())`; `res.json(output)` still works, but
	 * parses the text back and gives up the saving.
	 */
	json(text: string): this {
		this.rawData = text;
		this.result.data = {};

		return this;
	}

	/**
	 * The envelope as JSON text, with `json()`'s text spliced in as `data` verbatim. Without it,
	 * the same text `res.json(output)` would send.
	 */
	serialize(): string {
		const envelope = this.raw();

		if (this.rawData === null) {
			return JSON.stringify(envelope);
		}

		const rawData = this.rawData;

		envelope.data = RAW_DATA_PLACEHOLDER as unknown as OutputData;

		// A replacer function, so a `$` in the payload is never read as a replacement pattern
		return JSON.stringify(envelope).replace(
			`"${RAW_DATA_PLACEHOLDER}"`,
			() => rawData,
		);
	}

	meta(value: unknown, key?: string): this {
		if (key) {
			(this.result.meta as OutputData)[key] = value;
		} else {
			this.result.meta = value as OutputData;
		}

		return this;
	}

	raw(filter: boolean = true): OutputWrapperInterface {
		// Force success to true
		if ([200, 201, 202, 204].includes(this.res.statusCode)) {
			this.success(true);
		} else {
			// Attach documentation to meta data (Note: `res.locals._documentation` is set via `meta-documentation` middleware)
			if (this.res.locals._documentation) {
				this.result.meta.documentation = this.res.locals._documentation;
			}
		}

		if (filter) {
			const filteredResult: Partial<OutputWrapperInterface> = {
				...this.result,
			};

			if (
				filteredResult.errors &&
				Array.isArray(filteredResult.errors) &&
				filteredResult.errors.length === 0
			) {
				delete filteredResult.errors;
			}

			if (
				filteredResult.data &&
				Object.keys(filteredResult.data).length === 0
			) {
				delete filteredResult.data;
			}

			if (
				filteredResult.meta &&
				Object.keys(filteredResult.meta).length === 0
			) {
				delete filteredResult.meta;
			}

			/*
			 * The echoed request is a debugging aid only. `headers` carries the
			 * `Authorization` bearer token and the cookie jar, so outside debug it is
			 * dropped wholesale rather than field-by-field - reflecting credentials back
			 * to the client (and into any log or error reporter that captures the
			 * response body) is a leak, not a convenience.
			 */
			if (!Configuration.get('app.debug')) {
				delete filteredResult.request;

				return filteredResult as OutputWrapperInterface;
			}

			if (
				filteredResult.request?.body &&
				Object.keys(filteredResult.request.body).length === 0
			) {
				delete filteredResult.request.body;
			} else {
				const sensitiveFields = [
					'password',
					'password_confirm',
					'password_new',
					'password_current',
				];

				sensitiveFields.forEach((field) => {
					if (filteredResult.request?.body?.[field]) {
						filteredResult.request.body[field] = '*****';
					}
				});
			}

			if (
				filteredResult.request?.params &&
				Object.keys(filteredResult.request.params).length === 0
			) {
				delete filteredResult.request.params;
			}

			if (
				filteredResult.request?.query &&
				Object.keys(filteredResult.request.query).length === 0
			) {
				delete filteredResult.request.query;
			}

			return filteredResult as OutputWrapperInterface;
		}

		return structuredClone(this.result);
	}

	/**
	 * When serializing an object, JavaScript looks for a toJSON() property on that specific object.
	 * If the toJSON() property is a function, then that method customizes the JSON serialization behavior.
	 * JavaScript will then serialize the returned value from the toJSON() method.
	 */
	toJSON(): OutputWrapperInterface {
		const envelope = this.raw();

		if (this.rawData !== null) {
			envelope.data = JSON.parse(this.rawData);
		}

		return envelope;
	}
}
