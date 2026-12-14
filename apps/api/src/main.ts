import "reflect-metadata";
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  Global,
  HttpException,
  Module,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Response } from "express";
import { ZodError } from "zod";
import { env } from "./config";
import { AuthGuard, AuthRequest } from "./auth";
import { annualRead, pool } from "./db";
import { from, lastValueFrom } from "rxjs";
import { DocumentsService } from "./documents";
import { FinanceService } from "./finance";
import { TubesService } from "./tubes";
import { OfficeService } from "./office";
import { DashboardService } from "./dashboard";
import { AttachmentsService, initializeBucket } from "./attachments";
import {
  AttachmentsController,
  AuthController,
  DashboardController,
  DictionaryController,
  DocumentsController,
  FinanceController,
  InventoryController,
  OfficeController,
  PublicController,
  SystemController,
  TubesController,
} from "./controllers";
@Catch()
class Errors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof ZodError) {
      res.status(400).json({
        message: error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("；"),
      });
      return;
    }
    if (error instanceof HttpException) {
      res.status(error.getStatus()).json({ message: error.message });
      return;
    }
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (["23505", "23503", "23514"].includes(code)) {
      res.status(409).json({
        message:
          code === "23505"
            ? "编码、批次或业务请求已存在"
            : code === "23503"
              ? "关联档案或单据不存在"
              : "数量、重量或金额违反业务约束",
      });
      return;
    }
    console.error("API operation failed", {
      type: error instanceof Error ? error.name : "unknown",
      code,
    });
    res.status(500).json({ message: "服务处理失败，请稍后重试或联系管理员" });
  }
}
@Global()
@Module({
  providers: [AuthGuard, DocumentsService],
  exports: [AuthGuard, DocumentsService],
})
class SharedModule {}
@Module({ controllers: [AuthController, PublicController] })
class AuthModule {}
@Module({ controllers: [DictionaryController] })
class DictionaryModule {}
@Module({ controllers: [DocumentsController, InventoryController, OfficeController], providers: [OfficeService] })
class StockModule {}
@Module({ controllers: [FinanceController], providers: [FinanceService] })
class FinanceModule {}
@Module({ controllers: [TubesController], providers: [TubesService] })
class TubesModule {}
@Module({ controllers: [DashboardController], providers: [DashboardService] })
class DashboardModule {}
@Module({
  controllers: [AttachmentsController],
  providers: [AttachmentsService],
})
class AttachmentsModule {}
@Module({ controllers: [SystemController] })
class SystemModule {}
@Module({
  imports: [
    SharedModule,
    AuthModule,
    DictionaryModule,
    StockModule,
    FinanceModule,
    TubesModule,
    DashboardModule,
    AttachmentsModule,
    SystemModule,
  ],
})
class AppModule {}
async function bootstrap() {
  await pool.query("SELECT 'annual.documents'::regclass");
  await initializeBucket();
  const app = await NestFactory.create(AppModule, {
    logger: ["error", "warn"],
  });
  app.setGlobalPrefix("");
  app.enableCors({
    origin: env.WEB_ORIGIN,
    methods: ["GET", "POST", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });
  app.useGlobalFilters(new Errors());
  app.useGlobalInterceptors({
    intercept(context, next) {
      const request = context.switchToHttp().getRequest<AuthRequest>();
      const period = request.user?.lunarYear;
      if (!period || !["GET", "HEAD"].includes(request.method)) return next.handle();
      return from(annualRead(period, () => lastValueFrom(next.handle())));
    },
  });
  app.enableShutdownHooks();
  await app.listen(env.API_PORT, env.API_HOST);
  console.log(`海日 ERP API http://127.0.0.1:${env.API_PORT}/api/health`);
}
bootstrap().catch(() => {
  console.error("API 启动失败：请确认 PostgreSQL 迁移、RustFS 和项目 .env。");
  process.exitCode = 1;
  pool.end();
});
