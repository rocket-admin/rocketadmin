import { MigrationInterface, QueryRunner } from 'typeorm';

// An email change token expires. A row that exists before this migration gets the time of the migration.
export class AddCreatedAtToEmailChange1798736432000 implements MigrationInterface {
	name = 'AddCreatedAtToEmailChange1798736432000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`ALTER TABLE "email_change" ADD "createdAt" TIMESTAMP NOT NULL DEFAULT now()`);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`ALTER TABLE "email_change" DROP COLUMN "createdAt"`);
	}
}
