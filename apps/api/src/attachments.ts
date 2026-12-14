import {
  BadRequestException,
  Injectable,
  Inject,
  NotFoundException,
} from "@nestjs/common";
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { env } from "./config";
import { audit, pool, rows } from "./db";
import { DocumentsService } from "./documents";
import { permit } from "./auth";
import { User, uuid } from "./schema";
export const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: env.RUSTFS_ACCESS_KEY,
    secretAccessKey: env.RUSTFS_SECRET_KEY,
  },
});
// The proxy restores the original S3 host and path before signature validation.
function publicUrl(signed: string) {
  if (!env.S3_PUBLIC_PREFIX) return signed;
  const url = new URL(signed);
  return env.S3_PUBLIC_PREFIX.replace(/\/$/, "") + url.pathname + url.search;
}
export const attachmentInput = z
  .object({
    documentId: uuid,
    filename: z
      .string()
      .min(1)
      .max(150)
      .regex(/^[^/\\\x00-\x1f]+$/),
    contentType: z.enum([
      "application/pdf",
      "image/jpeg",
      "image/png",
      "text/plain",
    ]),
    size: z.number().int().min(1).max(10485760),
  })
  .strict();
interface Attachment {
  id: string;
  document_id: string;
  object_key: string;
  filename: string;
  content_type: string;
  size: number;
  uploaded: boolean;
  created_by: string;
}
export async function initializeBucket() {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
  } catch (e) {
    if (
      e instanceof Error &&
      "$metadata" in e &&
      typeof e.$metadata === "object" &&
      e.$metadata !== null &&
      "httpStatusCode" in e.$metadata &&
      e.$metadata.httpStatusCode === 404
    )
      await s3.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET }));
    else throw e;
  }
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: env.S3_BUCKET,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: [env.WEB_ORIGIN],
            AllowedMethods: ["PUT", "GET", "HEAD"],
            AllowedHeaders: [
              "content-type",
              "x-amz-checksum-crc32",
              "x-amz-sdk-checksum-algorithm",
            ],
            ExposeHeaders: ["ETag"],
            MaxAgeSeconds: 300,
          },
        ],
      },
    }),
  );
}
@Injectable()
export class AttachmentsService {
  constructor(
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}
  async authorize(id: string, user: User) {
    const [a] = await rows<Attachment>(
      "SELECT * FROM attachments WHERE id=$1",
      [id],
    );
    if (!a) throw new NotFoundException("附件不存在");
    permit(user, "attachments:view");
    await this.documents.get(a.document_id, user);
    return a;
  }
  async create(input: z.infer<typeof attachmentInput>, user: User) {
    permit(user, "attachments:create");
    await this.documents.get(input.documentId, user);
    const id = randomUUID(),
      key = `documents/${input.documentId}/${id}`;
    await pool.query(
      "INSERT INTO attachments(id,document_id,object_key,filename,content_type,size,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        id,
        input.documentId,
        key,
        input.filename,
        input.contentType,
        input.size,
        user.id,
      ],
    );
    const url = await getSignedUrl(
      s3,
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: key,
        ContentType: input.contentType,
        ContentLength: input.size,
      }),
      { expiresIn: 120 },
    );
    return { id, url: publicUrl(url), expiresIn: 120 };
  }
  async complete(id: string, user: User) {
    const a = await this.authorize(id, user);
    permit(user, "attachments:create");
    const object = await s3.send(
      new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: a.object_key }),
    );
    if (
      object.ContentLength !== a.size ||
      object.ContentType !== a.content_type
    )
      throw new BadRequestException("对象大小或类型与登记不符");
    await pool.query("UPDATE attachments SET uploaded=true WHERE id=$1", [id]);
    await audit(pool, user.id, "attachment.upload", id);
    return { ok: true };
  }
  async download(id: string, user: User) {
    const a = await this.authorize(id, user);
    if (!a.uploaded) throw new BadRequestException("附件尚未完成上传");
    return {
      url: publicUrl(await getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: a.object_key,
          ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
        }),
        { expiresIn: 60 },
      )),
      expiresIn: 60,
    };
  }
  async list(documentId: string, user: User) {
    permit(user, "attachments:view");
    await this.documents.get(documentId, user);
    return rows(
      "SELECT id,document_id,filename,content_type,size,uploaded FROM attachments WHERE document_id=$1 AND uploaded ORDER BY filename",
      [documentId],
    );
  }
}
