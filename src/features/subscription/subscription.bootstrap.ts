import { registerBillableSourceProvider } from '@/features/invoice/invoice.hooks';
import { InvoiceSourceTypeEnum } from '@/features/invoice/invoice-source.entity';
import {
	type OrderConfirmedPayload,
	registerOrderSubscriptionsHandler,
} from '@/features/order/order.hooks';
import { subscriptionService } from '@/features/subscription/subscription.service';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * Starts the subscriptions an order bought when it is confirmed, and registers a subscription as
 * something billed on a document of its own, once per period.
 *
 * Nothing is listed for an order (`listBillable`), so confirming one raises no subscription
 * document: the first period is an ordinary order line, billed on the order's own document. Each
 * later period is raised by the renewal cron, or by an operator through `POST /invoices`, and is
 * billed on the one line `SubscriptionService.findBillable` states from the copied terms - capped
 * at them on a draft.
 *
 * Starting runs after the confirm has committed, and a failure is logged rather than undoing it
 * (`createNotification`): the order stands confirmed, and an operator starts the subscription by
 * hand (`POST /subscriptions`) from the line that was missed.
 */
export default function registerSubscriptionBootstrap() {
	registerOrderSubscriptionsHandler(
		async (payload: OrderConfirmedPayload) => {
			await subscriptionService.startForOrder(payload.order_id);
		},
	);

	registerBillableSourceProvider(InvoiceSourceTypeEnum.SUBSCRIPTION, {
		billedOnce: false,

		listBillable: () => Promise.resolve([]),

		findBillable: (sourceId: EntityId) =>
			subscriptionService.findBillable(sourceId),

		getLineCaps: (sourceIds: readonly EntityId[]) =>
			subscriptionService.getLineCaps(sourceIds),
	});
}
