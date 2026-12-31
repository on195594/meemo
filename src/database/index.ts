import type { Db } from 'mongodb';
import { createUsers } from '../users.ts';
import { createRepository } from './mcp.ts';
import { createSettings } from './settings.ts';
import { createThings } from './things.ts';

export function createRepos(db: Db) {
    return {
        things: createThings(db),
        settings: createSettings(db),
        users: createUsers(db),
        mcp: createRepository(db),
        ping: () => db.command({ ping: 1 })
    };
}

export type Repos = ReturnType<typeof createRepos>;
