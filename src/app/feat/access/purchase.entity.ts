import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'access_purchases' })
@Index(['userUuid', 'validUntil'])
export class AccessPurchase {
	@PrimaryColumn({ type: 'varchar', length: 255 })
	sessionId: string;

	@Column({ type: 'varchar', length: 36 })
	userUuid: string;

	@Column({ type: 'int' })
	amountCents: number;

	@Column({ type: 'int' })
	accessMonths: number;

	@Column({ type: 'varchar', length: 3 })
	currency: string;

	@Column({ type: 'text', nullable: true })
	checkoutUrl: string | null;

	@Column({ type: 'datetime' })
	checkoutExpiresAt: Date;

	@Column({ type: 'varchar', length: 255, nullable: true, unique: true })
	paymentIntentId: string | null;

	@Column({ type: 'datetime', nullable: true })
	paidAt: Date | null;

	@Column({ type: 'datetime', nullable: true })
	validUntil: Date | null;
}
