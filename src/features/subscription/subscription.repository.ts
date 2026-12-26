import type { Repository } from 'typeorm';
import dataSource from '@/config/data-source.config';
import { Configuration } from '@/config/settings.config';
import SubscriptionEntity from '@/features/subscription/subscription.entity';
import RepositoryAbstract from '@/shared/abstracts/repository.abstract';

/** A written subscription reference - `S-12` / `s 12`. The shape `order-return.repository.ts` reads. */
const REFERENCE_PATTERN = /^([a-z]{1,10})[\s\-/]?(\d{1,10})$/i;

export class SubscriptionQuery extends RepositoryAbstract<SubscriptionEntity> {
	constructor(repository: Repository<SubscriptionEntity>) {
		super(repository, SubscriptionEntity.NAME);
	}

	/**
	 * The list's one search box: a bare number is the subscription's number in its series, a
	 * written reference (`S-12`) matches through `IDX_subscription_ref`.
	 */
	filterByTerm(term?: string): this {
		const value = term?.trim();

		if (!value) {
			return this;
		}

		if (!Number.isNaN(Number(value))) {
			return this.filterBy('ref_number', Number(value));
		}

		if (value.length < Configuration.get('filter.termMinLength')) {
			return this;
		}

		const reference = REFERENCE_PATTERN.exec(value);

		if (!reference) {
			return this;
		}

		return this.filterRaw(
			'(subscription.ref_code = :term_ref_code AND subscription.ref_number = :term_ref_number)',
			{
				term_ref_code: reference[1].toUpperCase(),
				term_ref_number: Number(reference[2]),
			},
		);
	}
}

export const getSubscriptionRepository = () =>
	dataSource.getRepository(SubscriptionEntity).extend({
		createQuery() {
			return new SubscriptionQuery(this);
		},
	});
