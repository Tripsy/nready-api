import type { ArticleSetting } from '@/features/article/article.entity';
import ArticleEntity, {
	ArticleSettingEnum,
} from '@/features/article/article.entity';
import { articleService } from '@/features/article/article.service';
import { registerCategoryChangedHandler } from '@/features/category/category.hooks';
import {
	type Participation,
	ParticipationEnum,
	registerParticipationResolver,
} from '@/shared/registries/target-participation.registry';
import type { EntityId } from '@/shared/types/entity-id.type';

const SETTING_BY_PARTICIPATION: Record<Participation, ArticleSetting> = {
	[ParticipationEnum.RATING]: ArticleSettingEnum.ALLOW_RATING,
	[ParticipationEnum.COMMENT]: ArticleSettingEnum.ALLOW_COMMENTS,
	[ParticipationEnum.COMPLAINT]: ArticleSettingEnum.ALLOW_COMPLAINTS,
};

/**
 * Registers what an article accepts from its readers, so `comment`, `rating` and `complaint` can
 * refuse a write without knowing that this target is an article or where its switches are kept.
 *
 * An article that cannot be found answers `false` for everything: the resolver is asked only on
 * the way into a public write, and a soft-deleted article has no page to write to.
 *
 * Also answers `category`'s change broadcast: the cached article page names its category and
 * carries its slug, so a renamed, deleted or restored category drops the pages filed under it.
 */
export default function registerArticleBootstrap() {
	registerParticipationResolver(
		ArticleEntity.NAME,
		async (entityId: EntityId, participation: Participation) => {
			const settings = await articleService.getSettings(entityId);

			return settings
				? settings[SETTING_BY_PARTICIPATION[participation]]
				: false;
		},
	);

	registerCategoryChangedHandler(ArticleEntity.NAME, ({ ids }) =>
		articleService.cleanPagesForCategories(ids),
	);
}
