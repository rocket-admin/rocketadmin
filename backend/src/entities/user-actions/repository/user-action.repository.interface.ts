import { UserActionEntity } from '../user-action.entity.js';

export interface IUserActionRepository {
	saveNewOrUpdatedUserAction(userAction: UserActionEntity): Promise<UserActionEntity>;

	upsertUserAction(userId: string, message: string): Promise<UserActionEntity>;
}
