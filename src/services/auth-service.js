'use strict';

var users = require('../users.js');

function serviceError(code, message) {
    var error = new Error(message);
    error.code = code;
    return error;
}

async function authenticate(username, password) {
    var user = await users.verify(username, password);
    return {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        email: user.email
    };
}

async function register(data) {
    var mode = process.env.REGISTRATION_MODE || (process.env.NODE_ENV === 'production' ? 'first-user' : 'open');
    if (mode === 'disabled') throw serviceError('registration_disabled', 'Registration is disabled');

    if (mode === 'first-user') {
        if (!await users.claimFirstUserRegistration()) {
            throw serviceError('registration_closed', 'Registration is closed (first-user only)');
        }

        var count;
        try {
            count = await users.count();
        } catch (error) {
            await users.releaseFirstUserRegistration();
            throw error;
        }
        if (count > 0) {
            throw serviceError('registration_closed', 'Registration is closed (first-user only)');
        }

        try {
            await users.create(data.username, data.email, data.displayName, data.password);
        } catch (error) {
            await users.releaseFirstUserRegistration();
            throw error;
        }
        return;
    }

    await users.create(data.username, data.email, data.displayName, data.password);
}

async function profile(userId) {
    return users.profile(userId);
}

module.exports = {
    authenticate: authenticate,
    register: register,
    profile: profile,
    UserError: users.UserError
};
