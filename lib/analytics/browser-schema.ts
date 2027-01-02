import { z } from "zod";
import { campaigns, media, pageEvents, shareMethods, sources } from "./events";

export const browserEvent = z.union([
  z.strictObject({
    id: z.uuid(),
    event: z.enum(pageEvents),
    acquisition: z.strictObject({
      source: z.enum(sources),
      medium: z.enum(media).optional(),
      campaign: z.enum(campaigns).optional(),
    }),
  }),
  z.strictObject({ id: z.uuid(), event: z.enum(["alert_creation_started", "share_dialog_opened"]) }),
  z.strictObject({ id: z.uuid(), event: z.literal("share_action_selected"), method: z.enum(shareMethods) }),
]);
