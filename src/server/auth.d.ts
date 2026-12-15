import type { FastifyInstance } from "fastify";
export type PasswordAuth = {
    enabled: boolean;
    isAuthorized(request: {
        headers: Record<string, string | string[] | undefined>;
    }): boolean;
    register(app: FastifyInstance): void;
};
export declare function createPasswordAuth(): PasswordAuth;
//# sourceMappingURL=auth.d.ts.map