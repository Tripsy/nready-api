import { EventSubscriber } from 'typeorm';
import SubscriptionPlanEntity from '@/features/subscription/subscription-plan.entity';
import SubscriberAbstract from '@/shared/abstracts/subscriber.abstract';

@EventSubscriber()
export class SubscriptionPlanSubscriber extends SubscriberAbstract<SubscriptionPlanEntity> {
	protected readonly Entity = SubscriptionPlanEntity;

	constructor() {
		super();

		this.config = {
			afterInsert: true,
			afterUpdate: true,
			beforeRemove: true,
			afterSoftRemove: true,
		};
	}
}
