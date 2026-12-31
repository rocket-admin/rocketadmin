// Port of frontend/src/app/services/company.service.ts: the user's company, its members and
// invitations.
//
// Angular pushed each change through `company.cast` and CompanyComponent refetched. Here the store
// keeps the company and its members as state. Each mutation refreshes the part it changed. So the
// company page only renders `company` and `members`.
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';
import type { Company, CompanyMember, CompanyMemberRole } from '@/models/company';

/** The answer of GET /company/my/full. */
export interface FullCompany extends Company {
	show_test_connections?: boolean;
}

export const useCompanyStore = defineStore('company', () => {
	const company = ref<FullCompany | null>(null);
	const members = ref<CompanyMember[]>([]);
	/** True while the company and members are refetched after a member change (`submittingUsersChange`). */
	const refreshingMembers = ref(false);

	async function fetchCompany(): Promise<FullCompany> {
		const data = await api.get<FullCompany>('/company/my/full', { notify: 'alert' });
		company.value = data;
		return data;
	}

	async function fetchCompanyMembers(companyId: string): Promise<CompanyMember[]> {
		const data = await api.get<CompanyMember[]>(`/company/users/${companyId}`, { notify: 'alert' });
		members.value = data;
		return data;
	}

	function fetchCompanyName(companyId: string): Promise<{ name: string }> {
		return api.get<{ name: string }>(`/company/name/${companyId}`, { notify: 'snackbar' });
	}

	async function updateCompanyName(companyId: string, name: string): Promise<void> {
		await api.put(
			`/company/name/${companyId}`,
			{ name },
			{ notify: 'snackbar', successMessage: 'Company name has been updated.' },
		);
	}

	async function inviteCompanyMember(
		companyId: string,
		groupId: string,
		email: string,
		role: CompanyMemberRole,
		turnstileToken?: string,
	): Promise<void> {
		await api.put(
			`/company/user/${companyId}`,
			{ groupId, email, role, ...(turnstileToken ? { turnstileToken } : {}) },
			{ notify: 'snackbar', successMessage: `Invitation link has been sent to ${email}.` },
		);
		refreshCompanyAndMembers();
	}

	async function revokeInvitation(companyId: string, email: string): Promise<void> {
		await api.put(
			`/company/invitation/revoke/${companyId}`,
			{ email },
			{ notify: 'snackbar', successMessage: `Invitation has been revoked for ${email}.` },
		);
		refreshCompanyAndMembers();
	}

	async function removeCompanyMember(companyId: string, userId: string, email: string, userName: string) {
		const response = await api.delete(`/company/${companyId}/user/${userId}`, {
			notify: 'alert',
			successMessage: `${userName || email} has been removed from company.`,
		});
		refreshMembers(companyId);
		return response;
	}

	async function updateCompanyMemberRole(companyId: string, userId: string, role: CompanyMemberRole) {
		const response = await api.put(
			`/company/users/roles/${companyId}`,
			{ users: [{ userId, role }] },
			{ notify: 'alert', successMessage: 'Company member role has been updated.' },
		);
		refreshCompanyAndMembers();
		return response;
	}

	async function suspendCompanyMember(companyId: string, usersEmails: string[]) {
		const response = await api.put(
			`/company/users/suspend/${companyId}`,
			{ usersEmails },
			{ notify: 'alert', successMessage: 'Company member has been suspended.' },
		);
		refreshCompanyAndMembers();
		return response;
	}

	async function restoreCompanyMember(companyId: string, usersEmails: string[]) {
		const response = await api.put(
			`/company/users/unsuspend/${companyId}`,
			{ usersEmails },
			{ notify: 'alert', successMessage: 'Company member has been restored.' },
		);
		refreshCompanyAndMembers();
		return response;
	}

	// The refreshes swallow their errors: the client already showed them, and the mutation succeeded.
	async function refreshCompanyAndMembers(): Promise<void> {
		refreshingMembers.value = true;
		try {
			const fresh = await fetchCompany();
			await fetchCompanyMembers(fresh.id);
		} catch {
			// reported by the client
		} finally {
			refreshingMembers.value = false;
		}
	}

	async function refreshMembers(companyId: string): Promise<void> {
		refreshingMembers.value = true;
		try {
			await fetchCompanyMembers(companyId);
		} catch {
			// reported by the client
		} finally {
			refreshingMembers.value = false;
		}
	}

	return {
		company,
		members,
		refreshingMembers,
		fetchCompany,
		fetchCompanyMembers,
		fetchCompanyName,
		updateCompanyName,
		inviteCompanyMember,
		revokeInvitation,
		removeCompanyMember,
		updateCompanyMemberRole,
		suspendCompanyMember,
		restoreCompanyMember,
	};
});
