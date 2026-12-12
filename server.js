import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT || 5173);
const host = process.env.HOST || "127.0.0.1";
const openRouterBaseUrl = "https://openrouter.ai/api/v1";

loadEnv();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/api/video-models") {
      await handleVideoModels(res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/generate-video") {
      await handleGenerateVideo(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/enhance-prompt") {
      await handleEnhancePrompt(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/video-status") {
      await handleVideoStatusByUrl(req, res);
      return;
    }

    const statusMatch = url.pathname.match(/^\/api\/videos\/([^/]+)$/);
    if (req.method === "GET" && statusMatch) {
      await handleVideoStatus(statusMatch[1], res);
      return;
    }

    const contentMatch = url.pathname.match(/^\/api\/videos\/([^/]+)\/content$/);
    if (req.method === "GET" && contentMatch) {
      await handleVideoContent(contentMatch[1], res);
      return;
    }

    if (req.method === "GET") {
      await serveStatic(url.pathname, res);
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { error: getErrorMessage({ error }, "Server error") });
  }
});

server.listen(port, host, () => {
  console.log(`Vidgen AI is running at http://${host}:${port}`);
});

function loadEnv() {
  const envPath = join(root, ".env");

  if (!existsSync(envPath)) {
    return;
  }

  const content = readFileSync(envPath, "utf8");

  for (const line of content.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    process.env[key] ||= value;
  }
}

async function handleVideoModels(res) {
  const response = await openRouterFetch("/videos/models");
  const data = await readOpenRouterJson(response);
  sendJson(res, response.ok ? 200 : response.status, normalizeApiResponse(data));
}

async function handleGenerateVideo(req, res) {
  const body = await readJsonBody(req);
  const prompt = String(body.prompt || "").trim();

  if (!prompt) {
    sendJson(res, 400, { error: "Prompt is required" });
    return;
  }

  const payload = {
    model: String(body.model || process.env.OPENROUTER_VIDEO_MODEL || "kwaivgi/kling-video-o1"),
    prompt,
    aspect_ratio: String(body.aspect_ratio || "16:9"),
    duration: Number(body.duration || 5),
    resolution: String(body.resolution || "720p"),
    generate_audio: Boolean(body.generate_audio ?? true),
  };

  const response = await openRouterFetch("/videos", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const data = await readOpenRouterJson(response);
  sendJson(res, response.ok ? 202 : response.status, normalizeApiResponse(data));
}

async function handleEnhancePrompt(req, res) {
  const body = await readJsonBody(req);
  const prompt = String(body.prompt || "").trim();

  if (!prompt) {
    sendJson(res, 400, { error: "Prompt is required" });
    return;
  }

  const response = await openRouterFetch("/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: process.env.OPENROUTER_PROMPT_MODEL || "google/gemma-4-26b-a4b-it:free",
      messages: [
        {
          role: "system",
          content:
            "Rewrite the user's idea into one concise cinematic English prompt for text-to-video generation. Return only the final prompt, no quotes, no markdown.",
        },
        {
          role: "user",
          content: prompt,
        },
      ],
    }),
  });
  const data = await readOpenRouterJson(response);

  if (!response.ok) {
    sendJson(res, response.status, normalizeApiResponse(data));
    return;
  }

  sendJson(res, 200, {
    prompt: data.choices?.[0]?.message?.content?.trim() || prompt,
    usage: data.usage,
  });
}

async function handleVideoStatus(jobId, res) {
  const response = await openRouterFetch(`/videos/${encodeURIComponent(jobId)}`);
  const data = await readOpenRouterJson(response);

  if (response.ok && data.status === "completed") {
    data.local_content_url = `/api/videos/${encodeURIComponent(jobId)}/content`;
  }

  sendJson(res, response.ok ? 200 : response.status, normalizeApiResponse(data));
}

async function handleVideoStatusByUrl(req, res) {
  const body = await readJsonBody(req);
  const pollingPath = normalizeOpenRouterPath(String(body.polling_url || ""));

  if (!pollingPath || !pollingPath.startsWith("/videos/")) {
    sendJson(res, 400, { error: "Valid polling_url is required" });
    return;
  }

  const response = await openRouterFetch(pollingPath);
  const data = await readOpenRouterJson(response);

  if (response.ok && data.status === "completed") {
    const jobId = pollingPath.split("/").pop();
    data.local_content_url = `/api/videos/${encodeURIComponent(jobId)}/content`;
  }

  sendJson(res, response.ok ? 200 : response.status, normalizeApiResponse(data));
}

async function handleVideoContent(jobId, res) {
  const response = await openRouterFetch(`/videos/${encodeURIComponent(jobId)}/content`);

  if (!response.ok || !response.body) {
    const data = await readOpenRouterJson(response);
    sendJson(res, response.status, normalizeApiResponse(data));
    return;
  }

  res.writeHead(200, {
    "Content-Type": response.headers.get("content-type") || "video/mp4",
    "Cache-Control": "private, max-age=3600",
  });

  for await (const chunk of response.body) {
    res.write(chunk);
  }

  res.end();
}

async function openRouterFetch(path, options = {}) {
  if (!process.env.OPENROUTER_API_KEY) {
    return new Response(JSON.stringify({ error: "OPENROUTER_API_KEY is not set" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    return await fetch(`${openRouterBaseUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": process.env.OPENROUTER_SITE_URL || `http://localhost:${port}`,
        "X-Title": process.env.OPENROUTER_APP_NAME || "Vidgen AI",
        ...options.headers,
      },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: `Cannot reach OpenRouter: ${getErrorMessage({ error }, "network error")}`,
      }),
      {
        status: 502,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}

function normalizeOpenRouterPath(value) {
  if (!value) {
    return "";
  }

  if (value.startsWith("/api/v1/")) {
    return value.slice("/api/v1".length);
  }

  if (value.startsWith("/")) {
    return value;
  }

  try {
    const url = new URL(value);

    if (url.origin !== "https://openrouter.ai" || !url.pathname.startsWith("/api/v1/")) {
      return "";
    }

    return url.pathname.slice("/api/v1".length);
  } catch {
    return "";
  }
}

async function readOpenRouterJson(response) {
  const text = await response.text();

  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { error: text || response.statusText };
  }
}

async function readJsonBody(req) {
  let raw = "";

  for await (const chunk of req) {
    raw += chunk;
  }

  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function serveStatic(pathname, res) {
  const safePath = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(root, safePath === "/" ? "index.html" : safePath);

  if (!filePath.startsWith(root) || !existsSync(filePath)) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }

  res.writeHead(200, {
    "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
  });
  createReadStream(filePath).pipe(res);
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function normalizeApiResponse(data) {
  if (!data?.error || typeof data.error === "string") {
    return data;
  }

  return {
    ...data,
    error: getErrorMessage(data, "OpenRouter request failed"),
    details: data.error,
  };
}

function getErrorMessage(data, fallback) {
  if (!data) {
    return fallback;
  }

  if (typeof data.error === "string") {
    return data.error;
  }

  if (data.error?.message) {
    return data.error.message;
  }

  if (data.error?.code) {
    return String(data.error.code);
  }

  if (data.message) {
    return data.message;
  }

  if (data.error instanceof Error) {
    return data.error.message;
  }

  return fallback;
}
