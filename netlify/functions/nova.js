export async function handler(event) {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store"
  };

  const serverNow = new Date();
  const serverTime = serverNow.toISOString();

  // Lightweight time-sync endpoint: GET /.netlify/functions/nova?action=time
  if (event.httpMethod === "GET") {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        serverTime,
        utc: serverNow.toUTCString()
      })
    };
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
      body: JSON.stringify({ error: "Missing GEMINI_API_KEY environment variable.", serverTime })
    };
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Invalid JSON body.", serverTime })
    };
  }

  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  // 1) Automatic chat title generator
  if (body.action === "generate_title") {
    const userMsg = String(body.userMessage || "").slice(0, 400);
    const botMsg = String(body.assistantMessage || "").slice(0, 400);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `Generate a short 2 to 5 word chat title for this exchange. Return ONLY the plain title with no quotes or punctuation at the end.\nUser: ${userMsg}\nAssistant: ${botMsg}`
                }
              ]
            }
          ]
        })
      });
      const data = await res.json().catch(() => ({}));
      const title = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ title, serverTime })
      };
    } catch {
      return { statusCode: 200, headers, body: JSON.stringify({ title: "", serverTime }) };
    }
  }

  // 2) Normal chat turn with authoritative server UTC time
  const userTimeZone = String(body.timeZone || "UTC");
  let localFormatted = serverNow.toUTCString();
  try {
    localFormatted = new Intl.DateTimeFormat("en-US", {
      timeZone: userTimeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
      timeZoneName: "short"
    }).format(serverNow);
  } catch {}

  const persona = String(
    body.persona || "You are Nova, a fast track everyday life AI. Keep answers warm, clear, natural, and practical."
  );

  const systemText = [
    persona,
    `Authoritative current UTC time from server: ${serverNow.toUTCString()} (${serverTime}).`,
    `User's reported local time (${userTimeZone}): ${localFormatted}.`,
    "Whenever the user asks for the date or time in any country or city, compute it accurately from the server UTC time above using that region's current IANA timezone offset.",
    "Use relevant emojis naturally when they add clarity or warmth, without overdoing them.",
    "Do not address the user by name in replies.",
    "Reply directly with ONLY your final message—never include thinking notes, scratchpads, or persona labels."
  ].join(" ");

  const history = Array.isArray(body.messages) ? body.messages.slice(-20) : [];
  const contents = history.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: String(m.content || "") }]
  }));

  if (!contents.length && body.message) {
    contents.push({ role: "user", parts: [{ text: String(body.message) }] });
  }

  // Attach optional image to the latest user turn
  if (body.image && typeof body.image === "string" && contents.length) {
    const match = body.image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (match) {
      contents[contents.length - 1].parts.push({
        inlineData: {
          mimeType: match[1],
          data: match[2]
        }
      });
    }
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        statusCode: res.status,
        headers,
        body: JSON.stringify({
          error: data?.error?.message || `Gemini request failed (${res.status})`,
          serverTime
        })
      };
    }

    const reply = data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || "")
      .join("")
      .trim() || "No response text returned.";

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ reply, serverTime })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || "Unexpected server error.", serverTime })
    };
  }
}
