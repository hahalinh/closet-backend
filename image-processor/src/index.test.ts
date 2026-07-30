import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQSEvent } from "aws-lambda";

const sendMock = vi.fn();
const secretsSendMock = vi.fn();
const dbUpdateSetMock = vi.fn();
const dbUpdateWhereMock = vi.fn();

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: vi.fn(() => ({ send: sendMock })),
  GetObjectCommand: vi.fn((input) => ({ input })),
  PutObjectCommand: vi.fn((input) => ({ input })),
}));

vi.mock("@aws-sdk/client-secrets-manager", () => ({
  SecretsManagerClient: vi.fn(() => ({ send: secretsSendMock })),
  GetSecretValueCommand: vi.fn((input) => ({ input })),
}));

vi.mock("@aws-lambda-powertools/logger", () => ({
  Logger: vi.fn(() => ({ error: vi.fn() })),
}));

vi.mock("@hahalinh/closet-db", () => ({
  createDb: vi.fn(() => ({
    update: vi.fn(() => ({
      set: (...args: unknown[]) => {
        dbUpdateSetMock(...args);
        return { where: dbUpdateWhereMock };
      },
    })),
  })),
  closetItems: { id: "id" },
  resolveDatabaseUrl: vi.fn(async () => "postgres://mock/closet"),
}));

vi.mock("drizzle-orm", () => ({ eq: vi.fn((col, val) => ({ col, val })) }));

const { handler } = await import("./index");

function sqsEvent(body: unknown, receiveCount = "1"): SQSEvent {
  return {
    Records: [
      {
        body: JSON.stringify(body),
        attributes: { ApproximateReceiveCount: receiveCount },
      } as unknown as SQSEvent["Records"][number],
    ],
  };
}

const job = {
  itemId: "8f14e45f-ceea-467e-bd9d-4ee0e2d8adf7",
  ownerId: "owner-1",
  originalImageKey: "originals/owner-1/item.jpg",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) })),
  );
});

describe("image-processor handler", () => {
  it("marks the item done on success", async () => {
    secretsSendMock.mockResolvedValue({ SecretString: "test-api-key" });
    sendMock
      .mockResolvedValueOnce({ Body: { transformToByteArray: async () => new Uint8Array([1]) } })
      .mockResolvedValueOnce({});

    await handler(sqsEvent(job), {} as never, () => {});

    expect(dbUpdateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: "done" }),
    );
  });

  it("marks the item failed only on the terminal retry attempt", async () => {
    secretsSendMock.mockResolvedValue({ SecretString: "test-api-key" });
    sendMock.mockRejectedValue(new Error("s3 boom"));

    await expect(handler(sqsEvent(job, "1"), {} as never, () => {})).rejects.toThrow();
    expect(dbUpdateSetMock).not.toHaveBeenCalled();

    await expect(handler(sqsEvent(job, "3"), {} as never, () => {})).rejects.toThrow();
    expect(dbUpdateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: "failed" }),
    );
  });
});
