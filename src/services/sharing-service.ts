import type { Repos } from '../database/index.ts';
import { UserError } from '../users.ts';
import { parseSearch } from './search-service.ts';
import type { SearchMode } from './search-service.ts';
import { getAll, withRichContent } from './thing-service.ts';

type Sharing = Pick<Repos, 'users' | 'things'>;

export async function profile(users: Repos['users'], rawUserId: string) {
    try {
        const { id, username, displayName } = await users.resolveUser(rawUserId);
        return { id, username, displayName };
    } catch (error) {
        if (error instanceof UserError && error.code === UserError.NOT_FOUND) {
            throw Object.assign(new Error('not found'), { code: 'not_found' });
        }
        throw error;
    }
}

export async function getThing({ users, things }: Sharing, rawUserId: string, id: string) {
    const thing = rawUserId === 'shared'
        ? await things.getById(id)
        : await things.get((await profile(users, rawUserId)).id, id);
    if (!thing.public && !thing.shared) throw Object.assign(new Error('not allowed'), { code: 'forbidden' });
    return withRichContent(thing);
}

export async function listPublic({ users, things }: Sharing, rawUserId: string, options: {
    filter?: string; mode: SearchMode; skip: number; limit: number;
}) {
    const user = await profile(users, rawUserId);
    const search = parseSearch(options.filter, options.mode);
    return getAll(things, user.id, { scope: 'public', search }, options.skip, options.limit);
}

export async function feed({ users, things, settings }: Sharing & Pick<Repos, 'settings'>, rawUserId: string) {
    const user = await profile(users, rawUserId);
    const config = await settings.get(user.id);
    const result = await getAll(things, user.id, { scope: 'public' }, 0, 50);
    return { user, settings: config, things: result };
}
