'use strict';

var health = require('../../services/health-service.js'),
    asyncHandler = require('../middleware/async-handler.js'),
    HttpError = require('../responses.js').HttpError;

function live(req, res) {
    res.status(200).json(Object.assign({ status: 'ok' }, health.processStats()));
}

async function ready(req, res) {
    var stats;
    try {
        stats = await health.ready();
    } catch (error) {
        throw new HttpError(503, error.message);
    }
    res.status(200).json(Object.assign({ status: 'ready' }, stats));
}

function registerRoutes(router) {
    router.get('/api/health/live', live);
    router.get('/api/health/ready', asyncHandler(ready));
}

module.exports = {
    registerRoutes: registerRoutes
};
