const MAX_MESSAGE_CHARS = 8000;
const MAX_HISTORY_TURNS = 12;
const MAX_BASE64_BYTES = 3_500_000; // ~3.5 MB decoded limit
const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
]);

const DEFAULT_PERSONA =
  "You are Nova, your fast track everyday life AI. Keep answers warm, clear, natural, and practical.";

const MODELS = ["gemma-4-31b-it", "gemini-3.5-flash-lite"];

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(payload)
  };
}

function parseImageDataUrl(image) {
  if (typeof image !== "string" || !image.startsWith("data:")) return null;
  const match = image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return { error: "Unsupported image format." };

  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
    return { error: "Only PNG, JPEG, WEBP, and GIF images are allowed." };
  }

  const base64Data = match[2].replace(/\s+/g, "");
  const approxBytes = Math.floor((base64Data.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > MAX_BASE64_BYTES) {
    return { error: "Image is too large. Please upload one under 3.5 MB." };
  }

  return { mimeType, data: base64Data };
}

export const handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: JSON_HEADERS, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return jsonResponse(405, { error: "Method not allowed. Use POST." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return jsonResponse(500, {
      error: "Server configuration error: GEMINI_API_KEY is not set."
    });
  }

  const rawBody = event.body || "";
  if (Buffer.byteLength(rawBody, "utf8") > 6_000_000) {
    return jsonResponse(413, { error: "Request payload is too large." });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse(400, { error: "Invalid JSON body." });
  }

  const message = String(payload?.message || "").trim();
  if (message.length > MAX_MESSAGE_CHARS) {
    return jsonResponse(400, {
      error: `Message exceeds ${MAX_MESSAGE_CHARS} characters.`
    });
  }

  const parsedImage = payload?.image ? parseImageDataUrl(payload.image) : null;
  if (parsedImage?.error) {
    return jsonResponse(400, { error: parsedImage.error });
  }

  if (!message && !parsedImage) {
    return jsonResponse(400, { error: "Message or image is required." });
  }

  const persona =
    String(payload?.persona || DEFAULT_PERSONA)
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 600) || DEFAULT_PERSONA;

  const contents = [];
  const rawHistory = Array.isArray(payload?.history)
    ? payload.history.slice(-MAX_HISTORY_TURNS)
    : [];

  for (const turn of rawHistory) {
    const text = String(turn?.content || "").trim().slice(0, MAX_MESSAGE_CHARS);
    if (!text) continue;
    contents.push({
      role: turn?.role === "assistant" ? "model" : "user",
      parts: [{ text }]
    });
  }

  const lastParts = [];
  if (message) lastParts.push({ text: message });
  if (parsedImage) {
    lastParts.push({
      inline_data: {
        mime_type: parsedImage.mimeType,
        data: parsedImage.data
      }
    });
  }

  if (!contents.length || contents[contents.length - 1].role !== "user") {
    contents.push({ role: "user", parts: lastParts });
  } else {
    contents[contents.length - 1] = { role: "user", parts: lastParts };
  }

  let lastError = "Unable to generate a response right now.";

  for (const model of MODELS) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const requestBody = {
        contents,
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 2048
        }
      };

      if (model.startsWith("gemini-")) {
        requestBody.system_instruction = { parts: [{ text: persona }] };
      } else {
        requestBody.contents = [
          { role: "user", parts: [{ text: `[System Persona]: ${persona}` }] },
          { role: "model", parts: [{ text: "Understood." }] },
          ...contents
        ];
      }

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify(requestBody)
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        lastError = data?.error?.message || `Upstream error (${response.status}).`;
        continue;
      }

      const reply =
        data?.candidates?.[0]?.content?.parts
          ?.map((part) => part?.text || "")
          .join("")
          .trim() || "";

      if (!reply) {
        lastError = "Received an empty response from the model.";
        continue;
      }

      return jsonResponse(200, { reply, modelUsed: model });
    } catch (err) {
      lastError =
        err?.name === "AbortError"
          ? "Request timed out. Please try a shorter prompt."
          : "Network error while contacting Gemini.";
    } finally {
      clearTimeout(timeout);
    }
  }

  return jsonResponse(502, { error: lastError });
};