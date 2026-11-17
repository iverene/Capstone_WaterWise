// Swap config/supabase.js for the fake client in the current test file.
// Must be called (and awaited imports done) BEFORE importing any module that
// imports config/supabase.js.
import { mock } from "node:test";
import { createFakeSupabase } from "./fakeSupabase.js";

export const backendUrl = (relativePath) =>
  new URL(`../../${relativePath}`, import.meta.url).href;

export function mockSupabase() {
  const db = createFakeSupabase();
  mock.module(backendUrl("config/supabase.js"), {
    exports: { supabase: db.client, default: db.client },
  });
  return db;
}
