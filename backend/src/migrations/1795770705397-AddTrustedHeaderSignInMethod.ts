import { MigrationInterface, QueryRunner } from 'typeorm';

// The sign-in audit records a sign-in through a trusted proxy header, for example Tailscale Serve.
export class AddTrustedHeaderSignInMethod1795770705397 implements MigrationInterface {
	name = 'AddTrustedHeaderSignInMethod1795770705397';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`ALTER TYPE "public"."signInAudit_signinmethod_enum" ADD VALUE IF NOT EXISTS 'trusted_header'`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		// Postgres cannot remove one value from an enum type. Remove the records, then make the type again.
		await queryRunner.query(`DELETE FROM "signInAudit" WHERE "signInMethod" = 'trusted_header'`);
		await queryRunner.query(`ALTER TABLE "signInAudit" ALTER COLUMN "signInMethod" DROP DEFAULT`);
		await queryRunner.query(
			`ALTER TYPE "public"."signInAudit_signinmethod_enum" RENAME TO "signInAudit_signinmethod_enum_old"`,
		);
		await queryRunner.query(
			`CREATE TYPE "public"."signInAudit_signinmethod_enum" AS ENUM('email', 'google', 'github', 'saml', 'otp')`,
		);
		await queryRunner.query(
			`ALTER TABLE "signInAudit" ALTER COLUMN "signInMethod" TYPE "public"."signInAudit_signinmethod_enum" USING "signInMethod"::text::"public"."signInAudit_signinmethod_enum"`,
		);
		await queryRunner.query(`ALTER TABLE "signInAudit" ALTER COLUMN "signInMethod" SET DEFAULT 'email'`);
		await queryRunner.query(`DROP TYPE "public"."signInAudit_signinmethod_enum_old"`);
	}
}
