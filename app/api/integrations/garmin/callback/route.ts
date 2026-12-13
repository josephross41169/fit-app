// OAuth return page for garmin (see lib/wearables.ts).
import { NextRequest } from "next/server";
import { handleCallback } from "@/lib/wearables";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleCallback("garmin", req.nextUrl.searchParams);
}
