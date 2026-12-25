const DEFAULT_SYSTEM_INSTRUCTION = [
  "You are Nova, a warm, clear, natural, and practical everyday AI assistant.",
  "Use relevant emojis naturally when they add clarity or warmth, without overdoing them.",
  "Reply directly with ONLY your final message to the user.",
  "Never include thinking notes, scratchpads, persona summaries, labels like 'User:' or 'Persona:', or multiple draft options."
].join(" ");

const CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite";
const IMAGE_MODELS = [
  process.env.GEMINI_IMAGE_MODEL,
  "gemini-3.1-flash-image-preview",
  "gemini-2.5-flash-image"
].filter(Boolean);

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify(payload)
  };
}

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function normalizeContents(body) {
  const rawList = Array.isArray(body.messages) && body.messages.length
    ? body.messages
    : Array.isArray(body.history) && body.history.length
      ? body.history
      : [];

  const contents = rawList
    .filter((m) => m && typeof m.content === "string" && m.content.trim())
    .map((m) => ({
      role: m.role === "assistant" || m.role === "model" ? "model" : "user",
      parts: [{ text: m.content.trim() }]
    }));

  const lastMessage = typeof body.message === "string" ? body.message.trim() : "";
  const attached = parseDataUrl(body.image);

  if (lastMessage || attached) {
    const parts = [];
    if (attached) {
      parts.push({ inlineData: { mimeType: attached.mimeType, data: attached.data } });
    }
    if (lastMessage) {
      parts.push({ text: lastMessage });
    }

    const lastEntry = contents[contents.length - 1];
    if (
      lastEntry &&
      lastEntry.role === "user" &&
      !attached &&
      lastEntry.parts.length === 1 &&
      lastEntry.parts[0].text === lastMessage
    ) {
      // Already included as the last user turn
    } else {
      contents.push({ role: "user", parts });
    }
  }

  return contents;
}

function extractParts(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return { text: "", imageUrl: null };

  let text = "";
  let imageUrl = null;

  for (const part of parts) {
    if (!part || part.thought) continue;
    if (typeof part.text === "string") {
      text += part.text;
    }
    const inline = part.inlineData || part.inline_data;
    if (!imageUrl && inline && typeof inline.data === "string") {
      const mime = inline.mimeType || inline.mime_type || "image/png";
      imageUrl = `data:${mime};base64,${inline.data}`;
    }
  }

  return { text: text.trim(), imageUrl };
}

async function callGemini(model, apiKey, payload) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Gemini request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return jsonResponse(200, { ok: true });
  }
  if (event.httpMethod !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return jsonResponse(500, { error: "Missing GEMINI_API_KEY in Netlify environment variables." });
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return jsonResponse(400, { error: "Invalid JSON body" });
  }

  const systemInstructionText =
    (typeof body.systemInstruction === "string" && body.systemInstruction.trim()) ||
    (typeof body.persona === "string" && body.persona.trim()) ||
    DEFAULT_SYSTEM_INSTRUCTION;

  // Image generation branch
  if (body.action === "generate_image") {
    const prompt = String(body.prompt || body.message || "").trim();
    if (!prompt) {
      return jsonResponse(400, { error: "Please enter a prompt to create an image." });
    }

    let lastErr = null;
    for (const model of IMAGE_MODELS) {
      try {
        const data = await callGemini(model, apiKey, {
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ["IMAGE", "TEXT"]
          }
        });
        const { text, imageUrl } = extractParts(data);
        if (imageUrl) {
          return jsonResponse(200, {
            reply: text || "Here is your generated image ✨",
            imageUrl,
            modelUsed: model
          });
        }
        lastErr = new Error(text || "No image returned by model.");
      } catch (err) {
        lastErr = err;
      }
    }

    return jsonResponse(502, {
      error: `Image generation failed: ${lastErr ? lastErr.message : "Unknown error"}`
    });
  }

  // Standard chat + optional vision branch
  const contents = normalizeContents(body);
  if (!contents.length) {
    return jsonResponse(400, { error: "Message is required." });
  }

  try {
    const data = await callGemini(CHAT_MODEL, apiKey, {
      systemInstruction: { parts: [{ text: systemInstructionText }] },
      contents
    });
    const { text, imageUrl } = extractParts(data);
    return jsonResponse(200, {
      reply: text || "No response text returned.",
      imageUrl,
      modelUsed: CHAT_MODEL
    });
  } catch (err) {
    return jsonResponse(err.status || 500, { error: err.message || "Failed to reach Gemini." });
  }
};
