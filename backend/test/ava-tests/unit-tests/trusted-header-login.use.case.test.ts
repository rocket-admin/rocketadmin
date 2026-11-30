import { ForbiddenException } from '@nestjs/common';
import test from 'ava';
import { CompanyInfoEntity } from '../../../src/entities/company-info/company-info.entity.js';
import { UserRoleEnum } from '../../../src/entities/user/enums/user-role.enum.js';
import { UserEntity } from '../../../src/entities/user/user.entity.js';
import { SignInStatusEnum } from '../../../src/entities/user-sign-in-audit/enums/sign-in-status.enum.js';
import { Messages } from '../../../src/exceptions/text/messages.js';
import { TrustedHeaderLoginUseCase } from '../../../src/selfhosted-operations/application/use-cases/trusted-header-login.use.case.js';

// The use case runs against in-memory repositories. The e2e tests cannot reach the creation paths,
// because the shared test database always holds more than one company.

type Fixture = {
	useCase: TrustedHeaderLoginUseCase;
	users: Array<UserEntity>;
	companies: Array<CompanyInfoEntity>;
	audits: Array<{ status: SignInStatusEnum; failureReason?: string }>;
};

function makeUseCase(initialUsers: Array<UserEntity>, initialCompanies: Array<CompanyInfoEntity>): Fixture {
	const users = [...initialUsers];
	const companies = [...initialCompanies];
	const audits: Fixture['audits'] = [];
	let nextId = 1;
	const userRepository = {
		findAllUsersWithEmail: async (email: string) => users.filter((u) => u.email === email.toLowerCase()),
		count: async () => {
			// Give parallel requests a chance to run between the check and the insert.
			await new Promise((resolve) => setImmediate(resolve));
			return users.length;
		},
		saveRegisteringUser: async (data: { email: string; name: string; role: UserRoleEnum; isActive: boolean }) => {
			const user = new UserEntity();
			user.id = `user-${nextId++}`;
			user.email = data.email.toLowerCase();
			user.name = data.name;
			user.role = data.role;
			user.isActive = data.isActive;
			user.suspended = false;
			user.isOTPEnabled = false;
			users.push(user);
			return user;
		},
		saveUserEntity: async (user: UserEntity) => user,
	};
	const companyInfoRepository = {
		find: async ({ take }: { take: number }) => companies.slice(0, take),
		save: async (company: CompanyInfoEntity) => {
			companies.push(company);
			return company;
		},
		findCompanyInfoByUserId: async (userId: string) => users.find((u) => u.id === userId)?.company ?? null,
	};
	const signInAuditService = {
		createSignInAuditRecord: async (record: { status: SignInStatusEnum; failureReason?: string }) => {
			audits.push(record);
		},
	};
	const useCase = new TrustedHeaderLoginUseCase(
		{ userRepository, companyInfoRepository } as any,
		signInAuditService as any,
	);
	return { useCase, users, companies, audits };
}

function company(id: string): CompanyInfoEntity {
	const entity = new CompanyInfoEntity();
	entity.id = id;
	return entity;
}

function existingUser(email: string, owner: CompanyInfoEntity): UserEntity {
	const user = new UserEntity();
	user.id = `existing-${email}`;
	user.email = email;
	user.role = UserRoleEnum.ADMIN;
	user.isActive = true;
	user.suspended = false;
	user.isOTPEnabled = false;
	user.company = owner;
	return user;
}

test('auto-create adds an unknown email to the only company with the USER role', async (t) => {
	const acme = company('acme');
	const { useCase, users, audits } = makeUseCase([existingUser('admin@example.com', acme)], [acme]);

	const token = await useCase.execute({ email: ' New.Person@Example.com ', autoCreateUsers: true });

	t.truthy(token.token);
	const created = users.find((u) => u.email === 'new.person@example.com');
	t.truthy(created);
	t.is(created.role, UserRoleEnum.USER);
	t.is(created.company, acme);
	t.is(created.name, 'new.person');
	t.deepEqual(
		audits.map((a) => a.status),
		[SignInStatusEnum.SUCCESS],
	);

	// The next sign-in finds the user and does not make a second one.
	await useCase.execute({ email: 'new.person@example.com', autoCreateUsers: true });
	t.is(users.filter((u) => u.email === 'new.person@example.com').length, 1);
});

test('auto-create makes the first user the administrator of a new company', async (t) => {
	const { useCase, users, companies } = makeUseCase([], []);

	await useCase.execute({ email: 'first@example.com', autoCreateUsers: true });

	t.is(users.length, 1);
	t.is(users[0].role, UserRoleEnum.ADMIN);
	t.is(companies.length, 1);
	t.is(users[0].company, companies[0]);
});

test('auto-create refuses when the instance has more than one company', async (t) => {
	const { useCase, users, audits } = makeUseCase([], [company('a'), company('b')]);

	const error = await t.throwsAsync(() => useCase.execute({ email: 'x@example.com', autoCreateUsers: true }), {
		instanceOf: ForbiddenException,
	});
	t.is(error.message, Messages.TRUSTED_HEADER_NO_SINGLE_COMPANY);
	t.is(users.length, 0);
	t.is(audits[0].failureReason, Messages.TRUSTED_HEADER_NO_SINGLE_COMPANY);
});

test('auto-create refuses users without a company when other users exist', async (t) => {
	const orphan = existingUser('orphan@example.com', undefined);
	const { useCase, users } = makeUseCase([orphan], []);

	await t.throwsAsync(() => useCase.execute({ email: 'x@example.com', autoCreateUsers: true }), {
		instanceOf: ForbiddenException,
		message: Messages.TRUSTED_HEADER_NO_SINGLE_COMPANY,
	});
	t.is(users.length, 1);
});

test('without auto-create an unknown email is refused and no user is made', async (t) => {
	const acme = company('acme');
	const { useCase, users } = makeUseCase([], [acme]);

	await t.throwsAsync(() => useCase.execute({ email: 'x@example.com', autoCreateUsers: false }), {
		instanceOf: ForbiddenException,
		message: Messages.TRUSTED_HEADER_USER_NOT_FOUND,
	});
	t.is(users.length, 0);
});

test('an invalid email is refused before any lookup', async (t) => {
	const { useCase, users } = makeUseCase([], []);

	for (const email of ['not-an-email', 'a@example.com, b@example.com']) {
		await t.throwsAsync(() => useCase.execute({ email, autoCreateUsers: true }), {
			instanceOf: ForbiddenException,
			message: Messages.TRUSTED_HEADER_INVALID_EMAIL,
		});
	}
	t.is(users.length, 0);
});

test('parallel first sign-ins make one administrator and one company', async (t) => {
	const { useCase: first, users, companies } = makeUseCase([], []);
	// A second use case object shares the repositories, the same as two requests.
	const second = Object.create(first) as TrustedHeaderLoginUseCase;

	await Promise.all([
		first.execute({ email: 'a@example.com', autoCreateUsers: true }),
		second.execute({ email: 'b@example.com', autoCreateUsers: true }),
		first.execute({ email: 'a@example.com', autoCreateUsers: true }),
	]);

	t.is(companies.length, 1);
	t.is(users.length, 2);
	t.deepEqual(users.map((u) => u.role).sort(), [UserRoleEnum.ADMIN, UserRoleEnum.USER]);
});
