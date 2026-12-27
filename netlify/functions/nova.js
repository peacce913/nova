const COUNTRY_TIME_ZONES = [
  { names: ["ghana", "accra", "tema", "kumasi", "borteyman"], tz: "Africa/Accra", label: "Ghana (Accra)" },
  { names: ["nigeria", "lagos", "abuja"], tz: "Africa/Lagos", label: "Nigeria (Lagos)" },
  { names: ["south africa", "johannesburg", "cape town"], tz: "Africa/Johannesburg", label: "South Africa" },
  { names: ["kenya", "nairobi"], tz: "Africa/Nairobi", label: "Kenya (Nairobi)" },
  { names: ["egypt", "cairo"], tz: "Africa/Cairo", label: "Egypt (Cairo)" },
  { names: ["uk", "united kingdom", "england", "britain", "london"], tz: "Europe/London", label: "United Kingdom (London)" },
  { names: ["france", "paris"], tz: "Europe/Paris", label: "France (Paris)" },
  { names: ["germany", "berlin"], tz: "Europe/Berlin", label: "Germany (Berlin)" },
  { names: ["usa", "united states", "us", "new york", "nyc", "miami", "virginia"], tz: "America/New_York", label: "United States (Eastern Time)" },
  { names: ["chicago", "texas", "dallas"], tz: "America/Chicago", label: "United States (Central Time)" },
  { names: ["los angeles", "la", "california", "san francisco"], tz: "America/Los_Angeles", label: "United States (Pacific Time)" },
  { names: ["canada", "toronto"], tz: "America/Toronto", label: "Canada (Toronto)" },
  { names: ["uae", "dubai", "abu dhabi"], tz: "Asia/Dubai", label: "UAE (Dubai)" },
  { names: ["india", "delhi", "mumbai", "bangalore"], tz: "Asia/Kolkata", label: "India" },
  { names: ["china", "beijing", "shanghai"], tz: "Asia/Shanghai", label: "China" },
  { names: ["japan", "tokyo"], tz: "Asia/Tokyo", label: "Japan (Tokyo)" },
  { names: ["south korea", "korea", "seoul"], tz: "Asia/Seoul", label: "South Korea (Seoul)" },
  { names: ["australia", "sydney"], tz: "Australia/Sydney", label: "Australia (Sydney)" }
];

function formatInTimeZone(date, timeZone) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
    timeZoneName: "short"
  }).format(date);
}

function getRequestedPlaceTime(text, serverNow) {
  const q = String(text || "").toLowerCase();
  if (!/\b(time|date|day|today|clock)\b/.test(q)) return null;

  for (const entry of COUNTRY_TIME_ZONES) {
    if (entry.names.some((name) => new RegExp(`\\b${name}\\b`, "i").test(q))) {
      return `Requested location time: ${entry.label} (${entry.tz}) is ${formatInTimeZone(serverNow, entry.tz)}.`;
    }
  }
  return null;
}

export async function handler(event) {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store"
  };

  const serverNow = new Date();
  const serverTime = serverNow.toISOString();

  if (event.httpMethod === "GET") {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ serverTime, utc: serverNow.toUTCString() })
    };
  }

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed", serverTime })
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
      return { statusCode: 200, headers, body: JSON.stringify({ title, serverTime }) };
    } catch {
      return { statusCode: 200, headers, body: JSON.stringify({ title: "", serverTime }) };
    }
  }

  const userTimeZone = String(body.timeZone || "UTC");
  let localFormatted = serverNow.toUTCString();
  try {
    localFormatted = formatInTimeZone(serverNow, userTimeZone);
  } catch {}

  const history = Array.isArray(body.messages) ? body.messages.slice(-20) : [];
  const latestPrompt = String(
    body.message || (history.length ? history[history.length - 1]?.content : "") || ""
  );
  const requestedPlaceNote = getRequestedPlaceTime(latestPrompt, serverNow);

  const persona = String(
    body.persona || "You are Nova, a fast track everyday life AI. Keep answers warm, clear, natural, and practical."
  );

  const systemText = [
    persona,
    `Authoritative current UTC time from server: ${serverNow.toUTCString()} (${serverTime}).`,
    `User's reported local time (${userTimeZone}): ${localFormatted}.`,
    requestedPlaceNote || "",
    "Use the server-provided timestamps above as exact ground truth for dates, days of the week, and country/city times. Never claim you have an internal clock.",
    "Use relevant emojis naturally when they add clarity or warmth, without overdoing them.",
    "Do not address the user by name in replies.",
    "Reply directly with ONLY your final message—never include thinking notes, scratchpads, or persona labels."
  ]
    .filter(Boolean)
    .join(" ");

  const contents = history.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: String(m.content || "") }]
  }));

  if (!contents.length && body.message) {
    contents.push({ role: "user", parts: [{ text: String(body.message) }] });
  }

  if (body.image && typeof body.image === "string" && contents.length) {
    const match = body.image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (match) {
      contents[contents.length - 1].parts.push({
        inlineData: { mimeType: match[1], data: match[2] }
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

    const reply =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "No response text returned.";

    return { statusCode: 200, headers, body: JSON.stringify({ reply, serverTime }) };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || "Unexpected server error.", serverTime })
    };
  }
}
