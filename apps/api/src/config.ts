import { config } from "dotenv";
import { resolve } from "node:path";
import { z } from "zod";
config({
  path: resolve(__dirname, "../../../", process.env.ERP_ENV_FILE ?? ".env"),
  quiet: true,
});
export const env = z
  .object({
    DATABASE_URL: z.url(),
    API_PORT: z.coerce.number().default(3188),
    API_HOST: z.enum(["127.0.0.1", "0.0.0.0"]).default("127.0.0.1"),
    WEB_ORIGIN: z.url().default("http://127.0.0.1:5178"),
    S3_ENDPOINT: z.url(),
    S3_PUBLIC_PREFIX: z.url().optional(),
    S3_REGION: z.string().default("us-east-1"),
    S3_BUCKET: z.string().min(3),
    RUSTFS_ACCESS_KEY: z.string().min(8),
    RUSTFS_SECRET_KEY: z.string().min(16),
    SEED_ADMIN_PASSWORD: z.string().min(12),
    DEMO_SEED: z.string().default("false"),
  })
  .parse(process.env);
