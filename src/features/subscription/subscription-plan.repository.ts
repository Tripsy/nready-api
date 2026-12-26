import type { Repository } from 'typeorm';
import dataSource from '@/config/data-source.config';
import { Configuration } from '@/config/settings.config';
import SubscriptionPlanEntity from '@/features/subscription/subscription-plan.entity';
import RepositoryAbstract from '@/shared/abstracts/repository.abstract';

export class SubscriptionPlanQuery extends RepositoryAbstract<SubscriptionPlanEntity> {
	constructor(repository: Repository<SubscriptionPlanEntity>) {
		super(repository, SubscriptionPlanEntity.NAME);
	}

	/**
	 * A plan has no name of its own - it is named by the variant it is sold as - so the search box
	 * matches the variant's SKU. Needs the `variant` join, which `findByFilter` makes.
	 */
	filterByTerm(term?: string): this {
		if (term && term.length >= Configuration.get('filter.termMinLength')) {
			this.filterBy('variant.sku', term, 'ILIKE');
		}

		return this;
	}
}

export const getSubscriptionPlanRepository = () =>
	dataSource.getRepository(SubscriptionPlanEntity).extend({
		createQuery() {
			return new SubscriptionPlanQuery(this);
		},
	});
