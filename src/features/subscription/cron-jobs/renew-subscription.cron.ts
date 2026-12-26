import { subscriptionRenewalService } from '@/features/subscription/subscription-renewal.service';

export const SCHEDULE_EXPRESSION = '20 * * * *';
export const EXPECTED_RUN_TIME = 120; // seconds

/**
 * Runs the renewal cycle - `SubscriptionRenewalService.run`: ends the subscriptions whose period
 * ran out with auto-renew off, extends the ones whose renewal was paid, and raises or chases the
 * renewals that are due.
 *
 * Hourly rather than daily: a paid renewal is only picked up here, so the run's interval is the
 * longest a client waits to see their period moved on - access itself is never cut by the wait,
 * since a subscription collecting a renewal stays `active`. Batched (`RUN_BATCH` per step) and
 * idempotent: a backlog clears over consecutive runs, and a row that fails is retried on the next.
 *
 * Each due row raises and issues a document, settles the client's money against it and announces
 * the order, so the expected run time is sized for a batch of those, not for the reads.
 */
const renewSubscription = async () => {
	return subscriptionRenewalService.run();
};

export default renewSubscription;
