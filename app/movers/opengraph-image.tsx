import { productSocialImage, SOCIAL_SIZE } from "@/lib/social-image";

export const alt = "HIP-4 Movers — Biggest probability moves across Hyperliquid outcome markets";
export const size = SOCIAL_SIZE;
export const contentType = "image/png";

export default function MoversOpenGraphImage() {
  return productSocialImage("movers");
}
