import {
	Column,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	OneToMany,
} from 'typeorm';
import type ClientEntity from '@/features/client/client.entity';
import type { ClientAddressSnapshot } from '@/features/client-address/client-address.entity';
import type {
	DiscountSnapshot,
	DiscountType,
} from '@/features/discount/discount.entity';
import type OrderLineEntity from '@/features/order/order-line.entity';
import { EntityAbstract } from '@/shared/abstracts/entity.abstract';
import type { StatusTransitions } from '@/shared/types/common.type';
import type { EntityId } from '@/shared/types/entity-id.type';

export const OrderStatusEnum = {
	PENDING: 'pending', // Placed - by a checkout or from the back office - and awaiting acceptance; lines may still be adjusted
	CONFIRMED: 'confirmed', // Accepted by the business; shipping may begin
	COMPLETED: 'completed', // Fulfilled and settled
	CANCELED: 'canceled', // Withdrawn before fulfillment
} as const;

export type OrderStatus =
	(typeof OrderStatusEnum)[keyof typeof OrderStatusEnum];

/**
 * Allowed status transition configuration.
 *
 * The line runs one way: an order is placed, accepted, fulfilled. Every order enters at `pending`,
 * whether a checkout raised it or an operator typed it up, and `pending` is the one state whose
 * lines may still be adjusted - quantities corrected, a missing item added - before the business
 * accepts it. Nothing returns to `pending`: confirming is what fixes the contents, and reopening a
 * confirmed order would let them be edited out from under that acceptance.
 *
 * **`canceled` stays reachable from `confirmed`**, unlike `grn`, where confirming already moved
 * stock and cancelling has to post reversals. Confirming an order moves nothing: stock leaves on
 * the shipping transition, not here (see `shipping.entity.ts`, `warehouse_id`), so an order
 * canceled before it ships has nothing to undo. A shipment already under way is `shipping`'s
 * own status machine to resolve.
 *
 * **`completed` is terminal.** An order that goes wrong afterwards is corrected on the money, not
 * on the document - a reversal of the invoice, which refunds what was paid on it. Cancelling a
 * fulfilled order would leave goods delivered against a document claiming they never were.
 */
export const STATUS_TRANSITIONS: StatusTransitions<OrderStatus> = {
	[OrderStatusEnum.PENDING]: [
		OrderStatusEnum.CONFIRMED,
		OrderStatusEnum.CANCELED,
	],
	[OrderStatusEnum.CONFIRMED]: [
		OrderStatusEnum.COMPLETED,
		OrderStatusEnum.CANCELED,
	],
	[OrderStatusEnum.COMPLETED]: [
		// Allow nothing
	],
	[OrderStatusEnum.CANCELED]: [
		// Allow nothing
	],
};

/**
 * How the client said they will pay. Recorded as a choice only - nothing here charges, captures or
 * reconciles a payment; `cash_flow` and `invoice` carry the money once it moves.
 */
/**
 * A discount an operator typed on a back-office document, in the document's currency.
 *
 * On a line an `amount` is per unit, as a catalog rule's is; order-wide it is taken off the basket
 * once and apportioned like a campaign.
 */
export type ManualDiscount = {
	type: DiscountType;
	value: number;
};

/**
 * The billing address as the order keeps it: a client-address snapshot plus the country's ISO
 * 3166-1 alpha-2 code. The code is what discount country conditions match against
 * (`rules/discount.md` §1); `address_country` is the country's name for the printed page, and the
 * order service derives it from the code so the two cannot disagree.
 */
export type OrderBillingAddress = ClientAddressSnapshot & {
	country_code: string | null;
};

export const OrderPaymentMethodEnum = {
	CASH_ON_DELIVERY: 'cash_on_delivery',
	CARD: 'card',
	BANK_TRANSFER: 'bank_transfer',
} as const;

export type OrderPaymentMethod =
	(typeof OrderPaymentMethodEnum)[keyof typeof OrderPaymentMethodEnum];

const ENTITY_TABLE_NAME = 'order';

@Entity({
	name: ENTITY_TABLE_NAME,
	schema: 'public',
	comment: 'Stores order information',
})
// Series plus sequential number, matching `invoice` and `grn` - one numbering scheme across every
// document the business issues
@Index('IDX_order_ref', ['ref_code', 'ref_number'], {
	unique: true,
	where: 'deleted_at IS NULL',
})
// The soft-deleted orders alone - a handful of rows. The stock reservation sum anti-joins against
// it (`StockReservationService.sumReserved`), so the cost of leaving deleted orders out does not
// grow with every order ever placed
@Index('IDX_order_deleted', ['id'], { where: 'deleted_at IS NOT NULL' })
export default class OrderEntity extends EntityAbstract {
	static readonly NAME: string = ENTITY_TABLE_NAME;
	static readonly HAS_CACHE: boolean = true;

	@Column('uuid', { nullable: false })
	@Index('IDX_order_client_id')
	client_id!: EntityId;

	@Column('varchar', {
		length: 10,
		nullable: false,
		comment: 'Series code allocated from document_series, e.g. ORD',
	})
	ref_code!: string;

	@Column('int', {
		nullable: false,
		comment: 'Sequential number within the series',
	})
	ref_number!: number;

	@Column({
		type: 'enum',
		enum: OrderStatusEnum,
		default: OrderStatusEnum.PENDING,
		nullable: false,
	})
	@Index('IDX_order_status')
	status!: OrderStatus;

	/**
	 * Null on a back-office document: an operator composing an order by phone agrees goods and
	 * prices, and how it is settled is not always known at that point. A checkout always states one.
	 */
	@Column({
		type: 'enum',
		enum: OrderPaymentMethodEnum,
		nullable: true,
	})
	payment_method!: OrderPaymentMethod | null;

	/**
	 * Where the order is billed - the order's own copy, not a reference to the client's address
	 * book. A checkout copies the address the buyer picked; an operator may then correct it field
	 * by field while the order is pending and unbilled, without touching what the client keeps on
	 * file, and removing an address from the book never reaches an order.
	 *
	 * Null on a back-office document raised before a billing address is agreed. The counterparty's
	 * own details are not copied here; they are read through `client_id`. An invoice raised from the
	 * order freezes both into `invoice.billing_details`, after which this stops changing (the update
	 * answers 409).
	 */
	@Column('jsonb', {
		nullable: true,
		comment:
			'Billing address snapshot, editable while the order is unbilled',
	})
	billing_address!: OrderBillingAddress | null;

	@Column('text', { nullable: true })
	notes!: string | null;

	/**
	 * The order-wide discount an operator typed, in place of the catalog's campaign - the same
	 * `DiscountSnapshot` each line carries a share of (`manual: true`, scope `order`), with
	 * `reduction` stating what it took off the whole document. Written in the transaction that
	 * writes those shares, so the two agree; the lines stay the figure VAT and totals are read
	 * from, and this is the record of what was granted.
	 *
	 * Kept even at a zero `reduction` - where the floors absorbed it - because it is also the
	 * operator's terms, carried over when the lines are next rewritten. Null on every checkout
	 * order and on a back-office one left to the catalog, whose campaign lives on the lines alone.
	 */
	@Column('jsonb', {
		nullable: true,
		comment: 'Order-wide manual discount snapshot',
	})
	discount!: DiscountSnapshot | null;

	// RELATIONS
	@ManyToOne('ClientEntity', {
		onDelete: 'RESTRICT',
	})
	@JoinColumn({ name: 'client_id' })
	client!: ClientEntity;

	@OneToMany(
		'OrderLineEntity',
		(orderLine: OrderLineEntity) => orderLine.order,
	)
	order_lines?: OrderLineEntity[];
}
