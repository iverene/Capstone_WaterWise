import app from "./app.js";
import { startDeviceSessionPruneScheduler } from "./services/deviceSessionPruneService.js";
import { startNotificationReminderScheduler } from "./services/notificationServices.js";
import { startPushNotificationWorker } from "./services/pushNotificationService.js";
import { startAiAnalysisScheduler } from "./services/aiAnalysisScheduler.js";

const PORT = Number(process.env.PORT) || 5000;

app.listen(PORT, () => {
  console.log(`WaterWise Backend running on http://localhost:${PORT}`);
  startNotificationReminderScheduler();
  startDeviceSessionPruneScheduler();
  startPushNotificationWorker();
  startAiAnalysisScheduler();
});

export default app;
