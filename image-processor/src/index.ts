import type { SQSEvent, SQSHandler, SQSRecord } from "aws-lambda";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { Logger } from "@aws-lambda-powertools/logger";
import { eq } from "drizzle-orm";
import { closetItems, createDb, resolveDatabaseUrl } from "@hahalinh/closet-db";
import { backgroundRemovalJobSchema } from "@hahalinh/closet-shared";

const logger = new Logger({ serviceName: "image-processor" });

const db = createDb(await resolveDatabaseUrl());
const s3 = new S3Client({});
const secretsManager = new SecretsManagerClient({});

const BUCKET_NAME = process.env.CLOSET_IMAGES_BUCKET ?? "";
const REMOVE_BG_SECRET_ARN = process.env.REMOVE_BG_SECRET_ARN ?? "";

// Matches the SQS queue's redrive policy (maxReceiveCount) in
// infra/terraform/modules/api — keep these in sync.
const MAX_RECEIVE_COUNT = 3;

let cachedRemoveBgApiKey: string | undefined;

async function getRemoveBgApiKey(): Promise<string> {
  if (cachedRemoveBgApiKey) return cachedRemoveBgApiKey;
  const result = await secretsManager.send(
    new GetSecretValueCommand({ SecretId: REMOVE_BG_SECRET_ARN }),
  );
  if (!result.SecretString) {
    throw new Error("remove.bg secret has no SecretString");
  }
  cachedRemoveBgApiKey = result.SecretString;
  return cachedRemoveBgApiKey;
}

async function fetchOriginalImage(key: string): Promise<Buffer> {
  const result = await s3.send(new GetObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
  const bytes = await result.Body?.transformToByteArray();
  if (!bytes) {
    throw new Error(`No body returned for S3 object ${key}`);
  }
  return Buffer.from(bytes);
}

/**
 * Adapter boundary: this is the one function to swap if we ever move off
 * remove.bg (e.g. to a Replicate-hosted model) — nothing else in the
 * pipeline needs to change.
 */
export async function removeBackground(imageBytes: Buffer, apiKey: string): Promise<Buffer> {
  const form = new FormData();
  form.append("image_file", new Blob([imageBytes]), "original.jpg");
  form.append("size", "auto");

  const response = await fetch("https://api.remove.bg/v1.0/removebg", {
    method: "POST",
    headers: { "X-Api-Key": apiKey },
    body: form,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`remove.bg request failed (${response.status}): ${errorBody}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

async function uploadProcessedImage(key: string, bytes: Buffer): Promise<void> {
  await s3.send(
    new PutObjectCommand({ Bucket: BUCKET_NAME, Key: key, Body: bytes, ContentType: "image/png" }),
  );
}

async function markFailed(itemId: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await db
    .update(closetItems)
    .set({ processingStatus: "failed", processingError: message.slice(0, 500) })
    .where(eq(closetItems.id, itemId));
}

async function processRecord(record: SQSRecord): Promise<void> {
  const job = backgroundRemovalJobSchema.parse(JSON.parse(record.body));
  const receiveCount = Number(record.attributes.ApproximateReceiveCount ?? "1");

  try {
    const apiKey = await getRemoveBgApiKey();
    const original = await fetchOriginalImage(job.originalImageKey);
    const processed = await removeBackground(original, apiKey);
    const processedImageKey = `processed/${job.ownerId}/${job.itemId}.png`;
    await uploadProcessedImage(processedImageKey, processed);

    await db
      .update(closetItems)
      .set({ processedImageKey, processingStatus: "done", processingError: null })
      .where(eq(closetItems.id, job.itemId));
  } catch (error) {
    logger.error("Background removal failed", {
      itemId: job.itemId,
      receiveCount,
      error: error instanceof Error ? error.message : String(error),
    });

    if (receiveCount >= MAX_RECEIVE_COUNT) {
      await markFailed(job.itemId, error);
    }

    // Rethrow so SQS retries (and eventually routes to the DLQ per the
    // queue's redrive policy) instead of silently dropping the message.
    throw error;
  }
}

export const handler: SQSHandler = async (event: SQSEvent) => {
  for (const record of event.Records) {
    await processRecord(record);
  }
};
