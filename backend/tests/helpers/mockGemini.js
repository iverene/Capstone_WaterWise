// Replace config/gemini.js with a scripted fake. Each queued reply is either a
// string (returned as response.text) or an Error (thrown by that model call).
import { mock } from "node:test";
import { backendUrl } from "./mockSupabase.js";

export const FAKE_MODELS = ["model-a", "model-b"];

export function mockGemini() {
  const state = { configured: true, replies: [], calls: [] };
  mock.module(backendUrl("config/gemini.js"), {
    exports: {
      GEMINI_MODELS: FAKE_MODELS,
      isGeminiConfigured: () => state.configured,
      ai: {
        models: {
          generateContent: async ({ model, contents }) => {
            state.calls.push({ model, contents });
            const reply = state.replies.length > 0 ? state.replies.shift() : new Error("no scripted reply");
            if (reply instanceof Error) throw reply;
            return { text: reply };
          },
        },
      },
    },
  });
  return {
    state,
    reply(...replies) {
      state.replies.push(...replies);
    },
    reset() {
      state.configured = true;
      state.replies = [];
      state.calls = [];
    },
  };
}
