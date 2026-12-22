import { MigrationInterface, QueryRunner } from "typeorm";

export class UserPasswordExpire1797950000000 implements MigrationInterface {
    name = 'UserPasswordExpire1797950000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "user" ADD "password_expire_at" TIMESTAMP`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "password_expire_at"`);
    }

}
