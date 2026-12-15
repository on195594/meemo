'use strict';

var rss = require('rss'),
    sharing = require('../../services/sharing-service.js'),
    rssRenderer = require('../../services/rss-renderer.js'),
    things = require('../../services/thing-service.js'),
    asyncHandler = require('../middleware/async-handler.js'),
    HttpError = require('../responses.js').HttpError,
    validation = require('../middleware/validate.js'),
    validate = validation.validate,
    z = validation.z;

var userParams = z.object({ userId: validation.safePathSegment });
var thingParams = userParams.extend({ thingId: validation.objectId });
var listQuery = z.object({
    filter: z.string().max(1000).optional(),
    mode: z.enum(['regex', 'text']).optional().default('regex'),
    skip: validation.pagination.skip,
    limit: validation.pagination.limit
});

async function getThing(req, res) {
    try {
        var result = await sharing.getThing(req.params.userId, req.params.thingId);
        res.status(200).json({ thing: result });
    } catch (error) {
        if (error && error.code === 'forbidden') throw new HttpError(403, 'not allowed');
        if (error && error.message === 'not found') throw new HttpError(404, 'not found');
        throw error;
    }
}

async function getAll(req, res) {
    var query = things.buildSearchFilter(req.query.filter, req.query.mode) || {};
    var result;
    try {
        result = await sharing.getAll(req.params.userId, query, req.query.skip, req.query.limit);
    } catch (error) {
        if (error.message === 'not found') throw new HttpError(404, 'not found');
        throw error;
    }
    res.status(200).json({ things: result });
}

async function listUsers(req, res) {
    res.status(200).json({ users: await sharing.listUsers() });
}

async function profile(req, res) {
    try {
        res.status(200).json({ user: await sharing.profile(req.params.userId) });
    } catch (error) {
        if (error.message === 'not found') throw new HttpError(404, 'not found');
        throw error;
    }
}

async function getRSS(req, res) {
    var data;
    try {
        data = await sharing.feed(req.params.userId);
    } catch (error) {
        if (error.message === 'not found') throw new HttpError(404, 'not found');
        throw error;
    }

    var webServer = (process.env.APP_ORIGIN || 'http://localhost').replace(/\/+$/, '');
    var feed = new rss({
        title: (data.settings && data.settings.title) || 'Meemo',
        image_url: webServer + '/favicon.png',
        site_url: webServer
    });

    data.things.forEach(function (thing) {
        var content = thing.content || '';
        var title = content.split('\n').filter(function (line) { return !!line.trim(); })[0] || 'Untitled note';
        var itemUrl = webServer + '/shared/' + thing._id;
        var renderedDescription = rssRenderer.renderFeedHtml(thing.richContent || content, webServer);

        feed.item({
            title: title,
            url: itemUrl,
            guid: itemUrl,
            author: data.user.displayName + ' (' + data.user.username + ')',
            date: new Date(thing.createdAt),
            description: renderedDescription
        });
    });

    res.type('application/rss+xml').status(200).send(feed.xml());
}

function registerRoutes(router) {
    router.get('/api/public/:userId/things', validate({ params: userParams, query: listQuery }), asyncHandler(getAll));
    router.get('/api/public/:userId/things/:thingId', validate({ params: thingParams }), asyncHandler(getThing));
    router.get('/api/rss/:userId', validate({ params: userParams }), asyncHandler(getRSS));
    router.get('/api/users', asyncHandler(listUsers));
    router.get('/api/users/:userId', validate({ params: userParams }), asyncHandler(profile));
}

module.exports = {
    registerRoutes: registerRoutes
};
