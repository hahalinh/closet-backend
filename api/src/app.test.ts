import { describe, expect, it } from "vitest";
import { app } from "./app";

describe("GET /health", () => {
  it("returns ok", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});

describe("GET /me", () => {
  it("returns 401 with no auth context", async () => {
    const res = await app.request("/me");
    expect(res.status).toBe(401);
  });
});
