import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

// Body and response of the company ban bridges (plan 108). The saas owns the ban operation and
// calls these routes with the microservice JWT. The routes do no authorization of their own.

export class SaasBanCompanyDto {
	@ApiProperty({
		required: false,
		description: 'The time of the ban, as the saas stored it. The core keeps the first value. Absent means "now".',
	})
	@IsOptional()
	@IsDateString()
	bannedAt?: string;
}

export class SaasBannedCompanyUserRO {
	@ApiProperty()
	id: string;

	@ApiProperty({ nullable: true, type: String })
	email: string | null;
}

export class SaasCompanyBanRO {
	@ApiProperty()
	companyId: string;

	@ApiProperty({ nullable: true, type: Date, description: 'Null when the company is not banned.' })
	bannedAt: Date | null;

	@ApiProperty({ description: 'False when the company was already in the requested state.' })
	changed: boolean;

	@ApiProperty({ type: SaasBannedCompanyUserRO, isArray: true, description: 'Each user of the company.' })
	users: Array<SaasBannedCompanyUserRO>;
}

export class SaasSetCompanyBanDs {
	companyId: string;
	banned: boolean;
	bannedAt?: Date;
}
