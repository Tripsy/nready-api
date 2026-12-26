import SubscriptionEntity from '@/features/subscription/subscription.entity';
import PolicyAbstract from '@/shared/abstracts/policy.abstract';

/**
 * Gated on `subscription` rather than on a permission of its own: a plan is the terms
 * subscriptions are sold under, managed by whoever manages subscriptions. A separate entry would
 * be a second switch nobody remembers to grant - and the docs of this route module are gated on
 * the `subscription` folder already.
 */
export class SubscriptionPlanPolicy extends PolicyAbstract {
	constructor() {
		const entity = SubscriptionEntity.NAME;

		super(entity);
	}
}

export const subscriptionPlanPolicy = new SubscriptionPlanPolicy();
