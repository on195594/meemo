'use strict';

var settings = require('../../services/settings-service.js'),
    asyncHandler = require('../middleware/async-handler.js'),
    validation = require('../middleware/validate.js'),
    validate = validation.validate,
    z = validation.z;

var settingsBody = z.object({
    settings: z.record(z.string(), z.unknown(), { error: 'settings must be an object' })
});

async function save(req, res) {
    await settings.save(req.user.id, req.body.settings);
    res.status(202).json({});
}

async function get(req, res) {
    res.status(200).json({ settings: await settings.get(req.user.id) });
}

function registerRoutes(router, auth) {
    router.post('/api/settings', auth, validate({ body: settingsBody }), asyncHandler(save));
    router.get('/api/settings', auth, asyncHandler(get));
}

module.exports = {
    registerRoutes: registerRoutes
};
