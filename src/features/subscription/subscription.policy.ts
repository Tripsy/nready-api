import SubscriptionEntity from '@/features/subscription/subscription.entity';
import PolicyAbstract from '@/shared/abstracts/policy.abstract';

export class SubscriptionPolicy extends PolicyAbstract {
	constructor() {
		const entity = SubscriptionEntity.NAME;

		super(entity);
	}
}

export const subscriptionPolicy = new SubscriptionPolicy();
