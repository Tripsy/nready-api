import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddressCityRequired1797556930000 implements MigrationInterface {
	name = 'AddressCityRequired1797556930000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`ALTER TABLE "address" DROP CONSTRAINT "FK_714a4ca3cfd66a718b5f7c3fee5"`,
		);
		await queryRunner.query(
			`ALTER TABLE "address" ALTER COLUMN "city_id" SET NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "address" ADD CONSTRAINT "FK_714a4ca3cfd66a718b5f7c3fee5" FOREIGN KEY ("city_id") REFERENCES "place"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`ALTER TABLE "address" DROP CONSTRAINT "FK_714a4ca3cfd66a718b5f7c3fee5"`,
		);
		await queryRunner.query(
			`ALTER TABLE "address" ALTER COLUMN "city_id" DROP NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "address" ADD CONSTRAINT "FK_714a4ca3cfd66a718b5f7c3fee5" FOREIGN KEY ("city_id") REFERENCES "place"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
		);
	}
}
