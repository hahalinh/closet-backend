import { Hono } from "hono";
import type { LambdaContext, LambdaEvent } from "hono/aws-lambda";
import { requireAuth, type AuthBindings, type AuthVariables } from "./lib/auth";

type Bindings = AuthBindings & {
  lambdaContext?: LambdaContext;
};

export const app = new Hono<{ Bindings: Bindings; Variables: AuthVariables }>();

app.get("/health", (c) => c.json({ status: "ok" }));

app.get("/me", requireAuth, (c) => {
  return c.json({ sub: c.get("ownerId") });
});

export type { LambdaEvent };
