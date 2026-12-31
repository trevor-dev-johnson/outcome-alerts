import { productSocialImage, SOCIAL_SIZE } from "@/lib/social-image";

export const alt = "oddsUp — Telegram probability alerts for Hyperliquid HIP-4 outcome markets";
export const size = SOCIAL_SIZE;
export const contentType = "image/png";

export default function OpenGraphImage() {
  return productSocialImage("home");
}
