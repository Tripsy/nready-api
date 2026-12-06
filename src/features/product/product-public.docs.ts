import { Configuration } from '@/config/settings.config';
import {
	getProductEntityMock,
	productInputPayloads,
} from '@/features/product/product.mock';
import { OrderByEnum } from '@/features/product/product.validator';
import type { productPublicController } from '@/features/product/product-public.controller';
import {
	type ApiInputDocumentation,
	helperApiInputDocumentation,
} from '@/helpers/api-documentation.helper';
import { OrderDirectionEnum } from '@/shared/abstracts/entity.abstract';

/**
 * Its own file rather than a branch of `product.docs.ts`: documentation is found beside its route
 * file and registered under that file's own name, so this is served as `/docs/product-public`.
 *
 * No `withBearerAuth` and no auth errors - the routes are open, and a doc claiming a requirement
 * the route does not have is worse than none.
 */
const entitySample = getProductEntityMock() as unknown as Record<
	string,
	unknown
>;

export const docs: Record<
	keyof typeof productPublicController,
	ApiInputDocumentation
> = {
	read: helperApiInputDocumentation({
		description: 'Get one product from the storefront, by slug',
		success: {
			status: 200,
			description: 'Product details',
			dataSample: {
				...entitySample,
				cover_image: null,
			},
		},
		withErrors: [404],
		request: {
			notes: "Only a sellable product is addressable here - a draft, an unreleased or a withdrawn one answers 404 rather than revealing that it exists. The slug is unique per language. A product whose `composition` is `bundle` also carries `bundle_groups` and `bundle_items`: a group is a choice taking exactly one of its candidates, and a component is either part of the kit (`group_id` null, `is_optional` false), an independent tick box bounded by its own `quantity`, or a candidate for a group. Each component carries its own `variant` and `label`, since it names a variant of another product, and `prices` holds the signed per-currency delta taking it adds to the bundle - usually negative, and applied to the component's own price rather than the bundle's. Prices come per currency on both figures because this route takes no currency; the client picks its market. `id` is what a cart line names the component by. Every product also carries `option_groups` - the questions asked at order time, each bounded by `min_select` / `max_select` (null meaning no upper bound) - whose `options` hold the signed per-currency delta, excluding VAT, each answer adds to the unit price; the chosen option ids go in the cart line's `options`. `vat_rate` is the product's own rate in percent, the one a simple line is taxed at once its options are folded in",
			params: {
				slug: {
					type: 'string',
					required: true,
				},
			},
			query: {
				language: {
					type: 'enum',
					required: false,
					values: Configuration.get('language.supported'),
					condition: "defaults to the request's own language",
				},
			},
			sample: productInputPayloads.publicRead,
		},
	}),
	stock: helperApiInputDocumentation({
		description:
			'Get the stock level of each variant of a storefront product',
		success: {
			status: 200,
			description: 'Stock level per variant',
			dataSample: {
				entries: [
					{ variant_id: 1, stock_status: 'in_stock' },
					{ variant_id: 2, stock_status: 'low_stock' },
					{ variant_id: 3, stock_status: null },
				],
			},
		},
		withErrors: [404],
		request: {
			notes: `A level, never a count: \`in_stock\`, \`low_stock\` (at or under the variant's own \`low_stock_threshold\`; never, when it has none), \`backorder\` (none left, still taking orders) or \`out_of_stock\`. \`null\` means not stated - the variant keeps no stock, or no stock-keeping feature is installed - and a page should then say nothing. A bundle states one level for all its variants, from its components: every always-included one must be there, a choice needs one of its candidates, and an optional component never holds it back. Not cached, unlike the product read - ask it when the page renders. Same sellable rule as the read: anything else answers 404`,
			params: {
				id: {
					type: 'string',
					required: true,
				},
			},
			sample: productInputPayloads.publicStock,
		},
	}),
	find: helperApiInputDocumentation({
		description: 'Get the storefront catalog listing',
		success: {
			status: 200,
			description: 'Product list',
			dataSample: {
				entries: [],
				pagination: {
					page: 1,
					limit: 5,
					has_more: false,
				},
				query: {
					order_by: 'created_at',
					direction: 'DESC',
					limit: 5,
					page: 1,
					filter: {
						term: 'pizza',
						language: 'en',
					},
				},
			},
		},
		request: {
			notes: 'Deliberately narrower than the dashboard listing: there is no workflow, brand or deleted filter, because a visitor can only ever address the sellable window. Each row carries its brand (with the slug a storefront links), every live variant with its own prices, its axis values resolved to the requested language and its own cover image, and the product’s own cover image',
			query: {
				page: {
					type: 'number',
					required: false,
					default: 1,
				},
				limit: {
					type: 'number',
					required: false,
					default: Configuration.get('filter.limit'),
				},
				order_by: {
					type: 'enum',
					required: false,
					values: Object.values(OrderByEnum),
					default: OrderByEnum.CREATED_AT,
				},
				direction: {
					type: 'enum',
					required: false,
					values: Object.values(OrderDirectionEnum),
					default: OrderDirectionEnum.DESC,
				},
				filter: {
					id: {
						type: 'string',
						required: false,
						condition:
							'how a permalink that must survive a re-slug is resolved',
					},
					term: {
						type: 'string',
						required: false,
						condition: `at least ${Configuration.get('filter.termMinLength')} characters; matches the translation and the variant SKUs`,
					},
					category_id: {
						type: 'string',
						required: false,
						condition:
							'matches the category and everything beneath it',
					},
					brand_id: { type: 'string', required: false },
					tag_id: {
						type: 'array',
						required: false,
						format: 'number[]',
						condition: 'any of the tags, not all of them',
					},
					exclude_id: {
						type: 'string',
						required: false,
						condition:
							'the product a related-products box must not recommend - its own',
					},
					attribute: {
						type: 'array',
						required: false,
						format: '[{ label_id: EntityId; value_term_id?: EntityId[]; min?: number; max?: number }]',
						condition:
							'catalog facets; a range is stated in the unit the category declares and is converted before it is compared',
					},
					language: {
						type: 'enum',
						required: false,
						values: Configuration.get('language.supported'),
					},
				},
			},
			sample: productInputPayloads.publicFind,
		},
	}),
};
