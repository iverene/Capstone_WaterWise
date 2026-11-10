import "dotenv/config";
import { GoogleGenAI } from "@google/genai";

export const GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite",
];

const credentials = [
  ["primary", process.env.GEMINI_API_KEY?.trim()],
  ["fallback", process.env.GEMINI_API_KEY_FALLBACK?.trim()],
];
const seenKeys = new Set();

export const geminiClients = credentials.flatMap(([label, apiKey]) => {
  if (!apiKey || seenKeys.has(apiKey)) return [];
  seenKeys.add(apiKey);
  return [{ label, client: new GoogleGenAI({ apiKey, httpOptions: { timeout: 30000 } }) }];
});

export const isGeminiConfigured = () => {
  return geminiClients.length > 0;
};
