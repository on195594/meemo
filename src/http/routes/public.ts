import { APP_NAME } from '../../../shared/brand.ts';
import type { Request, Router } from 'express';
import RSS from 'rss';
import type { Repos } from '../../database/index.ts';
import { renderFeedHtml } from '../../services/rss-renderer.ts';
import { feed, getThing, listPublic, profile } from '../../services/sharing-service.ts';
import asyncHandler from '../middleware/async-handler.ts';
import { objectId, pagination, safePathSegment, validate, z } from '../middleware/validate.ts';
import { HttpError } from '../responses.ts';

const userParams = z.object({ userId: safePathSegment });
const thingParams = userParams.extend({ thingId: objectId });
const listQuery = z.object({
    filter: z.string().max(1000).optional(),
    mode: z.enum(['regex', 'text']).optional().default('regex'),
    skip: pagination.skip,
    limit: pagination.limit
});

function handleSharingError(error: unknown): never {
    if (error instanceof Error) {
        if ('code' in error && error.code === 'forbidden') throw new HttpError(403, 'not allowed');
        if (error.message === 'not found') throw new HttpError(404, 'not found');
    }
    throw error;
}

type ListRequest = Request & { query: z.infer<typeof listQuery> };

export function registerRoutes(router: Router, repos: Pick<Repos, 'things' | 'users' | 'settings'>) {
    router.get('/api/public/:userId/things', validate({ params: userParams, query: listQuery }), asyncHandler(async (req: ListRequest, res) => {
        const things = await listPublic(repos, req.params.userId, req.query).catch(handleSharingError);
        res.status(200).json({ things });
    }));

    router.get('/api/public/:userId/things/:thingId', validate({ params: thingParams }), asyncHandler(async (req, res) => {
        const thing = await getThing(repos, req.params.userId, req.params.thingId).catch(handleSharingError);
        res.status(200).json({ thing });
    }));

    router.get('/api/rss/:userId', validate({ params: userParams }), asyncHandler(async (req, res) => {
        const data = await feed(repos, req.params.userId).catch(handleSharingError);
        const webServer = (process.env.APP_ORIGIN || 'http://localhost').replace(/\/+$/, '');
        const title = data.settings?.title;
        const rss = new RSS({
            title: typeof title === 'string' && title ? title : APP_NAME,
            feed_url: '',
            image_url: webServer + '/favicon.png',
            site_url: webServer
        });
        for (const thing of data.things) {
            const content = thing.content || '';
            const url = webServer + '/shared/' + thing._id;
            rss.item({
                title: content.split('\n').find(line => line.trim()) || 'Untitled note',
                url,
                guid: url,
                author: data.user.displayName + ' (' + data.user.username + ')',
                date: new Date(thing.createdAt),
                description: renderFeedHtml(thing.richContent || content, webServer)
            });
        }
        res.type('application/rss+xml').status(200).send(rss.xml());
    }));

    router.get('/api/users', asyncHandler(async (_req, res) => {
        res.status(200).json({ users: await repos.users.list() });
    }));

    router.get('/api/users/:userId', validate({ params: userParams }), asyncHandler(async (req, res) => {
        const user = await profile(repos.users, req.params.userId).catch(handleSharingError);
        res.status(200).json({ user });
    }));
}
