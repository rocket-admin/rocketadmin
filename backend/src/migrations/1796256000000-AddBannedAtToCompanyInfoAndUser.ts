import { MigrationInterface, QueryRunner } from 'typeorm';

// The moderation ban (plan 108). A timestamp, not a flag: the value is the time when the ban
// started, and null means "not banned". The user column is a copy of the company column.
export class AddBannedAtToCompanyInfoAndUser1796256000000 implements MigrationInterface {
	name = 'AddBannedAtToCompanyInfoAndUser1796256000000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`ALTER TABLE "company_info" ADD "bannedAt" TIMESTAMP`);
		await queryRunner.query(`ALTER TABLE "user" ADD "bannedAt" TIMESTAMP`);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "bannedAt"`);
		await queryRunner.query(`ALTER TABLE "company_info" DROP COLUMN "bannedAt"`);
	}
}
