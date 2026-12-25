const DEFAULT_SYSTEM_INSTRUCTION = [
  "You are Nova, a warm, clear, natural, and practical everyday AI assistant.",
  "Reply directly with ONLY your final message to the user.",
  "Never include thinking notes, scratchpads, persona summaries, labels like 'User:' or 'Persona:', or multiple draft options.",
  "Use relevant emojis naturally when they add clarity or warmth, without overdoing them."
].join(" ");

function extractReplyText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return "";
  }

  return parts
    .filter((part) => part && typeof part.text === "string" && !part.thought)
    .map((part) => part.text)
    .join("")
    .trim();
}

function normalizeContents(body) {
  if (Array.isArray(body?.messages) && body.messages.length > 0) {
    return body.messages
      .filter((msg) => msg && typeof msg.content === "string" && msg.content.trim())
      .map((msg) => ({
        role: msg.role === "assistant" || msg.role === "model" ? "model" : "user",
        parts: [{ text: msg.content.trim() }]
      }));
  }

  const prompt = typeof body?.message === "string" ? body.message.trim() : "";
  if (!prompt) {
    return [];
  }

  return [{ role: "user", parts: [{ text: prompt }] }];
}

export async function handler(event) {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed" })
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "GEMINI_API_KEY is not configured" })
    };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Invalid JSON body" })
    };
  }

  const contents = normalizeContents(body);
  if (contents.length === 0) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Message is required" })
    };
  }

 const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    systemInstruction: {
      parts: [{ text: body.systemInstruction || DEFAULT_SYSTEM_INSTRUCTION }]
    },
    contents,
    generationConfig: {
      temperature: 0.7
    }
  };

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const data = await response.json();
    if (!response.ok) {
      return {
        statusCode: response.status,
        headers,
        body: JSON.stringify({
          error: data?.error?.message || "Gemini API request failed"
        })
      };
    }

    const reply = extractReplyText(data) || "I'm here—what can I help you with?";
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ reply, text: reply })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err?.message || "Unexpected server error" })
    };
  }
}
