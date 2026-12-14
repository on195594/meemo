'use strict';

var http = require('http'),
    logger = require('./middleware/logger.js');

var ERROR_CODES = {
    400: 'invalid_request',
    401: 'authentication_required',
    403: 'forbidden',
    404: 'not_found',
    409: 'conflict',
    413: 'payload_too_large',
    428: 'precondition_required',
    429: 'too_many_requests',
    500: 'internal_error',
    503: 'service_unavailable'
};

class HttpError extends Error {
    constructor(status, errorOrMessage, code) {
        var message = errorOrMessage instanceof Error ? errorOrMessage.message : errorOrMessage;
        super(message || http.STATUS_CODES[status] || 'Error');
        this.name = 'HttpError';
        this.status = status;
        this.details = { code: code || ERROR_CODES[status] || 'request_failed' };
    }
}

function errorHandler(error, req, res, next) {
    if (res.headersSent) return next(error);

    var status = 500;
    var code = ERROR_CODES[500];
    var message = 'Internal server error';

    if (error instanceof HttpError) {
        status = error.status || 500;
        code = (error.details && error.details.code) || ERROR_CODES[status] || 'request_failed';
        message = status === 500 ? message : error.message;
    } else if (error && error.type === 'entity.parse.failed') {
        status = 400;
        code = ERROR_CODES[400];
        message = 'Failed to parse body';
    } else if (error && error.type === 'entity.too.large') {
        status = 413;
        code = ERROR_CODES[413];
        message = 'Request body limit exceeded';
    }

    if (res && res.locals) {
        res.locals.errorCode = code;
    }

    if (status === 500) {
        logger.logError(error, req);
    }

    res.status(status).send({
        status: http.STATUS_CODES[status] || 'Error',
        code: code,
        message: message
    });
}

module.exports = {
    HttpError: HttpError,
    errorHandler: errorHandler
};
