import { NotAllowedError } from '@/exceptions';
import ImageEntity, {
	type ImageSection,
	sectionPermissionEntity,
} from '@/features/image/image.entity';
import PolicyAbstract from '@/shared/abstracts/policy.abstract';
import type { AuthContext } from '@/shared/types/express';

export type ImageSectionOperation = 'create' | 'read' | 'update' | 'delete';

export class ImagePolicy extends PolicyAbstract {
	constructor() {
		const entity = ImageEntity.NAME;

		super(entity);
	}

	/**
	 * Whether the caller may act on a section's files under that section's own permission
	 * (`product.update`, `article.update`, ...) rather than on `image`: uploading a product
	 * photo is an edit of the product.
	 */
	public hasSectionPermission(
		auth: AuthContext,
		section: ImageSection,
		operation: ImageSectionOperation,
	): boolean {
		return (
			this.isAdmin(auth) ||
			this.hasPermission(
				auth,
				sectionPermissionEntity(section),
				operation,
			)
		);
	}

	public checkSectionPermission(
		auth: AuthContext,
		section: ImageSection,
		operation: ImageSectionOperation,
	): void {
		this.requiredAuth(auth);

		if (!this.hasSectionPermission(auth, section, operation)) {
			throw new NotAllowedError();
		}
	}
}

export const imagePolicy = new ImagePolicy();
