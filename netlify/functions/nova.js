const DEFAULT_SYSTEM_INSTRUCTION = [
  "You are Nova, a warm, clear, natural, and practical everyday AI assistant.",
  "Use relevant emojis naturally when they add clarity or warmth, without overdoing them.",
  "Do not address the user by name in replies.",
  "Reply directly with ONLY your final message to the user.",
  "Never include thinking notes, scratchpads, persona summaries, labels like 'User:' or 'Persona:', or multiple draft options."
].join(" ");

const CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite";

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
    const alreadyLast =
      lastEntry &&
      lastEntry.role === "user" &&
      !attached &&
      lastEntry.parts.length === 1 &&
      lastEntry.parts[0].text === lastMessage;

    if (!alreadyLast) {
      contents.push({ role: "user", parts });
    }
  }

  return contents;
}

function extractText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((p) => p && !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("")
    .trim();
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

  if (body.action === "generate_title") {
    const userMsg = String(body.userMessage || "").trim();
    const aiMsg = String(body.assistantMessage || "").trim();
    if (!userMsg && !aiMsg) {
      return jsonResponse(400, { error: "Missing messages for title generation." });
    }

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(CHAT_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "Generate a concise 2 to 5 word chat title for this conversation. Return ONLY the title with no quotes, no trailing punctuation, and no emojis."
            }]
          },
          contents: [{
            role: "user",
            parts: [{ text: `User: ${userMsg.slice(0, 240)}\nAssistant: ${aiMsg.slice(0, 240)}` }]
          }]
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return jsonResponse(res.status, { error: data?.error?.message || "Title generation failed." });
      }

      const rawTitle = extractText(data)
        .replace(/[\r\n]+/g, " ")
        .replace(/^["'“”]+|["'“”]+$/g, "")
        .replace(/[.!?]+$/g, "")
        .trim();

      return jsonResponse(200, { title: rawTitle.slice(0, 48) || "New chat" });
    } catch (err) {
      return jsonResponse(500, { error: err.message || "Failed to generate title." });
    }
  }

  const contents = normalizeContents(body);
  if (!contents.length) {
    return jsonResponse(400, { error: "Message is required." });
  }

  const systemInstructionText =
    (typeof body.systemInstruction === "string" && body.systemInstruction.trim()) ||
    (typeof body.persona === "string" && body.persona.trim()) ||
    DEFAULT_SYSTEM_INSTRUCTION;

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(CHAT_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstructionText }] },
        contents
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `Gemini request failed (${res.status})`;
      return jsonResponse(res.status, { error: msg });
    }

    const reply = extractText(data);
    return jsonResponse(200, {
      reply: reply || "No response text returned.",
      modelUsed: CHAT_MODEL
    });
  } catch (err) {
    return jsonResponse(500, { error: err.message || "Failed to reach Gemini." });
  }
};
