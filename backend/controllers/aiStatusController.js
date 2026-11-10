import { supabase } from "../config/supabase.js";
import { getAiStatus } from "../services/aiStatusService.js";

export async function showAiStatus(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const status = getAiStatus();
  try {
    let hasStoredResults = false;
    if (status.state === "unavailable") {
      const { data, error } = await supabase
        .from("ai_consumption_cache")
        .select("result_type")
        .in("result_type", ["prediction", "recommendation"])
        .not("result_payload", "is", null)
        .limit(1);
      if (error) throw error;
      hasStoredResults = data?.length > 0;
    }
    return res.json({ success: true, data: { ...status, hasStoredResults } });
  } catch {
    return res.status(503).json({ success: false, message: "AI status is temporarily unavailable." });
  }
}
