import OpenAI from 'openai';


import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';




export default async function handler(req: VercelRequest, res: VercelResponse) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    // 1. Verificar Autenticación con Supabase
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: 'Missing Authorization header' });
    }

    const token = authHeader.replace('Bearer ', '');
    const supabaseUrl = process.env.VITE_SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("Missing Supabase configuration in server - translate.ts:36");
      return res.status(500).json({ error: "Server Configuration Error" });
    }

    const supabase = createSupabaseClient(supabaseUrl, supabaseServiceKey);
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);

    if (authError || !user) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    // 2. Ejecutar lógica de traducción
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      console.error("No OPENAI_API_KEY set - translate.ts:50");
      return res.status(500).json({ error: "Server Configuration Error" });
    }

    const { text, prompt_user, prompt_system } = req.body;

    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Missing or invalid text field' });
    }

    // Configurar el cliente de OpenAI de manera segura solo del lado del backend Vercel
    const openai = new OpenAI({ apiKey });

    // --- Modo detección de ruta (dos direcciones "desde X hasta Y") ---
    // El cliente lo llama con { mode: 'route', text: <ventana de frases> } solo
    // cuando el pre-filtro detecta pinta de ruta, así se controla el costo.
    if (req.body?.mode === 'route') {
      const routeSystem = `You extract a travel route from a possibly noisy speech-to-text transcript (English or Spanish).
If the text clearly mentions going FROM one US location/address TO another (e.g. "from X to Y", "desde X hasta Y", "pick up at X, drop off at Y"), return both locations.
Respond ONLY with strict JSON: {"origin": string|null, "destination": string|null}.
Rules: use full US addresses/places as spoken; fix obvious STT typos; keep street numbers and ZIP codes. If there is NO clear from->to route, return {"origin": null, "destination": null}.`;
      const routeCompletion = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: routeSystem },
          { role: "user", content: text },
        ],
        temperature: 0,
        max_tokens: 200,
        response_format: { type: "json_object" },
      });
      let route: { origin: string | null; destination: string | null } = { origin: null, destination: null };
      try {
        const parsed = JSON.parse(routeCompletion.choices[0]?.message?.content || "{}");
        route = { origin: parsed.origin ?? null, destination: parsed.destination ?? null };
      } catch {
        // respuesta no-JSON -> sin ruta
      }
      const routeTokens = routeCompletion.usage?.total_tokens || 0;
      const hasRoute = Boolean(route.origin && route.destination);
      return res.status(200).json({ route: hasRoute ? route : null, totalTokens: routeTokens, tokens: routeTokens });
    }

    const completion = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: prompt_system },
        { role: "user", content: prompt_user }
      ],
      temperature: 0.3,
      max_tokens: 150
    });



    const translated = completion.choices[0]?.message?.content?.trim() || '[Error de traducción]';
    const totalTokens = completion.usage?.total_tokens;
    return res.status(200).json({ translated, totalTokens });

  } catch (error: any) {
    console.error("Error calling OpenAI: - translate.ts:110", error.message);
    return res.status(500).json({ error: "Failed to translate text" });
  }
}
