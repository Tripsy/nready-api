import { createNotification } from '@/helpers/hook.helper';

/**
 * What `vat-rate` tells the features that bake a gross price into a cached payload, after the
 * write has committed.
 *
 * A rate is resolved per country and VAT category for everything priced in it, so no reference
 * narrows which rows a change reaches - the notification names none. `product` answers: its page
 * and listing carry gross prices (`attachGrossPrices`). It depends on `vat-rate` and registers
 * from its bootstrap, so `vat-rate` imports nothing of it.
 *
 * Raised on every write - create, update, delete - whatever its date. A row dated ahead takes over
 * at the start of its day with no write at all, which this cannot announce: a cached payload is
 * kept correct across that boundary only by its TTL.
 */
const vatRateChanged = createNotification<Record<string, never>>(
	'A handler failed for a changed VAT rate',
);

export const registerVatRateChangedHandler = vatRateChanged.register;

/** Raised once per write, after commit; nothing without an answering feature. */
export const notifyVatRateChanged = (): Promise<void> =>
	vatRateChanged.notify({});
