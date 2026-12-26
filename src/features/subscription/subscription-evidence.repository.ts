import type { Repository } from 'typeorm';
import dataSource from '@/config/data-source.config';
import SubscriptionEvidenceEntity from '@/features/subscription/subscription-evidence.entity';
import RepositoryAbstract from '@/shared/abstracts/repository.abstract';

export class SubscriptionEvidenceQuery extends RepositoryAbstract<SubscriptionEvidenceEntity> {
	constructor(repository: Repository<SubscriptionEvidenceEntity>) {
		super(repository, SubscriptionEvidenceEntity.NAME);
	}
}

export const getSubscriptionEvidenceRepository = () =>
	dataSource.getRepository(SubscriptionEvidenceEntity).extend({
		createQuery() {
			return new SubscriptionEvidenceQuery(this);
		},
	});
