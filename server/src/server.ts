import express, { Request, Response } from "express";
import cors from "cors";
import axios from "axios";
import { reindexExistingArticles } from "./services/ingestionService.js";
import dotenv from "dotenv";
import articleRoutes from "./routes/articleRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import { connectPrisma, disconnectPrisma } from "./config/prisma.js";
import {
  startIngestionScheduler,
  stopIngestionScheduler,
  ingestAllFeeds
} from "./services/ingestionService.js";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "healthy",
    service: "newspulse-server",
    timestamp: new Date().toISOString()
  });
});

app.use("/api", articleRoutes);
app.use("/api", chatRoutes);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "API endpoint not found" });
});
async function waitForNLPWorker(): Promise<void> {
  const NLP_WORKER_URL =
    process.env.NLP_WORKER_URL || "http://localhost:8000";

  while (true) {
    try {
      await axios.get(`${NLP_WORKER_URL}/health`, {
        timeout: 5000
      });

      process.stdout.write("NLP Worker is ready.\n");
      return;
    } catch {
      process.stdout.write("Waiting for NLP Worker...\n");
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

async function bootstrap() {
  try {
    // 1. Connect to PostgreSQL
    await connectPrisma();

    // 2. Start the HTTP server immediately
    const server = app.listen(Number(PORT), "0.0.0.0", () => {
      process.stdout.write(`NewsPulse Server running on port ${PORT}\n`);
    });

    
    // 4. Run initial RSS ingestion
    setTimeout(async () => {
      try {
        await ingestAllFeeds();
        process.stdout.write("Initial RSS ingestion completed.\n");
      } catch (err) {
        process.stderr.write(`Initial ingestion failed: ${err}\n`);
      }
    }, 2000);

    // 5. Wait for NLP worker and reindex in the background
    void (async () => {
      try {
        await waitForNLPWorker();

        process.stdout.write("Starting article reindexing...\n");

        await reindexExistingArticles();

        process.stdout.write("Article reindexing completed.\n");
      } catch (err) {
        process.stderr.write(`Background reindexing failed: ${err}\n`);
      }
    })();

    // 6. Graceful shutdown
    const shutdown = async () => {
      stopIngestionScheduler();

      server.close(async () => {
        await disconnectPrisma();
        process.exit(0);
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

  } catch (err) {
    process.stderr.write(`Failed to start server: ${err}\n`);
    process.exit(1);
  }
}

bootstrap();


