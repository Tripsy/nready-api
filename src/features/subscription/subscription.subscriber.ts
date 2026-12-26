import { EventSubscriber } from 'typeorm';
import SubscriptionEntity from '@/features/subscription/subscription.entity';
import SubscriberAbstract from '@/shared/abstracts/subscriber.abstract';

@EventSubscriber()
export class SubscriptionSubscriber extends SubscriberAbstract<SubscriptionEntity> {
	protected readonly Entity = SubscriptionEntity;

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
