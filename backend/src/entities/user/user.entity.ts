import {
	AfterLoad,
	BeforeInsert,
	BeforeUpdate,
	Column,
	Entity,
	JoinTable,
	ManyToMany,
	ManyToOne,
	OneToMany,
	OneToOne,
	PrimaryGeneratedColumn,
	Relation,
} from 'typeorm';
import { Encryptor } from '../../helpers/encryption/encryptor.js';
import { UserAiChatEntity } from '../ai/ai-conversation-history/user-ai-chat/user-ai-chat.entity.js';
import { UserApiKeyEntity } from '../api-key/api-key.entity.js';
import { CompanyInfoEntity } from '../company-info/company-info.entity.js';
import { ConnectionEntity } from '../connection/connection.entity.js';
import { EmailVerificationEntity } from '../email/email-verification.entity.js';
import { GroupEntity } from '../group/group.entity.js';
import { SecretAccessLogEntity } from '../secret-access-log/secret-access-log.entity.js';
import { PersonalTableSettingsEntity } from '../table-settings/personal-table-settings/personal-table-settings.entity.js';
import { UserActionEntity } from '../user-actions/user-action.entity.js';
import { SignInAuditEntity } from '../user-sign-in-audit/sign-in-audit.entity.js';
import { ExternalRegistrationProviderEnum } from './enums/external-registration-provider.enum.js';
import { UserRoleEnum } from './enums/user-role.enum.js';
import { EmailChangeEntity } from './user-email/email-change.entity.js';
import { GitHubUserIdentifierEntity } from './user-github-identifier/github-user-identifier.entity.js';
import { UserInvitationEntity } from './user-invitation/user-invitation.entity.js';
import { PasswordResetEntity } from './user-password/password-reset.entity.js';

@Entity('user')
export class UserEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column({ default: null })
	email: string;

	@Column({ type: 'varchar', default: null })
	password: string | null;

	@Column({ type: 'varchar', default: null })
	name: string | null;

	@Column({ default: false, type: 'boolean' })
	suspended: boolean;

	// The moderation ban of the company of this user (plan 108). Null means "not banned". The value
	// is a copy of `company_info.bannedAt`, so the auth middlewares need no join.
	@Column({ type: 'timestamp', nullable: true, default: null })
	bannedAt: Date | null;

	@BeforeInsert()
	async hashPassword() {
		if (this.password) {
			this.password = await Encryptor.hashUserPassword(this.password);
		}
		this.emailToLowerCase();
	}

	// Not columns. The seed ciphertext as loaded and its decrypted form, so that a save with an
	// unchanged seed writes the stored ciphertext back as it is. V1 decryption is not
	// authenticated: with a wrong key it returns garbage, and a re-encryption of that garbage
	// would destroy a recoverable seed. Only a changed seed is encrypted anew (as V2).
	private otpSecretKeyAtRest: string | null = null;
	private otpSecretKeyLoaded: string | null = null;

	// The hook encrypts the OTP seed whenever it is set, not only after enrollment. Before this rule
	// a user who never completed verify-otp kept a clear-text seed at rest (ADR 01 §5.1).
	@BeforeInsert()
	@BeforeUpdate()
	encryptOtpSecretKey() {
		if (this.otpSecretKey && !Encryptor.isEncrypted(this.otpSecretKey)) {
			const unchanged = this.otpSecretKeyAtRest !== null && this.otpSecretKey === this.otpSecretKeyLoaded;
			this.otpSecretKey = unchanged ? this.otpSecretKeyAtRest : Encryptor.encryptData(this.otpSecretKey);
		}
		this.emailToLowerCase();
	}

	@AfterLoad()
	decryptOtpSecretKey() {
		if (this.otpSecretKey && Encryptor.isEncrypted(this.otpSecretKey)) {
			this.otpSecretKeyAtRest = this.otpSecretKey;
			this.otpSecretKey = Encryptor.decryptData(this.otpSecretKey);
			this.otpSecretKeyLoaded = this.otpSecretKey;
		}
		this.emailToLowerCase();
	}

	@Column({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
	createdAt: Date;

	@Column({ type: 'varchar', default: null })
	gclid: string | null;

	@Column({ default: false, type: 'boolean' })
	isOTPEnabled: boolean;

	@Column({ type: 'varchar', default: null })
	otpSecretKey: string | null;

	@OneToMany(
		(_) => ConnectionEntity,
		(connection) => connection.author,
	)
	@JoinTable()
	connections: Relation<ConnectionEntity>[];

	@ManyToOne(
		(_) => CompanyInfoEntity,
		(company) => company.users,
		{ onDelete: 'SET NULL' },
	)
	@JoinTable()
	company: Relation<CompanyInfoEntity>;

	@ManyToMany(
		(_) => GroupEntity,
		(group) => group.users,
	)
	@JoinTable()
	groups: Relation<GroupEntity>[];

	@OneToOne(
		(_) => UserActionEntity,
		(user_action) => user_action.user,
	)
	user_action: Relation<UserActionEntity>;

	@OneToOne(
		(_) => EmailVerificationEntity,
		(email_verification) => email_verification.user,
	)
	email_verification: Relation<EmailVerificationEntity>;

	@OneToOne(
		(_) => PasswordResetEntity,
		(password_reset) => password_reset.user,
	)
	password_reset: Relation<PasswordResetEntity>;

	@OneToOne(
		(_) => EmailChangeEntity,
		(email_change) => email_change.user,
	)
	email_change: Relation<EmailChangeEntity>;

	@OneToOne(
		(_) => UserInvitationEntity,
		(user_invitation) => user_invitation.user,
	)
	user_invitation: Relation<UserInvitationEntity>;

	@OneToOne(
		(_) => GitHubUserIdentifierEntity,
		(github_user_identifier) => github_user_identifier.user,
	)
	github_user_identifier: Relation<GitHubUserIdentifierEntity>;

	@OneToMany(
		(_) => UserApiKeyEntity,
		(api_key) => api_key.user,
	)
	api_keys: Relation<UserApiKeyEntity>[];

	@OneToMany(
		(_) => SignInAuditEntity,
		(signInAudit) => signInAudit.user,
	)
	signInAudits: Relation<SignInAuditEntity>[];

	@OneToMany(
		(_) => SecretAccessLogEntity,
		(secretAccessLog) => secretAccessLog.user,
	)
	secretAccessLogs: Relation<SecretAccessLogEntity>[];

	@OneToMany(
		(_) => PersonalTableSettingsEntity,
		(personal_table_settings) => personal_table_settings.connection,
	)
	personal_table_settings: Relation<PersonalTableSettingsEntity>[];

	@OneToMany(
		(_) => UserAiChatEntity,
		(ai_chat) => ai_chat.user,
	)
	ai_chats: Relation<UserAiChatEntity>[];

	@Column({ default: false, type: 'boolean' })
	isActive: boolean;

	@Column('enum', {
		nullable: false,
		enum: UserRoleEnum,
		default: UserRoleEnum.USER,
	})
	role: UserRoleEnum;

	@Column('enum', {
		nullable: true,
		enum: ExternalRegistrationProviderEnum,
		default: null,
	})
	externalRegistrationProvider: ExternalRegistrationProviderEnum | null;

	@Column({ type: 'varchar', default: null })
	samlNameId: string | null;

	@Column({ default: true, type: 'boolean' })
	showTestConnections: boolean;

	private emailToLowerCase() {
		if (this.email) {
			this.email = this.email.toLowerCase();
		}
	}
}
