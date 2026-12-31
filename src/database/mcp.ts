import type { Db } from 'mongodb';

export interface ClientInfo {
    client_id: string;
    client_id_issued_at: number;
    client_secret?: string;
    client_secret_expires_at?: number;
    redirect_uris: string[];
    client_name: string;
    token_endpoint_auth_method: string;
    grant_types: string[];
    response_types: string[];
    scope: string;
}

type Expiring = { _id: string; expiresAt: Date };
export type Client = Expiring & { info: ClientInfo };
type AuthorizationRequest = Expiring & {
    clientId: string; userId?: string; redirectUri: string; challenge: string; state?: string; scopes?: string[];
};
export type Grant = Expiring & {
    userId: string; clientId: string; clientName: string; createdAt: Date; revoked?: boolean; scopes?: string[];
};
export type Token = Expiring & { clientId: string; grantId: string };
type Code = Token & { redirectUri: string; challenge: string };

const options = { maxTimeMS: 3000 };
const unexpired = () => ({ expiresAt: { $gt: new Date() } });

// These collections contain credentials or consent data; never expose raw documents.
export function createRepository(db: Db) {
    const clients = db.collection<Client>('mcp_clients');
    const requests = db.collection<AuthorizationRequest>('mcp_requests');
    const codes = db.collection<Code>('mcp_codes');
    const grants = db.collection<Grant>('mcp_grants');
    const tokens = db.collection<Token>('mcp_tokens');
    let ready: Promise<string[]> | undefined;

    function ensureIndexes() {
        ready ??= Promise.all([
            ...[clients, requests, codes, grants, tokens].map(collection =>
                collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })),
            grants.createIndex({ userId: 1, createdAt: -1, _id: -1 }),
            requests.createIndex({ clientId: 1, expiresAt: 1 })
        ]).catch(error => {
            ready = undefined;
            throw error;
        });
        return ready;
    }

    return {
        async getClient(id: string) {
            await ensureIndexes();
            return (await clients.findOne({ _id: id, ...unexpired() }, options))?.info;
        },
        async countClients() {
            await ensureIndexes();
            return clients.countDocuments(unexpired(), options);
        },
        async insertClient(client: Client) {
            await ensureIndexes();
            await clients.insertOne(client);
        },
        async extendClient(id: string, expiresAt: Date) {
            await ensureIndexes();
            await clients.updateOne({ _id: id }, {
                $max: { expiresAt },
                $set: { 'info.client_secret_expires_at': Math.floor(expiresAt.getTime() / 1000) }
            });
        },
        async countRequests(clientId: string) {
            await ensureIndexes();
            return requests.countDocuments({ clientId, ...unexpired() }, options);
        },
        async insertRequest(request: AuthorizationRequest) {
            await ensureIndexes();
            await requests.insertOne(request);
        },
        async claimRequest(id: string, userId: string) {
            await ensureIndexes();
            return requests.findOneAndUpdate({
                _id: id, ...unexpired(), $or: [{ userId: { $exists: false } }, { userId }]
            }, { $set: { userId } }, { returnDocument: 'after', includeResultMetadata: false, ...options });
        },
        async consumeRequest(id: string, userId: string) {
            await ensureIndexes();
            return requests.findOneAndDelete({ _id: id, userId, ...unexpired() }, options);
        },
        async insertCode(code: Code) {
            await ensureIndexes();
            await codes.insertOne(code);
        },
        async getCode(id: string) {
            await ensureIndexes();
            return codes.findOne({ _id: id, ...unexpired() }, options);
        },
        async consumeCode(id: string, clientId: string, redirectUri: string) {
            await ensureIndexes();
            return codes.findOneAndDelete({ _id: id, clientId, redirectUri, ...unexpired() }, options);
        },
        async getGrant(id: string) {
            await ensureIndexes();
            return grants.findOne({ _id: id, ...unexpired() }, options);
        },
        async countGrants(userId: string) {
            await ensureIndexes();
            return grants.countDocuments({ userId, revoked: { $ne: true }, ...unexpired() }, options);
        },
        async insertGrant(grant: Grant) {
            await ensureIndexes();
            await grants.insertOne(grant);
        },
        async listGrants(userId: string) {
            await ensureIndexes();
            return grants.find({ userId, revoked: { $ne: true }, ...unexpired() })
                .sort({ createdAt: -1, _id: -1 }).limit(50).maxTimeMS(options.maxTimeMS).toArray();
        },
        async revokeGrant(userId: string, grantId: string) {
            await ensureIndexes();
            await grants.updateOne({ _id: grantId, userId }, { $set: { revoked: true } });
        },
        async getToken(id: string) {
            await ensureIndexes();
            return tokens.findOne({ _id: id, ...unexpired() }, options);
        },
        async insertToken(token: Token) {
            await ensureIndexes();
            await tokens.insertOne(token);
        },
        async revokeToken(clientId: string, tokenHash: string) {
            await ensureIndexes();
            await tokens.deleteOne({ _id: tokenHash, clientId });
        }
    };
}

export type McpRepository = ReturnType<typeof createRepository>;
