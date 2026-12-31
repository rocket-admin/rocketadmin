<script setup lang="ts">
// Port of frontend/src/app/components/login. Email first: "Next" looks up the user's companies. One
// company shows the password at once. Several companies show a company picker. A temporary sign-in
// response replaces the form with the 2FA code step. The auth store redirects after a successful
// sign-in (startSession → /connections-list).
import { computed, reactive, ref } from 'vue';
import AuthHeader from '@/components/auth/AuthHeader.vue';
import { trackAuthEvent } from '@/components/auth/analytics';
import { isValidEmail } from '@/components/auth/validity';
import AppAlert from '@/components/shared/AppAlert.vue';
import { UiButton, UiField, UiInput, UiSelect, UiSkeleton } from '@/components/ui';
import { environment } from '@/environment';
import type { ExistingAuthUser } from '@/models/user';
import { type AuthResponse, type CompanyOption, useAuthStore } from '@/stores/auth';
import { emailErrors } from '@/validators/email.validator';

const auth = useAuthStore();

const isSaas = environment.saas;

const user = reactive<ExistingAuthUser>({ email: '', password: '', companyId: '' });
const userCompanies = ref<CompanyOption[] | null>(null);
const isLoadingUserCompanies = ref(false);
const authCode = ref('');
const submitting = ref(false);
const isPasswordFieldShown = ref(false);
const is2FAShown = ref(false);
/** Angular's `loginForm.form.pristine`: nothing has been typed yet. */
const dirty = ref(false);
const emailTouched = ref(false);

const showPassword = computed(() => isPasswordFieldShown.value || Boolean(user.companyId));
const emailError = computed(() => (emailErrors(user.email) ? 'Invalid email format.' : undefined));
const formInvalid = computed(() => !isValidEmail(user.email) || (showPassword.value && !user.password));
const companyOptions = computed(() =>
	(userCompanies.value ?? []).map((option) => ({ value: option.id, label: option.name })),
);

function onSubmit() {
	if (user.companyId && user.password) loginUser();
	else requestUserCompanies();
}

async function requestUserCompanies() {
	isLoadingUserCompanies.value = true;
	try {
		const companies = await auth.fetchUserCompanies(user.email);
		trackAuthEvent('Login: companies is received', { count: companies.length });
		userCompanies.value = companies;
		if (companies.length === 1 && companies[0]) {
			isPasswordFieldShown.value = true;
			user.companyId = companies[0].id;
		}
	} catch {
		// The store has shown the error.
	} finally {
		isLoadingUserCompanies.value = false;
	}
}

async function loginUser() {
	submitting.value = true;
	let response: AuthResponse;
	try {
		response = await auth.loginUser({ ...user });
	} catch {
		trackAuthEvent('Login: login unsuccessful');
		return;
	} finally {
		submitting.value = false;
	}
	if (response.isTemporary) is2FAShown.value = true;
	trackAuthEvent('Login: login success');
}

async function loginWith2FA() {
	submitting.value = true;
	try {
		await auth.loginWith2FA(authCode.value);
		trackAuthEvent('Login: login with 2fa success');
	} catch {
		trackAuthEvent('Login: login with 2fa unsuccessful');
	} finally {
		submitting.value = false;
	}
}

function onEmailInput(value: string) {
	user.email = value;
	dirty.value = true;
}

function onPasswordInput(value: string) {
	user.password = value;
	dirty.value = true;
}
</script>

<template>
	<div class="login">
		<AppAlert class="login__alert" />

		<div class="login__page">
			<form
				v-show="!is2FAShown"
				class="login__form"
				novalidate
				@submit.prevent="onSubmit"
			>
				<AuthHeader greeting="Welcome back to">
					<template v-if="!userCompanies">
						To log in, please start by entering your email address and click next to continue.
					</template>
					<template v-else-if="userCompanies.length > 1">
						Please select the company or organization you wish to log into and click next to continue.
					</template>
				</AuthHeader>

				<div class="login__fields">
					<UiField label="Email" :error="emailTouched ? emailError : undefined" required class="login__email">
						<UiInput
							type="email"
							name="email"
							placeholder="Email"
							autocomplete="email"
							data-testid="login-email-input"
							:model-value="user.email"
							@update:model-value="onEmailInput"
							@change="trackAuthEvent('Login: email is changed')"
							@blur="emailTouched = true"
						/>
					</UiField>

					<UiSkeleton v-if="isLoadingUserCompanies" shape="control" height="2.75rem" class="login__loader" />

					<UiField v-if="userCompanies && userCompanies.length > 1" label="Company" class="login__companies">
						<UiSelect
							:model-value="user.companyId || null"
							:options="companyOptions"
							placeholder="Company"
							data-testid="login-company-select"
							@update:model-value="user.companyId = typeof $event === 'string' ? $event : ''"
						/>
					</UiField>

					<UiField v-if="showPassword" label="Password" required class="login__password">
						<UiInput
							type="password"
							name="password"
							placeholder="Password"
							autocomplete="current-password"
							data-testid="login-password-input"
							:model-value="user.password"
							@update:model-value="onPasswordInput"
							@change="trackAuthEvent('Login: password is changed')"
						/>
					</UiField>
				</div>

				<div class="login__actions">
					<UiButton
						v-if="!user.companyId"
						type="submit"
						variant="secondary"
						class="login__submit"
						data-testid="login-next-button"
						:disabled="submitting || user.email === ''"
					>
						{{ submitting ? 'Submitting' : 'Next' }}
					</UiButton>

					<UiButton
						v-if="showPassword"
						type="submit"
						class="login__submit"
						data-testid="login-button"
						:disabled="submitting || formInvalid || !dirty"
						@click="trackAuthEvent('Login: login is clicked')"
					>
						{{ submitting ? 'Submitting' : 'Log in' }}
					</UiButton>

					<RouterLink v-if="!isSaas" to="/forget-password" class="login__link" data-testid="forgot-password-link">
						Reset password
					</RouterLink>
				</div>
			</form>

			<form v-if="is2FAShown" class="login__otp" @submit.prevent="loginWith2FA">
				<h2 class="login__otp-title">Enter 2nd factor code</h2>
				<UiField label="Enter the code from your authenticator">
					<UiInput
						v-model="authCode"
						name="code"
						autocomplete="one-time-code"
						inputmode="numeric"
						data-testid="login-otp-input"
					/>
				</UiField>
				<UiButton type="submit" :disabled="submitting" data-testid="login-otp-button">Verify</UiButton>
			</form>
		</div>
	</div>
</template>

<style scoped>
.login {
	position: relative;
	min-height: calc(100vh - var(--header-height) - var(--footer-height));
	padding: var(--space-4);
}

.login__alert {
	margin-bottom: var(--space-4);
}

.login__page {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	min-height: inherit;
}

.login__form {
	display: flex;
	flex-direction: column;
	align-items: center;
	width: clamp(22.5rem, 30%, 37.5rem);
}

.login__fields {
	display: flex;
	flex-direction: column;
	gap: var(--space-4);
	width: 100%;
}

.login__actions {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--space-4);
	width: 100%;
	margin-top: var(--space-10);
}

.login__submit {
	width: 22.5rem;
	max-width: 100%;
}

.login__link {
	margin-top: var(--space-8);
	color: var(--color-accent);
	text-decoration: none;
}

.login__link:hover {
	text-decoration: underline;
}

.login__otp {
	display: flex;
	flex-direction: column;
	gap: var(--space-4);
	width: 25rem;
	max-width: 100%;
}

.login__otp-title {
	margin: 0 0 var(--space-4);
	font-family: var(--font-display);
	font-size: var(--text-xl);
	font-weight: var(--weight-semibold);
	text-align: center;
	color: var(--color-ink);
}

@media (width <= 600px) {
	.login {
		padding: 0;
	}

	.login__page {
		justify-content: flex-start;
	}

	.login__form {
		align-items: stretch;
		gap: var(--space-2);
		width: 100%;
		padding: var(--space-10) 9vw;
	}

	.login__submit {
		width: 100%;
	}
}
</style>
