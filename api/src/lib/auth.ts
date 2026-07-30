import type { Context, Next } from "hono";
import type { LambdaEvent } from "hono/aws-lambda";

export type AuthBindings = {
  event?: LambdaEvent;
};

export type AuthVariables = {
  ownerId: string;
};

/**
 * In production, API Gateway's Cognito JWT authorizer has already rejected
 * invalid/missing tokens before this Lambda is invoked — we just read the
 * `sub` claim it attached to the request context. Locally (no API Gateway in
 * front of `entry.local.ts`), that claim doesn't exist, so we fall back to a
 * fixed dev owner id — gated behind ALLOW_LOCAL_DEV_AUTH so it can never
 * accidentally activate against the deployed Lambda.
 */
export async function requireAuth(
  c: Context<{ Bindings: AuthBindings; Variables: AuthVariables }>,
  next: Next,
) {
  const requestContext = c.env?.event?.requestContext as
    | { authorizer?: { jwt?: { claims?: { sub?: string } } } }
    | undefined;
  const claimsSub = requestContext?.authorizer?.jwt?.claims?.sub;

  const ownerId =
    claimsSub ??
    (process.env.ALLOW_LOCAL_DEV_AUTH === "true" ? process.env.LOCAL_DEV_OWNER_ID : undefined);

  if (!ownerId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  c.set("ownerId", ownerId);
  await next();
}
