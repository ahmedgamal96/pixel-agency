export const CHAT_IMAGE_MAX = 5_000_000;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export interface ImageInput { media_type: (typeof IMAGE_TYPES)[number]; data: string }

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export function imageMediaType(data: Buffer): ImageInput["media_type"] | undefined {
  if (data.subarray(0, 8).equals(PNG)) return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  const header = data.toString("latin1", 0, 6);
  if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}
