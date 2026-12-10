import { UserActionEntity } from '../user-action.entity.js';

export const userActionCustomRepositoryExtension = {
	async saveNewOrUpdatedUserAction(userAction: UserActionEntity): Promise<UserActionEntity> {
		return await this.save(userAction);
	},

	/**
	 * Atomically creates the user's action or overwrites its message.
	 * `user_action.userId` is UNIQUE (one-to-one with `user`). A read-then-insert races with itself when
	 * the same user sends two requests at once (for example, two tabs that open "add connection"). Then
	 * the second insert fails with `duplicate key value violates unique constraint "REL_c025478b45e60017ed10c77f99"`.
	 * `INSERT … ON CONFLICT ("userId") DO UPDATE` makes the second request an update instead.
	 */
	async upsertUserAction(userId: string, message: string): Promise<UserActionEntity> {
		await this.createQueryBuilder()
			.insert()
			.into(UserActionEntity)
			.values({ user: { id: userId }, message })
			.orUpdate(['message'], ['userId'])
			.execute();
		return await this.createQueryBuilder('user_action')
			.innerJoin('user_action.user', 'user')
			.where('user.id = :userId', { userId })
			.getOne();
	},
};
