import { registerCategoryMovedHandler } from '@/features/category/category.hooks';
import { productCategoryAttributeService } from '@/features/product/product-category-attribute.service';

/**
 * Answers `category`'s move notification. A product inherits attribute definitions from its
 * categories' ancestors, read through the closure table, so a move changes what a cached layout
 * and a cached product page should hold without any definition being written - see
 * `ProductCategoryAttributeService.cleanCategoryStorefrontCache`.
 *
 * The whole layout group goes rather than the entries naming the moved subtree: a key is a
 * digest of a category set, so it cannot be matched by id, and a move is rare enough that one
 * pass over the keyspace is the cheaper thing to keep correct. The product pages are id-keyed,
 * so only those linked into the moved subtree go.
 */
export default function registerProductBootstrap() {
	registerCategoryMovedHandler(({ ids }) =>
		productCategoryAttributeService.cleanCategoryStorefrontCache(ids),
	);
}
