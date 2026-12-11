import express, { Request, Response } from "express";
import cors from "cors";
import router from "./app/routes/routes";
import cookieParser from "cookie-parser";
import { globalErrorHandler } from "./app/errors/globalErrorHandler";
import notFound from "./app/middlewares/notFound";
import path from "path";
import { config } from "./config";
import { securityHeaders } from "./app/middlewares/securityHeaders";

const app = express();

// Production runs behind nginx. Trust X-Forwarded-For only from that proxy
// (loopback by default, see config.trust_proxy) so req.ip is the visitor's IP
// and can't be spoofed (used by the in-memory rate limits).
app.set("trust proxy", config.trust_proxy);
app.disable("x-powered-by");
app.use(securityHeaders);

app.use(
  cors({
    origin: [
      // The Vite dev server, allowed only when running locally.
      ...(config.node_env === "development" ? ["http://localhost:5173"] : []),
      "https://meteorologyclub.com",
      "https://www.meteorologyclub.com",
      // Unity WebGL game; it calls the API with the shared refresh-token cookie.
      "https://game.meteorologyclub.com",
    ],
    credentials: true,
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.use("/api/v1", router);

// serve uploaded files. No sniffing, and anything but a PDF (which the
// browser's viewer must be able to open) is sandboxed with no scripts, so an
// uploaded HTML/SVG file can never run on the API origin.
app.use(
  "/uploads",
  express.static(path.join(process.cwd(), "uploads"), {
    setHeaders: (res, filePath) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (path.extname(filePath).toLowerCase() !== ".pdf")
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; img-src 'self'; sandbox",
        );
    },
  }),
);

app.use(
  "/story-assets",
  express.static(path.join(process.cwd(), "public", "stories")),
);

app.get("/", (req: Request, res: Response) => {
  res.send({ message: "Server is running! ....." });
});

app.use(globalErrorHandler);
app.use(notFound);

export default app;
