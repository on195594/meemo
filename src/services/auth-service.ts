import type { Users } from '../users.ts';
import { UserError } from '../users.ts';

export async function authenticate(users: Users, username: string, password: string) {
    const { id, displayName, email, username: canonical } = await users.verify(username, password);
    return { id, username: canonical, displayName, email };
}

export async function register(users: Users, data: {
    username: string; email: string; displayName: string; password: string;
}) {
    const mode = process.env.REGISTRATION_MODE || (process.env.NODE_ENV === 'production' ? 'first-user' : 'open');
    if (mode === 'disabled') throw new UserError('registration_disabled', 'Registration is disabled');
    const create = () => users.create(data.username, data.email, data.displayName, data.password);
    if (mode !== 'first-user') return create();

    const closed = new UserError('registration_closed', 'Registration is closed (first-user only)');
    if (!await users.claimFirstUserRegistration()) throw closed;
    try {
        if (await users.count() > 0) throw closed;
        await create();
    } catch (error) {
        // Keep the claim if this database already has users, even if they are later removed.
        if (error !== closed) await users.releaseFirstUserRegistration();
        throw error;
    }
}
